//! What the ported rules need of JavaScript: regular expressions without the `u` flag (its white space, its `.`, a
//! character outside the BMP counting as two, `/i` folding only ASCII).

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js;

/// JavaScript's `\s`, as the inside of a class.
const SPACE: &str = r"\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

/// A rule compiled once. In the source, `{S}` is JavaScript's `\s`, `{s}` the same inside a class, `{D}` its `.` and
/// `{B}` its `\b`. A rule of a `/i` expression is written in lower case and tried on folded text.
pub(crate) struct Rule {
    source: &'static str,
    made: OnceLock<RegexMatcher>,
}

impl Rule {
    pub(crate) const fn new(source: &'static str) -> Rule {
        Rule { source, made: OnceLock::new() }
    }

    fn matcher(&self) -> &RegexMatcher {
        self.made.get_or_init(|| {
            let source = self.source.replace("{S}", &format!("[{SPACE}]")).replace("{s}", SPACE).replace("{D}", r"[^\n\r\x{2028}\x{2029}]");
            js::pattern(&source, false)
        })
    }

    /// Whether the rule matches text already folded or expanded; `failed` is the answer when the search itself fails.
    fn search(&self, text: &str, failed: bool) -> bool {
        self.matcher().is_match(text.as_bytes()).unwrap_or(failed)
    }

    /// A `/i` rule that stops something: a failed search counts as a match.
    pub(crate) fn guards(&self, text: &str) -> bool {
        self.search(&fold(text), true)
    }

    /// A `/i` rule that permits something: a failed search counts as no match.
    pub(crate) fn permits(&self, text: &str) -> bool {
        self.search(&fold(text), false)
    }

    /// A case-sensitive rule that stops something.
    pub(crate) fn guards_exact(&self, text: &str) -> bool {
        self.search(&expand(text), true)
    }

    /// The matches in turn, as byte ranges of the expanded text, each handed with its text.
    pub(crate) fn each_exact(&self, text: &str, found: &mut dyn FnMut(&str)) -> bool {
        let text = expand(text);
        self.matcher().find_iter(text.as_bytes(), |m| {
            found(&text[m.start()..m.end()]);
            true
        })
        .is_ok()
    }
}

/// A character outside the BMP as two, as JavaScript counts it.
fn expand(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c.len_utf16() == 2 {
            out.push_str("\u{e000}\u{e000}");
        } else {
            out.push(c);
        }
    }
    out
}

/// [`expand`] with ASCII in lower case: what `/i` compares against these rules.
fn fold(text: &str) -> String {
    let mut out = expand(text);
    out.make_ascii_lowercase();
    out
}

/// The first `"([^"\n]*)"` of a label.
pub(crate) fn quoted(label: &str) -> Option<&str> {
    for (at, _) in label.match_indices('"') {
        let rest = &label[at + 1..];
        let end = rest.find(['"', '\n'])?;
        if rest.as_bytes()[end] == b'"' {
            return Some(&rest[..end]);
        }
    }
    None
}

/// JavaScript's truthiness of an optional string.
pub(crate) fn filled(s: Option<&str>) -> Option<&str> {
    s.filter(|s| !s.is_empty())
}
