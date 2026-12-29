//! Lightweight OCR image preprocessing (RGBA to grayscale, Otsu binarization)
//! used by the native OCR pipeline before inference. Pure computations on raw
//! pixel buffers so they compile to WASM as well as native targets.

use crate::core::{CoreError, Result};

#[derive(Debug, Clone, PartialEq)]
pub struct GrayImage {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u8>,
}

/// Converts an RGBA8 buffer to 8-bit luminance (BT.601 coefficients).
pub fn to_grayscale_rgba(rgba: &[u8], width: usize, height: usize) -> Result<GrayImage> {
    let expected = width
        .checked_mul(height)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| CoreError::InvalidInput("Image dimensions are too large.".into()))?;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err(CoreError::InvalidInput(format!(
            "Expected an RGBA buffer of {expected} bytes, received {}.",
            rgba.len()
        )));
    }
    let mut pixels = Vec::with_capacity(width * height);
    for pixel in rgba.chunks_exact(4) {
        let luma = 0.299 * f64::from(pixel[0]) + 0.587 * f64::from(pixel[1]) + 0.114 * f64::from(pixel[2]);
        pixels.push(luma.round().clamp(0.0, 255.0) as u8);
    }
    Ok(GrayImage { width, height, pixels })
}

/// Otsu's method: picks the threshold that maximizes between-class variance.
pub fn otsu_threshold(image: &GrayImage) -> u8 {
    let mut histogram = [0u64; 256];
    for value in &image.pixels {
        histogram[*value as usize] += 1;
    }
    let total = image.pixels.len() as f64;
    if total == 0.0 {
        return 0;
    }
    let sum_all: f64 = histogram
        .iter()
        .enumerate()
        .map(|(level, count)| level as f64 * *count as f64)
        .sum();
    let mut sum_background = 0.0;
    let mut weight_background = 0.0;
    let mut best_variance = -1.0;
    let mut best_threshold = 0u8;
    for (level, count) in histogram.iter().enumerate() {
        weight_background += *count as f64;
        if weight_background == 0.0 {
            continue;
        }
        let weight_foreground = total - weight_background;
        if weight_foreground == 0.0 {
            break;
        }
        sum_background += level as f64 * *count as f64;
        let mean_background = sum_background / weight_background;
        let mean_foreground = (sum_all - sum_background) / weight_foreground;
        let variance = weight_background * weight_foreground * (mean_background - mean_foreground).powi(2);
        if variance > best_variance {
            best_variance = variance;
            best_threshold = level as u8;
        }
    }
    best_threshold
}

/// Binarizes the image: ink (dark) pixels become `0`, paper becomes `255`.
pub fn binarize(image: &GrayImage, threshold: u8) -> Vec<u8> {
    image
        .pixels
        .iter()
        .map(|value| if *value <= threshold { 0 } else { 255 })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_rgba_to_luminance() {
        let rgba = [255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255];
        let gray = to_grayscale_rgba(&rgba, 4, 1).unwrap();
        assert_eq!(gray.pixels, vec![76, 150, 255, 0]);
    }

    #[test]
    fn rejects_mismatched_buffers() {
        assert!(to_grayscale_rgba(&[0, 0, 0], 2, 2).is_err());
        assert!(to_grayscale_rgba(&[], 0, 0).is_err());
    }

    #[test]
    fn otsu_separates_bimodal_histogram() {
        let mut pixels = vec![20u8; 70];
        pixels.extend(vec![220u8; 30]);
        let image = GrayImage { width: 10, height: 10, pixels };
        let threshold = otsu_threshold(&image);
        assert!((20..220).contains(&threshold), "threshold was {threshold}");
        let binary = binarize(&image, threshold);
        assert_eq!(binary.iter().filter(|value| **value == 0).count(), 70);
        assert_eq!(binary.iter().filter(|value| **value == 255).count(), 30);
    }
}
