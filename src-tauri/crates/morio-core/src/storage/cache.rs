use crate::tts::cache::CacheEntry;

/// Maps a cache key such as `piper:<sha>` to a filesystem-safe file name.
pub fn cache_file_name(key: &str) -> String {
    let mut name: String = key
        .chars()
        .map(|character| if character.is_ascii_alphanumeric() { character } else { '-' })
        .collect();
    name.push_str(".wav");
    name
}

pub fn total_bytes(entries: &[CacheEntry]) -> u64 {
    entries.iter().map(|entry| entry.bytes).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_safe_cache_file_names() {
        assert_eq!(cache_file_name("piper:abc123"), "piper-abc123.wav");
        assert_eq!(cache_file_name("../../evil"), "------evil.wav");
    }

    #[test]
    fn sums_entry_bytes() {
        let entries = vec![
            CacheEntry { id: "a".into(), created_at: 1, bytes: 10 },
            CacheEntry { id: "b".into(), created_at: 2, bytes: 32 },
        ];
        assert_eq!(total_bytes(&entries), 42);
    }
}
