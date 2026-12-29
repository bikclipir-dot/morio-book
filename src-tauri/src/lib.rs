use tauri::Manager;

mod core;
mod models;
mod ocr;
mod pdf;
mod platform;
mod state;
mod storage;
mod translation;
mod tts;

/// Application entry point shared by desktop and mobile targets.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(platform::mobile::init())
        .setup(|app| {
            let paths = state::resolve_paths(app.handle())?;
            app.manage(state::AppState::new(paths));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            core::app_info,
            storage::storage_list,
            storage::storage_save_pdf,
            storage::storage_import_pdf,
            storage::storage_load_pdf,
            storage::storage_delete_pdf,
            pdf::pdf_inspect,
            ocr::ocr_group_layout,
            models::tts_voice_catalog,
            models::tts_download_voice,
            models::tts_delete_voice,
            models::tts_voice_installed,
            tts::tts_synthesize,
            tts::tts_cancel,
            tts::tts_clear_cache,
            translation::translation_online,
            translation::translation_offline_languages,
            translation::translation_offline_download,
            translation::translation_offline_translate,
            platform::platform_set_system_bars,
            platform::platform_exit,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Morio Book");
}
