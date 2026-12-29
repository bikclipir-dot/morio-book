//! Text normalization and segmentation shared by translation, OCR overlays
//! and speech. Ported from `src/lib/translate.ts`, `src/lib/speech-text.ts` and
//! `electron/offline-translate/helper.py`.

use unicode_normalization::UnicodeNormalization;

const MAX_SEGMENT_WORDS: usize = 28;

fn nfkc(text: &str) -> String {
    text.nfkc().collect()
}

fn map_persian_letters(text: &str, strip_diacritics: bool, map_ta_marbuta: bool) -> String {
    let mut output = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '\u{064A}' | '\u{0649}' => output.push('\u{06CC}'), // ي / ى -> ی
            '\u{0643}' => output.push('\u{06A9}'),             // ك -> ک
            '\u{0629}' if map_ta_marbuta => output.push('\u{0647}'), // ة -> ه
            '\u{0640}' => {}                                    // tatweel
            '\u{064B}'..='\u{065F}' | '\u{0670}' if strip_diacritics => {}
            other => output.push(other),
        }
    }
    output
}

/// Normalization applied to translation input in both the web client and the
/// Android ML Kit plugin: NFKC, Arabic yeh/kaf to Persian, drop tatweel.
pub fn normalize_translation_text(text: &str) -> String {
    map_persian_letters(&nfkc(text), false, false).trim().to_string()
}

/// Normalization applied by the offline engine before translating. Persian
/// source text also maps ta marbuta and loses Arabic diacritics (parity with
/// `helper.py`).
pub fn normalize_source_text(text: &str, source_is_persian: bool) -> String {
    let normalized = nfkc(text);
    if source_is_persian {
        map_persian_letters(&normalized, true, true)
    } else {
        normalized
    }
}

pub fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Splits text into paragraphs on blank lines and collapses hard line wraps.
pub fn paragraphs_of(text: &str) -> Vec<String> {
    let mut paragraphs = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    let normalized = text.replace("\r\n", "\n");
    for line in normalized.split('\n') {
        if line.trim().is_empty() {
            if !current.is_empty() {
                paragraphs.push(collapse_whitespace(&current.join(" ")));
                current.clear();
            }
        } else {
            current.push(line);
        }
    }
    if !current.is_empty() {
        paragraphs.push(collapse_whitespace(&current.join(" ")));
    }
    paragraphs.into_iter().filter(|paragraph| !paragraph.is_empty()).collect()
}

pub fn word_count(text: &str) -> usize {
    text.split_whitespace().count()
}

/// Splits `text` after punctuation characters that are directly followed by
/// whitespace, keeping the punctuation with the preceding sentence.
fn split_after_punctuation_whitespace(text: &str, is_punctuation: impl Fn(char) -> bool) -> Vec<String> {
    let characters: Vec<char> = text.chars().collect();
    let mut pieces = Vec::new();
    let mut start = 0;
    let mut index = 0;
    while index < characters.len() {
        if is_punctuation(characters[index]) {
            let mut next = index + 1;
            while next < characters.len() && is_punctuation(characters[next]) {
                next += 1;
            }
            if next < characters.len() && characters[next].is_whitespace() {
                let piece: String = characters[start..next].iter().collect();
                pieces.push(piece);
                while next < characters.len() && characters[next].is_whitespace() {
                    next += 1;
                }
                start = next;
                index = next;
                continue;
            }
            index = next;
            continue;
        }
        index += 1;
    }
    if start < characters.len() {
        pieces.push(characters[start..].iter().collect());
    }
    pieces
}

fn is_sentence_end(character: char) -> bool {
    matches!(character, '.' | '!' | '?' | '؟' | '…' | '。' | '！' | '？')
}

fn is_clause_end(character: char) -> bool {
    matches!(character, '،' | '؛' | ';' | ',' | ':' | '٫')
}

fn split_long(piece: &str, max_words: usize) -> Vec<String> {
    let words: Vec<&str> = piece.split_whitespace().collect();
    if words.len() <= max_words {
        return vec![piece.trim().to_string()];
    }
    words
        .chunks(max_words)
        .map(|chunk| chunk.join(" "))
        .collect()
}

/// Port of `helper.py:segment_paragraph`. On-device translation models stop
/// after roughly 72 tokens, so long sentences are split at clause boundaries
/// and finally by a hard word limit.
pub fn segment_paragraph(paragraph: &str, max_words: usize) -> Vec<String> {
    let mut segments = Vec::new();
    for sentence in split_after_punctuation_whitespace(paragraph, is_sentence_end) {
        let sentence = sentence.trim();
        if sentence.is_empty() {
            continue;
        }
        if word_count(sentence) <= max_words {
            segments.push(sentence.to_string());
            continue;
        }
        let mut buffer = String::new();
        for clause in split_after_punctuation_whitespace(sentence, is_clause_end) {
            let clause = clause.trim();
            if clause.is_empty() {
                continue;
            }
            let candidate = if buffer.is_empty() {
                clause.to_string()
            } else {
                format!("{buffer} {clause}")
            };
            if !buffer.is_empty() && word_count(&candidate) > max_words {
                segments.extend(split_long(&buffer, max_words));
                buffer = clause.to_string();
            } else {
                buffer = candidate;
            }
        }
        if !buffer.is_empty() {
            segments.extend(split_long(&buffer, max_words));
        }
    }
    segments
}

/// Default 28-word segmentation used by the offline engine.
pub fn segment_paragraph_default(paragraph: &str) -> Vec<String> {
    segment_paragraph(paragraph, MAX_SEGMENT_WORDS)
}

pub fn contains_arabic_script(text: &str) -> bool {
    text.chars().any(|character| ('\u{0600}'..='\u{06FF}').contains(&character))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_arabic_letters_for_translation() {
        assert_eq!(normalize_translation_text("  كتاب يى  "), "کتاب یی");
        assert_eq!(normalize_translation_text("مـدرسة"), "مدرسة");
    }

    #[test]
    fn persian_source_strips_diacritics_but_other_languages_keep_them() {
        assert_eq!(normalize_source_text("كَتاب", true), "کتاب");
        assert_eq!(normalize_source_text("café", false), "café");
    }

    #[test]
    fn paragraphs_join_hard_line_wraps() {
        let paragraphs = paragraphs_of("first line\r\nsecond line\n\n\n  second   paragraph \nstill here");
        assert_eq!(paragraphs, vec!["first line second line", "second paragraph still here"]);
    }

    #[test]
    fn segments_long_sentences_at_clause_and_word_limits() {
        let sentence = "one two three four five, six seven eight nine ten; eleven twelve";
        let segments = segment_paragraph(&sentence, 5);
        assert_eq!(segments, vec!["one two three four five,", "six seven eight nine ten;", "eleven twelve"]);
    }

    #[test]
    fn splits_without_clauses_by_word_limit() {
        let words: Vec<String> = (1..=12).map(|index| format!("word{index}")).collect();
        let segments = segment_paragraph(&words.join(" "), 5);
        assert_eq!(segments.len(), 3);
        assert_eq!(segments[1], "word6 word7 word8 word9 word10");
        assert_eq!(segments[2], "word11 word12");
    }

    #[test]
    fn keeps_sentences_when_under_limit_and_handles_persian_punctuation() {
        let text = "سلام دنیا؟ این یک آزمایش است. پایان";
        assert_eq!(
            segment_paragraph_default(text),
            vec!["سلام دنیا؟", "این یک آزمایش است.", "پایان"]
        );
    }

    #[test]
    fn detects_arabic_script() {
        assert!(contains_arabic_script("سلام"));
        assert!(!contains_arabic_script("hello"));
    }
}
