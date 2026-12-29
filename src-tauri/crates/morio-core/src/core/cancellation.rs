use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Cooperative cancellation flag shared between a Tauri command and the
/// background task (TTS synthesis, model download, OCR job) it controls.
#[derive(Clone, Default)]
pub struct CancellationToken(Arc<AtomicBool>);

impl CancellationToken {
    pub fn new() -> Self {
        Self(Arc::new(AtomicBool::new(false)))
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// Tracks cancellable background jobs by caller-supplied id.
#[derive(Default)]
pub struct JobRegistry {
    jobs: Mutex<HashMap<String, CancellationToken>>,
}

impl JobRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a job, replacing and cancelling any previous job with the same id.
    pub fn register(&self, id: impl Into<String>) -> CancellationToken {
        let token = CancellationToken::new();
        let mut jobs = self.jobs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = jobs.insert(id.into(), token.clone()) {
            previous.cancel();
        }
        token
    }

    pub fn cancel(&self, id: &str) -> bool {
        let jobs = self.jobs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match jobs.get(id) {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }

    pub fn cancel_all(&self) {
        let jobs = self.jobs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for token in jobs.values() {
            token.cancel();
        }
    }

    pub fn remove(&self, id: &str) {
        let mut jobs = self.jobs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        jobs.remove(id);
    }

    pub fn contains(&self, id: &str) -> bool {
        let jobs = self.jobs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        jobs.contains_key(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_marks_registered_token() {
        let registry = JobRegistry::new();
        let token = registry.register("speech-1");
        assert!(!token.is_cancelled());
        assert!(registry.cancel("speech-1"));
        assert!(token.is_cancelled());
        assert!(!registry.cancel("missing"));
    }

    #[test]
    fn registering_same_id_cancels_previous_job() {
        let registry = JobRegistry::new();
        let first = registry.register("job");
        let second = registry.register("job");
        assert!(first.is_cancelled());
        assert!(!second.is_cancelled());
    }

    #[test]
    fn cancel_all_stops_every_job() {
        let registry = JobRegistry::new();
        let a = registry.register("a");
        let b = registry.register("b");
        registry.cancel_all();
        assert!(a.is_cancelled());
        assert!(b.is_cancelled());
        registry.remove("a");
        assert!(!registry.contains("a"));
        assert!(registry.contains("b"));
    }
}
