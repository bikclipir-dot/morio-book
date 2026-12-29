use std::path::PathBuf;
use std::sync::Arc;

use morio_core::core::cancellation::JobRegistry;
use morio_core::storage::FileStore;
use tauri::{AppHandle, Manager, Runtime};

/// Filesystem layout owned by the Rust core. Everything the app writes lives
/// under the OS app-data/cache directories; nothing is stored in the repo.
#[derive(Clone, Debug)]
pub struct AppPaths {
    pub resources_dir: PathBuf,
    pub pdf_dir: PathBuf,
    pub voices_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub translation_models_dir: PathBuf,
}

pub struct AppState {
    pub paths: AppPaths,
    pub pdf_store: FileStore,
    pub jobs: Arc<JobRegistry>,
    pub translation_sidecar: Arc<tokio::sync::Mutex<Option<crate::translation::sidecar::SidecarTranslator>>>,
}

impl AppState {
    pub fn new(paths: AppPaths) -> Self {
        let pdf_store = FileStore::new(paths.pdf_dir.clone());
        Self {
            paths,
            pdf_store,
            jobs: Arc::new(JobRegistry::new()),
            translation_sidecar: Arc::new(tokio::sync::Mutex::new(None)),
        }
    }
}

pub fn resolve_paths<R: Runtime>(app: &AppHandle<R>) -> Result<AppPaths, Box<dyn std::error::Error>> {
    let data_dir = app.path().app_data_dir()?;
    let mut resources_dir = app.path().resource_dir()?;
    // In `tauri dev` the resource directory is the target dir; fall back to the
    // checked-in resources so sidecars and catalogs resolve the same way.
    if !resources_dir.join("piper").join("models").join("voices.json").is_file() {
        let dev_resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        if dev_resources.is_dir() {
            resources_dir = dev_resources;
        }
    }
    let cache_dir = app.path().app_cache_dir()?;
    Ok(AppPaths {
        pdf_dir: data_dir.join("library"),
        voices_dir: data_dir.join("models").join("piper"),
        translation_models_dir: data_dir.join("offline-translation").join("models"),
        cache_dir: cache_dir.join("renders"),
        resources_dir,
    })
}

/// Piper voice catalog bundled with the app (or the web public copy in dev).
pub fn voice_catalog_path(paths: &AppPaths) -> Option<PathBuf> {
    let candidates = [
        paths.resources_dir.join("piper").join("models").join("voices.json"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("public").join("piper").join("models").join("voices.json"),
    ];
    candidates.into_iter().find(|path| path.is_file())
}

/// Resolves the native Piper executable for this target.
/// Lookup order: `MORIO_PIPER_BIN`, `resources/piper/<target-triple>/piper[.exe]`,
/// `resources/piper/piper[.exe]`.
pub fn piper_binary(paths: &AppPaths) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("MORIO_PIPER_BIN") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Some(path);
        }
    }
    let file_name = if cfg!(windows) { "piper.exe" } else { "piper" };
    let triple = format!("{}-{}", std::env::consts::ARCH, std::env::consts::OS);
    let candidates = [
        paths.resources_dir.join("piper").join(&triple).join(file_name),
        paths.resources_dir.join("piper").join(file_name),
    ];
    candidates.into_iter().find(|path| path.is_file())
}
