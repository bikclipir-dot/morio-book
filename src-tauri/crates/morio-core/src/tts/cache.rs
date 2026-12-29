//! Age/size bounded render cache policy ported from `piper-model-store.ts`
//! (`MAX_CACHED_RENDERS` pruning).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheEntry {
    pub id: String,
    pub created_at: u64,
    #[serde(default)]
    pub bytes: u64,
}

/// Returns ids to delete, oldest first, until both limits are satisfied.
pub fn prune_candidates(entries: &[CacheEntry], max_entries: usize, max_bytes: Option<u64>) -> Vec<String> {
    let mut ordered: Vec<&CacheEntry> = entries.iter().collect();
    ordered.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));

    let mut remaining_entries = ordered.len();
    let mut remaining_bytes: u64 = ordered.iter().map(|entry| entry.bytes).sum();
    let mut stale = Vec::new();
    for entry in ordered {
        let over_count = remaining_entries > max_entries;
        let over_bytes = max_bytes.map(|limit| remaining_bytes > limit).unwrap_or(false);
        if !over_count && !over_bytes {
            break;
        }
        stale.push(entry.id.clone());
        remaining_entries -= 1;
        remaining_bytes = remaining_bytes.saturating_sub(entry.bytes);
    }
    stale
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, created_at: u64, bytes: u64) -> CacheEntry {
        CacheEntry { id: id.into(), created_at, bytes }
    }

    #[test]
    fn prunes_oldest_entries_over_the_count_limit() {
        let entries = vec![entry("c", 3, 10), entry("a", 1, 10), entry("b", 2, 10)];
        assert_eq!(prune_candidates(&entries, 2, None), vec!["a"]);
        assert_eq!(prune_candidates(&entries, 3, None), Vec::<String>::new());
    }

    #[test]
    fn prunes_until_under_the_byte_limit() {
        let entries = vec![entry("a", 1, 100), entry("b", 2, 100), entry("c", 3, 100)];
        assert_eq!(prune_candidates(&entries, 10, Some(250)), vec!["a"]);
        assert_eq!(prune_candidates(&entries, 10, Some(100)), vec!["a", "b"]);
    }
}
