//! Safe relative-path validation for downloaded model/voice files. Every path
//! that comes from a catalog or the frontend is joined through these helpers so
//! a malformed voice id or catalog entry can never escape the models directory.

use std::path::{Path, PathBuf};

use crate::core::error::{CoreError, Result};

pub fn validate_relative_path(path: &str) -> Result<()> {
    let invalid = path.is_empty()
        || path.contains('\0')
        || path.contains('\\')
        || path.starts_with('/')
        || path.contains(':')
        || path.split('/').any(|part| part.is_empty() || part == "." || part == "..");
    if invalid {
        return Err(CoreError::InvalidInput("The model file path is invalid.".into()));
    }
    Ok(())
}

pub fn safe_join(base: &Path, relative: &str) -> Result<PathBuf> {
    validate_relative_path(relative)?;
    Ok(base.join(relative))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_plain_relative_paths() {
        assert!(validate_relative_path("en/en_US/lessac/medium/file.onnx").is_ok());
        assert!(validate_relative_path("file.onnx.json").is_ok());
        assert_eq!(safe_join(Path::new("/models"), "en/file.onnx").unwrap(), PathBuf::from("/models/en/file.onnx"));
    }

    #[test]
    fn rejects_traversal_and_absolute_paths() {
        for path in [
            "",
            "../secret",
            "en/../../secret",
            "/etc/passwd",
            "C:\\Windows\\system.ini",
            "en//file",
            "en/./file",
            "en\\file",
            "file\0name",
        ] {
            assert!(validate_relative_path(path).is_err(), "{path:?} should be rejected");
        }
    }
}
