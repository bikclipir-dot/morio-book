use morio_core::ocr::layout::{group_layout, OcrOverlayConfig, OcrPage, OcrResult};

/// Groups OCRia Nano text items into selectable overlay paragraphs. Inference
/// itself stays in the shared WebView engine (LiteParse WASM); the layout
/// post-processing runs in Rust on native targets.
#[tauri::command]
pub fn ocr_group_layout(
    page: OcrPage,
    page_width: f64,
    page_height: f64,
    font_size_ratio: Option<f64>,
    top_offset_px: Option<f64>,
) -> Result<OcrResult, String> {
    if !(page_width.is_finite() && page_height.is_finite() && page_width > 0.0 && page_height > 0.0) {
        return Err("Invalid OCR page dimensions.".into());
    }
    let defaults = OcrOverlayConfig::default();
    let config = OcrOverlayConfig {
        font_size_ratio: font_size_ratio.unwrap_or(defaults.font_size_ratio).clamp(0.1, 4.0),
        top_offset_px: top_offset_px.unwrap_or(defaults.top_offset_px),
    };
    Ok(group_layout(&page, page_width, page_height, &config))
}
