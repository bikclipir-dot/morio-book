pub mod online;
pub mod sidecar;

use morio_core::core::validation::{is_language_code, validate_text};
use morio_core::translation::offline::OfflineLanguage;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::state::AppState;

pub const MAX_OFFLINE_TEXT_CHARS: usize = 12_000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineTranslateInput {
    pub text: String,
    #[serde(default = "default_source_lang")]
    pub source_lang: String,
    #[serde(default = "default_target_lang")]
    pub target_lang: String,
}

fn default_source_lang() -> String {
    "auto".into()
}

fn default_target_lang() -> String {
    "fa".into()
}

async fn sidecar_request(app: &AppHandle, method: &str, params: Value) -> Result<Value, String> {
    let (paths, sidecar) = {
        let state = app.state::<AppState>();
        (state.paths.clone(), state.translation_sidecar.clone())
    };
    let mut guard = sidecar.lock().await;
    if let Some(client) = guard.as_mut() {
        if client.is_alive() {
            return client.request(app, method, params).await;
        }
        *guard = None;
    }
    let mut client = sidecar::SidecarTranslator::spawn(&paths).await?;
    let result = client.request(app, method, params).await;
    *guard = Some(client);
    result
}

#[cfg(target_os = "android")]
fn android_invoke<T: serde::de::DeserializeOwned>(app: &AppHandle, method: &str, payload: Value) -> Result<T, String> {
    let bridge = app
        .try_state::<crate::platform::mobile::AndroidBridge>()
        .ok_or_else(|| "Android bridge is unavailable.".to_string())?;
    bridge.invoke::<T>(method, payload)
}

#[tauri::command]
pub async fn translation_online(input: online::TranslateInput) -> online::TranslateResult {
    online::translate_batch(input).await
}

#[tauri::command]
pub async fn translation_offline_languages(app: AppHandle) -> Result<Vec<OfflineLanguage>, String> {
    #[cfg(target_os = "android")]
    {
        #[derive(Deserialize)]
        struct LanguagesResponse {
            languages: Vec<OfflineLanguage>,
        }
        let response: LanguagesResponse = android_invoke(&app, "getOfflineLanguages", json!({}))?;
        return Ok(response.languages);
    }
    #[cfg(not(target_os = "android"))]
    {
        let value = sidecar_request(&app, "languages", json!({})).await?;
        serde_json::from_value(value).map_err(|error| format!("Offline translator returned an invalid language list: {error}"))
    }
}

#[tauri::command]
pub async fn translation_offline_download(app: AppHandle, language: String) -> Result<(), String> {
    if !is_language_code(&language) {
        return Err("Invalid language.".into());
    }
    #[cfg(target_os = "android")]
    {
        let _: Value = android_invoke(
            &app,
            "downloadOfflineLanguage",
            json!({ "language": language }),
        )?;
        return Ok(());
    }
    #[cfg(not(target_os = "android"))]
    {
        sidecar_request(&app, "download", json!({ "language": language })).await?;
        Ok(())
    }
}

/// Offline translation over the native engine: the existing Windows Python
/// sidecar (bundled as an executable, no Python install needed) or Google ML
/// Kit on Android.
#[tauri::command]
pub async fn translation_offline_translate(
    app: AppHandle,
    input: OfflineTranslateInput,
) -> Result<Value, String> {
    validate_text(&input.text, MAX_OFFLINE_TEXT_CHARS).map_err(|error| error.to_string())?;
    if !is_language_code(&input.target_lang) {
        return Err("Invalid target language.".into());
    }
    if !(input.source_lang.eq_ignore_ascii_case("auto") || is_language_code(&input.source_lang)) {
        return Err("Invalid source language.".into());
    }
    #[cfg(target_os = "android")]
    {
        android_invoke(
            &app,
            "translateOffline",
            json!({
                "text": input.text,
                "sourceLang": input.source_lang,
                "targetLang": input.target_lang,
            }),
        )
    }
    #[cfg(not(target_os = "android"))]
    {
        sidecar_request(
            &app,
            "translate",
            json!({
                "text": input.text,
                "sourceLang": input.source_lang,
                "targetLang": input.target_lang,
            }),
        )
        .await
    }
}
