//! Gemini reader, part 2 (MD-18): run limits, chat titles and the chats of a page, as
//! `packages/core/src/gemini-reader.ts` has them: change both together. Library only, nothing calls it yet.

use std::collections::HashSet;
use std::sync::LazyLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};

use crate::net::url::Url;

pub const MAX_PLAIN_PROBES_PER_RUN: usize = 5;
pub const SEEN_STOP: usize = 3;
pub const PROBE_DELAY_MS: u64 = 1500;
pub const LOAD_WAIT_MS: u64 = 1000;
pub const MAX_WAITING_PROMPTS: usize = 150;
pub const GEMINI_HOME: &str = "https://gemini.google.com/app";

/// The button that opens Gemini's collapsed sidebar.
pub static MENU_BUTTON: LazyLock<RegexMatcher> = LazyLock::new(|| {
    pattern(r"^(?:main menu|expand menu|open menu|show menu|open sidebar|expand sidebar|menu|תפריט ראשי|הרחבת התפריט|הרחב(?:ת)? (?:את )?התפריט|פתיחת התפריט|פתח(?:ת)? (?:את )?התפריט|תפריט)$", true)
});
/// The control under the chat list that loads older chats.
pub static MORE_CHATS: LazyLock<RegexMatcher> = LazyLock::new(|| {
    pattern(r"^(?:show more|show more chats|more chats|הצגת עוד|הצג עוד|עוד צ'אטים|הצגת צ'אטים נוספים)$", true)
});
static ID_TITLE: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^kesherai#((?-u:\d){1,6})(?:{S}+(.*))?$", true));
static PLAN_WORD: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^plan(?:{B}|$)", true));
static NOT_CHATS: LazyLock<RegexMatcher> = LazyLock::new(|| {
    pattern(r"^(?:scheduled|scheduled-actions|settings|gems?|apps|activity|saved-info|extensions|library|explore|new|discover)$", true)
});

/// Direction marks out, spaces made one, ends trimmed.
pub(crate) fn strip(s: &str) -> String {
    let kept: String = s.chars().filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')).collect();
    js::trim(&js::one_space(&kept)).to_owned()
}

/// Whether a chat's title starts with a prefix; an empty prefix matches nothing.
pub fn has_prefix(title: &str, prefix: &str) -> bool {
    let prefix = strip(prefix).to_lowercase();
    !prefix.is_empty() && strip(title).to_lowercase().starts_with(&prefix)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChatKind {
    pub plan: bool,
    /// The prompt's id, for a generator title.
    pub id: Option<u32>,
}

/// What a chat is for, by its title.
pub fn chat_kind(title: &str, prefix: &str, plan_on: bool, plan_prefix: &str) -> Option<ChatKind> {
    let stripped = strip(title);
    let mut caps = ID_TITLE.new_captures().expect("captures");
    if ID_TITLE.captures(stripped.as_bytes(), &mut caps).expect("a fixed pattern matches") {
        let group = |i| caps.get(i).map_or("", |m| &stripped[m.start()..m.end()]);
        let plan = PLAN_WORD.is_match(group(2).as_bytes()).expect("a fixed pattern matches");
        return (!plan || plan_on).then(|| ChatKind { plan, id: group(1).parse().ok() });
    }
    if has_prefix(title, prefix) {
        return Some(ChatKind { plan: false, id: None });
    }
    (plan_on && has_prefix(title, plan_prefix) && !has_prefix(prefix, plan_prefix)).then_some(ChatKind { plan: true, id: None })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GeminiChat {
    pub id: String,
    pub title: String,
    pub url: String,
}

/// The label and address of a `N: link "label" → href` element line (site-read.ts `pageLinks`).
pub(crate) fn page_link(line: &str) -> Option<(&str, &str)> {
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let rest = line[digits..].strip_prefix(": link \"")?;
    let (label, href) = rest.rsplit_once("\" → ")?;
    let one_word = !href.is_empty() && !href.chars().any(|c| c.is_whitespace() || c == '\u{feff}');
    // JavaScript's `.` stops at a line end.
    (one_word && !label.contains(['\n', '\r', '\u{2028}', '\u{2029}'])).then_some((label, href))
}

/// The chats of a Gemini page read: its links to `/app/<id>`, once each, in page order.
pub fn parse_chats(elements: &[String]) -> Vec<GeminiChat> {
    let home = Url::parse(GEMINI_HOME).expect("a fixed address");
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (label, href) in elements.iter().filter_map(|line| page_link(line)) {
        let Some(url) = home.join(href) else { continue };
        let path = url.path.split('?').next().unwrap_or_default();
        let Some(id) = path.strip_prefix("/app/") else { continue };
        let plain = (6..=80).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if url.host != "gemini.google.com" || !plain || NOT_CHATS.is_match(id.as_bytes()).expect("a fixed pattern matches") || seen.contains(id) {
            continue;
        }
        let title = strip(label);
        if title.is_empty() {
            continue;
        }
        seen.insert(id.to_owned());
        out.push(GeminiChat { id: id.to_owned(), title: js::head(&title, 200).to_owned(), url: format!("{GEMINI_HOME}/{id}") });
    }
    out
}
