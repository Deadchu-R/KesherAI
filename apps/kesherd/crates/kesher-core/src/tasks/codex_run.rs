//! Codex as a task executor (K104), as packages/core/src/codex-exec.ts: change them together. It finds the user's own
//! `codex`, gives it an environment without API keys or another endpoint, builds its arguments, reads its JSON lines and
//! what a failed run's words mean (the plan's limit, a short refusal, sign-in, the server), and the sign-in check.
//! [`super::run`] runs a task with it. A library: nothing in the service calls it. Not here: the quick answer
//! (`codexAsk*`).

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::claude_run::{as_node, captures, count, head, join, matches, path_dirs, var, version_in, Cli};
use super::run::Step;
use crate::agent_rules::pattern;
use crate::json::Value;

macro_rules! rx {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| pattern($source, true))
    }};
}

/// `findCodex`: a native `codex` on the PATH and in the npm global folder; on Windows an npm install is a `.cmd` shim,
/// so the package's own `codex.exe` is started, or its `bin/codex.js` with `node`.
pub fn find_codex(windows: bool, arm: bool, env: &[(String, String)], home: &str, node: &str, exists: &dyn Fn(&str) -> bool) -> Option<Cli> {
    let dirs = path_dirs(env, windows);
    let found = |program: String| Cli { program, pre: Vec::new() };
    if !windows {
        return dirs
            .iter()
            .map(|d| join(false, d, &["codex"]))
            .chain([join(false, home, &[".local", "bin", "codex"]), join(false, home, &[".npm-global", "bin", "codex"]), "/opt/homebrew/bin/codex".into(), "/usr/local/bin/codex".into()])
            .find(|p| exists(p))
            .map(found);
    }
    // An app started from the desktop may miss the npm folder on its PATH: it is looked at too.
    let npm = var(env, "APPDATA").filter(|v| !v.is_empty()).map_or_else(|| join(true, home, &["AppData", "Roaming", "npm"]), |a| join(true, a, &["npm"]));
    let all: Vec<String> = dirs.into_iter().chain([npm]).collect();
    if let Some(exe) = all.iter().map(|d| join(true, d, &["codex.exe"])).find(|p| exists(p)) {
        return Some(found(exe));
    }
    for d in &all {
        let js = join(true, d, &["node_modules", "@openai", "codex", "bin", "codex.js"]);
        if !exists(&join(true, d, &["codex.cmd"])) || !exists(&js) {
            continue;
        }
        let platform = if arm { "codex-win32-arm64" } else { "codex-win32-x64" };
        let pkg = join(true, d, &["node_modules", "@openai", "codex"]);
        let native = [join(true, &pkg, &["node_modules", "@openai", platform]), join(true, d, &["node_modules", "@openai", platform]), pkg]
            .iter()
            .map(|root| join(true, root, &["vendor", if arm { "aarch64-pc-windows-msvc" } else { "x86_64-pc-windows-msvc" }, "bin", "codex.exe"]))
            .find(|p| exists(p));
        return Some(native.map_or_else(|| Cli { program: node.to_string(), pre: vec![js] }, found));
    }
    None
}

/// Whether `codexEnv` takes this variable out.
fn is_api_variable(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    n.ends_with("_API_KEY") || n == "OPENAI_BASE_URL" || ["OPENAI_ORG", "OPENAI_PROJECT", "AZURE_OPENAI"].iter().any(|p| n.starts_with(p))
}

/// `codexEnv`: without any API key or another endpoint, so a run can only use the ChatGPT sign-in.
pub fn codex_env(base: &[(String, String)], electron: bool) -> Vec<(String, String)> {
    as_node(base.iter().filter(|(k, _)| !is_api_variable(k)).cloned().collect(), electron)
}

/// `codexArgs`: never ask, write only in the work folder, the prompt on stdin.
pub fn codex_args(cwd: &str, last_file: &str, model: &str, effort: &str) -> Vec<String> {
    let mut args: Vec<String> = ["-a", "never", "exec", "--json", "-C", cwd, "--sandbox", "workspace-write", "--skip-git-repo-check"].map(String::from).to_vec();
    if !effort.is_empty() {
        args.extend(["-c".to_string(), format!("model_reasoning_effort={effort}")]);
    }
    args.extend(["-o".to_string(), last_file.to_string()]);
    if !model.trim().is_empty() {
        args.extend(["-m".to_string(), model.trim().to_string()]);
    }
    args.push("-".to_string());
    args
}

/// One thing a run's stream said (`CodexEvent`).
#[derive(Debug, PartialEq)]
pub enum CodexEvent {
    /// The session's id.
    Thread(String),
    /// A tool call.
    Step {
        /// The item's id.
        id: Option<String>,
        /// The call.
        step: Step,
    },
    /// What a command printed (what Codex read).
    Output(String),
    /// Words of the model.
    Text(String),
    /// A turn ended.
    Turn {
        /// It completed.
        ok: bool,
        /// Fresh input plus output.
        tokens: f64,
        /// Why it failed.
        error: Option<String>,
    },
    /// An error Codex reported.
    Error(String),
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `messageOf`: an error's words, wherever Codex put them.
fn message_of(v: Option<&Value>) -> String {
    match v {
        Some(Value::Str(_)) => v.and_then(Value::as_str).unwrap_or("").to_string(),
        Some(o @ (Value::Obj(_) | Value::Arr(_))) => str_of(o, "message").or_else(|| str_of(o, "error")).map_or_else(|| head(&o.write(), 400).to_string(), str::to_string),
        _ => String::new(),
    }
}

/// `String(x ?? "")`.
fn string_of(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(v) => v.as_str().map_or_else(|| v.write(), str::to_string),
    }
}

/// `commandExecution` and `command_execution` alike.
fn snake(kind: &str) -> String {
    let mut out = String::new();
    let mut lower = false;
    for c in kind.chars() {
        if c.is_ascii_uppercase() && lower {
            out.push('_');
        }
        lower = c.is_ascii_lowercase();
        out.push(if c.is_whitespace() || c == '-' { '_' } else { c.to_ascii_lowercase() });
    }
    out
}

/// `parseCodexLine`: what one line of `codex exec --json` says; anything else is nothing.
pub fn parse_codex_line(line: &str) -> Vec<CodexEvent> {
    let Some(j) = Value::parse(line) else { return Vec::new() };
    let Some(kind) = str_of(&j, "type") else { return Vec::new() };
    let or = |m: String, d: &str| if m.is_empty() { d.to_string() } else { m };
    match kind {
        "thread.started" => return str_of(&j, "thread_id").map(|id| CodexEvent::Thread(id.to_string())).into_iter().collect(),
        "turn.completed" => {
            let usage = j.get("usage");
            let n = |k: &str| count(usage.and_then(|u| u.get(k)));
            let tokens = (n("input_tokens") - n("cached_input_tokens")).max(0.0) + n("output_tokens");
            return vec![CodexEvent::Turn { ok: true, tokens, error: None }];
        }
        "turn.failed" => return vec![CodexEvent::Turn { ok: false, tokens: 0.0, error: Some(or(message_of(j.get("error")), "The turn failed.")) }],
        "error" => {
            let said = j.get("message").filter(|m| **m != Value::Null).or_else(|| j.get("error"));
            return vec![CodexEvent::Error(or(message_of(said), "Codex reported an error."))];
        }
        "item.started" | "item.updated" | "item.completed" => {}
        _ => return Vec::new(),
    }
    let Some(item) = j.get("item") else { return Vec::new() };
    let Some(item_kind) = str_of(item, "type").map(snake) else { return Vec::new() };
    let id = str_of(item, "id").map(str::to_string);
    let done = kind == "item.completed";
    let part = |key: &str| item.get(key).cloned().unwrap_or(Value::Null);
    let step = |tool: String, args: Value| CodexEvent::Step { id: id.clone(), step: Step { tool, args } };
    if item_kind == "command_execution" {
        let command = match item.get("command") {
            Some(Value::Arr(words)) => Some(words.iter().map(|w| w.as_str().map_or_else(|| w.write(), str::to_string)).collect::<Vec<_>>().join(" ")),
            other => other.and_then(Value::as_str).map(str::to_string),
        };
        let mut out = Vec::new();
        if let Some(command) = command.filter(|c| !c.trim().is_empty()) {
            out.push(step("shell".into(), object(vec![("command", Value::text(command))])));
        }
        let printed = item.get("aggregated_output").filter(|p| **p != Value::Null).or_else(|| item.get("output")).and_then(Value::as_str);
        if let Some(printed) = printed.filter(|p| done && !p.trim().is_empty()) {
            out.push(CodexEvent::Output(printed.to_string()));
        }
        return out;
    }
    if !done {
        return Vec::new();
    }
    match item_kind.as_str() {
        "file_change" => {
            let changes = match item.get("changes") {
                Some(Value::Arr(changes)) => changes.iter().map(|c| object(vec![("path", Value::Str(string_of(c.get("path")))), ("kind", Value::Str(string_of(c.get("kind"))))])).collect(),
                _ => Vec::new(),
            };
            vec![step("edit".into(), object(vec![("changes", Value::Arr(changes))]))]
        }
        "mcp_tool_call" => vec![step(format!("mcp:{}.{}", string_of(item.get("server")), string_of(item.get("tool"))), part("arguments"))],
        "web_search" => vec![step("web_search".into(), object(vec![("query", part("query"))]))],
        "agent_message" | "assistant_message" => str_of(item, "text").filter(|t| !t.trim().is_empty()).map(|t| CodexEvent::Text(t.to_string())).into_iter().collect(),
        "error" => vec![CodexEvent::Error(or(message_of(item.get("message")), "Codex reported an error."))],
        _ => Vec::new(),
    }
}

/// Words of the plan's usage limit (`LIMIT_RE`): a plain 429 or rate limit is not one.
fn is_plan_limit(text: &str) -> bool {
    matches(rx!(r"usage limit|you.?ve (hit|reached) your (usage |weekly |session )?limit|quota (exceeded|reached)|exceeded (your|the) (quota|usage)|insufficient_quota"), text)
}

/// `codexErrorText`: Codex's own error, and stderr without its log lines.
pub fn codex_error_text(error: Option<&str>, stderr: &str) -> String {
    let log = rx!(r"^\s*(\S*[0-9]{2}:[0-9]{2}:[0-9]{2}\S*\s+)?(TRACE|DEBUG|INFO){B}|rate_limits");
    let errors: Vec<&str> = stderr.lines().filter(|l| !l.trim().is_empty() && !matches(log, l)).collect();
    format!("{}\n{}", error.unwrap_or(""), errors.join("\n"))
}

/// `codexBusyOf`: a short refusal that passes by itself.
pub fn codex_busy(text: &str) -> bool {
    !is_plan_limit(text) && matches(rx!(r"rate.?limit(ed)?{B}|{B}429{B}|too many (requests|concurrent|sessions|active)|concurren(cy|t) (limit|request|session)"), text)
}

/// `codexAuthProblem`: the user must sign in again (lines about an MCP server are not).
pub fn codex_auth_problem(text: &str) -> bool {
    let auth = rx!(r"{B}401{B}|unauthori[sz]ed|not logged in|log ?in again|sign ?in again|please (re-?)?(log|sign) ?in|codex login|token (has )?expired|refresh token|session expired");
    text.lines().any(|l| !matches(rx!("mcp|AuthRequired"), l) && matches(auth, l))
}

/// The terminal's colour codes taken out.
fn plain(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("\x1b[") {
        let after = &rest[at + 2..];
        let codes = after.len() - after.trim_start_matches(|c: char| c.is_ascii_digit() || c == ';').len();
        let colour = after[codes..].starts_with('m');
        out.push_str(&rest[..at + if colour { 0 } else { 2 }]);
        rest = if colour { &after[codes + 1..] } else { after };
    }
    out + rest
}

/// `codexSignInText`: Codex's own sign-in lines of stderr, not what a tool printed.
fn sign_in_text(error: Option<&str>, stderr: &str) -> String {
    let logged = rx!(r"^\s*\S*[0-9]{2}:[0-9]{2}:[0-9]{2}\S*\s+(TRACE|DEBUG|INFO|WARN|ERROR)\s+(\S+)");
    let own_line = rx!(r"^\s*(error:\s*)?(not (logged|signed) in|please (log|sign) ?in|unexpected status 401|401 unauthorized|exceeded retry limit|failed to refresh|your (access |authentication |refresh )?(token|session))");
    let mut printed = false;
    let mut own = Vec::new();
    let cleaned = plain(stderr);
    for line in cleaned.lines() {
        match captures(logged, line) {
            None => {
                if !printed && matches(own_line, line) {
                    own.push(line);
                }
            }
            Some(log) => {
                let group = |i: usize| log.get(i).cloned().flatten().unwrap_or_default();
                printed = matches(rx!("tools|exec|mcp"), &group(2));
                if group(1).eq_ignore_ascii_case("ERROR") && matches(rx!("codex_(login|core::auth)"), &group(2)) {
                    own.push(line);
                }
            }
        }
    }
    format!("{}\n{}", error.unwrap_or(""), own.join("\n"))
}

/// `codexServerProblem`: Codex's server failed and may pass by itself.
pub fn codex_server_problem(text: &str) -> bool {
    let server = rx!(r"{B}5[0-9][0-9]{B}|server error|internal error|bad gateway|service unavailable|gateway time-?out|overloaded|stream disconnected|connection (reset|closed)|upstream");
    matches(server, text) && !codex_auth_problem(text) && !is_plan_limit(text) && !codex_busy(text)
}

const MINUTE: f64 = 60_000.0;
const DAY: f64 = 86_400_000.0;

/// Days since 1970-01-01 of a date.
fn days(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// The number of a capture, 0 when it is not there.
fn group(c: &[Option<String>], i: usize) -> i64 {
    c.get(i).cloned().flatten().and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// An hour of a 12-hour clock as of the day.
fn hour_of(hour: i64, half: Option<&str>) -> i64 {
    match half {
        Some(half) => hour % 12 + if half.eq_ignore_ascii_case("pm") { 12 } else { 0 },
        None => hour % 24,
    }
}

/// `Date.parse` of "Dec 17, 2026 5:48 PM" (this computer's clock, `zone` minutes east of UTC), as Codex writes it.
fn date_of(text: &str, zone: f64) -> Option<f64> {
    let c = captures(rx!(r"^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? +([0-9]{1,2}),? +([0-9]{4}),? +([0-9]{1,2}):([0-9]{2})(?::[0-9]{2})? *(am|pm)?$"), text.trim())?;
    let name = c.get(1).cloned().flatten()?.to_ascii_lowercase();
    let month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].iter().position(|m| *m == name)? as i64 + 1;
    let hour = hour_of(group(&c, 4), c.get(6).and_then(|h| h.as_deref()));
    let minutes = days(group(&c, 3), month, group(&c, 2)) * 24 * 60 + hour * 60 + group(&c, 5);
    Some((minutes as f64 - zone) * MINUTE)
}

/// The seconds a text asks to wait (`waitIn` of limit-fallback.ts), in ms.
fn wait_in(text: &str) -> Option<f64> {
    if let Some(c) = captures(rx!(r#"retry[\s_-]?after"?\s*[:=]?\s*"?([0-9]{1,9})\s*(s|sec|seconds|m|min)?{B}"#), text) {
        let unit = c.get(2).cloned().flatten().unwrap_or_default();
        return Some(group(&c, 1) as f64 * if unit.starts_with(['m', 'M']) { MINUTE } else { 1000.0 });
    }
    let after = captures(rx!(r"(?:retry|try again|resets?|available|wait)\s*(?:in|after)?((?s:.){0,40})"), text).and_then(|c| c.get(1).cloned().flatten()).unwrap_or_default();
    let n = |m: &RegexMatcher| captures(m, &after).map_or(0, |c| group(&c, 1));
    let (h, m, s) = (n(rx!(r"([0-9]{1,2})\s*h")), n(rx!(r"([0-9]{1,3})\s*m")), n(rx!(r"([0-9]{1,4})\s*s{B}")));
    (h != 0 || m != 0 || s != 0).then(|| ((h * 60 + m) * 60 + s) as f64 * 1000.0)
}

/// `detectLimit` of limit-fallback.ts for a text with no HTTP status: the end, unless it is only a guess.
fn detected_until(text: &str, now: f64) -> Option<f64> {
    let session = rx!(r"session limit|5[\s-]?hour limit|you.?ve (hit|reached) your (usage |session )?limit|usage limit reached|limit will reset");
    let quota = rx!(r"quota|resource.?exhausted|usage limit|limit reached|exceeded your|daily limit|out of (credits|quota)|credits? (exhausted|ran out)");
    let rate = rx!(r"{B}429{B}|rate.?limit|too many requests");
    if matches(rx!("concurren"), text) || !(matches(session, text) || matches(quota, text) || matches(rate, text)) {
        return None;
    }
    // A clock reading alone is a guess (the text names no zone), so only a said wait counts.
    wait_in(text).map(|ms| now + ms.clamp(30_000.0, 7.0 * DAY))
}

/// `codexLimitOf`: whether a message is the plan's usage limit, and when it ends when it says so (`Some(None)`: it did
/// not say). `zone` is this computer's minutes east of UTC.
pub fn codex_limit_of(text: &str, now: f64, zone: f64) -> Option<Option<f64>> {
    if !is_plan_limit(text) {
        return None;
    }
    if let Some(after) = captures(rx!(r"try again in\s+([^.;\n]{1,80})"), text).and_then(|c| c.get(1).cloned().flatten()) {
        let n = |m: &RegexMatcher| captures(m, &after).map_or(0, |c| group(&c, 1));
        let d = n(rx!(r"([0-9]+)\s*d(?:ays?)?{B}"));
        let h = n(rx!(r"([0-9]+)\s*h(?:ours?|rs?)?{B}"));
        let m = n(rx!(r"([0-9]+)\s*m(?:in(?:ute)?s?)?{B}"));
        let s = n(rx!(r"([0-9]+)\s*s(?:ec(?:ond)?s?)?{B}"));
        let ms = ((d * 24 + h) * 60 + m) as f64 * MINUTE + s as f64 * 1000.0;
        if ms > 0.0 {
            return Some(Some(now + ms));
        }
    }
    if let Some(at) = captures(rx!(r"try again at\s+([^\n;]{4,60}?)(?:\.\s|\.$|$|\n)"), text).and_then(|c| c.get(1).cloned().flatten()) {
        let mut written = at.clone();
        for suffix in ["st", "nd", "rd", "th"] {
            for digit in '0'..='9' {
                written = written.replace(&format!("{digit}{suffix},"), &format!("{digit},")).replace(&format!("{digit}{suffix} "), &format!("{digit} "));
            }
        }
        if let Some(parsed) = date_of(&written, zone).filter(|p| *p > now && *p - now < 8.0 * DAY) {
            return Some(Some(parsed));
        }
        // Only a clock: its next time on this computer's clock.
        if let Some(c) = captures(rx!(r"^([0-9]{1,2}):([0-9]{2})\s*(AM|PM)?{B}"), at.trim()) {
            let hour = hour_of(group(&c, 1), c.get(3).and_then(|h| h.as_deref()));
            let local = now + zone * MINUTE;
            let mut end = (local / DAY).floor() * DAY + (hour * 60 + group(&c, 2)) as f64 * MINUTE;
            if end <= local {
                end += DAY;
            }
            return Some(Some(end - zone * MINUTE));
        }
    }
    Some(detected_until(text, now))
}

/// Why a run that did not succeed ended, from Codex's words.
#[derive(Debug, Default, PartialEq)]
pub struct CodexVerdict {
    /// The plan's usage limit (`Some(None)`: no end said).
    pub limit: Option<Option<f64>>,
    /// Sign in again.
    pub auth: bool,
    /// A short refusal.
    pub busy: bool,
    /// The server failed.
    pub server: bool,
}

/// The end of `runCodex` for a run that was not ok: at most one of these.
pub fn codex_verdict(error: Option<&str>, stderr: &str, now: f64, zone: f64) -> CodexVerdict {
    let said = codex_error_text(error, stderr);
    let mut verdict = CodexVerdict { limit: codex_limit_of(&said, now, zone), ..CodexVerdict::default() };
    if verdict.limit.is_none() {
        verdict.auth = codex_auth_problem(&sign_in_text(error, stderr));
        verdict.busy = !verdict.auth && codex_busy(&said);
        verdict.server = !verdict.auth && !verdict.busy && codex_server_problem(&said);
    }
    verdict
}

/// What the install and sign-in check found.
#[derive(Debug, Default, PartialEq)]
pub struct CodexCheck {
    /// `codex` answered `--version`.
    pub installed: bool,
    /// Its version.
    pub version: Option<String>,
    /// `codex login status` said so.
    pub logged_in: Option<bool>,
    /// `chatgpt` (allowed), `api-key`, `none` or `unknown` (all refused).
    pub account: Option<&'static str>,
}

/// `checkCodex`; `ask` runs the program ([`super::claude_run::run_once`] with [`codex_env`]). The login is never read.
pub fn check_codex(ask: &dyn Fn(&[&str]) -> (i32, String)) -> CodexCheck {
    let (code, out) = ask(&["--version"]);
    let version = version_in(&out);
    if code != 0 || version.is_none() {
        return CodexCheck::default();
    }
    let mut check = CodexCheck { installed: true, version, ..CodexCheck::default() };
    let (code, out) = ask(&["login", "status"]);
    // No exit code: nothing was said about the sign-in.
    if code == -1 {
        check.account = Some("unknown");
    } else if code != 0 || matches(rx!("not logged in|not signed in"), &out) {
        (check.logged_in, check.account) = (Some(false), Some("none"));
    } else {
        check.logged_in = Some(true);
        check.account = Some(if matches(rx!(r"api[\s_-]?key"), &out) { "api-key" } else if matches(rx!("chatgpt"), &out) { "chatgpt" } else { "unknown" });
    }
    check
}
