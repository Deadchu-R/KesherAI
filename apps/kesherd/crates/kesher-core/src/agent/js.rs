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

#[cfg(test)]
mod tests {
    use super::*;
    use grep_matcher::Matcher;

    #[test]
    fn lengths_and_cuts_count_utf16_units() {
        // "a😀b" is four units in JavaScript: the face takes two.
        let s = "a😀b";
        assert_eq!(len(s), 4);
        assert_eq!(head(s, 1), "a");
        assert_eq!(head(s, 2), "a", "half a pair is left out");
        assert_eq!(head(s, 3), "a😀");
        assert_eq!(head(s, 9), s);
        assert_eq!(tail(s, 1), "b");
        assert_eq!(tail(s, 2), "b", "half a pair is left out");
        assert_eq!(tail(s, 3), "😀b");
        assert_eq!(tail(s, 9), s);
        assert_eq!(head("שלום", 2), "של");
        assert_eq!((head("", 0), tail("", 0), tail(s, 0)), ("", "", ""));
    }

    #[test]
    fn white_space_is_javascripts() {
        assert_eq!(trim("\u{feff} \t a b \u{a0}\n"), "a b");
        assert_eq!(one_space(" a \r\n\t b\u{3000}c "), " a b c ");
        // U+0085 is white space in Rust but not in JavaScript.
        assert_eq!(trim("\u{85}a"), "\u{85}a");
    }

    #[test]
    fn patterns_expand_the_space_and_word_edge_marks() {
        let found = |p: &RegexMatcher, s: &str| p.is_match(s.as_bytes()).unwrap();
        let p = pattern("{B}rm{S}+-rf{B}", false);
        assert!(found(&p, "sudo rm\u{feff} -rf /x"));
        assert!(!found(&p, "warm -rf x"));
        assert!(!found(&p, "RM -rf x"));
        assert!(found(&pattern("{B}rm{B}", true), "RM it"));
        // The word edge is ASCII, as `\b` without the u flag: a Hebrew letter is not a word character.
        assert!(found(&pattern("{B}rm{B}", false), "אrmב"));
    }
}
