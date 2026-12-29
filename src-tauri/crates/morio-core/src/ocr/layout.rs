//! OCR layout post-processing for transparent selectable text overlays.
//!
//! Port of `src/lib/offline-ocr.ts`: takes the raw text items and layout
//! blocks emitted by OCRia Nano (LiteParse) and groups them into paragraph
//! items positioned in PDF page coordinates, including RTL ordering for
//! Persian/Arabic. The browser keeps the identical TypeScript implementation
//! for the web build; native builds call this Rust version over Tauri IPC.

use serde::{Deserialize, Serialize};

use crate::core::text::contains_arabic_script;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrTextItem {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub font_size: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLayoutBlock {
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default, alias = "text_item_indices")]
    pub text_item_indices: Option<Vec<f64>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrPage {
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub text_items: Vec<OcrTextItem>,
    #[serde(default)]
    pub blocks: Vec<OcrLayoutBlock>,
}

#[derive(Debug, Clone, Copy)]
pub struct OcrOverlayConfig {
    pub font_size_ratio: f64,
    pub top_offset_px: f64,
}

impl Default for OcrOverlayConfig {
    fn default() -> Self {
        Self {
            font_size_ratio: 0.8,
            top_offset_px: 0.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrPart {
    pub text: String,
    pub rect: OcrRect,
    pub font_size: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrItem {
    pub text: String,
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub font_size: f64,
    pub parts: Vec<OcrPart>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OcrResult {
    pub text: String,
    pub items: Vec<OcrItem>,
}

struct Line {
    text: String,
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    font_size: f64,
}

fn finite(value: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        0.0
    }
}

fn normalize_line_text(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn group_layout(page: &OcrPage, page_width: f64, page_height: f64, config: &OcrOverlayConfig) -> OcrResult {
    let scale_x = page_width / page.width.max(1.0);
    let scale_y = page_height / page.height.max(1.0);

    let lines: Vec<Line> = page
        .text_items
        .iter()
        .map(|item| {
            let detected_font_size = item.font_size.unwrap_or(item.height) * scale_y;
            Line {
                text: normalize_line_text(&item.text),
                left: item.x * scale_x,
                top: item.y * scale_y + config.top_offset_px,
                width: item.width * scale_x,
                height: item.height * scale_y,
                font_size: (detected_font_size * config.font_size_ratio).max(5.0),
            }
        })
        .collect();

    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut used = vec![false; lines.len()];

    for block in &page.blocks {
        if matches!(block.kind.as_deref(), Some("figure") | Some("rule")) {
            continue;
        }
        let Some(indices) = &block.text_item_indices else {
            continue;
        };
        let mut group: Vec<usize> = Vec::new();
        for index in indices {
            if index.fract() != 0.0 || !index.is_finite() || *index < 0.0 {
                continue;
            }
            let index = *index as usize;
            if index >= lines.len() || lines[index].text.is_empty() || used[index] || group.contains(&index) {
                continue;
            }
            group.push(index);
        }
        if !group.is_empty() {
            for index in &group {
                used[*index] = true;
            }
            groups.push(group);
        }
    }
    for (index, line) in lines.iter().enumerate() {
        if !line.text.is_empty() && !used[index] {
            groups.push(vec![index]);
        }
    }

    let items: Vec<OcrItem> = groups
        .into_iter()
        .map(|indices| {
            let rtl_count = indices
                .iter()
                .filter(|index| contains_arabic_script(&lines[**index].text))
                .count();
            let rtl = rtl_count * 2 >= indices.len();

            let mut ordered: Vec<usize> = indices;
            ordered.sort_by(|left, right| {
                let a = &lines[*left];
                let b = &lines[*right];
                let vertical_difference = finite(a.top) - finite(b.top);
                let threshold = 0.5 * a.height.min(b.height);
                if vertical_difference.abs() > threshold {
                    vertical_difference.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
                } else if rtl {
                    finite(b.left).partial_cmp(&finite(a.left)).unwrap_or(std::cmp::Ordering::Equal)
                } else {
                    finite(a.left).partial_cmp(&finite(b.left)).unwrap_or(std::cmp::Ordering::Equal)
                }
            });

            let mut text = String::new();
            for index in &ordered {
                let line = &lines[*index];
                if text.is_empty() {
                    text = line.text.clone();
                } else if ends_with_hyphenated_ascii(&text) && starts_with_lowercase_ascii(&line.text) {
                    text.pop();
                    text.push_str(&line.text);
                } else {
                    text.push(' ');
                    text.push_str(&line.text);
                }
            }

            let left = ordered.iter().map(|index| lines[*index].left).fold(f64::INFINITY, f64::min);
            let top = ordered.iter().map(|index| lines[*index].top).fold(f64::INFINITY, f64::min);
            let right = ordered
                .iter()
                .map(|index| lines[*index].left + lines[*index].width)
                .fold(f64::NEG_INFINITY, f64::max);
            let bottom = ordered
                .iter()
                .map(|index| lines[*index].top + lines[*index].height)
                .fold(f64::NEG_INFINITY, f64::max);
            let font_size = ordered
                .iter()
                .map(|index| lines[*index].font_size)
                .fold(f64::INFINITY, f64::min)
                .max(5.0);
            let parts = ordered
                .iter()
                .map(|index| {
                    let line = &lines[*index];
                    OcrPart {
                        text: line.text.clone(),
                        rect: OcrRect {
                            left: line.left,
                            top: line.top,
                            width: line.width,
                            height: line.height,
                        },
                        font_size: line.font_size,
                    }
                })
                .collect();

            OcrItem {
                text,
                left,
                top,
                width: right - left,
                height: bottom - top,
                font_size,
                parts,
            }
        })
        .collect();

    OcrResult {
        text: items.iter().map(|item| item.text.as_str()).collect::<Vec<_>>().join("\n\n"),
        items,
    }
}

fn ends_with_hyphenated_ascii(text: &str) -> bool {
    let mut characters = text.chars().rev();
    matches!(characters.next(), Some('-')) && matches!(characters.next(), Some(c) if c.is_ascii_alphabetic())
}

fn starts_with_lowercase_ascii(text: &str) -> bool {
    matches!(text.chars().next(), Some(c) if c.is_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(text: &str, x: f64, y: f64, width: f64, height: f64, font_size: f64) -> OcrTextItem {
        OcrTextItem { text: text.into(), x, y, width, height, font_size: Some(font_size) }
    }

    #[test]
    fn groups_block_lines_into_one_paragraph_in_page_coordinates() {
        let page = OcrPage {
            width: 1000.0,
            height: 2000.0,
            text_items: vec![
                item("Hello", 100.0, 200.0, 300.0, 40.0, 40.0),
                item("world", 100.0, 250.0, 250.0, 40.0, 40.0),
                item("Separate line", 100.0, 400.0, 300.0, 40.0, 40.0),
            ],
            blocks: vec![OcrLayoutBlock { kind: Some("paragraph".into()), text_item_indices: Some(vec![0.0, 1.0]) }],
        };
        let result = group_layout(&page, 2000.0, 4000.0, &OcrOverlayConfig::default());
        assert_eq!(result.items.len(), 2);
        assert_eq!(result.items[0].text, "Hello world");
        assert_eq!(result.items[0].left, 200.0);
        assert_eq!(result.items[0].top, 400.0);
        assert_eq!(result.items[0].width, 600.0);
        assert_eq!(result.items[0].height, 180.0);
        assert_eq!(result.items[0].font_size, 64.0);
        assert_eq!(result.items[0].parts.len(), 2);
        assert_eq!(result.items[1].text, "Separate line");
        assert_eq!(result.text, "Hello world\n\nSeparate line");
    }

    #[test]
    fn orders_rtl_lines_right_to_left_on_the_same_row() {
        let page = OcrPage {
            width: 1000.0,
            height: 1000.0,
            text_items: vec![
                item("اول", 10.0, 100.0, 100.0, 30.0, 30.0),
                item("دوم", 300.0, 100.0, 100.0, 30.0, 30.0),
            ],
            blocks: vec![OcrLayoutBlock { kind: Some("paragraph".into()), text_item_indices: Some(vec![0.0, 1.0]) }],
        };
        let result = group_layout(&page, 1000.0, 1000.0, &OcrOverlayConfig::default());
        assert_eq!(result.items[0].text, "دوم اول");
    }

    #[test]
    fn ignores_figures_and_reuses_unassigned_lines() {
        let page = OcrPage {
            width: 100.0,
            height: 100.0,
            text_items: vec![
                item("Caption", 0.0, 0.0, 50.0, 10.0, 10.0),
                item("Body", 0.0, 20.0, 50.0, 10.0, 10.0),
                item("   ", 0.0, 40.0, 50.0, 10.0, 10.0),
            ],
            blocks: vec![
                OcrLayoutBlock { kind: Some("figure".into()), text_item_indices: Some(vec![0.0]) },
                OcrLayoutBlock { kind: Some("paragraph".into()), text_item_indices: Some(vec![1.0, 1.0, 9.0, 0.5]) },
            ],
        };
        let result = group_layout(&page, 100.0, 100.0, &OcrOverlayConfig::default());
        let texts: Vec<&str> = result.items.iter().map(|entry| entry.text.as_str()).collect();
        assert_eq!(texts, vec!["Body", "Caption"]);
    }

    #[test]
    fn joins_hyphenated_ascii_line_breaks_and_keeps_persian_spacing() {
        let page = OcrPage {
            width: 100.0,
            height: 100.0,
            text_items: vec![
                item("transla-", 0.0, 0.0, 50.0, 10.0, 10.0),
                item("tion", 0.0, 10.0, 50.0, 10.0, 10.0),
                item("سلام", 60.0, 0.0, 30.0, 10.0, 10.0),
            ],
            blocks: vec![
                OcrLayoutBlock { kind: None, text_item_indices: Some(vec![0.0, 0.5, 1.0, 3.0, 99.0]) },
            ],
        };
        let result = group_layout(&page, 100.0, 100.0, &OcrOverlayConfig::default());
        assert_eq!(result.items[0].text, "translation");
        assert_eq!(result.items[1].text, "سلام");
    }

    #[test]
    fn accepts_snake_case_block_indices() {
        let page: OcrPage = serde_json::from_str(
            r#"{"width":10,"height":10,"textItems":[{"text":"a","x":0,"y":0,"width":1,"height":1}],"blocks":[{"text_item_indices":[0]}]}"#,
        )
        .unwrap();
        assert_eq!(group_layout(&page, 10.0, 10.0, &OcrOverlayConfig::default()).items[0].text, "a");
    }
}
