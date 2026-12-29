use super::error::{CoreError, Result};

/// Matches the web client's `LANGUAGE_CODE` pattern: `xx`, `xxx` with an
/// optional `-` region of 2-8 alphanumeric characters.
pub fn is_language_code(value: &str) -> bool {
    let mut parts = value.splitn(2, '-');
    let primary = parts.next().unwrap_or_default();
    if !(2..=3).contains(&primary.len()) || !primary.chars().all(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    match parts.next() {
        None => true,
        Some(region) => {
            (2..=8).contains(&region.len()) && region.chars().all(|c| c.is_ascii_alphanumeric())
        }
    }
}

/// `auto` or a concrete language code, as accepted by translation requests.
pub fn is_language_choice(value: &str) -> bool {
    value.eq_ignore_ascii_case("auto") || is_language_code(value)
}

pub fn validate_language_choice(value: &str, label: &str) -> Result<()> {
    if is_language_choice(value) {
        Ok(())
    } else {
        Err(CoreError::InvalidInput(format!("Invalid {label} language.")))
    }
}

pub fn validate_text(text: &str, max_chars: usize) -> Result<()> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidInput("Text to translate is empty.".into()));
    }
    if text.chars().count() > max_chars {
        return Err(CoreError::InvalidInput(format!(
            "Text must contain between 1 and {max_chars} characters."
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_language_codes() {
        assert!(is_language_code("en"));
        assert!(is_language_code("fa"));
        assert!(is_language_code("zh-CN"));
        assert!(is_language_code("pt-BR"));
        assert!(!is_language_code("e"));
        assert!(!is_language_code("english"));
        assert!(!is_language_code("en-"));
        assert!(!is_language_code("en-1"));
        assert!(is_language_choice("auto"));
        assert!(!is_language_choice("auto-it"));
    }

    #[test]
    fn validates_text_length() {
        assert!(validate_text("hello", 10).is_ok());
        assert!(validate_text("   ", 10).is_err());
        assert!(validate_text("hello world", 5).is_err());
    }
}
