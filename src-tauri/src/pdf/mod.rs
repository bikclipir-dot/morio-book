use morio_core::pdf::PdfInfo;
use tauri::State;

use crate::state::AppState;

/// Inspects a stored PDF natively (page count, title, version, encryption)
/// before PDF.js loads it.
#[tauri::command]
pub fn pdf_inspect(state: State<'_, AppState>, name: String) -> Result<PdfInfo, String> {
    let bytes = state.pdf_store.read(&name).map_err(|error| error.to_string())?;
    morio_core::pdf::inspect_pdf(&bytes).map_err(|error| error.to_string())
}
