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
