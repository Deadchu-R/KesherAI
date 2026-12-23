//! What the agent modules need of JavaScript's strings: lengths and slices in UTF-16 units, its white space, and fixed
//! regular expressions.

use grep_regex::{RegexMatcher, RegexMatcherBuilder};

pub(crate) use crate::agent_rules::{found, js_space};

/// `s.length`.
pub(crate) fn len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(0, n)`. A character the cut would split in half is left out.
pub(crate) fn head(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..at];
        }
    }
    s
}

/// `s.slice(-n)`, with the same rule.
pub(crate) fn tail(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices().rev() {
        units += c.len_utf16();
        if units > n {
            return &s[at + c.len_utf8()..];
        }
    }
    s
}

/// `s.trim()`.
pub(crate) fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// `s.replace(/\s+/g, " ")`.
pub(crate) fn one_space(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut gap = false;
    for c in s.chars() {
        if js_space(c) {
            if !gap {
                out.push(' ');
            }
            gap = true;
        } else {
            out.push(c);
            gap = false;
        }
    }
    out
}

/// A fixed pattern. `{S}` is one white space, `{B}` a word edge as JavaScript's `\b`.
pub(crate) fn pattern(source: &str, any_case: bool) -> RegexMatcher {
    let source = source.replace("{S}", r"[\s\x{FEFF}]").replace("{B}", r"(?-u:\b)");
    RegexMatcherBuilder::new().case_insensitive(any_case).build(&source).expect("a fixed pattern compiles")
}
