use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::core::error::Result;

use super::paths::safe_join;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFile {
    pub path: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub md5: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelManifest {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub version: String,
    pub files: Vec<ModelFile>,
}

/// Lists manifest files that are missing on disk or whose size does not match.
pub fn missing_files(base: &Path, files: &[ModelFile]) -> Result<Vec<ModelFile>> {
    let mut missing = Vec::new();
    for file in files {
        let path = safe_join(base, &file.path)?;
        let metadata = std::fs::metadata(&path).ok();
        let complete = match (metadata, file.size) {
            (Some(metadata), Some(expected)) => metadata.is_file() && metadata.len() == expected,
            (Some(metadata), None) => metadata.is_file(),
            (None, _) => false,
        };
        if !complete {
            missing.push(file.clone());
        }
    }
    Ok(missing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_missing_and_truncated_files() {
        let base = std::env::temp_dir().join(format!("morio-manifest-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("voice")).unwrap();
        std::fs::write(base.join("voice/model.onnx"), b"1234").unwrap();

        let files = vec![
            ModelFile { path: "voice/model.onnx".into(), url: None, size: Some(4), md5: None },
            ModelFile { path: "voice/model.onnx.json".into(), url: None, size: Some(2), md5: None },
            ModelFile { path: "voice/model.onnx".into(), url: None, size: Some(99), md5: None },
        ];
        let missing = missing_files(&base, &files).unwrap();
        assert_eq!(missing.len(), 2);
        assert_eq!(missing[0].path, "voice/model.onnx.json");
        assert_eq!(missing[1].size, Some(99));
        assert!(missing_files(&base, &[ModelFile { path: "../x".into(), url: None, size: None, md5: None }]).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}
