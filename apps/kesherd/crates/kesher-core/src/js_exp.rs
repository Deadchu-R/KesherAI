//! A JavaScript regular expression (no `u` semantics needed) run by the library the code search uses: the ports keep the
//! TypeScript's source text, and the parts the two read differently are rewritten: `\s`, `\d`, `\w`, `\b`, `\uXXXX`,
//! `.`, and `[` inside a class. A `/i` expression is written in lower case and tried on text with its ASCII folded.
//! Look-arounds are not supported.

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js;

/// JavaScript's `\s`, as the inside of a class.
const SPACE: &str = r"\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";
const WORD: &str = "0-9A-Za-z_";

fn translate(source: &str) -> String {
    let mut out = String::with_capacity(source.len() * 2);
    let mut chars = source.chars().peekable();
    let mut class = false;
    while let Some(c) = chars.next() {
        let set = |out: &mut String, inner: &str, class: bool, not: bool| match class {
            true => out.push_str(inner),
            false => out.extend([if not { "[^" } else { "[" }, inner, "]"]),
        };
        match c {
            '\\' => match chars.next().expect("a whole escape") {
                's' => set(&mut out, SPACE, class, false),
                'S' => set(&mut out, SPACE, false, true),
                'd' => set(&mut out, "0-9", class, false),
                'w' => set(&mut out, WORD, class, false),
                'W' => set(&mut out, WORD, false, true),
                'b' => out.push_str(r"(?-u:\b)"),
                'u' => {
                    let code: String = chars.by_ref().take(4).collect();
                    out.extend([r"\x{", &code, "}"]);
                }
                '/' => out.push('/'),
                other => out.extend(['\\', other]),
            },
            '.' if !class => out.push_str(r"[^\n\r\x{2028}\x{2029}]"),
            '[' if class => out.push_str(r"\["),
            '[' => {
                class = true;
                out.push('[');
                if chars.next_if_eq(&'^').is_some() {
                    out.push('^');
                }
            }
            ']' if class => {
                class = false;
                out.push(']');
            }
            other => out.push(other),
        }
    }
    out
}

/// A compiled expression.
pub(crate) struct Exp {
    matcher: RegexMatcher,
    fold: bool,
}

/// The groups of one match, `0` being the whole of it.
pub(crate) struct Groups<'t> {
    text: &'t str,
    at: Vec<Option<(usize, usize)>>,
}

impl<'t> Groups<'t> {
    /// A group that took part in the match.
    pub(crate) fn get(&self, n: usize) -> Option<&'t str> {
        self.at.get(n).copied().flatten().map(|(a, b)| &self.text[a..b])
    }

    /// A group, or "" when it took no part.
    pub(crate) fn text(&self, n: usize) -> &'t str {
        self.get(n).unwrap_or("")
    }

    /// Where the whole match begins, in bytes.
    pub(crate) fn start(&self) -> usize {
        self.at[0].expect("the whole match").0
    }

    /// Where the whole match ends, in bytes.
    pub(crate) fn end(&self) -> usize {
        self.at[0].expect("the whole match").1
    }
}

impl Exp {
    /// An expression without flags.
    pub(crate) fn new(source: &str) -> Exp {
        Exp { matcher: js::pattern(&translate(source), false), fold: false }
    }

    /// A `/i` expression, its letters written in lower case.
    pub(crate) fn any_case(source: &str) -> Exp {
        Exp { matcher: js::pattern(&translate(source), false), fold: true }
    }

    fn folded<'a>(&self, text: &'a str) -> std::borrow::Cow<'a, str> {
        if self.fold { text.to_ascii_lowercase().into() } else { text.into() }
    }

    /// `test`.
    pub(crate) fn is_match(&self, text: &str) -> bool {
        self.matcher.is_match(self.folded(text).as_bytes()).unwrap_or(false)
    }

    fn groups<'t>(&self, text: &'t str, folded: &str, from: usize) -> Option<Groups<'t>> {
        let mut caps = self.matcher.new_captures().ok()?;
        if !self.matcher.captures_at(folded.as_bytes(), from, &mut caps).ok()? {
            return None;
        }
        Some(Groups { text, at: (0..caps.len()).map(|n| caps.get(n).map(|m| (m.start(), m.end()))).collect() })
    }

    /// `exec`: the first match.
    pub(crate) fn exec<'t>(&self, text: &'t str) -> Option<Groups<'t>> {
        self.groups(text, &self.folded(text), 0)
    }

    /// Every match, as `matchAll` (for expressions that cannot match nothing).
    pub(crate) fn all<'t>(&self, text: &'t str) -> Vec<Groups<'t>> {
        let folded = self.folded(text);
        let mut out: Vec<Groups<'t>> = Vec::new();
        let mut from = 0;
        while from <= text.len() {
            let Some(found) = self.groups(text, &folded, from) else { break };
            if found.end() == found.start() {
                break;
            }
            from = found.end();
            out.push(found);
        }
        out
    }

    /// `replace` of the first match with a fixed text.
    pub(crate) fn replace(&self, text: &str, with: &str) -> String {
        match self.exec(text) {
            Some(m) => [&text[..m.start()], with, &text[m.end()..]].concat(),
            None => text.to_string(),
        }
    }

    /// `replace` with the `g` flag and a fixed text.
    pub(crate) fn replace_all(&self, text: &str, with: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut done = 0;
        for m in self.all(text) {
            out.extend([&text[done..m.start()], with]);
            done = m.end();
        }
        out.push_str(&text[done..]);
        out
    }
}

/// An expression compiled once: `exp!(r"…")`, or `exp!(i r"…")` for `/i`.
macro_rules! exp {
    (i $source:expr) => {{
        static MADE: std::sync::OnceLock<$crate::js_exp::Exp> = std::sync::OnceLock::new();
        MADE.get_or_init(|| $crate::js_exp::Exp::any_case($source))
    }};
    ($source:expr) => {{
        static MADE: std::sync::OnceLock<$crate::js_exp::Exp> = std::sync::OnceLock::new();
        MADE.get_or_init(|| $crate::js_exp::Exp::new($source))
    }};
}
pub(crate) use exp;

#[cfg(test)]
mod tests {
    #[test]
    fn reads_the_classes_as_javascript_does() {
        assert!(exp!(r"^a\sb$").is_match("a\u{feff}b"));
        assert!(!exp!(r"^\s$").is_match("\u{85}"));
        assert!(!exp!(r"^\d$").is_match("٣"));
        assert!(!exp!(r"^.$").is_match("\u{2028}"));
        assert!(exp!(r"^[([]x[)\]]$").is_match("[x]"));
        assert!(!exp!(r"a$").is_match("a\nb"), "no multiline flag");
        assert!(exp!(i r"^done\b").is_match("DONE."));
        assert_eq!(exp!(r"\s+").replace_all("a  b c", "_"), "a_b_c");
    }
}
