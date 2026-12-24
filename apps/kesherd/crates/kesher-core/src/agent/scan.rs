//! A small cursor for the patterns that need their captured parts (grep-regex only says whether a text matches).

/// JavaScript's `\w`.
pub fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// A place in a text.
#[derive(Debug, Clone, Copy)]
pub struct Cur<'a> {
    /// What is left.
    pub rest: &'a str,
}

impl<'a> Cur<'a> {
    /// At the start of `text`.
    pub fn new(text: &'a str) -> Cur<'a> {
        Cur { rest: text }
    }
    /// `\s*`: whether any was there.
    pub fn space(&mut self) -> bool {
        let before = self.rest.len();
        self.rest = self.rest.trim_start_matches(super::js::js_space);
        self.rest.len() != before
    }
    /// The literal.
    pub fn lit(&mut self, s: &str) -> bool {
        self.rest.strip_prefix(s).map(|r| self.rest = r).is_some()
    }
    /// The literal followed by `\s+`.
    pub fn keyword(&mut self, s: &str) -> bool {
        let mut at = *self;
        let ok = at.lit(s) && at.space();
        if ok {
            *self = at;
        }
        ok
    }
    /// `\w+`.
    pub fn word(&mut self) -> Option<&'a str> {
        let end = self.rest.find(|c: char| !is_word(c)).unwrap_or(self.rest.len());
        let (word, rest) = self.rest.split_at(end);
        self.rest = rest;
        Some(word).filter(|w| !w.is_empty())
    }
    /// `[^x]*x`: the part before the next `end`, which is taken too.
    pub fn until(&mut self, end: char) -> Option<&'a str> {
        let (before, after) = self.rest.split_once(end)?;
        self.rest = after;
        Some(before)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_literal_and_a_word_move_the_cursor() {
        let mut at = Cur::new("class Foo_1: Bar");
        assert!(!at.lit("struct"));
        assert_eq!(at.rest, "class Foo_1: Bar", "a miss takes nothing");
        assert!(at.keyword("class"));
        assert_eq!(at.word(), Some("Foo_1"));
        assert_eq!(at.word(), None, "a colon is no word");
        assert!(at.lit(":") && at.space());
        assert!(!at.space());
        assert_eq!(at.word(), Some("Bar"));
        assert_eq!((at.rest, at.word()), ("", None));
    }

    #[test]
    fn a_keyword_needs_space_after_it() {
        let mut at = Cur::new("classic x");
        assert!(!at.keyword("class"));
        assert_eq!(at.rest, "classic x");
        assert!(!Cur::new("class").keyword("class"));
    }

    #[test]
    fn until_takes_the_end_character_too() {
        let mut at = Cur::new("a, b) rest");
        assert_eq!(at.until(')'), Some("a, b"));
        assert_eq!(at.rest, " rest");
        assert_eq!(at.until(')'), None);
        assert_eq!(at.rest, " rest");
    }

    #[test]
    fn word_characters_are_ascii_only() {
        assert!(is_word('a') && is_word('9') && is_word('_'));
        assert!(!is_word('é') && !is_word('א') && !is_word('-'));
    }
}
