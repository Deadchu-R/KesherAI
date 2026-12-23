//! The queue of the heavy background jobs (K129), as `runHeavy` and `pump` of packages/core/src/heavy-jobs.ts keep it:
//! one at a time, a kind already waiting or running is joined, an urgent one goes first. The caller starts the job's
//! process at [`Priority`], stops it after [`MAX_RUN_MS`] and calls [`JobQueue::done`].

use std::collections::VecDeque;

/// The longest one job runs.
pub const MAX_RUN_MS: u64 = 25 * 60_000;

/// A job's process priority.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Priority {
    /// The long scans.
    Low,
    /// The cleanups.
    BelowNormal,
    /// Scans a person waits for.
    Normal,
}

/// The priority of a job kind (`sweepTemp`, `retention`, `diskIndex`, `bigFolders`, `dupes`, `storage`, `drives`).
pub fn priority(kind: &str) -> Priority {
    match kind {
        "sweepTemp" | "retention" => Priority::BelowNormal,
        "storage" | "drives" => Priority::Normal,
        _ => Priority::Low,
    }
}

/// The waiting and running jobs, by kind.
#[derive(Debug, Default)]
pub struct JobQueue {
    running: Option<String>,
    waiting: VecDeque<String>,
}

impl JobQueue {
    /// Asks for a job. False when its kind is already waiting or running (its answer is shared).
    pub fn add(&mut self, kind: &str, urgent: bool) -> bool {
        if self.running.as_deref() == Some(kind) || self.waiting.iter().any(|k| k == kind) {
            return false;
        }
        if urgent {
            self.waiting.push_front(kind.to_string());
        } else {
            self.waiting.push_back(kind.to_string());
        }
        true
    }

    /// The job to start now, when none runs.
    pub fn start_next(&mut self) -> Option<String> {
        if self.running.is_some() {
            return None;
        }
        self.running = self.waiting.pop_front();
        self.running.clone()
    }

    /// The running job ended.
    pub fn done(&mut self) {
        self.running = None;
    }

    /// How many wait.
    pub fn len(&self) -> usize {
        self.waiting.len()
    }

    /// Whether none waits.
    pub fn is_empty(&self) -> bool {
        self.waiting.is_empty()
    }
}
