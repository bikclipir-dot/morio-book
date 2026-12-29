//! JSON-lines adapter for the existing Windows offline translation helper
//! (`helper.py`, packaged as `offline-translate-helper.exe` with PyInstaller).
//! Keeping the engine as a separate process preserves the current translation
//! quality while removing the Electron runtime and the Python requirement.

use std::path::PathBuf;
use std::process::Stdio;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout};

use crate::state::AppPaths;

/// Finds the offline translation helper for this build.
/// Order: `MORIO_OFFLINE_TRANSLATE_HELPER`, bundled resource executable, dev
/// Python script (`resources/offline-translate/helper.py`).
pub fn locate(paths: &AppPaths) -> Option<(String, Vec<String>)> {
    let models_dir = paths.translation_models_dir.to_string_lossy().to_string();
    if let Ok(explicit) = std::env::var("MORIO_OFFLINE_TRANSLATE_HELPER") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Some((path.to_string_lossy().to_string(), vec!["--models".into(), models_dir]));
        }
    }
    let helper_name = if cfg!(windows) {
        "offline-translate-helper.exe"
    } else {
        "offline-translate-helper"
    };
    let resource_candidates = [
        paths.resources_dir.join("offline-translate").join(helper_name),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("offline-translate")
            .join(helper_name),
    ];
    for candidate in resource_candidates {
        if candidate.is_file() {
            return Some((candidate.to_string_lossy().to_string(), vec!["--models".into(), models_dir]));
        }
    }
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("offline-translate")
        .join("helper.py");
    if script.is_file() {
        let python = std::env::var("PYTHON").unwrap_or_else(|_| {
            if cfg!(windows) {
                "python".into()
            } else {
                "python3".into()
            }
        });
        return Some((
            python,
            vec![script.to_string_lossy().to_string(), "--models".into(), models_dir],
        ));
    }
    None
}

pub struct SidecarTranslator {
    child: Child,
    stdin: ChildStdin,
    stdout: Lines<BufReader<ChildStdout>>,
    next_id: u64,
}

impl SidecarTranslator {
    pub async fn spawn(paths: &AppPaths) -> Result<Self, String> {
        let (program, args) = locate(paths).ok_or_else(|| {
            "Offline translation is available in the Windows and Android apps.".to_string()
        })?;
        let mut command = tokio::process::Command::new(&program);
        command
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let mut child = command
            .spawn()
            .map_err(|error| format!("Offline translator failed to start: {error}"))?;
        let stdin = child.stdin.take().ok_or_else(|| "Offline translator stdin is unavailable.".to_string())?;
        let stdout = BufReader::new(
            child.stdout.take().ok_or_else(|| "Offline translator stdout is unavailable.".to_string())?,
        )
        .lines();
        Ok(Self { child, stdin, stdout, next_id: 1 })
    }

    pub fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Sends one JSON-lines request and waits for its matching response,
    /// forwarding `progress` events to the shared download progress event.
    pub async fn request(&mut self, app: &AppHandle, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let line = json!({ "id": id, "method": method, "params": params }).to_string();
        self.stdin
            .write_all(format!("{line}\n").as_bytes())
            .await
            .map_err(|error| format!("Offline translator is not responding: {error}"))?;
        self.stdin
            .flush()
            .await
            .map_err(|error| format!("Offline translator is not responding: {error}"))?;

        loop {
            let raw = self
                .stdout
                .next_line()
                .await
                .map_err(|error| format!("Offline translator failed: {error}"))?
                .ok_or_else(|| "Offline translator stopped unexpectedly.".to_string())?;
            let Ok(message) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if message.get("event").and_then(Value::as_str) == Some("progress") {
                let progress = json!({
                    "kind": "offline-translation",
                    "language": message.get("language").cloned().unwrap_or(Value::Null),
                    "downloaded": message.get("downloaded").cloned().unwrap_or_else(|| json!(0)),
                    "total": message.get("total").cloned().unwrap_or_else(|| json!(0)),
                });
                let _ = app.emit("models://progress", progress);
                continue;
            }
            if message.get("id").and_then(Value::as_u64) != Some(id) {
                continue;
            }
            if let Some(error) = message.get("error") {
                let detail = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("Offline translation failed.");
                return Err(detail.to_string());
            }
            return Ok(message.get("result").cloned().unwrap_or(Value::Null));
        }
    }
}
