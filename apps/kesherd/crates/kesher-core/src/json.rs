//! A byte-oriented JSON reader with bounded nesting.

use std::borrow::Cow;

/// The deepest JSON read.
const MAX_DEPTH: usize = 128;

/// Why a JSON value could not be read.
pub(crate) enum Bad {
    /// Invalid JSON syntax.
    Syntax,
    /// Deeper than this reader goes.
    Depth,
}

/// Reads one JSON value at a time, checking all of it (a line that JavaScript's `JSON.parse` refuses is refused here),
/// and copies only the text that is asked for.
pub(crate) struct Json<'a> {
    pub(crate) b: &'a [u8],
    pub(crate) at: usize,
    pub(crate) depth: usize,
}

pub(crate) type Member<'f, 'a> = dyn FnMut(&mut Json<'a>, &str) -> Result<(), Bad> + 'f;

impl<'a> Json<'a> {
    /// The next byte that is not white space.
    pub(crate) fn peek(&mut self) -> Option<u8> {
        while matches!(self.b.get(self.at), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.at += 1;
        }
        self.b.get(self.at).copied()
    }

    pub(crate) fn eat(&mut self, byte: u8) -> bool {
        let there = self.peek() == Some(byte);
        self.at += usize::from(there);
        there
    }

    pub(crate) fn expect(&mut self, byte: u8) -> Result<(), Bad> {
        self.eat(byte).then_some(()).ok_or(Bad::Syntax)
    }

    /// Passes a string and says where its content is and whether it holds escapes.
    fn raw_string(&mut self) -> Result<(&'a [u8], bool), Bad> {
        self.expect(b'"')?;
        let b = self.b;
        let start = self.at;
        let mut escaped = false;
        loop {
            // Most of a session file is long plain text: find its end without looking at each byte twice.
            let rest = &b[self.at..];
            let plain = rest.iter().position(|&c| c == b'"' || c == b'\\' || c < 0x20).ok_or(Bad::Syntax)?;
            self.at += plain + 1;
            match rest[plain] {
                b'"' => return Ok((&b[start..self.at - 1], escaped)),
                b'\\' => {
                    escaped = true;
                    match b.get(self.at) {
                        Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => self.at += 1,
                        Some(b'u') if b.get(self.at + 1..self.at + 5).is_some_and(|h| h.iter().all(u8::is_ascii_hexdigit)) => self.at += 5,
                        _ => return Err(Bad::Syntax),
                    }
                }
                _ => return Err(Bad::Syntax),
            }
        }
    }

    pub(crate) fn string(&mut self) -> Result<Cow<'a, str>, Bad> {
        let (raw, escaped) = self.raw_string()?;
        Ok(if escaped { Cow::Owned(unescape(raw)) } else { String::from_utf8_lossy(raw) })
    }

    /// The members of an object, each handed to `member`, which reads the value.
    pub(crate) fn object(&mut self, member: &mut Member<'_, 'a>) -> Result<(), Bad> {
        self.expect(b'{')?;
        self.enter()?;
        if !self.eat(b'}') {
            loop {
                let key = self.string()?;
                self.expect(b':')?;
                member(self, &key)?;
                if !self.eat(b',') {
                    self.expect(b'}')?;
                    break;
                }
            }
        }
        self.depth -= 1;
        Ok(())
    }

    pub(crate) fn enter(&mut self) -> Result<(), Bad> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(Bad::Depth);
        }
        Ok(())
    }

    /// The items of an array, each read by `item`.
    pub(crate) fn array(&mut self, item: &mut dyn FnMut(&mut Json<'a>) -> Result<(), Bad>) -> Result<(), Bad> {
        self.expect(b'[')?;
        self.enter()?;
        if !self.eat(b']') {
            loop {
                item(self)?;
                if !self.eat(b',') {
                    self.expect(b']')?;
                    break;
                }
            }
        }
        self.depth -= 1;
        Ok(())
    }

    /// Passes any value.
    pub(crate) fn skip(&mut self) -> Result<(), Bad> {
        match self.peek() {
            Some(b'"') => self.raw_string().map(|_| ()),
            Some(b'{') => self.object(&mut |json, _| json.skip()),
            Some(b'[') => self.array(&mut |json| json.skip()),
            Some(b't') => self.word(b"true"),
            Some(b'f') => self.word(b"false"),
            Some(b'n') => self.word(b"null"),
            _ => self.number().map(|_| ()),
        }
    }

    fn word(&mut self, word: &[u8]) -> Result<(), Bad> {
        if !self.b[self.at..].starts_with(word) {
            return Err(Bad::Syntax);
        }
        self.at += word.len();
        Ok(())
    }

    fn digits(&mut self) -> Result<(), Bad> {
        let n = self.b[self.at..].iter().take_while(|b| b.is_ascii_digit()).count();
        self.at += n;
        (n > 0).then_some(()).ok_or(Bad::Syntax)
    }

    pub(crate) fn number(&mut self) -> Result<f64, Bad> {
        self.peek();
        let start = self.at;
        let is = |json: &Json, any: &[u8]| json.b.get(json.at).is_some_and(|b| any.contains(b));
        self.at += usize::from(is(self, b"-"));
        if is(self, b"0") {
            self.at += 1;
        } else {
            self.digits()?;
        }
        if is(self, b".") {
            self.at += 1;
            self.digits()?;
        }
        if is(self, b"eE") {
            self.at += 1;
            self.at += usize::from(is(self, b"+-"));
            self.digits()?;
        }
        std::str::from_utf8(&self.b[start..self.at]).ok().and_then(|s| s.parse().ok()).ok_or(Bad::Syntax)
    }

    /// The value when it is a string.
    pub(crate) fn text(&mut self) -> Result<Option<Cow<'a, str>>, Bad> {
        if self.peek() == Some(b'"') {
            return self.string().map(Some);
        }
        self.skip()?;
        Ok(None)
    }
}

/// The text of a string's content, whose escapes were checked. Half a surrogate pair becomes U+FFFD.
fn unescape(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    let mut out = String::with_capacity(text.len());
    let mut units: Vec<u16> = Vec::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        let plain = if c != '\\' {
            c
        } else {
            match chars.next() {
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    units.push(u16::from_str_radix(&hex, 16).unwrap_or(0xfffd));
                    continue;
                }
                Some('b') => '\u{8}',
                Some('f') => '\u{c}',
                Some('n') => '\n',
                Some('r') => '\r',
                Some('t') => '\t',
                Some(other) => other,
                None => break,
            }
        };
        out.extend(char::decode_utf16(units.drain(..)).map(|u| u.unwrap_or('\u{fffd}')));
        out.push(plain);
    }
    out.extend(char::decode_utf16(units.drain(..)).map(|u| u.unwrap_or('\u{fffd}')));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_the_nesting_limit() {
        let at_limit = format!("{}null{}", "[".repeat(MAX_DEPTH), "]".repeat(MAX_DEPTH));
        let mut json = Json { b: at_limit.as_bytes(), at: 0, depth: 0 };
        assert!(json.skip().is_ok());
        assert_eq!(json.peek(), None);
        assert_eq!(json.depth, 0);

        let too_deep = format!("{{\"nested\":{at_limit}}}");
        let mut json = Json { b: too_deep.as_bytes(), at: 0, depth: 0 };
        assert!(matches!(json.skip(), Err(Bad::Depth)));
    }

    #[test]
    fn rejects_malformed_values() {
        for input in [r"[true,]", r#"{"key" 1}"#, r#"{"key":01}"#, r#""\u12xz""#, "1e+"] {
            let mut json = Json { b: input.as_bytes(), at: 0, depth: 0 };
            assert!(matches!(json.skip(), Err(Bad::Syntax)), "{input}");
        }
    }
}
