//! Piper voice catalog, validation and selection ported from
//! `src/lib/piper-model-store.ts`, `src/lib/piper-web.ts` and
//! `src/lib/piper-voices.ts`. Voice `.onnx` + `.onnx.json` files and the
//! Hugging Face catalog are unchanged.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::core::error::{CoreError, Result};

pub const PIPER_VOICE_BASE_URL: &str = "https://huggingface.co/rhasspy/piper-voices/resolve/main/";

#[derive(Debug, Clone, Deserialize)]
pub struct PiperCatalogFile {
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub md5_digest: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PiperCatalogLanguage {
    pub code: String,
    pub family: String,
    pub name_english: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PiperCatalogVoice {
    pub name: String,
    pub quality: String,
    pub language: PiperCatalogLanguage,
    #[serde(default)]
    pub files: BTreeMap<String, PiperCatalogFile>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiperVoice {
    pub id: String,
    pub code: String,
    pub locale: String,
    pub language_name: String,
    pub name: String,
    pub quality: String,
    pub installed: bool,
}

fn is_ascii_alpha(string: &str) -> bool {
    !string.is_empty() && string.chars().all(|character| character.is_ascii_alphabetic())
}

/// Mirrors `getPiperVoiceAssetUrls`: `xx_YY-name-quality` -> `<xx>/<xx_YY>/<name>/<quality>/<id>`.
pub fn validate_voice_id(voice_id: &str) -> Result<()> {
    let parts: Vec<&str> = voice_id.split('-').collect();
    let valid_format = parts.len() >= 3
        && parts.iter().all(|part| {
            !part.is_empty() && part.chars().all(|character| character.is_alphanumeric() || character == '_')
        })
        && {
            let mut locale = parts[0].split('_');
            let language = locale.next().unwrap_or_default();
            let region = locale.next().unwrap_or_default();
            locale.next().is_none()
                && (2..=3).contains(&language.len())
                && is_ascii_alpha(language)
                && region.len() == 2
                && is_ascii_alpha(region)
        };
    if valid_format {
        Ok(())
    } else {
        Err(CoreError::InvalidInput("The selected Piper voice ID is invalid.".into()))
    }
}

pub fn voice_asset_urls(voice_id: &str) -> Result<[String; 2]> {
    validate_voice_id(voice_id)?;
    let parts: Vec<&str> = voice_id.split('-').collect();
    let language = parts[0].split('_').next().unwrap_or_default();
    let relative = format!("{language}/{}/{}", parts.join("/"), parts.join("-"));
    Ok([format!("{PIPER_VOICE_BASE_URL}{relative}.onnx.json"), format!("{PIPER_VOICE_BASE_URL}{relative}.onnx")])
}

pub fn voices_from_catalog(
    catalog: &BTreeMap<String, PiperCatalogVoice>,
    installed: &BTreeSet<String>,
) -> Vec<PiperVoice> {
    catalog
        .iter()
        .map(|(id, voice)| PiperVoice {
            id: id.clone(),
            code: voice.language.family.to_lowercase(),
            locale: voice.language.code.clone(),
            language_name: voice.language.name_english.clone(),
            name: voice.name.replace('_', " "),
            quality: voice.quality.clone(),
            installed: installed.contains(id),
        })
        .collect()
}

pub fn quality_rank(quality: &str) -> u8 {
    match quality.trim().to_lowercase().as_str() {
        "x_low" => 0,
        "low" => 1,
        "medium" => 2,
        "high" => 3,
        _ => 0,
    }
}

/// Mirrors `getRecommendedPiperVoice`: Persian prefers the Ganji voice, then
/// highest quality, then installed, then voice id.
pub fn recommended_voice(voices: &[PiperVoice], language: &str) -> Option<PiperVoice> {
    let mut candidates: Vec<&PiperVoice> = voices.iter().filter(|voice| voice.code == language).collect();
    if candidates.is_empty() {
        return None;
    }
    if language == "fa" {
        if let Some(ganji) = candidates.iter().find(|voice| {
            format!("{} {}", voice.id, voice.name).to_lowercase().contains("ganji")
        }) {
            return Some((*ganji).clone());
        }
    }
    candidates.sort_by(|a, b| {
        quality_rank(&b.quality)
            .cmp(&quality_rank(&a.quality))
            .then_with(|| b.installed.cmp(&a.installed))
            .then_with(|| a.id.cmp(&b.id))
    });
    candidates.first().map(|voice| (*voice).clone())
}

pub fn render_cache_key(voice_id: &str, text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(voice_id.as_bytes());
    hasher.update(b"\n");
    hasher.update(text.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("piper:{}", &hex[..40])
}

#[derive(Deserialize)]
struct VoiceConfig {
    #[serde(default)]
    audio: VoiceAudioConfig,
}

#[derive(Deserialize)]
struct VoiceAudioConfig {
    #[serde(default = "default_sample_rate")]
    sample_rate: u32,
}

fn default_sample_rate() -> u32 {
    22_050
}

impl Default for VoiceAudioConfig {
    fn default() -> Self {
        Self { sample_rate: default_sample_rate() }
    }
}

/// Reads `audio.sample_rate` from a Piper `.onnx.json` voice config.
pub fn sample_rate_from_voice_config(config_json: &str) -> Result<u32> {
    let config: VoiceConfig = serde_json::from_str(config_json)?;
    if config.audio.sample_rate == 0 {
        return Err(CoreError::InvalidInput("Piper voice config has an invalid sample rate.".into()));
    }
    Ok(config.audio.sample_rate)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn voice(id: &str, code: &str, name: &str, quality: &str, installed: bool) -> PiperVoice {
        PiperVoice {
            id: id.into(),
            code: code.into(),
            locale: "en_US".into(),
            language_name: "English".into(),
            name: name.into(),
            quality: quality.into(),
            installed,
        }
    }

    #[test]
    fn validates_voice_ids_and_derives_asset_urls() {
        assert!(validate_voice_id("en_US-lessac-medium").is_ok());
        assert!(validate_voice_id("fa_IR-ganji-medium").is_ok());
        let urls = voice_asset_urls("en_US-lessac-medium").unwrap();
        let base = "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium";
        assert_eq!(urls, [format!("{base}.onnx.json"), format!("{base}.onnx")]);
        assert!(voice_asset_urls("bad").is_err());
        assert!(voice_asset_urls("en_US-lessac").is_err());
        assert!(voice_asset_urls("../evil-voice-medium").is_err());
        assert!(voice_asset_urls("en_US-lessac-medium/../x").is_err());
        assert!(validate_voice_id("en_US-name-medium").is_ok());
        assert!(validate_voice_id("zh_CN-huayan-x_low").is_ok());
    }

    #[test]
    fn maps_catalog_entries_to_ui_voices() {
        let catalog: BTreeMap<String, PiperCatalogVoice> = serde_json::from_str(
            r#"{
              "fa_IR-ganji-medium": {"name":"ganji","quality":"medium","language":{"code":"fa_IR","family":"fa","name_english":"Persian"},"files":{}},
              "en_US-lessac-high": {"name":"lessac","quality":"high","language":{"code":"en_US","family":"en","name_english":"English"},"files":{}},
              "en_US-amy_medium": {"name":"amy_medium","quality":"medium","language":{"code":"en_US","family":"en","name_english":"English"},"files":{}}
            }"#,
        )
        .unwrap();
        let installed: BTreeSet<String> = ["en_US-amy_medium".to_string()].into_iter().collect();
        let voices = voices_from_catalog(&catalog, &installed);
        let persian = voices.iter().find(|voice| voice.id == "fa_IR-ganji-medium").unwrap();
        assert_eq!(persian.code, "fa");
        assert_eq!(persian.locale, "fa_IR");
        assert_eq!(persian.language_name, "Persian");
        assert!(!persian.installed);
        let amy = voices.iter().find(|voice| voice.id == "en_US-amy_medium").unwrap();
        assert_eq!(amy.name, "amy medium");
        assert!(amy.installed);
    }

    #[test]
    fn recommends_persian_ganji_and_highest_quality_otherwise() {
        let voices = vec![
            voice("fa_IR-amir-medium", "fa", "amir", "high", true),
            voice("fa_IR-ganji-medium", "fa", "ganji", "low", false),
            voice("en_US-low-medium", "en", "low", "medium", true),
            voice("en_US-high-high", "en", "high", "high", false),
            voice("en_US-tie-high", "en", "tie", "high", true),
        ];
        assert_eq!(recommended_voice(&voices, "fa").unwrap().id, "fa_IR-ganji-medium");
        assert_eq!(recommended_voice(&voices, "en").unwrap().id, "en_US-tie-high");
        assert!(recommended_voice(&voices, "de").is_none());
        assert_eq!(quality_rank("x_low"), 0);
        assert_eq!(quality_rank("HIGH"), 3);
    }

    #[test]
    fn cache_key_is_stable_and_voice_specific() {
        let first = render_cache_key("en_US-lessac-medium", "hello");
        assert_eq!(first.len(), 6 + 40);
        assert!(first.starts_with("piper:"));
        assert_eq!(first, render_cache_key("en_US-lessac-medium", "hello"));
        assert_ne!(first, render_cache_key("en_US-amy-medium", "hello"));
        assert_ne!(first, render_cache_key("en_US-lessac-medium", "hello!"));
    }

    #[test]
    fn reads_sample_rate_from_voice_config() {
        assert_eq!(sample_rate_from_voice_config(r#"{"audio":{"sample_rate":16000}}"#).unwrap(), 16000);
        assert_eq!(sample_rate_from_voice_config(r#"{"espeak":{}}"#).unwrap(), 22050);
        assert!(sample_rate_from_voice_config(r#"{"audio":{"sample_rate":0}}"#).is_err());
    }
}
