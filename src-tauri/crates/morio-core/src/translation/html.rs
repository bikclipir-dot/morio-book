//! MyMemory API response helpers ported from `src/lib/translate.ts`.

/// Decodes the small HTML entity subset returned by MyMemory.
pub fn decode_html_entities(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        output.push_str(&rest[..start]);
        let after = &rest[start..];
        let decoded = [
            ("&quot;", '"'),
            ("&#39;", '\''),
            ("&#039;", '\''),
            ("&apos;", '\''),
            ("&lt;", '<'),
            ("&gt;", '>'),
            ("&amp;", '&'),
        ]
        .iter()
        .find_map(|(entity, replacement)| after.strip_prefix(entity).map(|remaining| (*replacement, remaining)));
        if let Some((replacement, remaining)) = decoded {
            output.push(replacement);
            rest = remaining;
            continue;
        }
        if let Some(numeric) = after.strip_prefix("&#") {
            let digits: String = numeric.chars().take_while(|character| character.is_ascii_digit()).collect();
            if !digits.is_empty() && numeric[digits.len()..].starts_with(';') {
                if let Some(character) = u32::from_str_radix(&digits, 10).ok().and_then(char::from_u32) {
                    output.push(character);
                    rest = &numeric[digits.len() + 1..];
                    continue;
                }
            }
        }
        output.push('&');
        rest = &after[1..];
    }
    output.push_str(rest);
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_named_and_numeric_entities() {
        assert_eq!(decode_html_entities("a &amp; b &quot;c&quot; &#39;d&#039;"), "a & b \"c\" 'd'");
        assert_eq!(decode_html_entities("100&#37;"), "100%");
        assert_eq!(decode_html_entities("x & y"), "x & y");
    }
}
