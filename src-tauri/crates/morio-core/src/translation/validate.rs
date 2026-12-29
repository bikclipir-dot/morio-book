//! Validation/normalization of translation requests, ported from
//! `src/lib/translate.ts:normalizeRequest`.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::core::error::{CoreError, Result};
use crate::core::text::normalize_translation_text;
use crate::core::validation::is_language_choice;

pub const MAX_BLOCKS: usize = 250;
pub const MAX_BATCH_CHARACTERS: usize = 30_000;
pub const MAX_BLOCK_ID_CHARS: usize = 80;

#[derive(Debug, Clone, Deserialize)]
pub struct BlockInput {
    pub id: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct NormalizedRequest {
    pub blocks: Vec<BlockOutput>,
    pub source_lang: String,
    pub target_lang: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlockOutput {
    pub id: String,
    pub category: String,
    pub text: String,
}

pub fn normalize_request(
    source_lang: Option<&str>,
    target_lang: Option<&str>,
    raw_blocks: &[BlockInput],
) -> Result<NormalizedRequest> {
    let source_lang = source_lang.unwrap_or("en").to_string();
    let target_lang = target_lang.unwrap_or("fa").to_string();
    if !is_language_choice(&source_lang) || !is_language_choice(&target_lang) {
        return Err(CoreError::InvalidInput("Invalid source or target language.".into()));
    }
    if raw_blocks.is_empty() || raw_blocks.len() > MAX_BLOCKS {
        return Err(CoreError::InvalidInput("Invalid number of segments.".into()));
    }

    let mut ids = HashSet::new();
    let mut blocks = Vec::with_capacity(raw_blocks.len());
    for (index, block) in raw_blocks.iter().enumerate() {
        let id = block.id.clone().unwrap_or_else(|| index.to_string());
        let category = match block.category.as_deref() {
            Some("selection") => "selection",
            _ => "paragraph",
        }
        .to_string();
        let text = normalize_translation_text(&block.text);
        if id.is_empty() || id.chars().count() > MAX_BLOCK_ID_CHARS || !ids.insert(id.clone()) || text.is_empty() {
            return Err(CoreError::InvalidInput("Invalid segment id or text.".into()));
        }
        blocks.push(BlockOutput { id, category, text });
    }

    let character_count: usize = blocks.iter().map(|block| block.text.chars().count()).sum();
    if character_count > MAX_BATCH_CHARACTERS {
        return Err(CoreError::InvalidInput("Page text is too long for one request.".into()));
    }

    Ok(NormalizedRequest { blocks, source_lang, target_lang })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(id: &str, text: &str) -> BlockInput {
        BlockInput { id: Some(id.into()), category: None, text: text.into() }
    }

    #[test]
    fn normalizes_blocks_and_defaults() {
        let request = normalize_request(
            None,
            Some("fa"),
            &[
                BlockInput { id: None, category: Some("selection".into()), text: " kitab ي ".into() },
                block("p2", "سلام"),
            ],
        )
        .unwrap();
        assert_eq!(request.source_lang, "en");
        assert_eq!(request.blocks[0].id, "0");
        assert_eq!(request.blocks[0].category, "selection");
        assert_eq!(request.blocks[0].text, "kitab ی");
        assert_eq!(request.blocks[1].category, "paragraph");
    }

    #[test]
    fn rejects_invalid_requests() {
        assert!(normalize_request(Some("bad lang"), Some("fa"), &[block("a", "x")]).is_err());
        assert!(normalize_request(Some("en"), Some("fa"), &[]).is_err());
        assert!(normalize_request(Some("en"), Some("fa"), &[block("a", "  ")]).is_err());
        assert!(normalize_request(Some("en"), Some("fa"), &[block("a", "x"), block("a", "y")]).is_err());
        let long_id = "x".repeat(81);
        assert!(normalize_request(Some("en"), Some("fa"), &[block(&long_id, "x")]).is_err());
    }

    #[test]
    fn rejects_oversized_batches() {
        let blocks = vec![block("a", &"x".repeat(30_001))];
        assert!(normalize_request(Some("en"), Some("fa"), &blocks).is_err());
    }
}
