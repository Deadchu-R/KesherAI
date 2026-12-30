//! The hard rules of the run guard (K104), as `limitsFor`, `stopNote`, `RunWatch`, `shellCommandOf`, `hardBlockReason`
//! and `RunGuard.step`/`tick` of packages/core/src/agent-watch.ts: change them together. No progress, the same step
//! again, the request budget, the safety ceiling and a blocked command stop a run. The rescue hint and the watchdog need
//! a model, so they stay in the app (without them the app stops at once too).

use std::path::Path;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::claude_run::{collapse, head, matches};
use super::worktree::Git;
use crate::agent_rules::{danger_reason, delete_outside, pattern};
use crate::json::Value;

/// How often a run is looked at (ms).
pub const WATCH_EVERY_MS: u64 = 30_000;
/// The same step this many times in a row stops the run.
pub const REPEAT_LIMIT: u32 = 4;
/// The safety ceiling never goes below this many minutes.
const SAFETY_FLOOR_MINUTES: f64 = 120.0;
/// A step among this many recent ones is not progress.
const RECENT_STEPS: usize = 8;

/// Why a run is stopped.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum StopReason {
    /// No progress.
    Stall,
    /// The same step again and again.
    Repeat,
    /// The request budget.
    Budget,
    /// The safety ceiling.
    Ceiling,
    /// A blocked command.
    Danger,
}

/// The limits of one task.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Limits {
    /// The stall window.
    pub stall_minutes: f64,
    /// The most steps of one run.
    pub max_requests: f64,
    /// The ceiling of the whole run.
    pub ceiling_minutes: f64,
}

/// `limitsFor`: the task's own minutes and the settings (`None`: unset).
pub fn limits_for(task_minutes: f64, max_minutes: Option<f64>, stall_minutes: Option<f64>, max_requests: Option<f64>) -> Limits {
    Limits {
        stall_minutes: stall_minutes.unwrap_or(10.0).max(1.0),
        max_requests: max_requests.unwrap_or(80.0).max(1.0),
        ceiling_minutes: task_minutes.max(max_minutes.unwrap_or(0.0)).max(SAFETY_FLOOR_MINUTES),
    }
}

/// `stopNote`.
pub fn stop_note(reason: StopReason, limits: &Limits) -> String {
    match reason {
        StopReason::Stall => format!("Stopped: no progress for {} minutes.", limits.stall_minutes),
        StopReason::Repeat => format!("Stopped: the same step repeated {REPEAT_LIMIT} times."),
        StopReason::Budget => format!("Stopped at the request budget ({}).", limits.max_requests),
        StopReason::Ceiling => format!("Stopped at the {}-minute safety limit.", limits.ceiling_minutes),
        StopReason::Danger => "Stopped: a step ran a dangerous command (the reason is in the watch log).".to_string(),
    }
}

/// A step's key: the same tool and arguments (members in any order) give the same key.
fn step_key(tool: &str, args: &Value) -> String {
    fn sorted(v: &Value) -> Value {
        match v {
            Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
            Value::Obj(members) => {
                let mut members: Vec<(String, Value)> = members.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
                members.sort_by(|a, b| a.0.cmp(&b.0));
                Value::Obj(members)
            }
            other => other.clone(),
        }
    }
    format!("{tool}:{}", args.as_str().map_or_else(|| sorted(args).write(), str::to_string))
}

/// `shellCommandOf`: the command line of a shell step.
pub fn shell_command_of(tool: &str, args: &Value) -> Option<String> {
    static SHELL: OnceLock<RegexMatcher> = OnceLock::new();
    if !matches(SHELL.get_or_init(|| pattern("^(bash|shell|sh|run_command|run_shell_command|execute|exec|terminal|powershell|cmd|command)$", true)), tool.trim()) {
        return None;
    }
    let trimmed = |v: &str| (!v.trim().is_empty()).then(|| v.trim().to_string());
    if let Some(text) = args.as_str() {
        return trimmed(text);
    }
    let inner = args.get("input").filter(|i| matches!(i, Value::Obj(_) | Value::Arr(_))).unwrap_or(args);
    ["command", "cmd", "script", "input"].iter().find_map(|k| inner.get(k).and_then(Value::as_str).and_then(trimmed))
}

/// `hardBlockReason`: what must never happen from any executor (Claude Code has its own permissions for the rest).
pub fn hard_block_reason(command: &str, workspace: &str) -> Option<String> {
    macro_rules! rx {
        ($source:expr, $any_case:expr) => {{
            static CELL: OnceLock<RegexMatcher> = OnceLock::new();
            CELL.get_or_init(|| pattern($source, $any_case))
        }};
    }
    // JavaScript's `\w` is ASCII; a name goes on only with these.
    let why = |m: &str| Some(m.to_string());
    if matches(rx!(r"{B}git\s+push{B}[^\n;&|]*(\s--force(-with-lease)?{B}|\s-[a-z]*f[a-z]*{B}|\s\+\S)", true), command) {
        return why("force-pushes");
    }
    if matches(rx!(r"{B}git\s+push{B}[^\n;&|]*(?:^|[\s:/])release(?:[^A-Za-z0-9_./-]|$)", true), command) {
        return why("pushes to the release branch");
    }
    let release = r"{B}git\s+(branch\s+(-[a-zA-Z]+\s+)*release(?:[^A-Za-z0-9_./-]|$)|checkout\s+(-[bB]\s+)?release(?:[^A-Za-z0-9_./-]|$)|switch\s+(-c\s+)?release(?:[^A-Za-z0-9_./-]|$)|reset{B}[^\n;&|]*\s(origin/)?release(?:[^A-Za-z0-9_./-]|$)|update-ref\s+\S*release(?:[^A-Za-z0-9_./-]|$))";
    if matches(rx!(release, false), command) {
        return why("changes the release branch");
    }
    if delete_outside(command, Some(workspace)).is_some() {
        return why("deletes files outside the task's worktree");
    }
    if matches(rx!(r"{B}git\s+add{B}[^\n;&|]*(\.env{B}|\.pem{B}|\.key{B}|id_rsa|credentials\.json)", true), command) {
        return why("adds secrets to git");
    }
    if matches(rx!(r"{B}git\s+commit{B}[^\n]*(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|(?:[A-Za-z]:[\\/]+Users[\\/]+|/home/|/Users/)[^\s\\/]+)", false), command) {
        return why("writes a secret or a personal path into git");
    }
    None
}

/// What the work folder looks like now: it changes when the work does.
pub fn work_fingerprint(git: &dyn Git, dir: &Path) -> String {
    let status = git.out(dir, &["status", "--porcelain"]).unwrap_or_default();
    let diff = git.out(dir, &["diff", "HEAD"]).unwrap_or_default();
    crate::websocket::sha1(format!("{status}\0{diff}").as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// A stop of the guard.
#[derive(Debug, Clone, PartialEq)]
pub struct Stopped {
    /// Why.
    pub reason: StopReason,
    /// The line for the task's watch log (a blocked command).
    pub log: Option<String>,
}

/// The guard of one run. It stops once; the clock is the caller's (ms).
pub struct Guard {
    limits: Limits,
    workspace: String,
    hard_only: bool,
    start: f64,
    last_progress: f64,
    requests: f64,
    fingerprint: Option<String>,
    previous: Option<String>,
    recent: Vec<String>,
    streak: u32,
    ceiling_passed: bool,
    stopped: bool,
}

impl Guard {
    /// The guard of a run that starts now. `hard_only`: Claude Code, which has its own permission system.
    pub fn new(limits: Limits, workspace: &str, hard_only: bool, now: f64) -> Self {
        Self { limits, workspace: workspace.to_string(), hard_only, start: now, last_progress: now, requests: 0.0, fingerprint: None, previous: None, recent: Vec::new(), streak: 0, ceiling_passed: false, stopped: false }
    }

    fn stop(&mut self, reason: StopReason, log: Option<String>) -> Option<Stopped> {
        self.stopped = true;
        Some(Stopped { reason, log })
    }

    /// The host does not end the run for this stop (a user's chat is only told): the guard watches on. A passed ceiling
    /// is not reported again, so a stall can still be seen.
    pub fn carry_on(&mut self, reason: StopReason) {
        self.stopped = false;
        self.ceiling_passed |= reason == StopReason::Ceiling;
    }

    /// `RunWatch.rescue`: one more stall window, and the repeat count starts again.
    pub fn rescue(&mut self, now: f64) {
        self.last_progress = now;
        self.streak = 0;
        self.previous = None;
    }

    /// Records one step.
    pub fn step(&mut self, tool: &str, args: &Value, now: f64) -> Option<Stopped> {
        if self.stopped {
            return None;
        }
        if let Some(command) = shell_command_of(tool, args) {
            let danger = if self.hard_only { hard_block_reason(&command, &self.workspace) } else { danger_reason(&command, Some(&self.workspace)).map(str::to_string) };
            if let Some(why) = danger {
                let kind = if self.hard_only { "Blocked command" } else { "Dangerous command" };
                let log = format!("{kind} ({why}): {}", head(&collapse(&command), 160));
                return self.stop(StopReason::Danger, Some(log));
            }
        }
        self.requests += 1.0;
        let key = step_key(tool, args);
        // Looking again at a background command is waiting, not a repeat; the stall window still applies.
        self.streak = match tool {
            "command_output" | "commands" => 0,
            _ if self.previous.as_ref() == Some(&key) => self.streak + 1,
            _ => 1,
        };
        if !self.recent.contains(&key) {
            self.last_progress = now;
        }
        self.recent.push(key.clone());
        let over = self.recent.len().saturating_sub(RECENT_STEPS);
        self.recent.drain(..over);
        self.previous = Some(key);
        if self.requests >= self.limits.max_requests {
            return self.stop(StopReason::Budget, None);
        }
        if self.streak >= REPEAT_LIMIT {
            return self.stop(StopReason::Repeat, None);
        }
        None
    }

    /// Looks at the clock and the work folder. `hold`: the run legitimately waits (an approval, a game), so the stall
    /// clock does not run. `fingerprint` ([`work_fingerprint`]) is asked only when it matters.
    pub fn tick(&mut self, now: f64, hold: bool, fingerprint: &mut dyn FnMut() -> String) -> Option<Stopped> {
        if self.stopped {
            return None;
        }
        if !self.ceiling_passed && now - self.start >= self.limits.ceiling_minutes * 60_000.0 {
            return self.stop(StopReason::Ceiling, None);
        }
        if hold {
            self.last_progress = now;
            return None;
        }
        let seen = fingerprint();
        if self.fingerprint.as_ref().is_some_and(|f| *f != seen) {
            self.last_progress = now;
        }
        self.fingerprint = Some(seen);
        if now - self.last_progress >= self.limits.stall_minutes * 60_000.0 {
            return self.stop(StopReason::Stall, None);
        }
        None
    }
}
