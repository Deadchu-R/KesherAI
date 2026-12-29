//! Pure research queue refill rules.

use grep_matcher::Matcher;
use kesher_base::js::{found, head, len, one_space, pattern, trim};

/// Thresholds for checking and filling the research queue.
pub struct RefillLimits {
    pub low: f64,
    pub fill: f64,
    pub daily_cap: f64,
    pub every_ms: f64,
    pub done_days: f64,
}

pub const REFILL: RefillLimits =
    RefillLimits { low: 4.0, fill: 6.0, daily_cap: 8.0, every_ms: 3_600_000.0, done_days: 30.0 };
pub const NEXT_REF: &str = "research-next";
pub const LOOK_AHEAD: usize = 3;

// Keep the owner-name filter from the TypeScript without storing the name as text.
const PRIVATE: &str = r"[A-Za-z]:[\\/]|(?:^|{S})[~/](?:home|Users|mnt|sessions){B}|\\Users\\|[A-Za-z0-9_.+-]{1,254}@[A-Za-z0-9_-]+\.[A-Za-z0-9_.]+|{B}\x52\x6f\x65\x65{B}|https?://(?:localhost|127\.|192\.168\.|10\.)";

/// Removes work-list markup and discards short or private topics.
pub fn clean_topic(text: &str) -> String {
    let text = text.replace("**", "").replace(['✅', '⬜', '🔨'], "");
    let text = replace(
        &text,
        r"\((?:[^()]*{B}(?:research first|\x52\x6f\x65\x65|inbox|r-[0-9]{8}|c-[0-9]{8}|[0-9]{1,2}\.[0-9]{1,2}){B}[^()]*)\)",
        true,
        "",
    );
    let text = replace(&text, r"{B}(?:research first|not built){B}", true, "");
    let text = one_space(&text);
    let mut tidy = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if matches!(ch, ',' | ':' | ';' | '.') && matches!(chars.peek(), None | Some(' ')) && tidy.ends_with(' ') {
            tidy.pop();
        }
        tidy.push(ch);
    }
    let tidy = tidy.trim_start_matches([' ', ',', ':', ';', '.', '—', '-']);
    let tidy = tidy.trim_end_matches([' ', ',', ':', ';', '—', '-']);
    let topic = head(trim(tidy), 300);
    if len(topic) < 8 || found(&pattern(PRIVATE, true), topic) {
        String::new()
    } else {
        topic.to_owned()
    }
}

fn replace(text: &str, regex: &str, ignore_case: bool, replacement: &str) -> String {
    let mut out = Vec::new();
    pattern(regex, ignore_case)
        .replace_all(text.as_bytes(), replacement.as_bytes(), &mut out)
        .expect("a fixed pattern runs");
    String::from_utf8(out).expect("replacement preserves UTF-8")
}
