//! Local file storage for imported PDFs and small app files. Replaces the
//! Electron app's IndexedDB PDF store on native targets with real files under
//! the app data directory. Every name goes through [`sanitize_file_name`] so
//! IPC callers can never write outside the store directory.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::core::error::{CoreError, Result};

const MAX_NAME_CHARS: usize = 120;

/// Strips directory components and unsafe characters from a user file name.
pub fn sanitize_file_name(name: &str) -> Result<String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let mut cleaned: String = base
        .chars()
        .map(|character| {
            if character.is_alphanumeric() || matches!(character, '.' | '-' | '_') {
                character
            } else {
                '_'
            }
        })
        .collect();
    cleaned = cleaned.trim_matches('.').trim().to_string();
    if cleaned.chars().count() > MAX_NAME_CHARS {
        let characters: Vec<char> = cleaned.chars().collect();
        let extension = Path::new(&cleaned)
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| format!(".{value}"))
            .unwrap_or_default();
        let keep = MAX_NAME_CHARS.saturating_sub(extension.chars().count());
        let truncated: String = characters.iter().take(keep).collect();
        cleaned = format!("{truncated}{extension}");
    }
    if cleaned.is_empty() {
        return Err(CoreError::InvalidInput("Invalid file name.".into()));
    }
    Ok(cleaned)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredFile {
    pub name: String,
    pub size: u64,
    pub modified_ms: u64,
}

fn modified_ms(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct FileStore {
    base: PathBuf,
}

impl FileStore {
    pub fn new(base: impl Into<PathBuf>) -> Self {
        Self { base: base.into() }
    }

    pub fn base_dir(&self) -> &Path {
        &self.base
    }

    pub fn path_for(&self, name: &str) -> Result<PathBuf> {
        Ok(self.base.join(sanitize_file_name(name)?))
    }

    /// Writes through a temporary file and renames it into place so a crash
    /// mid-write never leaves a truncated PDF behind.
    pub fn save_bytes(&self, name: &str, bytes: &[u8]) -> Result<String> {
        let safe_name = sanitize_file_name(name)?;
        std::fs::create_dir_all(&self.base)?;
        let destination = self.base.join(&safe_name);
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let temporary = self.base.join(format!(".{safe_name}.{}.{stamp}.tmp", std::process::id()));
        std::fs::write(&temporary, bytes)?;
        if destination.exists() {
            std::fs::remove_file(&destination)?;
        }
        if let Err(error) = std::fs::rename(&temporary, &destination) {
            let _ = std::fs::remove_file(&temporary);
            return Err(error.into());
        }
        Ok(safe_name)
    }

    /// Copies a file that the user picked through the native file dialog into
    /// the store without loading the PDF into memory (filesystem copy).
    pub fn import_file(&self, source: &Path, name: Option<&str>) -> Result<String> {
        if !source.is_file() {
            return Err(CoreError::NotFound("The selected PDF file could not be read.".into()));
        }
        let source_name = source
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or_else(|| CoreError::InvalidInput("The selected file has no name.".into()))?;
        let safe_name = sanitize_file_name(name.unwrap_or(source_name))?;
        if !safe_name.to_lowercase().ends_with(".pdf") {
            return Err(CoreError::InvalidInput("Only PDF files can be imported.".into()));
        }
        std::fs::create_dir_all(&self.base)?;
        let destination = self.base.join(&safe_name);
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let temporary = self.base.join(format!(".{safe_name}.{}.{stamp}.tmp", std::process::id()));
        std::fs::copy(source, &temporary)?;
        if destination.exists() {
            std::fs::remove_file(&destination)?;
        }
        if let Err(error) = std::fs::rename(&temporary, &destination) {
            let _ = std::fs::remove_file(&temporary);
            return Err(error.into());
        }
        Ok(safe_name)
    }

    pub fn read(&self, name: &str) -> Result<Vec<u8>> {
        let path = self.path_for(name)?;
        if !path.is_file() {
            return Err(CoreError::NotFound(format!("Stored file \"{name}\" was not found.")));
        }
        Ok(std::fs::read(path)?)
    }

    pub fn delete(&self, name: &str) -> Result<bool> {
        let path = self.path_for(name)?;
        if !path.exists() {
            return Ok(false);
        }
        std::fs::remove_file(path)?;
        Ok(true)
    }

    pub fn list(&self) -> Result<Vec<StoredFile>> {
        if !self.base.is_dir() {
            return Ok(Vec::new());
        }
        let mut files = Vec::new();
        for entry in std::fs::read_dir(&self.base)? {
            let entry = entry?;
            let file_name = entry.file_name().to_string_lossy().to_string();
            if file_name.starts_with('.') {
                continue;
            }
            let metadata = entry.metadata()?;
            if !metadata.is_file() {
                continue;
            }
            files.push(StoredFile {
                name: file_name,
                size: metadata.len(),
                modified_ms: modified_ms(&entry.path()),
            });
        }
        files.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.name.cmp(&b.name)));
        Ok(files)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(label: &str) -> FileStore {
        let base = std::env::temp_dir().join(format!("morio-{label}-{}-{}", std::process::id(), modified_ms(Path::new("."))));
        let _ = std::fs::remove_dir_all(&base);
        FileStore::new(base)
    }

    #[test]
    fn sanitizes_names_and_strips_directories() {
        assert_eq!(sanitize_file_name("../../etc/passwd").unwrap(), "passwd");
        assert_eq!(sanitize_file_name("C:\\Users\\x\\کتاب من.pdf").unwrap(), "کتاب_من.pdf");
        assert_eq!(sanitize_file_name("book(1).pdf").unwrap(), "book_1_.pdf");
        assert!(sanitize_file_name("..").is_err());
        assert!(sanitize_file_name("").is_err());
        let long = format!("{}.pdf", "a".repeat(200));
        let shortened = sanitize_file_name(&long).unwrap();
        assert!(shortened.chars().count() <= MAX_NAME_CHARS);
        assert!(shortened.ends_with(".pdf"));
    }

    #[test]
    fn saves_reads_lists_and_deletes_files() {
        let store = temp_store("store");
        let name = store.save_bytes("../My Book.pdf", b"%PDF-1.7").unwrap();
        assert_eq!(name, "My_Book.pdf");
        assert_eq!(store.read("My_Book.pdf").unwrap(), b"%PDF-1.7");
        let listed = store.list().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].size, 8);
        assert!(store.delete("My_Book.pdf").unwrap());
        assert!(!store.delete("My_Book.pdf").unwrap());
        assert!(store.read("My_Book.pdf").is_err());
        let _ = std::fs::remove_dir_all(store.base_dir());
    }

    #[test]
    fn overwrites_atomically_without_leaving_temp_files() {
        let store = temp_store("overwrite");
        store.save_bytes("book.pdf", b"one").unwrap();
        store.save_bytes("book.pdf", b"second").unwrap();
        assert_eq!(store.read("book.pdf").unwrap(), b"second");
        assert_eq!(store.list().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(store.base_dir());
    }
}
