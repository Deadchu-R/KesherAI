//! When the Claude plan's usage is read again (KS-10), as packages/core/src/claude-usage.ts decides it: change them
//! together. Finding, checking and running Claude Code are the host's; the windows go into the quota file with
//! [`crate::tasks::claude_run::merge_claude_limit`], and `GET /api/claude/usage` reads it. `tests/provider_calls.rs`
//! replays the recording. A library nothing calls yet: nothing runs Claude.

use std::path::{Path, PathBuf};

use crate::tasks::claude_run::{merge_claude_limit, read_claude_quota, ClaudeEvent, Quota};

/// The shortest time between two checks.
pub const MIN_GAP_MS: f64 = 10.0 * 60_000.0;
/// How often the app's timer checks by itself.
pub const EVERY_MS: f64 = 30.0 * 60_000.0;

/// `probeArgs`: one short answer, the smallest model, no tools, no project settings.
pub fn probe_args(settings: &str) -> Vec<String> {
    let before = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources", "project", "--strict-mcp-config", "--settings"];
    let after = ["--max-turns", "1", "--disallowedTools", "Bash", "Edit", "Write", "WebFetch", "WebSearch", "Task", "NotebookEdit", "--model", "haiku"];
    before.iter().copied().chain([settings]).chain(after).map(String::from).collect()
}

/// What the sign-in check found.
#[derive(Debug, Clone, Copy)]
pub struct SignIn {
    /// Claude Code answers.
    pub installed: bool,
    /// Someone is signed in.
    pub logged_in: bool,
    /// With an API key, not a subscription.
    pub api_key: bool,
}

/// What the watch needs from the app.
pub trait UsageHost {
    /// Milliseconds since 1970.
    fn now(&mut self) -> f64;
    /// Finds Claude Code and asks who is signed in; `None` when it is not there.
    fn sign_in(&mut self) -> Option<SignIn>;
    /// Writes the run's settings into the folder; answers the file's path.
    fn settings(&mut self, dir: &Path) -> Result<String, String>;
    /// Runs one probe, at most 90 seconds, giving its events as they come.
    fn run(&mut self, dir: &Path, args: &[String], on_event: &mut dyn FnMut(ClaudeEvent)) -> Result<(), String>;
    /// A line for the log.
    fn log(&mut self, line: &str);
}

/// What a check found.
#[derive(Debug, Clone, PartialEq)]
pub struct UsageCheck {
    /// The reading is current.
    pub ok: bool,
    /// The last reading.
    pub quota: Option<Quota>,
    /// Why it did not check.
    pub why: Option<&'static str>,
}

/// Reads and refreshes the Claude plan's usage. One check at a time: `check` takes `&mut self`.
pub struct UsageWatch {
    dir: PathBuf,
    last: f64,
}

impl UsageWatch {
    /// `root` is the app's data folder.
    pub fn new(root: &Path) -> Self {
        UsageWatch { dir: root.join("claude-code"), last: 0.0 }
    }

    /// Checks now unless a reading is newer than [`MIN_GAP_MS`]; `force` passes a recent reading, never the gap
    /// between two checks.
    pub fn check(&mut self, host: &mut dyn UsageHost, force: bool) -> Result<UsageCheck, String> {
        let file = self.dir.join("quota.json");
        let before = read_claude_quota(&file);
        let now = host.now();
        if now - self.last < MIN_GAP_MS || (!force && before.is_some_and(|q| now - q.at < MIN_GAP_MS)) {
            return Ok(UsageCheck { ok: true, quota: before, why: Some("recent") });
        }
        let not = |why| Ok(UsageCheck { ok: false, quota: before, why: Some(why) });
        match host.sign_in() {
            None | Some(SignIn { installed: false, .. }) => return not("Claude Code is not installed on this PC."),
            Some(SignIn { logged_in: false, .. }) => return not("Claude Code is not signed in."),
            Some(SignIn { api_key: true, .. }) => return not("Claude Code is signed in with an API key; only a subscription is checked."),
            Some(_) => {}
        }
        self.last = now;
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let settings = host.settings(&self.dir)?;
        let mut events = Vec::new();
        let ran = host.run(&self.dir, &probe_args(&settings), &mut |e| {
            if matches!(e, ClaudeEvent::Limit { .. }) {
                events.push(e);
            }
        });
        let mut quota = before;
        for event in &events {
            quota = merge_claude_limit(&file, event, host.now())?.or(quota);
        }
        if let Err(e) = ran {
            host.log(&format!("claude usage: the check did not run ({})", kesher_base::js::head(&e, 120)));
            return Ok(UsageCheck { ok: false, quota, why: Some("The check did not run.") });
        }
        let fresh = quota.is_some_and(|q| q.at >= now);
        Ok(UsageCheck { ok: fresh, quota, why: (!fresh).then_some("Claude Code's answer had no usage windows.") })
    }
}
