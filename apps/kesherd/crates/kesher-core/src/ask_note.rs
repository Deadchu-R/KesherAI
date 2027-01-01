//! Ask notifications: `core/ask-note.ts`. Library only: nothing calls it. The question line that is safe to show on the
//! user's own devices, the button labels, and the one-time codes behind the buttons: 24 bytes of the system's random
//! source, 15 minutes at most, one use, and one use voids the ask's other buttons.
//!
//! Where it differs: the caller passes the time and the home folder, and a time limit that is not a number gives the full
//! 15 minutes, where the TypeScript's code would never expire.

use std::sync::OnceLock;

use aws_lc_rs::rand;
use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use crate::json::Value;
use crate::websocket::base64;
use kesher_base::js;

/// How long a button works.
pub const ASK_CODE_MS: f64 = 15.0 * 60_000.0;
/// Most buttons a notification shows.
pub const MAX_ASK_BUTTONS: usize = 3;
const QUESTION_CHARS: usize = 120;

/// The text a second tap on a used button gets back.
pub const ALREADY_ANSWERED: &str = "כבר נענה / Already answered";

/// One fixed button label; anything but "en" is Hebrew. `None` for an unknown key.
pub fn ask_label(key: &str, lang: Option<&str>) -> Option<&'static str> {
    let (he, en) = match key {
        "run" => ("▶ הרץ", "▶ Run"),
        "notNow" => ("לא עכשיו", "Not now"),
        "approve" => ("אשר", "Approve"),
        "deny" => ("דחה", "Deny"),
        "continue" => ("המשך", "Continue"),
        "cancel" => ("בטל", "Cancel"),
        "stop" => ("עצור משימה", "Stop task"),
        _ => return None,
    };
    Some(if lang == Some("en") { en } else { he })
}

/// One fixed line of an ask notification; `None` for an unknown key.
pub fn ask_line(key: &str, lang: Option<&str>) -> Option<&'static str> {
    let (he, en) = match key {
        "waitingTitle" => ("מחכה לך", "Waiting for you"),
        "questionBody" => ("הסוכן שאל אותך שאלה.", "The agent asked you a question."),
        "needsApproval" => ("צריך את האישור שלך", "Needs your approval"),
        "signInNeeded" => ("צריך להתחבר", "Sign in needed"),
        "runTask" => ("להריץ את המשימה?", "Run this task?"),
        _ => return None,
    };
    Some(if lang == Some("en") { en } else { he })
}

/// JavaScript's white space, for a character class.
const SPACE: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

/// A match's group by number; "" when it did not take part.
type Group<'a> = dyn Fn(usize) -> String + 'a;

/// `text.replace(/source/g, …)`: `into` gets the groups and writes what replaces the match.
fn replace(matcher: &RegexMatcher, text: &str, into: &dyn Fn(&Group<'_>, &mut String)) -> String {
    let (mut out, mut done) = (String::new(), 0);
    let Ok(mut found) = matcher.new_captures() else { return text.to_string() };
    let _ = matcher.captures_iter(text.as_bytes(), &mut found, |caps| {
        let Some(all) = caps.get(0) else { return true };
        out.push_str(&text[done..all.start()]);
        into(&|i| caps.get(i).map_or_else(String::new, |m| text[m].to_string()), &mut out);
        done = all.end();
        true
    });
    out.push_str(&text[done..]);
    out
}

struct Patterns {
    short_key: RegexMatcher,
    long_key: RegexMatcher,
    named: RegexMatcher,
    address: RegexMatcher,
    email: RegexMatcher,
    path: RegexMatcher,
    run: RegexMatcher,
}

fn patterns() -> &'static Patterns {
    static ALL: OnceLock<Patterns> = OnceLock::new();
    ALL.get_or_init(|| {
        let p = |source: &str| js::pattern(&source.replace("{J}", SPACE), false);
        Patterns {
            short_key: p(r"{B}(sk|pk|rk)-[A-Za-z0-9_-]{8,}"),
            long_key: p(r"{B}(ghp|gho|ghu|ghs|github_pat|hf|xox[abp])_[A-Za-z0-9_]{8,}"),
            named: p(r#"{B}((?i-u:bearer|token|apikey|api_key|key|password|secret))([=: ]+)[^{J}&"']{4,}"#),
            address: p(r"(https?://)[^{J}/:@]+:[^{J}/@]+@"),
            email: p(r"[A-Za-z0-9_.+-]{1,254}@[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+"),
            path: p(r#"(^|[{J}"'`(=:])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|/(?:home|Users|root|mnt|media|var|etc|tmp|opt|srv|private)/)[^{J}"'`)]*"#),
            run: p(r"[A-Za-z0-9_-]+={0,2}"),
        }
    })
}

/// `redact` of `core/fault-log.ts`: keys, tokens, passwords in addresses and the home folder's path taken out.
pub(crate) fn redact(text: &str, home: &str) -> String {
    let p = patterns();
    let t = replace(&p.short_key, text, &|g, out| out.push_str(&format!("{}-…", g(1))));
    let t = replace(&p.long_key, &t, &|g, out| out.push_str(&format!("{}_…", g(1))));
    let t = replace(&p.named, &t, &|g, out| out.push_str(&format!("{}{}…", g(1), g(2))));
    let mut t = replace(&p.address, &t, &|g, out| out.push_str(&format!("{}…@", g(1))));
    if js::len(home) > 3 {
        t = t.replace(home, "~").replace(&home.replace('\\', "/"), "~");
    }
    js::head(&t, 2000).to_string()
}

/// A run of 32 or more letters, digits, `_` and `-` that holds a digit is a key or a token.
fn mask_long_runs(text: &str) -> String {
    replace(&patterns().run, text, &|g, out| {
        let all = g(0);
        let dashes = all.len() - all.trim_start_matches('-').len();
        let rest = &all[dashes..];
        let run = rest.trim_end_matches('=');
        if run.len() >= 32 && run.bytes().any(|b| b.is_ascii_digit()) {
            out.push_str(&all[..dashes]);
            out.push('…');
        } else {
            out.push_str(&all);
        }
    })
}

/// The question line of an ask: one line of at most 120 characters, with keys and tokens masked, the home folder as `~`,
/// and absolute paths and email addresses replaced by `…`.
pub fn ask_question_line(text: &str, home: &str) -> String {
    let p = patterns();
    let line = redact(&js::one_space(text), home);
    let line = replace(&p.email, &line, &|_, out| out.push('…'));
    let line = replace(&p.path, &line, &|g, out| out.push_str(&format!("{}…", g(1))));
    let line = mask_long_runs(&line);
    let line = js::trim(&line);
    if js::len(line) <= QUESTION_CHARS {
        return line.to_string();
    }
    format!("{}…", js::head(line, QUESTION_CHARS - 1).trim_end_matches(js::js_space))
}

/// What one button does when its code is used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AskAction {
    QuickRun { request_id: String },
    QuickCancel { request_id: String },
    QuickApprove { conv_id: String, request_id: String, allow: bool },
    QuickAnswer { conv_id: String, question_id: String, text: String },
    QuickStop { task_id: String },
}

fn decision(allow: bool) -> &'static str {
    if allow {
        "allow"
    } else {
        "deny"
    }
}

impl AskAction {
    /// The route its code works on.
    pub fn route(&self) -> &'static str {
        match self {
            AskAction::QuickRun { .. } => "quick-run",
            AskAction::QuickCancel { .. } => "quick-cancel",
            AskAction::QuickApprove { .. } => "quick-approve",
            AskAction::QuickAnswer { .. } => "quick-answer",
            AskAction::QuickStop { .. } => "quick-stop",
        }
    }

    /// The action as the app writes it.
    pub fn value(&self) -> Value {
        let mut out = vec![("route", self.route())];
        match self {
            AskAction::QuickRun { request_id } | AskAction::QuickCancel { request_id } => out.push(("requestId", request_id)),
            AskAction::QuickApprove { conv_id, request_id, allow } => out.extend([("convId", conv_id.as_str()), ("requestId", request_id), ("decision", decision(*allow))]),
            AskAction::QuickAnswer { conv_id, question_id, text } => out.extend([("convId", conv_id.as_str()), ("questionId", question_id), ("text", text)]),
            AskAction::QuickStop { task_id } => out.push(("taskId", task_id)),
        }
        Value::Obj(out.into_iter().map(|(k, v)| (k.to_string(), Value::text(v))).collect())
    }
}

/// The path a button POSTs to, relative to KesherAI's address.
pub fn ask_button_path(action: &AskAction, code: &str) -> String {
    let query = match action {
        AskAction::QuickApprove { allow, .. } => format!("?d={}", decision(*allow)),
        _ => String::new(),
    };
    format!("api/{}/{code}{query}", action.route())
}

/// What the answer log keeps of an ask.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AskMeta {
    /// The safe question line or title.
    pub title: Option<String>,
    /// A high-risk ask (its yes stays on the phone).
    pub high_risk: bool,
    /// The approval broker's signed challenge.
    pub challenge: Option<String>,
}

struct Code {
    code: String,
    group: String,
    action: AskAction,
    meta: Option<AskMeta>,
    expires: f64,
    used: bool,
}

/// What using a code gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AskTake {
    Action { action: AskAction, meta: Option<AskMeta> },
    /// Used before, or its ask was answered elsewhere.
    Answered,
    /// Unknown, too old, or not for this route or decision.
    Gone,
}

/// The one-time codes behind ask buttons. `now` is the time in milliseconds.
#[derive(Default)]
pub struct AskCodes {
    codes: Vec<Code>,
}

impl AskCodes {
    pub fn new() -> AskCodes {
        AskCodes::default()
    }

    /// New codes for one ask's buttons, one per action; an earlier ask of the group is voided first. `None`, and no code,
    /// when the system gives no random bytes.
    pub fn issue(&mut self, group: &str, actions: Vec<AskAction>, ms: f64, meta: Option<AskMeta>, now: f64) -> Option<Vec<String>> {
        self.codes.retain(|c| c.expires >= now);
        self.close(group);
        // Not `clamp`, which keeps a NaN: that code would never expire.
        #[allow(clippy::manual_clamp)]
        let expires = now + ms.min(ASK_CODE_MS).max(0.0);
        let mut new = Vec::new();
        for action in actions {
            let mut bytes = [0; 24];
            rand::fill(&mut bytes).ok()?;
            let code = base64(&bytes).replace('+', "-").replace('/', "_");
            new.push(Code { code, group: group.to_string(), action, meta: meta.clone(), expires, used: false });
        }
        let out = new.iter().map(|c| c.code.clone()).collect();
        self.codes.extend(new);
        Some(out)
    }

    /// Uses a code once, on its own route; `decision` is the `?d=` a quick-approve came with.
    pub fn take(&mut self, code: &str, route: &str, asked: Option<&str>, now: f64) -> AskTake {
        let Some(c) = self.codes.iter().find(|c| c.code == code).filter(|c| c.expires >= now && c.action.route() == route) else { return AskTake::Gone };
        if let (AskAction::QuickApprove { allow, .. }, Some(asked)) = (&c.action, asked) {
            if asked != decision(*allow) {
                return AskTake::Gone;
            }
        }
        if c.used {
            return AskTake::Answered;
        }
        let (group, action, meta) = (c.group.clone(), c.action.clone(), c.meta.clone());
        self.close(&group);
        AskTake::Action { action, meta }
    }

    /// The first unused code of an ask that works for at least `min_ms` more, and how long it still works.
    pub fn live(&self, group: &str, min_ms: f64, now: f64) -> Option<(String, f64)> {
        self.codes.iter().find(|c| c.group == group && !c.used && c.expires - now >= min_ms).map(|c| (c.code.clone(), c.expires - now))
    }

    /// Voids every code of an ask; whether any was unused.
    pub fn close(&mut self, group: &str) -> bool {
        let mut any = false;
        for c in self.codes.iter_mut().filter(|c| c.group == group && !c.used) {
            c.used = true;
            any = true;
        }
        any
    }
}

/// What an inbox ask's buttons need of the task inbox. An `Err` is why it did not run.
pub trait InboxAnswers {
    fn answer_message(&mut self, request_id: &str, allow: bool, by: &str) -> Result<bool, String>;
    fn answer_run(&mut self, request_id: &str, allow: bool, by: &str) -> Result<bool, String>;
}

/// The answer path of Run / Not now: a chat's message ask first, else the task's ask. A Run that cannot start still used
/// the ask, and `failed` tells the user why.
pub fn inbox_run_answer(inbox: &mut dyn InboxAnswers, failed: &mut dyn FnMut(&str), request_id: &str, allow: bool, by: &str) -> Result<bool, String> {
    if inbox.answer_message(request_id, allow, by)? {
        return Ok(true);
    }
    Ok(inbox.answer_run(request_id, allow, by).unwrap_or_else(|why| {
        failed(js::head(&why, 200));
        true
    }))
}
