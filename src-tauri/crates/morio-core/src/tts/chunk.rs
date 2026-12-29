//! Speech chunking ported from `src/lib/speech-text.ts`. Keeps sentences
//! together where possible so Piper prosody stays natural and bounds every
//! chunk to `max_chars`.

use crate::core::text::collapse_whitespace;

fn is_sentence_punctuation(character: char) -> bool {
    matches!(character, '.' | '!' | '?' | '؟' | '…')
}

fn split_sentences(text: &str) -> Vec<String> {
    let mut sentences = Vec::new();
    let mut current = String::new();
    let mut characters = text.chars().peekable();
    while let Some(character) = characters.next() {
        current.push(character);
        if is_sentence_punctuation(character) {
            while matches!(characters.peek(), Some(next) if is_sentence_punctuation(*next)) {
                current.push(characters.next().unwrap_or_default());
            }
            sentences.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        sentences.push(current);
    }
    sentences.into_iter().map(|sentence| sentence.trim().to_string()).filter(|sentence| !sentence.is_empty()).collect()
}

fn split_long_sentence(sentence: &str, max_chars: usize) -> Vec<String> {
    let limit = max_chars.max(1);
    let mut pieces = Vec::new();
    let mut current = String::new();
    for word in sentence.split_whitespace() {
        let word_length = word.chars().count();
        if word_length > limit {
            if !current.is_empty() {
                pieces.push(std::mem::take(&mut current));
            }
            let characters: Vec<char> = word.chars().collect();
            for chunk in characters.chunks(limit) {
                pieces.push(chunk.iter().collect());
            }
            continue;
        }
        let projected = current.chars().count() + 1 + word_length;
        if !current.is_empty() && projected > limit {
            pieces.push(std::mem::take(&mut current));
            current.push_str(word);
        } else if current.is_empty() {
            current.push_str(word);
        } else {
            current.push(' ');
            current.push_str(word);
        }
    }
    if !current.is_empty() {
        pieces.push(current);
    }
    pieces
}

pub fn split_speech_text(text: &str, max_chars: usize) -> Vec<String> {
    let normalized = collapse_whitespace(text);
    if normalized.is_empty() || max_chars == 0 {
        return Vec::new();
    }

    let mut chunks: Vec<String> = Vec::new();
    let mut current = String::new();
    let flush = |chunks: &mut Vec<String>, current: &mut String| {
        if !current.is_empty() {
            chunks.push(std::mem::take(current));
        }
    };

    for sentence in split_sentences(&normalized) {
        if sentence.chars().count() > max_chars {
            flush(&mut chunks, &mut current);
            chunks.extend(split_long_sentence(&sentence, max_chars));
            continue;
        }
        if !current.is_empty() && current.chars().count() + 1 + sentence.chars().count() > max_chars {
            flush(&mut chunks, &mut current);
        }
        if current.is_empty() {
            current.push_str(&sentence);
        } else {
            current.push(' ');
            current.push_str(&sentence);
        }
    }
    flush(&mut chunks, &mut current);

    chunks.into_iter().filter(|chunk| chunk.chars().any(char::is_alphanumeric)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_empty_for_blank_text() {
        assert!(split_speech_text("   \n ", 100).is_empty());
        assert!(split_speech_text("anything", 0).is_empty());
    }

    #[test]
    fn packs_sentences_up_to_the_character_limit() {
        let chunks = split_speech_text("First sentence. Second sentence! Third one?", 35);
        assert_eq!(chunks, vec!["First sentence. Second sentence!", "Third one?"]);
    }

    #[test]
    fn splits_long_sentences_and_oversized_words() {
        let text = format!("{} {}", "hello ".repeat(10).trim(), "x".repeat(12));
        let chunks = split_speech_text(&text, 20);
        assert!(chunks.iter().all(|chunk| chunk.chars().count() <= 20));
        assert!(chunks.last().unwrap().ends_with("xxxxxxxxxxxx"));
        assert_eq!(chunks.concat().replace(' ', "").matches('x').count(), 12);
    }

    #[test]
    fn handles_persian_punctuation_and_drops_punctuation_only_chunks() {
        let chunks = split_speech_text("سلام دنیا؟ ... این یک آزمایش است…", 12);
        assert!(chunks.contains(&"سلام دنیا؟".to_string()));
        assert!(chunks.iter().all(|chunk| chunk.chars().any(char::is_alphanumeric)));
    }
}
