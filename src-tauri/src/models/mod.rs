use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use futures_util::StreamExt;
use morio_core::tts::piper::{
    validate_voice_id, voice_asset_urls, voices_from_catalog, PiperCatalogVoice, PiperVoice, PIPER_VOICE_BASE_URL,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::AsyncWriteExt;

use crate::state::{voice_catalog_path, AppPaths, AppState};

pub fn load_catalog(paths: &AppPaths) -> Result<BTreeMap<String, PiperCatalogVoice>, String> {
    let path = voice_catalog_path(paths).ok_or("The Piper voice catalog is missing from this build.")?;
    let raw = std::fs::read_to_string(&path).map_err(|error| error.to_string())?;
    serde_json::from_str(&raw).map_err(|error| format!("Could not read the Piper voice catalog: {error}"))
}

pub fn voice_dir(paths: &AppPaths, voice_id: &str) -> Result<PathBuf, String> {
    validate_voice_id(voice_id).map_err(|error| error.to_string())?;
    Ok(paths.voices_dir.join(voice_id))
}

pub fn voice_files(paths: &AppPaths, voice_id: &str) -> Result<(PathBuf, PathBuf), String> {
    let dir = voice_dir(paths, voice_id)?;
    Ok((dir.join(format!("{voice_id}.onnx")), dir.join(format!("{voice_id}.onnx.json"))))
}

pub fn is_voice_installed(paths: &AppPaths, voice_id: &str) -> bool {
    match voice_files(paths, voice_id) {
        Ok((model, config)) => model.is_file() && config.is_file(),
        Err(_) => false,
    }
}

fn installed_voice_ids(paths: &AppPaths) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    let Ok(entries) = std::fs::read_dir(&paths.voices_dir) else {
        return ids;
    };
    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str() {
            if is_voice_installed(paths, name) {
                ids.insert(name.to_string());
            }
        }
    }
    ids
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    kind: &'static str,
    /// Matches the existing `OfflineDownloadProgress.language` contract:
    /// `piper:<voiceId>` for voices and the language code for translation.
    language: String,
    voice_id: Option<String>,
    downloaded: u64,
    total: u64,
}

fn emit_progress(app: &AppHandle, progress: DownloadProgress) {
    let _ = app.emit("models://progress", progress);
}

fn expected_size(catalog: &BTreeMap<String, PiperCatalogVoice>, voice_id: &str, url: &str) -> u64 {
    let relative = url.strip_prefix(PIPER_VOICE_BASE_URL).unwrap_or(url);
    catalog
        .get(voice_id)
        .and_then(|voice| voice.files.get(relative))
        .map(|file| file.size_bytes)
        .unwrap_or(0)
}

async fn download_file(
    client: &reqwest::Client,
    url: &str,
    destination: &Path,
    expected: u64,
    on_chunk: &mut impl FnMut(u64),
) -> Result<u64, String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("Could not download {url}: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("Could not download the Piper model ({}).", response.status()));
    }
    let content_length = response.content_length().unwrap_or(0);
    if let Some(parent) = destination.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|error| error.to_string())?;
    }
    let temporary = destination.with_extension("part");
    let mut file = tokio::fs::File::create(&temporary).await.map_err(|error| error.to_string())?;
    let mut written = 0u64;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| format!("Download interrupted: {error}"))?;
        file.write_all(&chunk).await.map_err(|error| error.to_string())?;
        written += chunk.len() as u64;
        on_chunk(written);
    }
    file.flush().await.map_err(|error| error.to_string())?;
    drop(file);

    let limit = expected.max(content_length);
    if limit > 0 && written != limit {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(format!("The Piper file download is incomplete ({written} of {limit} bytes)."));
    }
    if destination.exists() {
        tokio::fs::remove_file(destination).await.map_err(|error| error.to_string())?;
    }
    tokio::fs::rename(&temporary, destination).await.map_err(|error| error.to_string())?;
    Ok(written)
}

#[tauri::command]
pub fn tts_voice_catalog(state: State<'_, AppState>) -> Result<Vec<PiperVoice>, String> {
    let catalog = load_catalog(&state.paths)?;
    Ok(voices_from_catalog(&catalog, &installed_voice_ids(&state.paths)))
}

#[tauri::command]
pub fn tts_voice_installed(state: State<'_, AppState>, voice_id: String) -> Result<bool, String> {
    validate_voice_id(&voice_id).map_err(|error| error.to_string())?;
    Ok(is_voice_installed(&state.paths, &voice_id))
}

/// Downloads the `.onnx` model and `.onnx.json` config for a Piper voice into
/// the app data directory. Models are never bundled into the app package.
#[tauri::command]
pub async fn tts_download_voice(app: AppHandle, voice_id: String) -> Result<(), String> {
    let paths = {
        let state = app.state::<AppState>();
        state.paths.clone()
    };
    let catalog = load_catalog(&paths)?;
    let urls = voice_asset_urls(&voice_id).map_err(|error| error.to_string())?;
    let (model_path, config_path) = voice_files(&paths, &voice_id)?;
    let destinations = [&config_path, &model_path];
    let sizes: Vec<u64> = urls.iter().map(|url| expected_size(&catalog, &voice_id, url)).collect();
    let already_installed = destinations.iter().all(|path| path.is_file());
    if already_installed {
        let total: u64 = destinations
            .iter()
            .filter_map(|path| std::fs::metadata(path).ok().map(|meta| meta.len()))
            .sum();
        emit_progress(
            &app,
            DownloadProgress {
                kind: "piper",
                language: format!("piper:{voice_id}"),
                voice_id: Some(voice_id),
                downloaded: total,
                total,
            },
        );
        return Ok(());
    }

    let client = reqwest::Client::builder()
        .build()
        .map_err(|error| error.to_string())?;
    let total: u64 = sizes.iter().sum();
    let mut downloaded = 0u64;
    for (index, url) in urls.iter().enumerate() {
        let destination = destinations[index];
        let already = if destination.is_file() {
            std::fs::metadata(destination).map(|meta| meta.len()).unwrap_or(0)
        } else {
            0
        };
        if sizes[index] > 0 && already == sizes[index] {
            downloaded += already;
            continue;
        }
        let base_downloaded = downloaded;
        let voice_id_clone = voice_id.clone();
        let app_clone = app.clone();
        let mut on_chunk = move |written: u64| {
            emit_progress(
                &app_clone,
                DownloadProgress {
                    kind: "piper",
                    language: format!("piper:{voice_id_clone}"),
                    voice_id: Some(voice_id_clone.clone()),
                    downloaded: base_downloaded + written,
                    total,
                },
            );
        };
        let written = download_file(&client, url, destination, sizes[index], &mut on_chunk).await?;
        downloaded += written;
    }
    emit_progress(
        &app,
        DownloadProgress {
            kind: "piper",
            language: format!("piper:{voice_id}"),
            voice_id: Some(voice_id),
            downloaded: total.max(downloaded),
            total: total.max(downloaded),
        },
    );
    Ok(())
}

/// Removes a downloaded Piper voice and its cached renders.
#[tauri::command]
pub fn tts_delete_voice(state: State<'_, AppState>, voice_id: String) -> Result<bool, String> {
    validate_voice_id(&voice_id).map_err(|error| error.to_string())?;
    let directory = voice_dir(&state.paths, &voice_id)?;
    let mut removed = false;
    if directory.exists() {
        std::fs::remove_dir_all(&directory).map_err(|error| error.to_string())?;
        removed = true;
    }
    if let Ok(entries) = std::fs::read_dir(&state.paths.cache_dir) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().ends_with(".wav") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(removed)
}
