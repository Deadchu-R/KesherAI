//! The pure parts of `core/notify.ts`: the download note, an ask's buttons and risk, and the short texts.

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js;

use crate::agent_rules::RiskVerdict;
use crate::approval_grants::high_risk_ask;
use crate::ask_note::{ask_label, ask_question_line, redact, AskAction, MAX_ASK_BUTTONS};
use crate::engines::js::truthy;
use crate::helper_model::to_fixed1;
use crate::json::Value;
use crate::update_guard::{bi, UiLang};

/// Downloads smaller than this (200 MB) end quietly.
pub const BIG_DOWNLOAD_BYTES: f64 = 200.0 * 1024.0 * 1024.0;
/// How long a scheduled run's excerpt is.
pub const SCHEDULED_EXCERPT_CHARS: usize = 120;
/// The watch test's ids start so (`watch-notify-test.ts`).
pub const WATCH_TEST_PREFIX: &str = "watchtest-";

pub(super) fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `{ ...o, key: value }`: a member that is there keeps its place.
pub(super) fn set(object: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = object {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

pub(super) fn strings(values: &[&str]) -> Value {
    Value::Arr(values.iter().map(|v| Value::text(*v)).collect())
}

/// `downloadNote`: the note of a big download that ended, or none.
pub fn download_note(job: &Value, lang: Option<UiLang>) -> Option<Value> {
    let text = |key: &str| job.get(key).and_then(Value::as_str);
    let status = text("status").filter(|s| matches!(*s, "done" | "failed"))?;
    let size = job.get("total").and_then(Value::as_f64).or_else(|| job.get("received").and_then(Value::as_f64))?;
    if size < BIG_DOWNLOAD_BYTES {
        return None;
    }
    let label = text("label").unwrap_or("");
    let name = Some(js::trim(label.rsplit(['\\', '/', '·']).next().unwrap_or(label))).filter(|n| !n.is_empty()).unwrap_or(label);
    if status == "done" {
        return Some(object(vec![
            ("title", Value::Str(format!("{}: {name}", bi(lang, "ההורדה הסתיימה", "Download finished")))),
            ("body", Value::Str(format!("{} GB", to_fixed1(size / (1024.0 * 1024.0 * 1024.0))))),
            ("path", Value::text("#/models")),
            ("tags", strings(&["inbox_tray"])),
        ]));
    }
    let why = match text("errorKind") {
        Some("disk-full") => Some(("אין מקום בדיסק", "disk full")),
        Some("auth") => Some(("צריך טוקן של Hugging Face", "token needed")),
        Some("network") => Some(("החיבור נקטע", "connection lost")),
        Some("changed") => Some(("הקובץ השתנה באתר", "file changed")),
        _ => None,
    };
    let cause = why.map_or_else(String::new, |(he, en)| format!(" — {}", bi(lang, he, en)));
    let error = js::head(text("error").unwrap_or(""), 200);
    let body = if error.is_empty() { bi(lang, "פתחו את KesherAI כדי לנסות שוב", "Open KesherAI to try again.") } else { error.to_string() };
    Some(object(vec![
        ("title", Value::Str(format!("{}: {name}{cause}", bi(lang, "ההורדה נכשלה", "Download failed")))),
        ("body", Value::Str(body)),
        ("path", Value::text("#/models")),
        ("tags", strings(&["warning"])),
        ("priority", Value::number(4.0)),
    ]))
}

/// One button of an ask.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Button {
    pub label: String,
    pub action: AskAction,
}

fn button(label: &str, action: AskAction) -> Button {
    Button { label: label.to_string(), action }
}

fn label(key: &str, lang: Option<&str>) -> &'static str {
    ask_label(key, lang).unwrap_or_default()
}

/// `chatAskButtons`: the buttons of a chat's approval card or `ask_user` question. `home` is the home folder, taken
/// out of the labels.
pub fn chat_ask_buttons(chat: &str, event: &Value, lang: Option<&str>, home: &str) -> Vec<Button> {
    let text = |key: &str| event.get(key).and_then(Value::as_str);
    let is = |key: &str| event.get(key).is_some_and(truthy);
    if text("type") == Some("approval_request") {
        let request = text("requestId").unwrap_or_default();
        let decide = |allow| AskAction::QuickApprove { conv_id: chat.into(), request_id: request.into(), allow };
        return vec![button(label("approve", lang), decide(true)), button(label("deny", lang), decide(false))];
    }
    let question = text("questionId").unwrap_or_default();
    let answer = |text: &str, label: &str| button(label, AskAction::QuickAnswer { conv_id: chat.into(), question_id: question.into(), text: text.into() });
    if text("kind") == Some("signin") {
        return vec![answer("continue", label("continue", lang)), answer("cancel", label("cancel", lang))];
    }
    let options = match event.get("options") {
        Some(Value::Arr(o)) if !o.is_empty() && o.len() <= MAX_ASK_BUTTONS => o,
        _ => return Vec::new(),
    };
    if is("kind") || matches!(event.get("items"), Some(Value::Arr(i)) if !i.is_empty()) {
        return Vec::new();
    }
    options
        .iter()
        .filter_map(Value::as_str)
        .map(|o| {
            let line = ask_question_line(o, home);
            let short = js::head(&line, 40);
            answer(o, if short.is_empty() { "…" } else { short })
        })
        .collect()
}

/// `inboxAskButtons`: Run and Not now.
pub fn inbox_ask_buttons(request: &str, lang: Option<&str>) -> Vec<Button> {
    vec![
        button(label("run", lang), AskAction::QuickRun { request_id: request.into() }),
        button(label("notNow", lang), AskAction::QuickCancel { request_id: request.into() }),
    ]
}

/// `askRisk`: a question is never high.
pub fn ask_risk_high(event: &Value) -> bool {
    event.get("type").and_then(Value::as_str) == Some("approval_request") && high_risk_ask(event)
}

/// The buttons that say yes: off a watch for a high-risk ask, and gone when only the computer may say yes.
pub(super) fn says_yes(action: &AskAction) -> bool {
    match action {
        AskAction::QuickApprove { allow, .. } => *allow,
        AskAction::QuickAnswer { text, .. } => text != "cancel",
        other => matches!(other, AskAction::QuickRun { .. }),
    }
}

/// `approvalSummary` of `agent/desktop-risk.ts`: at most 80 characters.
pub(super) fn approval_summary(verdict: &RiskVerdict, what: &str) -> String {
    let level = verdict.level.name();
    let head = if verdict.blocked { format!("{level} (desktop only): ") } else { format!("{level}: ") };
    let line = head + js::trim(&js::one_space(what));
    if line.chars().count() <= 80 {
        return line;
    }
    format!("{}…", line.chars().take(79).collect::<String>())
}

/// A token count in a few characters: 950, 12.3k, 250k, 1.2M.
pub fn tokens(n: f64) -> String {
    if n < 1000.0 {
        format!("{n}")
    } else if n >= 1_000_000.0 {
        format!("{}M", to_fixed1(n / 1_000_000.0))
    } else if n < 100_000.0 {
        format!("{}k", to_fixed1(n / 1000.0))
    } else {
        format!("{}k", (n / 1000.0 + 0.5).floor())
    }
}

/// Where a helper's notification opens.
pub fn helper_path(chat: &str, id: &str) -> String {
    format!("#/c/{chat}/h/{id}")
}

/// `isInboxRunTitle`: a task-inbox agent run's chat.
pub fn is_inbox_run_title(title: &str) -> bool {
    ["◈ OpenCode Go · ", "👻 GhostCLI · ", "✧ Gemini code · "].iter().any(|mark| title.starts_with(mark))
}

pub(super) fn minutes(ms: f64, he: bool) -> String {
    let round = |x: f64| (x + 0.5).floor();
    let m = round(ms / 60_000.0);
    if m < 1.0 {
        format!("{}{}", round(ms / 1000.0), if he { " שניות" } else { " s" })
    } else if m < 60.0 {
        format!("{m}{}", if he { " דק׳" } else { " min" })
    } else {
        let (h, rest) = ((m / 60.0).floor(), m % 60.0);
        if he {
            format!("{h} שע׳ {rest} דק׳")
        } else {
            format!("{h} h {rest} min")
        }
    }
}

pub(super) fn is_hebrew(text: &str) -> bool {
    text.chars().any(|c| ('\u{590}'..='\u{5ff}').contains(&c))
}

fn without(matcher: &RegexMatcher, text: &str, with: &str) -> String {
    let (mut out, mut done) = (String::new(), 0);
    let _ = matcher.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[done..m.start()]);
        out.push_str(with);
        done = m.end();
        true
    });
    out.push_str(&text[done..]);
    out
}

/// `resultExcerpt` of `core/result-excerpt.ts`: a short, safe part of an answer.
pub fn result_excerpt(text: &str, home: &str, max: usize) -> String {
    static PATTERNS: OnceLock<[RegexMatcher; 3]> = OnceLock::new();
    let [code, path, marks] = PATTERNS.get_or_init(|| {
        [
            js::pattern(r"```[\s\S]*?```", false),
            js::pattern(r#"(?:[A-Za-z]:[\\/]|\\\\|~/|/(?:home|Users|root|etc|var|tmp|mnt|opt|usr)/)[^{S}"'`)\]]*"#, false),
            js::pattern(r"[#*_`>|]+", false),
        ]
    });
    let t = without(code, &redact(text, home), " ");
    let t = without(marks, &without(path, &t, "…"), "");
    let t = js::one_space(&t);
    let t = js::trim(&t);
    if js::len(t) <= max {
        return t.to_string();
    }
    let mut cut = js::head(t, max.saturating_sub(1));
    if let Some(space) = cut.rfind(' ').filter(|at| js::len(&cut[..*at]) as f64 > max as f64 * 0.6) {
        cut = &cut[..space];
    }
    format!("{}…", cut.trim_end_matches(js::js_space))
}
