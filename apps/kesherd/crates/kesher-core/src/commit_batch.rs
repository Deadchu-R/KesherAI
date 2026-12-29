//! Batching of the task inbox's git commits and the run-notification switches, ported from
//! `packages/core/src/commit-batch.ts` and `run-notify.ts` (library only, nothing calls it yet).
//!
//! The TypeScript waits on timers and promises; here the batcher is a plain state machine: the caller passes the
//! clock, sets and clears the one timer itself (the batcher says when) and makes the commit.

/// How many messages a batch message lists before "and N more".
const SHOWN: usize = 20;

/// The longest a write waits for its commit, by default (5 minutes).
pub const DEFAULT_MAX_WAIT_MS: f64 = 300_000.0;

/// Joins the messages of the writes in a batch into one commit message.
///
/// The one message itself, or `inbox: N updates` with the messages listed (at most 20 lines).
pub fn batch_message(messages: &[String]) -> String {
    let mut unique: Vec<&str> = Vec::new();
    for m in messages {
        if !unique.contains(&m.as_str()) {
            unique.push(m);
        }
    }
    if unique.len() == 1 {
        return unique[0].to_string();
    }
    let mut shown: Vec<String> = unique.iter().take(SHOWN).map(|m| format!("- {}", m.strip_prefix("inbox: ").unwrap_or(m))).collect();
    if unique.len() > shown.len() {
        shown.push(format!("- and {} more", unique.len() - shown.len()));
    }
    format!("inbox: {} updates\n\n{}", unique.len(), shown.join("\n"))
}

/// What a write asks of the caller's timer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Marked {
    /// `quiet_ms` is 0 or less: commit now (call [`CommitBatcher::flush`] with `rethrow`).
    Flush,
    /// Clear the old timer when `cleared`, then set one for `wait_ms`; when it fires, call `flush`.
    Timer { cleared: bool, wait_ms: f64 },
}

/// What a flush did.
#[derive(Debug, Clone, PartialEq)]
pub struct Flushed {
    /// The timer was set and is now cleared (the caller clears its own).
    pub cleared: bool,
    /// The commit failed with this (reported to the error handler; rejected when the caller asked for it).
    pub failed: Option<String>,
}

/// Collects the inbox's writes and says when and what to commit.
#[derive(Debug, Clone)]
pub struct CommitBatcher {
    pending: Vec<String>,
    first_at: Option<f64>,
    timer: bool,
    quiet_ms: f64,
    max_wait_ms: f64,
}

impl CommitBatcher {
    /// A batcher with this debounce and longest wait (`None`: 5 minutes, but never less than `quiet_ms`).
    pub fn new(quiet_ms: f64, max_wait_ms: Option<f64>) -> Self {
        let wait = max_wait_ms.unwrap_or(DEFAULT_MAX_WAIT_MS);
        // Math.max: a NaN gives NaN.
        let max_wait_ms = if quiet_ms.is_nan() || wait.is_nan() { f64::NAN } else { quiet_ms.max(wait) };
        CommitBatcher { pending: Vec::new(), first_at: None, timer: false, quiet_ms, max_wait_ms }
    }

    /// Notes a write whose files are in place; `at` is the clock now.
    pub fn mark(&mut self, message: &str, at: f64) -> Marked {
        self.pending.push(message.to_string());
        let first = *self.first_at.get_or_insert(at);
        if self.quiet_ms <= 0.0 {
            return Marked::Flush;
        }
        let cleared = self.timer;
        self.timer = true;
        let wait_ms = 0f64.max(self.quiet_ms.min(first + self.max_wait_ms - at));
        Marked::Timer { cleared, wait_ms }
    }

    /// How many writes wait for a commit.
    pub fn waiting(&self) -> usize {
        self.pending.len()
    }

    /// Commits what waits now: `commit` gets the batch message and makes the commit; `now` is the clock.
    pub fn flush(&mut self, now: f64, commit: &mut dyn FnMut(&str) -> Result<(), String>) -> Flushed {
        let cleared = self.timer;
        self.timer = false;
        if self.pending.is_empty() {
            return Flushed { cleared, failed: None };
        }
        let batch = std::mem::take(&mut self.pending);
        self.first_at = None;
        match commit(&batch_message(&batch)) {
            Ok(()) => Flushed { cleared, failed: None },
            Err(e) => {
                // Kept for the next batch.
                let later = std::mem::replace(&mut self.pending, batch);
                self.pending.extend(later);
                self.first_at.get_or_insert(now);
                Flushed { cleared, failed: Some(e) }
            }
        }
    }
}

/// The notification kinds of a run: `run-done`, `run-failed` and `run-approval`.
///
/// Whether a run notification of this kind may be sent; `None` (not a run notification) and any other kind are
/// always allowed. A switch that is not a boolean counts as missing (done: off, failed and approval: on).
pub fn run_note_allowed(kind: Option<&str>, run_done: Option<bool>, run_failed: Option<bool>, run_approval: Option<bool>) -> bool {
    match kind {
        Some("run-done") => run_done == Some(true),
        Some("run-failed") => run_failed != Some(false),
        Some("run-approval") => run_approval != Some(false),
        _ => true,
    }
}
