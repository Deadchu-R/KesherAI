//! The pre-search decision of a turn (conversations.ts, before a turn): whether the web is searched first, and
//! the words it is searched with. Library only, nothing calls it yet.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use kesher_base::js::{found, head, one_space, pattern, trim};

use crate::chat_tool_groups::asks_to_browse;

/// The most words a search query may have (`MAX_QUERY_WORDS` in system-tools.ts).
pub const MAX_QUERY_WORDS: usize = 12;

/// Whether a web_search query is a real search: at most [`MAX_QUERY_WORDS`] words and not a command to create
/// something (`isSearchQuery` in system-tools.ts).
pub fn is_search_query(q: &str) -> bool {
    let t = trim(q);
    let words = t.split(|c: char| kesher_base::js::js_space(c)).filter(|w| !w.is_empty()).count();
    words <= MAX_QUERY_WORDS && !command_start(t)
}

fn command_start(t: &str) -> bool {
    static COMMAND: OnceLock<RegexMatcher> = OnceLock::new();
    let re = COMMAND.get_or_init(|| {
        pattern(
            r"^(?:(?:please|pls){S}+)?(?:create|make|write|generate|draw|compose|design|build|produce)(?!\p{L})|^(?:תיצור|צור|תעשה|עשה|תכתוב|כתוב|תצייר|צייר|תכין|הכן|תבנה|בנה|תלחין|תחבר)(?![א-ת])",
            true,
        )
    });
    found(re, t)
}

/// The words the user typed, without the "[Unity project: …]" header a project adds (conversations.ts).
pub fn typed_words(text: &str) -> String {
    let stripped = strip_header(text);
    trim(&one_space(stripped)).to_string()
}

fn strip_header(text: &str) -> &str {
    let mut chars = text.char_indices();
    let mut at = 0usize;
    while let Some((i, c)) = chars.next() {
        if !kesher_base::js::js_space(c) {
            at = i;
            break;
        }
        at = i + c.len_utf8();
    }
    if text[at..].chars().next() != Some('[') {
        return text;
    }
    let mut count = 0usize;
    for (i, c) in text[at + 1..].char_indices() {
        if c == ']' {
            let after = at + 1 + i + 1;
            let mut end = after;
            for (j, ch) in text[after..].char_indices() {
                if !kesher_base::js::js_space(ch) {
                    end = after + j;
                    break;
                }
                end = after + j + ch.len_utf8();
            }
            return &text[end..];
        }
        if c == '\n' || count > 300 {
            return text;
        }
        count += 1;
    }
    text
}

/// Whether the message is about a project the user attached (`aboutProject` in conversations.ts).
pub fn about_project(text: &str) -> bool {
    static ABOUT: OnceLock<RegexMatcher> = OnceLock::new();
    let re = ABOUT.get_or_init(|| pattern(r"^\s*\[[^\]\n]{0,40}project:", true));
    found(re, text)
}

/// The pre-search decision: the typed words when the web is searched first, else `None` (conversations.ts).
/// A guest never searches. The words are the first 200 UTF-16 units of the typed words, as in the TypeScript.
pub fn pre_search(text: &str, web: bool, guest: bool) -> Option<String> {
    if guest || !web {
        return None;
    }
    let typed = typed_words(text);
    if about_project(text) || asks_to_browse(&typed) {
        return None;
    }
    let head = head(&typed, 200);
    if is_search_query(head) {
        Some(head.to_string())
    } else {
        None
    }
}
