//! Gemini reader, part 4 (MD-20): whether a chat is ready and loaded, its latest answer and its messages, as
//! `packages/core/src/gemini-reader.ts` has them: change both together. It also holds `answerBlocks`, `hashText` and
//! `scrub` of part 5, which these need. Library only, nothing calls it yet.

use std::collections::HashSet;
use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};

use crate::gemini_reader::{MAX_TEXT, MIN_TEXT};
use crate::gemini_reader_2::{parse_chats, strip};
use crate::gemini_reader_3::{groups, is, message_kind, research_document, still_writing, turn_end, Prefixes, BUTTON, RESEARCH_DOC};
use crate::net::url::Url;

static YOU_SAID: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^(?:you said|אמרת)$", true));
static ANSWER_START: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^(?:gemini said|gemini אמר|show thinking|הצגת תהליך החשיבה|הצג את תהליך החשיבה)$", true));
static START_RESEARCH: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^(?:start research|התחלת (?:ה)?מחקר|התחל(?:ת)? (?:את ה)?מחקר)$", true));
static SCHEDULED: LazyLock<RegexMatcher> =
    LazyLock::new(|| pattern(r"{B}(?:scheduled|schedule|i'll (?:run|send|do|research)|will run (?:every|daily|weekly|each)){B}|תזמנתי|תוזמנ|מתוזמנ", true));
// JavaScript's `m` flag starts a line after any of its four line ends.
static TASKS_HEAD: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"(?:\A|[\n\r\x{2028}\x{2029}]){S}*(?:tasks|משימות){S}*:", true));
static HEADING: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"(?:\A|[\n\r\x{2028}\x{2029}])#{1,3}{S}", false));
static EMAIL: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"(?-u:[\w.+-]){1,254}@(?-u:[\w-])+(?:\.(?-u:[\w-])+)+", false));
static HOME_PATH: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"(?:[A-Za-z]:\\Users\\|/Users/|/home/)[^\\/\s\x{FEFF}]+", false));

/// What was read from a page.
#[derive(Debug, Clone, Default)]
pub struct Page {
    pub url: String,
    pub text: String,
    pub elements: Vec<String>,
}

fn replace_all(re: &RegexMatcher, text: &str, with: &str) -> String {
    let mut out = String::new();
    let mut at = 0;
    re.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[at..m.start()]);
        out.push_str(with);
        at = m.end();
        true
    })
    .expect("a fixed pattern matches");
    out.push_str(&text[at..]);
    out
}

/// Takes email addresses and home folder names out.
pub fn scrub(text: &str) -> String {
    replace_all(&HOME_PATH, &replace_all(&EMAIL, text, "[email]"), "~")
}

/// The SHA-1 of a text, in hex.
pub fn hash_text(text: &str) -> String {
    crate::websocket::sha1(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn lines(text: &str) -> Vec<String> {
    text.split('\n').map(strip).filter(|l| !l.is_empty()).collect()
}

/// The lines of the page without the sidebar's chat titles.
fn conversation(page: &Page) -> Vec<String> {
    let labels: HashSet<String> = parse_chats(&page.elements).iter().map(|c| c.title.to_lowercase()).collect();
    lines(&page.text).into_iter().filter(|l| !labels.contains(&js::head(l, 200).to_lowercase())).collect()
}

/// Gemini's answers, one text each.
pub fn answer_blocks(page: &Page) -> Vec<String> {
    let mut out = Vec::new();
    let mut current: Option<Vec<String>> = None;
    let mut close = |block: &mut Option<Vec<String>>| {
        if let Some(block) = block.take().filter(|b| !b.is_empty()) {
            out.push(block.join("\n"));
        }
    };
    for line in conversation(page) {
        // The research document after the conversation is not one of its answers.
        if line == RESEARCH_DOC {
            break;
        }
        if is(&YOU_SAID, &line) {
            close(&mut current);
        } else if is(&ANSWER_START, &line) {
            close(&mut current);
            current = Some(Vec::new());
        } else if let Some(block) = current.as_mut() {
            block.push(line);
        }
    }
    close(&mut current);
    out
}

fn starts_research(answer: &str) -> bool {
    answer.split('\n').any(|l| is(&START_RESEARCH, l))
}

pub fn deep_research_seen(page: &Page) -> bool {
    page.elements.iter().filter_map(|l| groups(&BUTTON, l)).any(|[_, label]| is(&START_RESEARCH, &strip(label))) || answer_blocks(page).iter().any(|a| starts_research(a))
}

pub fn deep_research_pending(page: &Page) -> bool {
    if !deep_research_seen(page) || js::len(&research_document(&page.text)) >= MIN_TEXT {
        return false;
    }
    let last = answer_blocks(page).pop().unwrap_or_default();
    starts_research(&last) || js::len(&last) < 3000
}

pub fn not_ready_yet(page: &Page) -> bool {
    still_writing(&page.elements) || deep_research_pending(page)
}

/// The messages the person wrote.
pub fn user_messages(page: &Page) -> Vec<String> {
    let lines = lines(&page.text);
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if is(&YOU_SAID, line) {
            let end = lines.iter().enumerate().position(|(j, l)| j > i && turn_end(l)).unwrap_or(lines.len());
            out.push(lines[i + 1..end].join("\n"));
        }
    }
    out
}

pub fn first_user_message(page: &Page) -> String {
    user_messages(page).into_iter().next().unwrap_or_default()
}

pub fn page_hash(page: &Page) -> String {
    hash_text(js::head(&scrub(&page.text), MAX_TEXT))
}

/// Whether an address is that of a chat. An address [`Url`] will not read is not.
pub fn chat_path_ok(url: &str, id: &str) -> bool {
    let Some(url) = Url::parse(url) else { return false };
    let path = url.path.split('?').next().unwrap_or_default().trim_end_matches('/');
    if path == format!("/app/{id}") {
        return true;
    }
    let plain: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
    path.strip_prefix("/u/")
        .and_then(|rest| rest.split_once('/'))
        .is_some_and(|(n, rest)| (1..=2).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()) && rest == format!("app/{plain}"))
}

pub fn chat_loaded(page: &Page, id: &str, before: Option<&Page>) -> bool {
    if !chat_path_ok(&page.url, id) || js::len(&strip(&page.text)) < 20 {
        return false;
    }
    let Some(before) = before else { return true };
    if page_hash(page) == page_hash(before) {
        return false;
    }
    let was = first_user_message(before);
    let now = first_user_message(page);
    was.is_empty() || (!now.is_empty() && now != was)
}

pub fn latest_answer(page: &Page, first_line: &str) -> String {
    let document = research_document(&page.text);
    if !document.is_empty() {
        return document;
    }
    let lines = conversation(page);
    let first = strip(first_line);
    let at = lines.iter().rposition(|l| is(&ANSWER_START, l)).or_else(|| lines.iter().position(|l| *l == first));
    lines[at.map_or(0, |at| at + 1)..].join("\n")
}

pub fn schedule_confirmation(answer: &str) -> bool {
    js::len(answer) < 1500 && is(&SCHEDULED, answer) && !is(&TASKS_HEAD, answer) && !is(&HEADING, answer)
}

pub fn mixed_conversations(page: &Page, s: &Prefixes) -> bool {
    let titles: HashSet<String> = user_messages(page)
        .iter()
        .filter_map(|m| message_kind(&format!("You said\n{m}"), &page.elements, s, false))
        .map(|(_, title)| title.to_lowercase())
        .collect();
    titles.len() > 1
}
