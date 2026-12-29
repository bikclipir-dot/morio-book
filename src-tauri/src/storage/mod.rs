use morio_core::storage::StoredFile;
use tauri::ipc::Response;
use tauri::State;

use crate::state::AppState;

fn error_message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[tauri::command]
pub fn storage_list(state: State<'_, AppState>) -> Result<Vec<StoredFile>, String> {
    state.pdf_store.list().map_err(error_message)
}

/// Saves PDF bytes sent from the webview (drag & drop / file input path).
#[tauri::command]
pub fn storage_save_pdf(state: State<'_, AppState>, name: String, data: Vec<u8>) -> Result<String, String> {
    if data.is_empty() {
        return Err("The selected file is empty.".into());
    }
    state.pdf_store.save_bytes(&name, &data).map_err(error_message)
}

/// Copies a PDF the user picked with the native file dialog into the library
/// without sending its bytes through IPC.
#[tauri::command]
pub fn storage_import_pdf(state: State<'_, AppState>, source_path: String) -> Result<String, String> {
    let source = std::path::PathBuf::from(source_path);
    state.pdf_store.import_file(&source, None).map_err(error_message)
}

#[tauri::command]
pub fn storage_load_pdf(state: State<'_, AppState>, name: String) -> Result<Response, String> {
    let bytes = state.pdf_store.read(&name).map_err(error_message)?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn storage_delete_pdf(state: State<'_, AppState>, name: String) -> Result<bool, String> {
    state.pdf_store.delete(&name).map_err(error_message)
}
