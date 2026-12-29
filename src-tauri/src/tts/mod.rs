use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use morio_core::core::cancellation::CancellationToken;
use morio_core::tts::piper::{render_cache_key, validate_voice_id};
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

use crate::models::{is_voice_installed, voice_files};
use crate::state::{piper_binary, AppPaths};

fn cache_path(paths: &AppPaths, cache_key: &str) -> PathBuf {
    paths.cache_dir.join(morio_core::storage::cache_file_name(cache_key))
}

fn is_wav(bytes: &[u8]) -> bool {
    bytes.len() > 44 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE"
}

async fn write_cache(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|error| error.to_string())?;
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let temporary = path.with_extension(format!("{}.tmp", stamp));
    tokio::fs::write(&temporary, bytes).await.map_err(|error| error.to_string())?;
    if path.exists() {
        let _ = tokio::fs::remove_file(path).await;
    }
    tokio::fs::rename(&temporary, path).await.map_err(|error| error.to_string())
}

/// Runs the native Piper executable: text on stdin, WAV written to a temp file.
/// The process is killed promptly when the job is cancelled.
async fn synthesize_with_piper(
    binary: &Path,
    model: &Path,
    config: &Path,
    text: &str,
    temp_dir: &Path,
    job_id: &str,
    token: &CancellationToken,
) -> Result<Vec<u8>, String> {
    tokio::fs::create_dir_all(temp_dir).await.map_err(|error| error.to_string())?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let safe_job: String = job_id
        .chars()
        .map(|character| if character.is_ascii_alphanumeric() { character } else { '_' })
        .take(32)
        .collect();
    let output = temp_dir.join(format!(".piper-{safe_job}-{stamp}.wav"));

    let mut command = tokio::process::Command::new(binary);
    command
        .arg("--model")
        .arg(model)
        .arg("--config")
        .arg(config)
        .arg("--output_file")
        .arg(&output)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);

    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start native Piper: {error}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        use tokio::io::AsyncWriteExt;
        if let Err(error) = stdin.write_all(text.as_bytes()).await {
            let _ = child.kill().await;
            let _ = tokio::fs::remove_file(&output).await;
            return Err(format!("Could not send text to native Piper: {error}"));
        }
        drop(stdin);
    }

    let mut stderr_pipe = child.stderr.take();
    let stderr_task = tauri::async_runtime::spawn(async move {
        use tokio::io::AsyncReadExt;
        let mut buffer = Vec::new();
        if let Some(stderr) = stderr_pipe.as_mut() {
            let _ = stderr.read_to_end(&mut buffer).await;
        }
        String::from_utf8_lossy(&buffer).to_string()
    });

    let status = loop {
        if token.is_cancelled() {
            let _ = child.kill().await;
            let _ = tokio::fs::remove_file(&output).await;
            let _ = stderr_task.await;
            return Err("Speech was cancelled.".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => tokio::time::sleep(Duration::from_millis(40)).await,
            Err(error) => {
                let _ = child.kill().await;
                let _ = tokio::fs::remove_file(&output).await;
                return Err(format!("Native Piper failed: {error}"));
            }
        }
    };
    let stderr_text = stderr_task.await.unwrap_or_default();
    if !status.success() {
        let _ = tokio::fs::remove_file(&output).await;
        let detail = stderr_text.trim();
        let detail: String = detail.chars().take(400).collect();
        return Err(if detail.is_empty() {
            format!("Native Piper exited with {status}.")
        } else {
            format!("Native Piper failed: {detail}")
        });
    }

    let bytes = tokio::fs::read(&output)
        .await
        .map_err(|error| format!("Native Piper produced no audio: {error}"))?;
    let _ = tokio::fs::remove_file(&output).await;
    if !is_wav(&bytes) {
        return Err("Native Piper produced an unrecognized audio file.".into());
    }
    Ok(bytes)
}

/// Synthesizes one text chunk with native Piper and returns WAV bytes. The
/// shared React player turns the response into a Blob URL and plays chunks
/// sequentially, so a whole book is never loaded into memory.
#[tauri::command]
pub async fn tts_synthesize(
    app: AppHandle,
    job_id: String,
    voice_id: String,
    text: String,
) -> Result<Response, String> {
    validate_voice_id(&voice_id).map_err(|error| error.to_string())?;
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        return Err("This text has nothing to read aloud.".into());
    }
    if normalized.chars().count() > 6000 {
        return Err("This speech chunk is too long for one synthesis request.".into());
    }

    let (paths, jobs) = {
        let state = app.state::<crate::state::AppState>();
        (state.paths.clone(), state.jobs.clone())
    };

    if !is_voice_installed(&paths, &voice_id) {
        return Err("Download this Piper voice in Voice library before using it.".into());
    }

    let cache_key = render_cache_key(&voice_id, &normalized);
    let cached_path = cache_path(&paths, &cache_key);
    if let Ok(bytes) = std::fs::read(&cached_path) {
        if is_wav(&bytes) {
            jobs.remove(&job_id);
            return Ok(Response::new(bytes));
        }
    }

    let binary = piper_binary(&paths).ok_or_else(|| {
        "Native Piper runtime is not installed for this build. Expected resources/piper/<target>/piper."
            .to_string()
    })?;
    let (model_path, config_path) = voice_files(&paths, &voice_id)?;

    let token = jobs.register(job_id.clone());
    let result = synthesize_with_piper(
        &binary,
        &model_path,
        &config_path,
        &normalized,
        &paths.cache_dir,
        &job_id,
        &token,
    )
    .await;
    jobs.remove(&job_id);

    match result {
        Ok(bytes) => {
            let _ = write_cache(&cached_path, &bytes).await;
            Ok(Response::new(bytes))
        }
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub fn tts_cancel(app: AppHandle, job_id: String) -> bool {
    let state = app.state::<crate::state::AppState>();
    state.jobs.cancel(&job_id)
}

/// Clears cached synthesized audio so users can reclaim disk space.
#[tauri::command]
pub fn tts_clear_cache(app: AppHandle) -> Result<u64, String> {
    let paths = {
        let state = app.state::<crate::state::AppState>();
        state.paths.clone()
    };
    let mut removed = 0u64;
    if let Ok(entries) = std::fs::read_dir(&paths.cache_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() && path.extension().and_then(|value| value.to_str()) == Some("wav") {
                if std::fs::remove_file(path).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    Ok(removed)
}
