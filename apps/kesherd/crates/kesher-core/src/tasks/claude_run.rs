//! Claude Code as a task executor (K104), as packages/core/src/claude-exec.ts: change them together. It finds the
//! user's own `claude`, gives it an environment without API keys or other billing routes, writes KesherAI's own
//! status-line and safety-hook settings (the scripts in `claude_scripts/` are the TypeScript's, byte for byte), runs one
//! task over stream-json and reads its events, the run's own caps, the usage limit and the quota file. A library:
//! nothing in the service calls it. Not here: the quick answer (`claudeAsk*`) and the quota cost history.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use super::api::{ProcessRunner, RunEvent, RunSpec};
use super::runner::{InputRunner, SystemRunner};
use crate::agent_rules::pattern;
use crate::json::Value;

/// How long `--version` and the sign-in question may take.
const ASK_LIMIT: Duration = Duration::from_secs(20);
/// The turn cap of one run when the settings give none (`CLAUDE_MAX_TURNS`).
pub const CLAUDE_MAX_TURNS: u32 = 80;
/// Variables that would bill an API account or another cloud instead of the user's subscription (`PAID_ENV`).
const PAID_ENV: [&str; 7] = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDECODE"];
/// Tools a run never gets: the web and pushing.
const DENIED: [&str; 6] = ["WebFetch", "WebSearch", "Bash(git push:*)", "Bash(git remote:*)", "Bash(curl:*)", "Bash(wget:*)"];
/// The status line of KesherAI's runs (`STATUS_LINE_SCRIPT`).
pub const STATUS_LINE_SCRIPT: &str = include_str!("claude_scripts/statusline.cjs.txt");
/// The pre-execution safety hook (`SAFETY_HOOK_SCRIPT`).
pub const SAFETY_HOOK_SCRIPT: &str = include_str!("claude_scripts/safety-hook.cjs.txt");

/// How to start a coder's program: the program and what comes before KesherAI's own arguments.
#[derive(Debug, Clone, PartialEq)]
pub struct Cli {
    /// The program.
    pub program: String,
    /// Arguments before KesherAI's own.
    pub pre: Vec<String>,
}

/// A variable of an environment list.
pub(super) fn var<'a>(env: &'a [(String, String)], name: &str) -> Option<&'a str> {
    env.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

/// The folders of the PATH, quotes and blanks taken off.
pub(super) fn path_dirs(env: &[(String, String)], windows: bool) -> Vec<String> {
    let path = var(env, "PATH").or_else(|| var(env, "Path")).unwrap_or("");
    path.split(if windows { ';' } else { ':' })
        .map(|d| d.trim())
        .map(|d| d.strip_prefix('"').unwrap_or(d))
        .map(|d| d.strip_suffix('"').unwrap_or(d).to_string())
        .filter(|d| !d.is_empty())
        .collect()
}

/// Joins with the system's separator (Windows paths are built the same on any computer, for the tests).
pub(super) fn join(windows: bool, base: &str, parts: &[&str]) -> String {
    let sep = if windows { '\\' } else { '/' };
    let mut out = base.trim_end_matches(['/', '\\']).to_string();
    for part in parts {
        out.push(sep);
        out.push_str(part);
    }
    out
}

/// `findClaude`: the native installer's place first, then the PATH; on Windows an npm install's `cli.js` is run with
/// `node` (no shell, so never the `.cmd` shim).
pub fn find_claude(windows: bool, env: &[(String, String)], home: &str, node: &str, exists: &dyn Fn(&str) -> bool) -> Option<Cli> {
    let dirs = path_dirs(env, windows);
    let found = |program: String| Cli { program, pre: Vec::new() };
    if windows {
        let user = var(env, "USERPROFILE").filter(|v| !v.is_empty()).unwrap_or(home);
        let first = join(true, user, &[".local", "bin", "claude.exe"]);
        if let Some(exe) = std::iter::once(first).chain(dirs.iter().map(|d| join(true, d, &["claude.exe"]))).find(|p| exists(p)) {
            return Some(found(exe));
        }
        return dirs
            .iter()
            .filter(|d| exists(&join(true, d, &["claude.cmd"])))
            .map(|d| join(true, d, &["node_modules", "@anthropic-ai", "claude-code", "cli.js"]))
            .find(|cli| exists(cli))
            .map(|cli| Cli { program: node.to_string(), pre: vec![cli] });
    }
    std::iter::once(join(false, home, &[".local", "bin", "claude"]))
        .chain(dirs.iter().map(|d| join(false, d, &["claude"])))
        .chain(["/opt/homebrew/bin/claude".to_string(), "/usr/local/bin/claude".to_string()])
        .find(|p| exists(p))
        .map(found)
}

/// The environment with `ELECTRON_RUN_AS_NODE=1` when the program that runs scripts is Electron.
pub(super) fn as_node(mut env: Vec<(String, String)>, electron: bool) -> Vec<(String, String)> {
    if electron {
        env.retain(|(k, _)| k != "ELECTRON_RUN_AS_NODE");
        env.push(("ELECTRON_RUN_AS_NODE".to_string(), "1".to_string()));
    }
    env
}

/// `claudeEnv`. Names are compared in any case, so a differently written one is taken out too.
pub fn claude_env(base: &[(String, String)], electron: bool) -> Vec<(String, String)> {
    as_node(base.iter().filter(|(k, _)| !PAID_ENV.iter().any(|p| k.eq_ignore_ascii_case(p))).cloned().collect(), electron)
}

/// `claudeArgs`: edits only in the worktree, shell only for the allowed check commands and read-only git.
pub fn claude_args(settings: &str, commands: &[String], model: &str, effort: &str, max_turns: f64) -> Vec<String> {
    let mut args: Vec<String> = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--setting-sources", "project", "--strict-mcp-config", "--settings"]
        .map(String::from)
        .to_vec();
    args.push(settings.to_string());
    args.push("--allowedTools".to_string());
    args.extend(commands.iter().map(|c| c.trim()).filter(|c| !c.is_empty() && !c.contains(|x: char| "\n;|&`$<>()".contains(x))).map(|c| format!("Bash({c}:*)")));
    args.extend(["Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "--disallowedTools"].map(String::from));
    args.extend(DENIED.map(String::from));
    args.push("--max-turns".to_string());
    args.push(if max_turns > 0.0 { format!("{}", max_turns.floor() as u64) } else { CLAUDE_MAX_TURNS.to_string() });
    if !model.trim().is_empty() {
        args.extend(["--model".to_string(), model.trim().to_string()]);
    }
    if ["low", "medium", "high"].contains(&effort) {
        args.extend(["--effort".to_string(), effort.to_string()]);
    }
    args
}

/// What [`write_claude_settings`] wrote.
pub struct Settings {
    /// The settings file given with `--settings`.
    pub settings: PathBuf,
    /// The quota file the status line writes.
    pub quota: PathBuf,
    /// The safety hook script.
    pub hook: PathBuf,
}

/// `writeClaudeSettings`: the two scripts and the settings file in KesherAI's own folder for Claude Code.
pub fn write_claude_settings(dir: &Path, node: &str) -> Result<Settings, String> {
    let fail = |e: std::io::Error| e.to_string();
    fs::create_dir_all(dir).map_err(fail)?;
    let (script, hook, quota, settings) = (dir.join("statusline.cjs"), dir.join("safety-hook.cjs"), dir.join("quota.json"), dir.join("settings.json"));
    fs::write(&script, STATUS_LINE_SCRIPT).map_err(fail)?;
    fs::write(&hook, SAFETY_HOOK_SCRIPT).map_err(fail)?;
    // Forward slashes work for Node on Windows and need no escaping in either shell.
    let q = |p: &str| format!("\"{}\"", p.replace('\\', "/"));
    let text = |s: String| Value::Str(s).write();
    let status = text(format!("{} {} {}", q(node), q(&script.to_string_lossy()), q(&quota.to_string_lossy())));
    let run_hook = text(format!("{} {}", q(node), q(&hook.to_string_lossy())));
    let lines = [
        "{", " \"statusLine\": {", "  \"type\": \"command\",", &format!("  \"command\": {status},"), "  \"padding\": 0", " },", " \"hooks\": {", "  \"PreToolUse\": [", "   {",
        "    \"matcher\": \"Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit\",", "    \"hooks\": [", "     {", "      \"type\": \"command\",", &format!("      \"command\": {run_hook},"), "      \"timeout\": 10",
        "     }", "    ]", "   }", "  ]", " }", "}",
    ]
    .join("\n");
    fs::write(&settings, lines).map_err(fail)?;
    Ok(Settings { settings, quota, hook })
}

/// The full token split of a run (cache reads included) and its turns.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ClaudeUse {
    /// Fresh input.
    pub input: f64,
    /// Read from the cache.
    pub cache_read: f64,
    /// Written to the cache.
    pub cache_write: f64,
    /// Written by the model.
    pub output: f64,
    /// `num_turns`.
    pub turns: f64,
}

/// One thing a run's stream said (`ClaudeEvent`).
#[derive(Debug, Clone, PartialEq)]
pub enum ClaudeEvent {
    /// The run began.
    Init(Option<String>),
    /// A tool call.
    Step {
        /// The tool.
        tool: String,
        /// Its arguments (`Null` when none).
        args: Value,
        /// The call's id.
        id: Option<String>,
    },
    /// Words of the model.
    Text(String),
    /// One turn's whole usage.
    Usage {
        /// The message's id.
        id: String,
        /// Its tokens, cache reads included.
        tokens: f64,
    },
    /// A tool's answer.
    ToolResult {
        /// The call's id.
        id: String,
        /// The start of its error, when it failed.
        error: Option<String>,
    },
    /// A rate-limit report.
    Limit {
        /// `five_hour`, `seven_day`, …
        window: Option<String>,
        /// Percent used.
        used: Option<f64>,
        /// When it resets (ms).
        resets_at: Option<f64>,
        /// `allowed`, `rejected`, …
        status: Option<String>,
    },
    /// An answer's end.
    Result {
        /// It succeeded.
        ok: bool,
        /// Its text.
        text: String,
        /// `success`, `error_max_turns`, …
        subtype: Option<String>,
        /// Fresh tokens plus output.
        tokens: f64,
        /// The full split.
        usage: Option<ClaudeUse>,
    },
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn array(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// A count of a usage object: whole and positive, else none.
pub(super) fn count(v: Option<&Value>) -> f64 {
    v.and_then(Value::as_f64).filter(|n| n.is_finite() && *n > 0.0).map_or(0.0, f64::floor)
}

/// An epoch in seconds or milliseconds, as milliseconds.
fn epoch_ms(n: Option<f64>) -> Option<f64> {
    n.filter(|n| n.is_finite() && *n > 0.0).map(|n| if n < 1e12 { n * 1000.0 } else { n })
}

fn result_use(usage: Option<&Value>, turns: Option<&Value>) -> Option<ClaudeUse> {
    let u = usage?;
    let out = ClaudeUse { input: count(u.get("input_tokens")), cache_read: count(u.get("cache_read_input_tokens")), cache_write: count(u.get("cache_creation_input_tokens")), output: count(u.get("output_tokens")), turns: count(turns) };
    (out.input + out.cache_read + out.cache_write + out.output > 0.0).then_some(out)
}

/// The first `n` UTF-16 units, as JavaScript's `slice(0, n)` (a split character is left out).
pub(super) fn head(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

/// The last `n` UTF-16 units, as `slice(-n)`.
pub(super) fn tail(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices().rev() {
        units += c.len_utf16();
        if units > n {
            return &s[i + c.len_utf8()..];
        }
    }
    s
}

/// `parseClaudeLine`: what one line of stream-json says; anything else is nothing.
pub fn parse_claude_line(line: &str) -> Vec<ClaudeEvent> {
    let Some(j) = Value::parse(line) else { return Vec::new() };
    let message = j.get("message");
    let content = array(message.and_then(|m| m.get("content")));
    let own = |k: &str| str_of(&j, k).map(str::to_string);
    match str_of(&j, "type").unwrap_or("") {
        "system" if str_of(&j, "subtype") == Some("init") => vec![ClaudeEvent::Init(own("model"))],
        "assistant" => {
            let mut out = Vec::new();
            for c in content {
                match (str_of(c, "type"), str_of(c, "name"), str_of(c, "text")) {
                    (Some("tool_use"), Some(name), _) => out.push(ClaudeEvent::Step { tool: name.to_string(), args: c.get("input").cloned().unwrap_or(Value::Null), id: str_of(c, "id").map(str::to_string) }),
                    (Some("text"), _, Some(text)) if !text.trim().is_empty() => out.push(ClaudeEvent::Text(text.to_string())),
                    _ => {}
                }
            }
            let used = result_use(message.and_then(|m| m.get("usage")), None);
            if let (Some(u), Some(id)) = (used, message.and_then(|m| str_of(m, "id"))) {
                out.push(ClaudeEvent::Usage { id: id.to_string(), tokens: u.input + u.cache_read + u.cache_write + u.output });
            }
            out
        }
        "user" => content
            .iter()
            .filter_map(|c| {
                let id = str_of(c, "tool_use_id").filter(|_| str_of(c, "type") == Some("tool_result"))?;
                let raw = match c.get("content") {
                    Some(Value::Arr(parts)) => parts.iter().map(|p| str_of(p, "text").unwrap_or("")).collect::<Vec<_>>().join("\n"),
                    other => other.and_then(Value::as_str).unwrap_or("").to_string(),
                };
                let error = matches!(c.get("is_error"), Some(Value::Bool(true))).then(|| if raw.is_empty() { "error".to_string() } else { head(&raw, 2000).to_string() });
                Some(ClaudeEvent::ToolResult { id: id.to_string(), error })
            })
            .collect(),
        "rate_limit_event" => limit_events(j.get("rate_limit_info").unwrap_or(&Value::Null)),
        "result" => {
            let usage = j.get("usage");
            let tokens = usage.map_or(0.0, |u| count(u.get("input_tokens")) + count(u.get("output_tokens")) + count(u.get("cache_creation_input_tokens")));
            let ok = !matches!(j.get("is_error"), Some(Value::Bool(true))) && j.get("subtype").is_none_or(|s| s.as_str() == Some("success"));
            vec![ClaudeEvent::Result { ok, text: own("result").unwrap_or_default(), subtype: own("subtype"), tokens, usage: result_use(usage, j.get("num_turns")) }]
        }
        _ => Vec::new(),
    }
}

fn limit_events(i: &Value) -> Vec<ClaudeEvent> {
    let at = |v: &Value| epoch_ms(v.get("resetsAt").filter(|x| **x != Value::Null).or_else(|| v.get("resets_at")).and_then(Value::as_f64));
    let percent = |u: f64| if u <= 1.0 { u * 100.0 } else { u };
    let status = str_of(i, "status").map(str::to_string);
    if let Some(Value::Obj(windows)) = i.get("unifiedWindows") {
        let out: Vec<ClaudeEvent> = windows
            .iter()
            .filter(|(name, _)| name == "five_hour" || name == "seven_day")
            .filter_map(|(name, w)| Some(ClaudeEvent::Limit { window: Some(name.clone()), used: Some(percent(w.get("utilization").and_then(Value::as_f64)?)), resets_at: Some(at(w)?), status: status.clone() }))
            .collect();
        if !out.is_empty() {
            return out;
        }
    }
    let window = i.get("rateLimitType").filter(|x| **x != Value::Null).or_else(|| i.get("rate_limit_type")).and_then(Value::as_str).map(str::to_string);
    vec![ClaudeEvent::Limit { window, used: i.get("utilization").and_then(Value::as_f64).map(percent), resets_at: at(i), status }]
}

/// The captures of a fixed pattern's first match, as texts.
pub(super) fn captures(matcher: &RegexMatcher, text: &str) -> Option<Vec<Option<String>>> {
    let mut caps = matcher.new_captures().ok()?;
    if !matcher.captures(text.as_bytes(), &mut caps).ok()? {
        return None;
    }
    Some((0..caps.len()).map(|i| caps.get(i).map(|m| String::from_utf8_lossy(&text.as_bytes()[m]).into_owned())).collect())
}

macro_rules! rx {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| pattern($source, true))
    }};
}

/// Whether a fixed pattern matches anywhere in the text (line ends included, unlike `found`).
pub(super) fn matches(matcher: &RegexMatcher, text: &str) -> bool {
    matcher.is_match(text.as_bytes()).unwrap_or(true)
}

/// `usageLimitOf`: whether a message is "usage limit reached", and when it resets when it says so.
pub fn usage_limit_of(text: &str) -> Option<Option<f64>> {
    let limit = rx!(r"usage limit reached|you['’]ve (hit|reached) your (usage |session |weekly )?limit|(5-hour|five-hour|weekly|session) limit (reached|hit)|limit will reset|limit resets");
    if !matches(limit, text) {
        return None;
    }
    Some(captures(rx!(r"\|([0-9]{10,13}){B}"), text).and_then(|c| epoch_ms(c.get(1).cloned().flatten()?.parse().ok())))
}

/// Which model and effort a run gets (`pickClaudeModel` of packages/shared/src/claude-code.ts): a small task (docs
/// only, one file, or a change of words or style) runs on the small model at low effort.
pub fn pick_claude_model(task: &Value, model: &str, effort: &str, cheap_small: bool) -> (String, String) {
    if let Some(own) = crate::tasks::failover::pinned_model(task).filter(|m| crate::tasks::failover::is_claude_model_id(m)) {
        return (own.to_string(), effort.to_string());
    }
    let paths: Vec<String> = array(task.get("allowedPaths"))
        .iter()
        .filter_map(Value::as_str)
        .map(|p| p.trim().replace('\\', "/"))
        .map(|p| p.strip_prefix("./").map(str::to_string).unwrap_or(p))
        .filter(|p| !p.is_empty())
        .collect();
    let max_files = task.get("maxFiles").and_then(Value::as_f64).unwrap_or(0.0);
    let lower_ends = |p: &str, end: &str| p.to_ascii_lowercase().ends_with(end);
    let docs_only = !paths.is_empty() && paths.iter().all(|p| p.starts_with("docs/") || lower_ends(p, ".md") || lower_ends(p, ".txt"));
    let one_file = max_files <= 1.0 || matches!(paths.as_slice(), [p] if !p.contains('*') && !p.ends_with('/') && matches(rx!(r"\.[A-Za-z0-9_]+$"), p));
    let title = str_of(task, "title").unwrap_or("").to_lowercase();
    let style = matches(rx!(r"(^|[^a-z0-9_])(typo|wording|rename label|copy text|css|style|styling)($|[^a-z0-9_])"), &title) && max_files <= 2.0;
    if cheap_small && (docs_only || one_file || style) {
        return ("haiku".to_string(), "low".to_string());
    }
    (model.to_string(), effort.to_string())
}

/// Per-task caps of one run (`ClaudeCaps`); 0 turns one off.
#[derive(Debug, Clone, Copy)]
pub struct ClaudeCaps {
    /// The run's total tokens, cache reads included.
    pub max_tokens: f64,
    /// The same check failing the same way this many times.
    pub same_failure_stop: u32,
}

/// A number with thousands separators, as `toLocaleString("en-US")` for whole ones.
fn grouped(n: f64) -> String {
    let digits = format!("{n:.0}");
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// `ClaudeCapWatch`: the two caps KesherAI sets itself (the turn cap is Claude Code's own `--max-turns`).
pub struct ClaudeCapWatch {
    caps: ClaudeCaps,
    commands: Vec<String>,
    seen: BTreeSet<String>,
    calls: BTreeMap<String, String>,
    fails: BTreeMap<String, u32>,
    /// Tokens so far.
    pub total: f64,
}

impl ClaudeCapWatch {
    /// A watch of one run.
    pub fn new(caps: ClaudeCaps, commands: &[String]) -> Self {
        Self { caps, commands: commands.to_vec(), seen: BTreeSet::new(), calls: BTreeMap::new(), fails: BTreeMap::new(), total: 0.0 }
    }

    /// Feeds one event; the note when the run must stop now.
    pub fn feed(&mut self, event: &ClaudeEvent) -> Option<String> {
        match event {
            ClaudeEvent::Usage { id, tokens } => {
                if !self.seen.insert(id.clone()) {
                    return None;
                }
                self.total += tokens;
                (self.caps.max_tokens > 0.0 && self.total >= self.caps.max_tokens).then(|| {
                    format!("Stopped at the token cap ({} of {} tokens, cache reads included). Split the task into a narrower one, or raise the cap in Settings › Task inbox › Claude Code.", grouped(self.total), grouped(self.caps.max_tokens))
                })
            }
            ClaudeEvent::Step { tool, args, id: Some(id) } if tool == "Bash" => {
                let command = str_of(args, "command").unwrap_or("").trim();
                if !command.is_empty() && self.commands.iter().any(|c| !c.trim().is_empty() && command.starts_with(c.trim())) {
                    let one_line = collapse(command);
                    self.calls.insert(id.clone(), head(&one_line, 200).to_string());
                }
                None
            }
            ClaudeEvent::ToolResult { id, error: Some(error) } if self.caps.same_failure_stop > 0 => {
                let command = self.calls.get(id)?;
                // Numbers (times, counts, line numbers) differ between runs of the same failure.
                let mut plain = String::new();
                for c in error.chars() {
                    if !c.is_ascii_digit() {
                        plain.push(c);
                    } else if !plain.ends_with('#') {
                        plain.push('#');
                    }
                }
                let key = format!("{command}\n{}", head(&collapse(&plain), 400));
                let n = self.fails.entry(key).or_insert(0);
                *n += 1;
                (*n >= self.caps.same_failure_stop).then(|| format!("Stopped: the check \"{}\" failed {n} times with the same error. Ask for a narrower task, or fix the cause and run it again.", head(command, 60)))
            }
            _ => None,
        }
    }
}

/// `replace(/\s+/g, " ")`.
pub(super) fn collapse(text: &str) -> String {
    let mut out = String::new();
    let mut blank = false;
    for c in text.chars() {
        if c.is_whitespace() || c == '\u{feff}' {
            blank = true;
            continue;
        }
        if blank {
            out.push(' ');
            blank = false;
        }
        out.push(c);
    }
    if blank {
        out.push(' ');
    }
    out
}

/// One window of the subscription.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Window {
    /// 0 to 100.
    pub used_percentage: f64,
    /// When it resets (ms).
    pub resets_at: f64,
}

/// The last quota reading (`ClaudeQuota`).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Quota {
    /// The 5-hour window.
    pub five_hour: Option<Window>,
    /// The weekly window.
    pub seven_day: Option<Window>,
    /// When it was read (ms).
    pub at: f64,
}

/// `readClaudeQuota`.
pub fn read_claude_quota(file: &Path) -> Option<Quota> {
    let j = Value::parse(&fs::read_to_string(file).ok()?)?;
    let window = |key: &str| {
        let w = j.get(key)?;
        Some(Window { used_percentage: w.get("usedPercentage")?.as_f64()?.clamp(0.0, 100.0), resets_at: w.get("resetsAt")?.as_f64()? })
    };
    Some(Quota { five_hour: window("fiveHour"), seven_day: window("sevenDay"), at: j.get("at")?.as_f64()? })
}

/// `mergeClaudeLimit`: puts one rate-limit event into the quota file; the reading afterwards.
pub fn merge_claude_limit(file: &Path, event: &ClaudeEvent, now: f64) -> Result<Option<Quota>, String> {
    // One write at a time: one stream line gives two windows.
    static WRITING: Mutex<()> = Mutex::new(());
    let _one = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    let ClaudeEvent::Limit { window, used, resets_at, status } = event else { return Ok(None) };
    let read = read_claude_quota(file);
    let mut q = read.unwrap_or(Quota { at: now, ..Quota::default() });
    let known = |q: Quota| (q.five_hour.is_some() || q.seven_day.is_some()).then_some(q);
    let five = match window.as_deref() {
        Some("five_hour") => true,
        Some("seven_day" | "seven_day_opus") => false,
        _ => return Ok(known(q)),
    };
    let Some(resets_at) = resets_at.filter(|r| *r != 0.0) else { return Ok(known(q)) };
    let old = if five { q.five_hour } else { q.seven_day };
    // A rejected window without a percent is full.
    let Some(used) = used.or_else(|| (status.as_deref() == Some("rejected")).then_some(100.0)).or_else(|| old.map(|w| w.used_percentage)) else { return Ok(known(q)) };
    let new = Some(Window { used_percentage: used, resets_at });
    if five {
        q.five_hour = new;
    } else {
        q.seven_day = new;
    }
    q.at = now;
    let write = |w: Window| Value::Obj(vec![("usedPercentage".into(), Value::number(w.used_percentage)), ("resetsAt".into(), Value::number(w.resets_at))]);
    let mut members: Vec<(String, Value)> = Vec::new();
    members.extend(q.five_hour.map(|w| ("fiveHour".to_string(), write(w))));
    members.extend(q.seven_day.map(|w| ("sevenDay".to_string(), write(w))));
    members.push(("at".to_string(), Value::number(q.at)));
    let fail = |e: std::io::Error| e.to_string();
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(fail)?;
    }
    let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&tmp, Value::Obj(members).write()).map_err(fail)?;
    fs::rename(&tmp, file).map_err(fail)?;
    Ok(Some(q))
}

/// Runs a coder's program once with these arguments, for the checks: the exit code (-1: it did not start or was ended
/// after `limit`) and what it printed. It gets exactly `env`; a timeout ends what it started too.
pub fn run_once(cli: &Cli, args: &[&str], env: &[(String, String)], limit: Duration) -> (i32, String) {
    let mut runner = SystemRunner::given_environment_only();
    let spec = RunSpec {
        program: cli.program.clone(),
        args: cli.pre.iter().cloned().chain(args.iter().map(|a| a.to_string())).collect(),
        cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        env: env.to_vec(),
        stdin: None,
    };
    let Ok(run) = runner.start(&spec) else { return (-1, String::new()) };
    let (mut out, mut err) = (String::new(), String::new());
    let started = Instant::now();
    loop {
        for event in runner.poll(run) {
            match event {
                RunEvent::Stdout(text) if out.len() < 1 << 20 => out.push_str(&text),
                RunEvent::Stderr(text) if err.len() < 1 << 20 => err.push_str(&text),
                RunEvent::Exit(code) => return (code.unwrap_or(-1), out + &err),
                _ => {}
            }
        }
        if started.elapsed() > limit {
            return (-1, out + &err);
        }
        thread::sleep(Duration::from_millis(10));
    }
}

/// What the install and sign-in check found.
#[derive(Debug, Default, PartialEq)]
pub struct ClaudeCheck {
    /// `claude` answered `--version`.
    pub installed: bool,
    /// Its version.
    pub version: Option<String>,
    /// `claude auth status` said so.
    pub logged_in: Option<bool>,
    /// `subscription`, `api-key` or `none`.
    pub account: Option<&'static str>,
    /// The subscription's name.
    pub plan: Option<String>,
}

/// The first `1.2.3` in a text.
pub(super) fn version_in(text: &str) -> Option<String> {
    captures(rx!(r"[0-9]+\.[0-9]+\.[0-9]+"), text)?.into_iter().next().flatten()
}

/// `checkClaude`; `ask` runs the program ([`run_once`] with [`claude_env`]).
pub fn check_claude(ask: &dyn Fn(&[&str]) -> (i32, String)) -> ClaudeCheck {
    let (code, out) = ask(&["--version"]);
    let version = version_in(&out);
    if code != 0 || version.is_none() {
        return ClaudeCheck::default();
    }
    let mut check = ClaudeCheck { installed: true, version, ..ClaudeCheck::default() };
    let (_, out) = ask(&["auth", "status", "--json"]);
    let Some(j) = out.find('{').and_then(|at| Value::parse(&out[at..])) else { return check };
    let logged_in = matches!(j.get("loggedIn"), Some(Value::Bool(true)));
    let method = str_of(&j, "authMethod").unwrap_or("");
    check.logged_in = Some(logged_in);
    check.account = Some(if !logged_in || method == "none" { "none" } else if matches(rx!("api.?key"), method) { "api-key" } else { "subscription" });
    check.plan = str_of(&j, "subscriptionType").map(str::to_string).filter(|p| !p.is_empty());
    check
}

/// The limit of [`run_once`] for the checks.
pub fn ask_limit() -> Duration {
    ASK_LIMIT
}

/// What the watcher of a run orders.
pub enum Order {
    /// End the program and what it started.
    Stop,
    /// One more user message (the rescue hint).
    Hint(String),
}

/// Follows one run: the run guard, the caps and the user's Stop.
pub trait ClaudeWatcher {
    /// Each event, in order.
    fn event(&mut self, event: &ClaudeEvent);
    /// Asked while the program runs.
    fn poll(&mut self) -> Option<Order>;
}

/// How one run ended (`ClaudeRunEnd`).
#[derive(Debug, Default, PartialEq)]
pub struct ClaudeRunEnd {
    /// The exit code; `None` when it was stopped.
    pub code: Option<i32>,
    /// The last result: succeeded, its text, its subtype.
    pub result: Option<(bool, String, Option<String>)>,
    /// Tokens over all its answers.
    pub tokens: f64,
    /// The same with cache reads.
    pub usage: Option<ClaudeUse>,
    /// The subscription's limit stopped it (`Some(None)`: no reset time said).
    pub limit: Option<Option<f64>>,
    /// The end of its error output.
    pub stderr: String,
}

/// A user message of stream-json input.
fn user_message(text: &str) -> String {
    let obj = |m: Vec<(&str, Value)>| Value::Obj(m.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
    let content = Value::Arr(vec![obj(vec![("type", Value::text("text")), ("text", Value::text(text))])]);
    let message = obj(vec![("role", Value::text("user")), ("content", content)]);
    format!("{}\n", obj(vec![("type", Value::text("user")), ("message", message)]).write())
}

/// The environment and folder of a run.
pub struct ClaudeRun<'a> {
    /// How to start it ([`find_claude`]).
    pub cli: &'a Cli,
    /// The worktree.
    pub cwd: &'a str,
    /// [`claude_args`].
    pub args: Vec<String>,
    /// [`claude_env`]; the program gets nothing else from a [`SystemRunner::given_environment_only`].
    pub env: Vec<(String, String)>,
    /// The task's prompt.
    pub prompt: &'a str,
}

/// `runClaude`: the prompt as the first message, every line to the watcher; the input closes when every message sent
/// has its result, so the program ends by itself.
pub fn run_claude(runner: &mut dyn InputRunner, run: ClaudeRun<'_>, watcher: &mut dyn ClaudeWatcher) -> ClaudeRunEnd {
    let spec = RunSpec {
        program: run.cli.program.clone(),
        args: run.cli.pre.iter().cloned().chain(run.args).collect(),
        cwd: run.cwd.to_string(),
        env: run.env,
        stdin: Some(user_message(run.prompt)),
    };
    let mut end = ClaudeRunEnd::default();
    let handle = match runner.start_open(&spec) {
        Ok(handle) => handle,
        Err(e) => return ClaudeRunEnd { code: Some(-1), stderr: e, ..end },
    };
    let (mut pending, mut waiting, mut closed, mut stopped) = (String::new(), 1u32, false, false);
    loop {
        let events = runner.poll(handle);
        let idle = events.is_empty();
        let mut ended = false;
        for event in events {
            match event {
                RunEvent::Stdout(text) => pending.push_str(&text),
                RunEvent::Stderr(text) => {
                    end.stderr.push_str(&text);
                    end.stderr = tail(&end.stderr, 4000).to_string();
                }
                RunEvent::Exit(code) => {
                    end.code = code;
                    ended = true;
                }
            }
        }
        let cut = if ended { pending.len() } else { pending.rfind('\n').map_or(0, |i| i + 1) };
        for line in pending[..cut].split('\n') {
            for said in parse_claude_line(line.strip_suffix('\r').unwrap_or(line)) {
                match &said {
                    ClaudeEvent::Limit { status: Some(status), resets_at, .. } if status == "rejected" => end.limit = Some(*resets_at),
                    ClaudeEvent::Result { ok, text, subtype, tokens, usage } => {
                        end.result = Some((*ok, text.clone(), subtype.clone()));
                        end.tokens += tokens;
                        if let Some(u) = usage {
                            let t = end.usage.get_or_insert_with(ClaudeUse::default);
                            *t = ClaudeUse { input: t.input + u.input, cache_read: t.cache_read + u.cache_read, cache_write: t.cache_write + u.cache_write, output: t.output + u.output, turns: t.turns + u.turns };
                        }
                        if let Some(until) = (!ok).then(|| usage_limit_of(text)).flatten() {
                            end.limit = Some(until.or(end.limit.flatten()));
                        }
                        waiting = waiting.saturating_sub(1);
                        if waiting == 0 && !closed {
                            closed = true;
                            runner.close_input(handle);
                        }
                    }
                    _ => {}
                }
                watcher.event(&said);
            }
        }
        pending.drain(..cut);
        if ended {
            break;
        }
        if !stopped {
            match watcher.poll() {
                Some(Order::Stop) => {
                    stopped = true;
                    runner.stop(handle);
                }
                Some(Order::Hint(text)) if !closed && runner.send(handle, user_message(&text)) => waiting += 1,
                _ => {}
            }
        }
        if idle {
            thread::sleep(Duration::from_millis(20));
        }
    }
    if end.limit.is_none() && !end.result.as_ref().is_some_and(|r| r.0) {
        end.limit = usage_limit_of(&end.stderr);
    }
    end.stderr = end.stderr.trim().to_string();
    end
}
