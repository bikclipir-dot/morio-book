//! Native PDF inspection (page count, title, version, encryption) used for
//! library metadata and pre-flight checks before PDF.js loads the document.
//! Rendering, text selection, search and annotations stay in PDF.js on every
//! platform, as required.

use serde::Serialize;

use crate::core::error::{CoreError, Result};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfInfo {
    pub pages: usize,
    pub encrypted: bool,
    pub title: Option<String>,
    pub version: String,
    pub size_bytes: usize,
}

fn header_version(bytes: &[u8]) -> Option<String> {
    let header_window = &bytes[..bytes.len().min(1024)];
    let start = header_window.windows(5).position(|window| window == b"%PDF-")?;
    let rest = &header_window[start + 5..];
    let end = rest.iter().position(|byte| matches!(byte, b'\r' | b'\n' | b' ')).unwrap_or(rest.len());
    let version: String = rest[..end]
        .iter()
        .map(|byte| *byte as char)
        .take_while(|character| character.is_ascii_digit() || *character == '.')
        .collect();
    if version.is_empty() {
        None
    } else {
        Some(version)
    }
}

fn decode_pdf_string(object: &lopdf::Object) -> Option<String> {
    match object {
        lopdf::Object::String(bytes, _) => {
            if bytes.starts_with(&[0xFE, 0xFF]) {
                let units: Vec<u16> = bytes[2..]
                    .chunks_exact(2)
                    .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                    .collect();
                let decoded: String = char::decode_utf16(units).filter_map(|unit| unit.ok()).collect();
                (!decoded.trim().is_empty()).then(|| decoded.trim().to_string())
            } else {
                let decoded = String::from_utf8_lossy(bytes).trim().to_string();
                (!decoded.is_empty()).then_some(decoded)
            }
        }
        lopdf::Object::Name(bytes) => {
            let decoded = String::from_utf8_lossy(bytes).trim().to_string();
            (!decoded.is_empty()).then_some(decoded)
        }
        _ => None,
    }
}

fn document_title(document: &lopdf::Document) -> Option<String> {
    let info = match document.trailer.get(b"Info").ok()? {
        lopdf::Object::Reference(id) => document.get_object(*id).ok()?,
        other => other,
    };
    let dictionary = info.as_dict().ok()?;
    let title = dictionary.get(b"Title").ok()?;
    decode_pdf_string(title)
}

/// Inspects a PDF held in memory. Encrypted documents are flagged instead of
/// failing so the UI can ask for a password before handing them to PDF.js.
pub fn inspect_pdf(bytes: &[u8]) -> Result<PdfInfo> {
    let version = header_version(bytes)
        .ok_or_else(|| CoreError::InvalidInput("This file is not a valid PDF.".into()))?;
    let looks_encrypted = bytes.windows(8).any(|window| window == b"/Encrypt");

    match lopdf::Document::load_mem(bytes) {
        Ok(document) => Ok(PdfInfo {
            pages: document.get_pages().len(),
            encrypted: false,
            title: document_title(&document),
            version,
            size_bytes: bytes.len(),
        }),
        Err(_) if looks_encrypted => Ok(PdfInfo {
            pages: 0,
            encrypted: true,
            title: None,
            version,
            size_bytes: bytes.len(),
        }),
        Err(error) => Err(CoreError::InvalidInput(format!("Could not read this PDF: {error}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Document, Object};

    fn sample_pdf(pages: usize) -> Vec<u8> {
        let mut document = Document::with_version("1.7");
        let pages_id = document.new_object_id();
        let mut kids = Vec::new();
        for _ in 0..pages {
            let page_id = document.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            });
            kids.push(Object::Reference(page_id));
        }
        document.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => kids,
                "Count" => pages as i64,
            }),
        );
        let catalog_id = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        document.trailer.set("Root", catalog_id);
        let info_id = document.add_object(dictionary! { "Title" => Object::string_literal("Morio Book Sample") });
        document.trailer.set("Info", info_id);
        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn reads_page_count_title_and_version() {
        let bytes = sample_pdf(3);
        let info = inspect_pdf(&bytes).unwrap();
        assert_eq!(info.pages, 3);
        assert_eq!(info.version, "1.7");
        assert_eq!(info.title.as_deref(), Some("Morio Book Sample"));
        assert!(!info.encrypted);
        assert_eq!(info.size_bytes, bytes.len());
    }

    #[test]
    fn rejects_non_pdf_data() {
        assert!(inspect_pdf(b"not a pdf").is_err());
        assert!(inspect_pdf(b"%PDF-1.7\nbroken").is_err());
    }

    #[test]
    fn flags_encrypted_documents() {
        let bytes = b"%PDF-1.7\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\ntrailer\n<< /Encrypt 2 0 R >>";
        let info = inspect_pdf(bytes).unwrap();
        assert!(info.encrypted);
        assert_eq!(info.pages, 0);
    }
}
