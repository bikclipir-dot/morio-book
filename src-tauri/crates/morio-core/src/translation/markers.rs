//! Block marker protocol used to translate multiple segments in one request
//! and map them back to the original paragraphs. Port of the marker logic in
//! `src/lib/translate.ts` and `MorioOfflinePlugin.java`.

use crate::core::error::{CoreError, Result};
use crate::core::text::paragraphs_of;

use super::validate::BlockOutput;

pub type Block = BlockOutput;

pub fn marker_start(nonce: &str, index: usize) -> String {
    format!("MORIO{nonce}BLOCKSTART{index}XQ")
}

pub fn marker_end(nonce: &str, index: usize) -> String {
    format!("MORIO{nonce}BLOCKEND{index}XQ")
}

/// Builds the marked batch: each block is wrapped in unique start/end markers.
pub fn build_marked_batch(blocks: &[Block], nonce: &str) -> String {
    blocks
        .iter()
        .enumerate()
        .map(|(index, block)| format!("{}\n{}\n{}", marker_start(nonce, index), block.text, marker_end(nonce, index)))
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Removes any marker-like `MORIO...XQ` tokens left by the translator.
pub fn strip_markers(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("MORIO") {
        output.push_str(&rest[..start]);
        let after = &rest[start..];
        match after.find("XQ") {
            Some(end) => {
                let candidate = &after[..end + 2];
                if candidate.contains("BLOCKSTART") || candidate.contains("BLOCKEND") {
                    rest = &after[end + 2..];
                } else {
                    output.push_str("MORIO");
                    rest = &after[5..];
                }
            }
            None => {
                output.push_str(after);
                rest = "";
            }
        }
    }
    output.push_str(rest);
    output
}

/// Maps the translated marked text back to the original blocks. Falls back to
/// splitting by blank lines when the translator moved or dropped markers, and
/// errors when the number of paragraphs no longer matches the request.
pub fn parse_marked_response(blocks: &[Block], translated: &str, nonce: &str) -> Result<Vec<Block>> {
    let mut cursor = 0usize;
    let mut translated_blocks = Vec::with_capacity(blocks.len());
    let mut markers_preserved = true;

    for (index, block) in blocks.iter().enumerate() {
        let start_marker = marker_start(nonce, index);
        let end_marker = marker_end(nonce, index);
        let Some(start) = translated[cursor..].find(&start_marker).map(|offset| cursor + offset) else {
            markers_preserved = false;
            break;
        };
        let content_start = start + start_marker.len();
        let Some(end) = translated[content_start..].find(&end_marker).map(|offset| content_start + offset) else {
            markers_preserved = false;
            break;
        };
        cursor = end + end_marker.len();
        translated_blocks.push(Block {
            id: block.id.clone(),
            category: block.category.clone(),
            text: translated[content_start..end].trim().to_string(),
        });
    }

    if !markers_preserved {
        let without_markers = strip_markers(translated);
        let paragraphs = paragraphs_of(&without_markers);
        if paragraphs.len() != blocks.len() {
            return Err(CoreError::InvalidInput("Translation returned an incomplete response.".into()));
        }
        return Ok(blocks
            .iter()
            .zip(paragraphs)
            .map(|(block, text)| Block { id: block.id.clone(), category: block.category.clone(), text })
            .collect());
    }

    Ok(translated_blocks)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blocks() -> Vec<Block> {
        vec![
            Block { id: "p1".into(), category: "paragraph".into(), text: "Hello".into() },
            Block { id: "p2".into(), category: "paragraph".into(), text: "World".into() },
        ]
    }

    #[test]
    fn builds_and_parses_marked_batches() {
        let nonce = "ABC123";
        let marked = build_marked_batch(&blocks(), nonce);
        assert!(marked.contains("MORIOABC123BLOCKSTART0XQ\nHello\nMORIOABC123BLOCKEND0XQ"));
        let translated = format!(
            "MORIO{nonce}BLOCKSTART0XQ\n سلام \nMORIO{nonce}BLOCKEND0XQ\n\nMORIO{nonce}BLOCKSTART1XQ\n دنیا \nMORIO{nonce}BLOCKEND1XQ"
        );
        let parsed = parse_marked_response(&blocks(), &translated, nonce).unwrap();
        assert_eq!(parsed[0].text, "سلام");
        assert_eq!(parsed[1].text, "دنیا");
        assert_eq!(parsed[1].id, "p2");
    }

    #[test]
    fn falls_back_to_paragraphs_when_markers_are_lost() {
        let translated = "MORIOXYZBLOCKSTART0XQ\nسلام\nMORIOXYZBLOCKEND0XQ\n\nMORIOXYZBLOCKSTART1XQ\nدنیا\nMORIOXYZBLOCKEND1XQ";
        let reordered = "سلام دنیا";
        let parsed = parse_marked_response(&blocks(), &reordered, "XYZ").ok();
        assert!(parsed.is_none());

        let with_markers_dropped = format!("{}\n\n{}", "سلام", "دنیا");
        let parsed = parse_marked_response(&blocks(), &with_markers_dropped, "XYZ").unwrap();
        assert_eq!(parsed[0].text, "سلام");
        assert_eq!(parsed[1].text, "دنیا");

        let stripped = strip_markers(translated);
        assert_eq!(strip_markers(&stripped), stripped);
    }

    #[test]
    fn errors_when_paragraph_count_mismatches_after_fallback() {
        assert!(parse_marked_response(&blocks(), "only one paragraph", "XYZ").is_err());
    }
}
