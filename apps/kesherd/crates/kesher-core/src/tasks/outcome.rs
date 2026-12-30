//! What a run's end leads to (K105): why it failed and on whose side, whether and when it is tried again, what is handed
//! on and what the owner may answer. As packages/shared/src/task-failure.ts, task-handoff.ts, task-review.ts and the
//! pure functions of packages/core/src/inbox-runner.ts have it: change them together. `tests/task_outcome.rs` replays
//! what the TypeScript writes.
//!
//! The hint texts, the summary, the diff reader and the handoff words are in `views.rs`, the choice of the next executor in
//! `failover.rs` and the handoff notes in `handoff.rs`. The Codex gates are in
//! `sensitivity.rs`, the leak guard in `crate::leak_guard`.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, js_space, pattern};

/// Minutes a task waits after the 1st, 2nd and 3rd transient provider failure.
pub const TRANSIENT_BACKOFF_MIN: [u32; 3] = [2, 5, 15];
/// GhostCLI's most tasks at once.
pub const GHOSTCLI_MAX_LANES: f64 = 12.0;
/// The first wait of a research whose web search found nothing.
pub const SEARCH_RETRY_MS: u64 = 30 * 60_000;
/// How many such waits before it fails.
pub const MAX_SEARCH_TRIES: i64 = 3;

macro_rules! is {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, true)), $text)
    }};
}

/// A failed step of a run.
#[derive(Debug, Clone, Default)]
pub struct Step {
    /// The step's failure code.
    pub code: Option<String>,
    /// Its short reason.
    pub reason: Option<String>,
}

/// A check of a run.
#[derive(Debug, Clone, Default)]
pub struct Check {
    /// Its name.
    pub name: String,
    /// Whether it passed.
    pub ok: bool,
}

/// What the classification reads from a task.
#[derive(Debug, Clone, Default)]
pub struct FailureInput {
    /// The end status.
    pub status: String,
    /// The task's note.
    pub note: String,
    /// Its step log.
    pub steps: Vec<Step>,
    /// Its checks.
    pub checks: Vec<Check>,
    /// How many files it changed.
    pub files: usize,
    /// Whether a branch was pushed.
    pub pushed: bool,
    /// The executor's HTTP status.
    pub http: Option<u32>,
}

/// Why a task did not succeed.
#[derive(Debug, Clone, PartialEq)]
pub struct Failure {
    /// `ours`, `provider`, `model`, `user` or `unknown`.
    pub side: &'static str,
    /// The cause's code.
    pub code: &'static str,
    /// A short detail with no private text.
    pub detail: Option<String>,
}

/// Whether a status is one a failure is recorded for.
pub fn is_failure_status(status: &str) -> bool {
    ["failed", "partial", "deferred-quota", "declined", "skipped"].contains(&status)
}

fn side_of(code: &str) -> &'static str {
    match code {
        "path-not-allowed" | "privacy-scan" | "guard-refused" | "needs-owner" | "stale-state" => "ours",
        "stopped-by-user" => "user",
        "provider-error" | "rate-limit" | "quota" | "auth" => "provider",
        "timeout" | "stalled" | "step-budget" | "no-output" | "tests-failed" | "build-failed" => "model",
        _ => "unknown",
    }
}

fn lower(c: char) -> char {
    c.to_ascii_lowercase()
}

/// The byte position of `needle` (ASCII, any case) at or after `from`.
fn find_any_case(s: &str, needle: &str, from: usize) -> Option<usize> {
    let (b, n) = (s.as_bytes(), needle.as_bytes());
    (from..(b.len() + 1).saturating_sub(n.len())).find(|&i| b[i..i + n.len()].eq_ignore_ascii_case(n))
}

/// The rule's name in `[rule: x]`.
fn rule_mark(note: &str) -> Option<&str> {
    let mut from = 0;
    while let Some(at) = find_any_case(note, "[rule: ", from) {
        let rest = &note[at + 7..];
        let len = rest.find(|c: char| !(c.is_ascii_alphanumeric() || "_:. /-".contains(c))).unwrap_or(rest.len());
        if (1..=60).contains(&len) && rest[len..].starts_with(']') {
            return Some(&rest[..len]);
        }
        from = at + 1;
    }
    None
}

/// The first `5xx` standing as a word of its own.
fn server_status(s: &str) -> Option<&str> {
    let b = s.as_bytes();
    let word = |i: usize| b.get(i).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_');
    (0..b.len().saturating_sub(2)).find(|&i| b[i] == b'5' && b[i + 1].is_ascii_digit() && b[i + 2].is_ascii_digit() && (i == 0 || !word(i - 1)) && !word(i + 3)).map(|i| &s[i..i + 3])
}

/// Spaces collapsed, at most `max` UTF-16 units.
fn one_line(s: &str, max: usize) -> String {
    cut_units(&s.split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" "), max).to_string()
}

/// The first `max` UTF-16 units.
fn cut_units(s: &str, max: usize) -> &str {
    let mut units = 0;
    let end = s.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > max
    });
    &s[..end.map_or(s.len(), |(i, _)| i)]
}

fn units(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The first rule that matches, with its side when it is not the code's usual one.
fn rule(i: &FailureInput) -> Option<(&'static str, Option<&'static str>, String)> {
    let (n, status) = (i.note.as_str(), i.status.as_str());
    let yes = |code| Some((code, None, String::new()));
    let http = i.http.filter(|h| *h != 0).map(|h| format!("HTTP {h}")).unwrap_or_default();
    let failed_check = |re: fn(&str) -> bool| i.checks.iter().find(|c| !c.ok && re(&c.name)).map(|c| c.name.clone());

    if status == "skipped" || is!(n, r"\A{S}*(?:stopped|skipped) by you{B}") {
        return yes("stopped-by-user");
    }
    if n.strip_prefix("Held for you").is_some_and(|r| !r.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')) {
        return yes("needs-owner");
    }
    if is!(n, r"queue was cleared when kesherai restarted|process (?:is )?gone|no longer running|stale state|stopped, but {D}*still (?:marked )?running") {
        return yes("stale-state");
    }
    if is!(n, r"not sent to (?-u:\w)+|looks sensitive|privacy scan") {
        return Some(("privacy-scan", None, rule_mark(n).unwrap_or_default().to_string()));
    }
    if is!(n, r"outside the allowed paths|may not change|path not allowed") {
        return yes("path-not-allowed");
    }
    if status == "declined" || is!(n, r"privacy guard|may not use|personal path|user name|declined|forbidden|secret file|not on the command list") {
        return yes("guard-refused");
    }
    // The first step the path guard refused; an empty path still matches.
    if let Some(step) = i.steps.iter().find(|s| s.code.as_deref() == Some("path-not-allowed")) {
        let reason = step.reason.as_deref().unwrap_or_default();
        let path = if reason.get(..17).is_some_and(|p| p.eq_ignore_ascii_case("path not allowed:")) { reason[17..].trim_start_matches(js_space) } else { reason };
        return Some(("path-not-allowed", None, path.to_string()));
    }
    if is!(n, r"check its key|has no model to offer|no (?:api )?key|add google gemini with a|sign in again: run codex login") {
        return Some(("auth", Some("user"), String::new()));
    }
    if matches!(i.http, Some(401 | 403)) || is!(n, r"{B}40[13]{B}|unauthori[sz]ed|invalid api key|authentication|not logged in|permission denied") {
        return Some(("auth", None, http));
    }
    if is!(n, r"did not complete the request") {
        return yes("provider-error");
    }
    if status == "deferred-quota" || is!(n, r"quota|usage limit|limit reached|credits?{B}|billing|exhausted|daily limit|out of quota") {
        return yes("quota");
    }
    if i.http == Some(429) || is!(n, r"{B}429{B}|rate{D}?limit|too many requests|cooling down|busy right now") {
        return Some(("rate-limit", None, http));
    }
    if is!(n, r"safety limit|minute limit|timed out|timeout|etimedout|deadline exceeded") {
        return yes("timeout");
    }
    if is!(n, r"econnreset|enotfound|econnrefused|fetch failed|network error|socket hang up|connection (?:reset|refused|closed)") {
        return yes("network");
    }
    if is!(n, r"model provider|stopped with an error|bad gateway|overloaded|service unavailable|internal server error|server error|{B}5[0-9][0-9]{B}") || i.http.is_some_and(|h| h >= 500) {
        let detail = if http.is_empty() { server_status(n).map(|s| format!("HTTP {s}")).unwrap_or_default() } else { http };
        return Some(("provider-error", None, detail));
    }
    if is!(n, r"request budget") {
        return yes("step-budget");
    }
    if is!(n, r"no progress|same step repeated|stalled|stuck") {
        return yes("stalled");
    }
    if let Some(name) = failed_check(|name| is!(name, r"test")) {
        return Some(("tests-failed", None, name));
    }
    if is!(n, r"tests? failed|failing tests?") {
        return yes("tests-failed");
    }
    if let Some(name) = failed_check(|name| is!(name, r"build|type{D}?check|lint|compile")) {
        return Some(("build-failed", None, name));
    }
    if is!(n, r"build failed|type errors?|compile error") {
        return yes("build-failed");
    }
    if let Some(name) = failed_check(|name| is!(name, r"\Apaths\z")) {
        return Some(("path-not-allowed", None, name));
    }
    if (status == "failed" || status == "partial" || is!(n, r"\A{S}*done after{B}")) && !i.pushed && i.files == 0 {
        return yes("no-output");
    }
    None
}

/// Why a task did not succeed; `None` for a run that did.
pub fn classify_failure(i: &FailureInput) -> Option<Failure> {
    if !is_failure_status(&i.status) {
        return None;
    }
    let (code, side, detail) = rule(i).unwrap_or(("unknown", None, String::new()));
    let detail = Some(one_line(&detail, 100)).filter(|d| !d.is_empty());
    Some(Failure { side: side.unwrap_or_else(|| side_of(code)), code, detail })
}

/// Absolute paths in a text, hidden.
fn hide_absolute(s: &str) -> String {
    let ends = |c: char| js_space(c) || "\"'`<>".contains(c);
    let end_of = |rest: &str| rest.find(ends).unwrap_or(rest.len());
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    // Drive paths first.
    let (mut drives, mut i, mut before) = (String::new(), 0, None::<char>);
    while i < s.len() {
        let rest = &s[i..];
        let b = rest.as_bytes();
        if before.is_none_or(|c| !word(c)) && b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/') {
            let len = 3 + end_of(&rest[3..]);
            drives.push_str("<path>");
            before = rest[..len].chars().next_back();
            i += len;
            continue;
        }
        let c = rest.chars().next().unwrap_or_default();
        drives.push(c);
        before = Some(c);
        i += c.len_utf8();
    }
    let system = |rest: &str| -> Option<usize> {
        if rest.starts_with("~/") || rest.starts_with("~\\") {
            return Some(2 + end_of(&rest[2..]));
        }
        let tail = rest.strip_prefix('/')?;
        let dir = ["home", "Users", "mnt", "tmp", "var", "etc", "opt", "root", "private", "usr", "srv", "Volumes"].iter().find(|d| tail.strip_prefix(**d).is_some_and(|r| !r.starts_with(word)))?;
        Some(1 + dir.len() + end_of(&tail[dir.len()..]))
    };
    let (mut out, mut i, mut before) = (String::new(), 0, None::<char>);
    while i < drives.len() {
        let rest = &drives[i..];
        if before.is_none_or(|c| js_space(c) || "(\"'`=".contains(c)) {
            if let Some(len) = system(rest) {
                out.push_str("<path>");
                before = rest[..len].chars().next_back();
                i += len;
                continue;
            }
        }
        let c = rest.chars().next().unwrap_or_default();
        out.push(c);
        before = Some(c);
        i += c.len_utf8();
    }
    out
}

/// The path of a refused write: `may not change X.  It may change only files under`.
fn refused_write(text: &str) -> Option<&str> {
    let start = find_any_case(text, "may not change ", 0)? + 15;
    let mut from = start;
    while let Some(dot) = text[from..].find('.').map(|i| i + from) {
        let after = &text[dot + 1..];
        let rest = after.trim_start_matches(js_space);
        if dot > start && rest.len() < after.len() && rest.get(..30).is_some_and(|r| r.eq_ignore_ascii_case("It may change only files under")) {
            return Some(&text[start..dot]);
        }
        from = dot + 1;
    }
    None
}

/// The short reason of a failed step, its side and its code.
pub fn classify_step_error(error: &str) -> (String, &'static str, &'static str) {
    let text = error.split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    if let Some(path) = refused_write(&text) {
        return (format!("path not allowed: {}", cut_units(&hide_absolute(path), 100)), "ours", "path-not-allowed");
    }
    let (side, code) = if is!(&text, r"\Arefused{B}|not allowed|forbidden|secret file|not on the command list|outside the worktree") {
        ("ours", "guard-refused")
    } else if is!(&text, r"{B}429{B}|rate{D}?limit|quota") {
        ("provider", "rate-limit")
    } else if is!(&text, r"model provider|{B}5[0-9][0-9]{B}|bad gateway|overloaded") {
        ("provider", "provider-error")
    } else {
        ("unknown", "unknown")
    };
    (cut_units(&hide_absolute(&text), 120).to_string(), side, code)
}

/// The first number of at most `digits` digits followed (after spaces) by `unit`.
fn number_before(s: &str, digits: usize, unit: char) -> Option<u64> {
    let b = s.as_bytes();
    (0..b.len()).find_map(|i| {
        let run = b[i..].iter().take(digits).take_while(|c| c.is_ascii_digit()).count();
        (1..=run).rev().find(|&n| s[i + n..].trim_start_matches(js_space).starts_with([unit, unit.to_ascii_uppercase()])).and_then(|n| s[i..i + n].parse().ok())
    })
}

/// When the plan's quota resets, from the error's text, and whether it is a guess (an hour).
pub fn quota_until(msg: &str, now: f64) -> (f64, bool) {
    let lowered: String = msg.chars().map(lower).collect();
    let word = ["retry", "try again", "resets", "reset", "available"].iter().filter_map(|w| lowered.find(w).map(|at| (at, at + w.len()))).min_by_key(|(at, _)| *at);
    let after = word.map_or("", |(_, end)| cut_units(&msg[end..], 40));
    let h = number_before(after, 2, 'h').unwrap_or(0);
    let min = number_before(after, 3, 'm').unwrap_or(0);
    if h > 0 || min > 0 {
        (now + ((h * 60 + min) * 60_000) as f64, false)
    } else {
        (now + 3_600_000.0, true)
    }
}

/// Whether an error is a quota or rate limit, or an offer to pay.
pub fn is_quota_error(msg: &str) -> bool {
    is!(msg, r"quota|rate{D}?limit|resource{D}?exhausted|{B}429{B}|usage limit|limit reached|exceeded your|ai credits?|(buy|purchase|top{D}?up|add|get){S}+(more{S}+)?credits?|{B}purchase{B}|upgrade{S}+(your{S}+|to{S}+|the{S}+)?(a{S}+)?(plan|subscription|pro|ultra|tier)|{B}billing{B}")
}

/// Whether an error says too many requests ran at once.
pub fn is_concurrency_error(msg: &str) -> bool {
    is!(msg, r"concurren|too many (requests )?(at once|in parallel|simultaneous)|parallel (request|limit)|simultaneous (request|limit)|at the same time|one request at a time|simultâneas?|muitas{S}+solicita[cç][oõ]es")
}

/// Whether a provider error is for now only.
pub fn is_provider_transient_error(msg: &str) -> bool {
    is!(msg, r"{B}(502|503|504|52[0-4]|529){B}|upstream_error|Retry shortly|did not complete the request|closed the connection (twice|while answering)|<!doctype html|<html({S}|>)")
}

/// The status of the first transient sign, when that sign is a status.
fn transient_status(msg: &str) -> Option<&str> {
    let b = msg.as_bytes();
    let word = |i: usize| b.get(i).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_');
    let code = (0..b.len().saturating_sub(2)).find(|&i| {
        let c = &b[i..i + 3];
        (matches!(c, b"502" | b"503" | b"504" | b"529") || (c[0] == b'5' && c[1] == b'2' && (b'0'..=b'4').contains(&c[2]))) && (i == 0 || !word(i - 1)) && !word(i + 3)
    })?;
    let words = ["upstream_error", "Retry shortly", "did not complete the request"].iter().filter_map(|w| find_any_case(msg, w, 0)).min();
    words.is_none_or(|w| code < w).then(|| &msg[code..code + 3])
}

/// `text` with every `<…>` piece that `end_of` measures replaced by a space.
fn strip(text: &str, open: char, end_of: impl Fn(&str) -> Option<usize>) -> String {
    let (mut out, mut i) = (String::new(), 0);
    while i < text.len() {
        let rest = &text[i..];
        let c = rest.chars().next().unwrap_or_default();
        if let Some(len) = (c == open).then(|| end_of(rest)).flatten() {
            out.push(' ');
            i += len;
        } else {
            out.push(c);
            i += c.len_utf8();
        }
    }
    out
}

/// A provider error made short and safe to show, at most `max` UTF-16 units.
pub fn clean_provider_error(msg: &str, max: usize) -> String {
    let html = is!(msg, r"<!doctype html|<html({S}|>)|</?(head|body|div|center|h1|title)({S}|>)");
    if is_provider_transient_error(msg) {
        let code = transient_status(msg).map(|c| format!(" ({c})")).unwrap_or_default();
        return format!("GhostCLI server unavailable{code}");
    }
    if !html {
        return cut_units(msg, max).to_string();
    }
    let text = strip(msg, '<', |rest| {
        let tag = ["script", "style"].iter().find(|t| rest.get(1..1 + t.len()).is_some_and(|s| s.eq_ignore_ascii_case(t)))?;
        let close = format!("</{tag}>");
        find_any_case(rest, &close, 1 + tag.len()).map(|at| at + close.len())
    });
    let text = strip(&text, '<', |rest| rest.find('>').map(|i| i + 1));
    let text = strip(&text, '&', |rest| {
        let n = rest[1..].bytes().take_while(|c| c.is_ascii_alphanumeric() || *c == b'#').count();
        (n > 0 && rest[1 + n..].starts_with(';')).then_some(n + 2)
    });
    one_line(&text, max)
}

/// The class of a GhostCLI run's error for the support log.
pub fn ghostcli_error_class(error: &str, stopped: bool) -> &'static str {
    if stopped {
        "stopped"
    } else if error.is_empty() {
        ""
    } else if is_concurrency_error(error) {
        "concurrency"
    } else if is_quota_error(error) {
        "quota"
    } else if is_provider_transient_error(error) {
        "provider-5xx"
    } else if is!(error, r"{B}5[0-9][0-9]{B}|bad gateway|timeout|timed out|unavailable|ECONNRESET|overloaded") {
        "server"
    } else {
        "other"
    }
}

/// The GhostCLI lanes that may run now.
pub fn ghostcli_lanes(parallel: Option<f64>, serial_until: f64, now: f64) -> f64 {
    if serial_until > now {
        return 1.0;
    }
    // JavaScript rounds a half up.
    let n = (parallel.unwrap_or(3.0) + 0.5).floor();
    if n.is_finite() {
        n.clamp(1.0, GHOSTCLI_MAX_LANES)
    } else {
        3.0
    }
}

/// How long GhostCLI rests after `refusals` "too many at once" answers in a row, in ms.
pub fn ghostcli_busy_wait(refusals: u32) -> u64 {
    const MINUTES: [u64; 6] = [0, 5, 15, 30, 60, 120];
    MINUTES[(refusals.max(1) as usize).min(MINUTES.len()) - 1] * 60_000
}

/// Whether a failure may be tried again by itself.
pub fn retryable(note: &str) -> bool {
    !note.starts_with("Held for you") && !is!(note, r"\A{S}*stopped by you|privacy guard|may not use|outside the allowed paths|personal path|user name|declined|security|forbidden|sign in again")
}

/// The wait before a research's next search try.
pub fn search_backoff_ms(tries: i64) -> u64 {
    SEARCH_RETRY_MS << (tries.min(MAX_SEARCH_TRIES) - 1).max(0)
}

/// Whether a run failed only because the web search found nothing and its one retry is unused.
pub fn search_retry_due(msg: &str, retried: bool) -> bool {
    !retried && msg.contains("Web search returned nothing")
}

/// A task's request budget by its size.
pub fn request_budget(size: Option<&str>, base: f64) -> f64 {
    let times = match size {
        Some("L") => 2.0,
        Some("M") => 1.5,
        _ => 1.0,
    };
    (base * times + 0.5).floor()
}

/// Whether a new file is an agent's scratch output rather than work.
pub fn is_scratch_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or_default();
    if name.contains(['(', ')', '!', '|', '<', '>', ';', '&', '`', '$', '=', '{', '}', '"', '\'']) || is!(name, r"\.(log|tmp|out|bak|orig|old)\z|([-_.]out|output|stdout|stderr)\.txt\z") {
        return true;
    }
    // `x.test.ts` is looked at as `x.ts`.
    let mut plain = name.to_string();
    if let Some(dot) = name.rfind('.').filter(|d| *d + 1 < name.len() && name[d + 1..].chars().all(|c| c.is_ascii_alphanumeric() || c == '_')) {
        for mark in [".test", ".spec"] {
            if name[..dot].to_ascii_lowercase().ends_with(mark) {
                plain = format!("{}{}", &name[..dot - mark.len()], &name[dot..]);
            }
        }
    }
    is!(&plain, r"\A(prev|old|orig|backup|bak|copy)[_-]|[_.-](prev|old|orig|backup|bak|copy)(\.(?-u:\w)+)?\z")
        || (!path.contains('/') && is!(name, r"\.txt\z") && !is!(name, r"\A(license|notice|readme|changelog|requirements|robots)"))
}

/// Where a task goes when its executor cannot take it: `claude`, `opus` or nowhere. `hold` is the code of what holds
/// Claude Code.
pub fn claude_handoff_target(kind: Option<&str>, run_by: &str, only_this: bool, hold: Option<u32>) -> Option<&'static str> {
    if only_this || run_by == "opus" {
        return None;
    }
    if run_by == "claude" {
        return (hold == Some(429) && kind.unwrap_or("code") == "code").then_some("opus");
    }
    Some(if kind == Some("research") || hold.is_some() { "opus" } else { "claude" })
}

/// Whether a run is worth handing on.
pub fn handoff_worth(status: &str, files: usize, pushed: bool, summary: &str, blocked: bool) -> bool {
    !blocked && (status == "partial" || status == "failed") && ((files > 0 && pushed) || units(summary.trim_matches(js_space)) >= 80)
}

/// The size of what is left after some files were done.
pub fn leftover_size(size: &str, files_done: usize) -> &str {
    match (files_done, size) {
        (0, size) => size,
        (_, "L") => "M",
        _ => "S",
    }
}

/// One stop of the handoff chain.
#[derive(Debug, Clone)]
pub struct ChainStep {
    /// The executor.
    pub by: String,
    /// How it ended.
    pub status: String,
}

/// How many stops in a row the chain ends with on one executor.
pub fn stops_in_row(chain: &[ChainStep], executor: &str) -> usize {
    chain.iter().rev().take_while(|c| c.by == executor && c.status != "done").count()
}

/// The executors that stopped since the last finished run, oldest first.
pub fn stopped_executors(chain: &[ChainStep]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in chain.iter().rev().take_while(|c| c.status != "done") {
        if !out.contains(&c.by) {
            out.insert(0, c.by.clone());
        }
    }
    out
}

/// Whether Claude Code keeps its own partial task for one more run.
pub fn claude_keeps(run_by: &str, status: &str, chain: &[ChainStep]) -> bool {
    run_by == "claude" && status == "partial" && stops_in_row(chain, "claude") < 2 && stopped_executors(chain).len() < 2
}

/// What the owner may answer on a task's result.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ReviewActions {
    /// Approve.
    pub approve: bool,
    /// Reject.
    pub reject: bool,
    /// Ask for changes.
    pub changes: bool,
}

/// The owner's decision that still holds: `(decision, when)` not older than the last run's end.
pub fn active_decision(ended_at: Option<f64>, review: Option<(&str, f64)>) -> Option<&str> {
    review.filter(|(_, at)| ended_at.is_none_or(|end| end == 0.0 || *at >= end)).map(|(d, _)| d)
}

/// The buttons of a task's review.
pub fn review_actions(status: &str, branch: bool, pushed: bool, decision: Option<&str>) -> ReviewActions {
    if !branch || matches!(decision, Some("approved" | "rejected")) {
        return ReviewActions::default();
    }
    match status {
        "done" => ReviewActions { approve: true, reject: true, changes: pushed },
        "partial" => ReviewActions { approve: false, reject: true, changes: pushed },
        _ => ReviewActions::default(),
    }
}
