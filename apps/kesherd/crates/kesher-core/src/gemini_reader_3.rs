//! Gemini reader, part 3 (MD-19): what a page read says about sign-in, buttons and the chat's own message, as
//! `packages/core/src/gemini-reader.ts` has them: change both together. Library only, nothing calls it yet.

use std::collections::HashSet;
use std::sync::LazyLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};

use crate::gemini_reader_2::{chat_kind, parse_chats, strip, ChatKind, GeminiChat};

pub const RESEARCH_DOC: &str = "[Research document]";

macro_rules! fixed {
    ($vis:vis $name:ident, $source:expr) => {
        $vis static $name: LazyLock<RegexMatcher> = LazyLock::new(|| pattern($source, true));
    };
}

/// The "Recent" header that folds the chat list.
pub static RECENT_HEADER: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^(?:recent|recent chats|אחרונים|לאחרונה|צ'אטים אחרונים)$", true));
fixed!(pub EXPAND_TEXT, r"^(?:show more|expand|expand text|show full text|הצגת עוד|הצג עוד|הרחבה|הרחב|הצגת הטקסט המלא)$");
fixed!(pub OPEN_REPORT, r"^(?:open|open report|open document|show report|view report|פתיחה|פתח|פתיחת הדוח|הצגת הדוח)$");
fixed!(ACCOUNT, r#"^(?-u:\d)+: (?:link|button) "(?:google account|חשבון google){B}"#);
fixed!(SIGN_IN, r"^(?:sign in|log in|התחבר(?:ות)?|כניסה|היכנס)$");
fixed!(ACCOUNTS_URL, r"^https://accounts\.google\.com/");
fixed!(pub(crate) BUTTON, r#"^((?-u:\d)+): button "([^\n\r\x{2028}\x{2029}]*?)""#);
fixed!(NAMED, r#"^(?-u:\d)+: (?:link|button) "([^\n\r\x{2028}\x{2029}]*?)""#);
static CHAT_LINK: LazyLock<RegexMatcher> = LazyLock::new(|| {
    pattern(r#"^((?-u:\d)+): link "[^\n\r\x{2028}\x{2029}]*" → https://gemini\.google\.com/app/((?-u:[\w-])+)(?:[?#][^\s\x{FEFF}]*)?$"#, false)
});
fixed!(YOU_SAID, r"^(?:you said|אמרת)$");
fixed!(ECHO, r"^(?:you said|אמרת){S}*:?{S}+");
fixed!(ANSWER_START, r"^(?:gemini said|gemini אמר|show thinking|הצגת תהליך החשיבה|הצג את תהליך החשיבה)$");
fixed!(SCHEDULE, r"^schedule this task:");
fixed!(TOOL_CHIP, r"^(?:deep research|מחקר מעמיק|canvas|קנבס)$");
fixed!(STOP_BUTTON, r#"^(?-u:\d)+: button "(?:stop response|stop generating|עצירת התשובה|עצירת התגובה|עצור)""#);

pub(crate) fn is(re: &RegexMatcher, text: &str) -> bool {
    re.is_match(text.as_bytes()).expect("a fixed pattern matches")
}

pub(crate) fn groups<'a>(re: &RegexMatcher, text: &'a str) -> Option<[&'a str; 2]> {
    let mut caps = re.new_captures().expect("captures");
    let found = re.captures(text.as_bytes(), &mut caps).expect("a fixed pattern matches");
    found.then(|| [1, 2].map(|i| caps.get(i).map_or("", |m| &text[m.start()..m.end()])))
}

/// The ref of the first button whose name matches.
pub fn find_button(elements: &[String], name: &RegexMatcher) -> Option<u64> {
    elements.iter().filter_map(|l| groups(&BUTTON, l)).find(|[_, label]| is(name, &strip(label))).and_then(|[n, _]| n.parse().ok())
}

/// The ref of the sidebar link to one chat.
pub fn chat_link_ref(elements: &[String], id: &str) -> Option<u64> {
    elements.iter().filter_map(|l| groups(&CHAT_LINK, l)).find(|[_, found]| *found == id).and_then(|[n, _]| n.parse().ok())
}

pub fn account_seen(elements: &[String]) -> bool {
    elements.iter().any(|l| is(&ACCOUNT, l))
}

pub fn signed_out(url: &str, elements: &[String], chats: &[GeminiChat]) -> bool {
    if is(&ACCOUNTS_URL, url) {
        return true;
    }
    chats.is_empty() && elements.iter().filter_map(|l| groups(&NAMED, l)).any(|[label, _]| is(&SIGN_IN, &strip(label)))
}

/// The settings `message_kind` reads titles by.
pub struct Prefixes<'a> {
    pub prefix: &'a str,
    pub plan_on: bool,
    pub plan_prefix: &'a str,
}

impl Prefixes<'_> {
    fn kind(&self, line: &str) -> Option<ChatKind> {
        chat_kind(line, self.prefix, self.plan_on, self.plan_prefix)
    }
}

pub(crate) fn turn_end(line: &str) -> bool {
    is(&ANSWER_START, line) || is(&YOU_SAID, line) || line == RESEARCH_DOC
}

/// The kind of a chat by its first message, with the line that told it (200 units).
pub fn message_kind(text: &str, elements: &[String], s: &Prefixes, strict: bool) -> Option<(ChatKind, String)> {
    let lines: Vec<String> = text.split('\n').map(strip).filter(|l| !l.is_empty()).collect();
    let title = |l: &str| js::head(l, 200).to_owned();
    let mut block: Vec<String>;
    if let Some(at) = lines.iter().position(|l| is(&YOU_SAID, l)) {
        let end = lines.iter().enumerate().position(|(i, l)| i > at && turn_end(l)).unwrap_or(lines.len());
        block = lines[at + 1..end]
            .iter()
            .filter(|l| !is(&TOOL_CHIP, l))
            .take(3)
            .map(|l| {
                let echo = ECHO.find(l.as_bytes()).expect("a fixed pattern matches");
                strip(&l[echo.map_or(0, |m| m.end())..])
            })
            .collect();
        if strict {
            let mut first = block.first().cloned().unwrap_or_default();
            if let Some(m) = SCHEDULE.find(first.as_bytes()).expect("a fixed pattern matches") {
                let rest = strip(&first[m.end()..]);
                first = if !rest.is_empty() && s.kind(&rest).is_some() { rest } else { block.get(1).cloned().unwrap_or_default() };
            }
            return s.kind(&first).map(|k| (k, title(&first)));
        }
    } else if strict {
        return None;
    } else {
        // Without the label: sidebar titles are links, the message is not.
        let labels: HashSet<String> = parse_chats(elements).iter().map(|c| c.title.to_lowercase()).collect();
        let from = lines.iter().position(|l| !labels.contains(&js::head(l, 200).to_lowercase()) && (is(&SCHEDULE, l) || s.kind(l).is_some()));
        block = from.map_or_else(Vec::new, |from| lines[from..].iter().take(3).cloned().collect());
    }
    // A leading schedule line is skipped; one with the start on the same line still counts from "KesherAI".
    if block.first().is_some_and(|first| is(&SCHEDULE, first)) {
        let first = block.remove(0);
        if let Some(k) = first.to_ascii_lowercase().find("kesherai").filter(|k| *k > 0) {
            block.insert(0, first[k..].to_owned());
        }
    }
    block.iter().find_map(|l| s.kind(l).map(|k| (k, title(l))))
}

pub fn still_writing(elements: &[String]) -> bool {
    elements.iter().any(|l| is(&STOP_BUTTON, l))
}

/// The text of the research document a page holds, or nothing.
pub fn research_document(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    match lines.iter().position(|l| strip(l) == RESEARCH_DOC) {
        Some(at) => js::trim(&lines[at + 1..].join("\n")).to_owned(),
        None => String::new(),
    }
}
