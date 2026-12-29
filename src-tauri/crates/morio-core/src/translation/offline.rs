//! Offline translation orchestration ported from
//! `electron/offline-translate/helper.py`. The actual neural translator stays
//! pluggable via [`SegmentTranslator`]:
//!
//! * Windows: the existing bundled Python helper (`offline-translate-helper.exe`)
//!   is driven over JSON-lines by the Tauri sidecar adapter.
//! * Android: Google ML Kit through the Kotlin Tauri plugin adapter.
//! * Tests / future Rust engine: any implementation of the trait.

use serde::{Deserialize, Serialize};

use crate::core::error::Result;
use crate::core::text::{normalize_source_text, paragraphs_of, segment_paragraph_default};

pub const OFFLINE_LANGUAGES: &[(&str, &str)] = &[
    ("en", "English"),
    ("fa", "Persian"),
    ("ar", "Arabic"),
    ("tr", "Turkish"),
    ("fr", "French"),
    ("de", "German"),
    ("es", "Spanish"),
    ("ru", "Russian"),
    ("zh", "Chinese"),
    ("ja", "Japanese"),
    ("ko", "Korean"),
    ("it", "Italian"),
    ("pt", "Portuguese"),
    ("hi", "Hindi"),
    ("ur", "Urdu"),
    ("ku", "Kurdish"),
    ("az", "Azerbaijani"),
    ("nl", "Dutch"),
    ("pl", "Polish"),
];

pub const UNSUPPORTED_OFFLINE: &[&str] = &["ku", "az"];
pub const DOWNLOAD_SIZE_BYTES: u64 = 50_000_000;
pub const MAX_OFFLINE_TEXT_CHARS: usize = 12_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineLanguage {
    pub code: String,
    pub name: String,
    pub installed: bool,
    pub download_size: u64,
    pub supported: bool,
    pub builtin: bool,
}

pub fn offline_language_catalog(installed: &[String]) -> Vec<OfflineLanguage> {
    OFFLINE_LANGUAGES
        .iter()
        .map(|(code, name)| OfflineLanguage {
            code: (*code).to_string(),
            name: (*name).to_string(),
            installed: *code == "en" || installed.iter().any(|item| item == code),
            download_size: if *code == "en" { 0 } else { DOWNLOAD_SIZE_BYTES },
            supported: !UNSUPPORTED_OFFLINE.contains(code),
            builtin: *code == "en",
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TranslatedText {
    pub text: String,
    pub source: String,
    pub target: String,
}

/// Minimal interface each native offline engine adapter implements.
pub trait SegmentTranslator {
    /// Language identification for `auto` source requests.
    fn detect(&mut self, text: &str) -> Result<String>;
    /// Translates one short segment (<= 28 words) and returns the translation.
    fn translate_segment(&mut self, segment: &str, source: &str, target: &str) -> Result<String>;
}

/// Translates a text paragraph-by-paragraph using short segments, preserving
/// blank-line paragraph structure exactly like the Python helper.
pub fn translate_text(
    translator: &mut impl SegmentTranslator,
    text: &str,
    source: Option<&str>,
    target: &str,
) -> Result<TranslatedText> {
    let target = target.trim().to_string();
    if target.is_empty() {
        return Err(crate::core::CoreError::InvalidInput("Invalid target language.".into()));
    }
    let source = match source.map(str::trim) {
        None | Some("") | Some("auto") => translator.detect(text)?,
        Some(code) => code.to_lowercase(),
    };
    let normalized = normalize_source_text(text, source == "fa");
    if source == target {
        return Ok(TranslatedText { text: normalized, source, target });
    }

    let mut translated_paragraphs = Vec::new();
    for paragraph in paragraphs_of(&normalized) {
        let mut parts = Vec::new();
        for segment in segment_paragraph_default(&paragraph) {
            let translated = translator.translate_segment(&segment, &source, &target)?;
            let translated = translated.trim().to_string();
            if !translated.is_empty() {
                parts.push(translated);
            }
        }
        translated_paragraphs.push(parts.join(" "));
    }
    Ok(TranslatedText { text: translated_paragraphs.join("\n\n"), source, target })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    struct FakeTranslator {
        detected: String,
        dictionary: HashMap<String, String>,
        seen_segments: Vec<String>,
    }

    impl SegmentTranslator for FakeTranslator {
        fn detect(&mut self, _text: &str) -> Result<String> {
            Ok(self.detected.clone())
        }

        fn translate_segment(&mut self, segment: &str, _source: &str, _target: &str) -> Result<String> {
            self.seen_segments.push(segment.to_string());
            Ok(self.dictionary.get(segment).cloned().unwrap_or_else(|| format!("[{segment}]")))
        }
    }

    #[test]
    fn translates_paragraphs_and_keeps_structure() {
        let mut translator = FakeTranslator { detected: "en".into(), dictionary: HashMap::new(), seen_segments: vec![] };
        let result = translate_text(
            &mut translator,
            "Hello world.\n\nSecond paragraph",
            Some("en"),
            "fa",
        )
        .unwrap();
        assert_eq!(result.text, "[Hello world.]\n\n[Second paragraph]");
        assert_eq!(translator.seen_segments, vec!["Hello world.", "Second paragraph"]);
        assert_eq!(result.source, "en");
    }

    #[test]
    fn uses_detected_language_for_auto_and_normalizes_persian() {
        let mut translator = FakeTranslator { detected: "fa".into(), dictionary: HashMap::new(), seen_segments: vec![] };
        let result = translate_text(&mut translator, "كتاب من", None, "en").unwrap();
        assert_eq!(translator.seen_segments, vec!["کتاب من"]);
        assert_eq!(result.source, "fa");
    }

    #[test]
    fn returns_normalized_text_when_source_equals_target() {
        let mut translator = FakeTranslator { detected: "fa".into(), dictionary: HashMap::new(), seen_segments: vec![] };
        let result = translate_text(&mut translator, "كتاب", Some("fa"), "fa").unwrap();
        assert_eq!(result.text, "کتاب");
        assert!(translator.seen_segments.is_empty());
    }

    #[test]
    fn splits_long_sentences_before_translating() {
        let words: Vec<String> = (1..=60).map(|index| format!("word{index}")).collect();
        let mut translator = FakeTranslator { detected: "en".into(), dictionary: HashMap::new(), seen_segments: vec![] };
        translate_text(&mut translator, &words.join(" "), Some("en"), "fa").unwrap();
        assert_eq!(translator.seen_segments.len(), 3);
        assert_eq!(translator.seen_segments[0].split_whitespace().count(), 28);
    }

    #[test]
    fn catalog_marks_builtin_and_supported_languages() {
        let catalog = offline_language_catalog(&["fa".to_string()]);
        let english = catalog.iter().find(|language| language.code == "en").unwrap();
        assert!(english.installed && english.builtin && english.supported);
        assert_eq!(english.download_size, 0);
        let persian = catalog.iter().find(|language| language.code == "fa").unwrap();
        assert!(persian.installed && !persian.builtin);
        assert_eq!(persian.download_size, DOWNLOAD_SIZE_BYTES);
        assert!(!catalog.iter().find(|language| language.code == "ku").unwrap().supported);
        assert_eq!(catalog.len(), 19);
    }
}
