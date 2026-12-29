use serde::Serialize;
use tauri::State;

use crate::state::{piper_binary, AppState};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub platform: String,
    pub arch: String,
    /// Native Piper executable is bundled and ready for offline inference.
    pub native_piper: bool,
    /// Offline translation engine (Windows sidecar or Android ML Kit) exists.
    pub offline_translation: bool,
    /// OCR inference engine currently used by the shared UI.
    pub ocr_engine: String,
    pub ocr_native: bool,
    pub storage_engine: String,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    let platform = std::env::consts::OS.to_string();
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: platform.clone(),
        arch: std::env::consts::ARCH.to_string(),
        native_piper: piper_binary(&state.paths).is_some(),
        offline_translation: platform == "android" || crate::translation::sidecar::locate(&state.paths).is_some(),
        // OCRia Nano inference runs in the WebView (WASM) on every target today;
        // Rust owns preprocessing and layout grouping. Native ONNX Runtime OCR
        // is tracked as pending in docs/migration-plan.md.
        ocr_engine: "liteparse-wasm+rust-layout".into(),
        ocr_native: false,
        storage_engine: "rust-file-store".into(),
    }
}
