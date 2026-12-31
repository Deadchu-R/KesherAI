//! The heavy-job gate (K129), as packages/core/src/heavy-gate.ts has it: one heavy job at a time, the rest wait in
//! order, new ones are refused while the computer is low on memory. `tests/engine_guard.rs` replays what the
//! TypeScript writes. A state machine: the caller runs the jobs and calls [`HeavyGate::release`] when one ends. A job
//! started from inside the running one needs no turn of its own. The job process queue, the routing, the program
//! watch and the folder rules are in `heavy_jobs.rs`, `heavy_route.rs`, `heavy_app.rs` and `heavy_folder.rs`.

use std::collections::VecDeque;

/// A name in both languages.
#[derive(Debug, Clone, PartialEq)]
pub struct Label {
    /// English.
    pub en: String,
    /// Hebrew.
    pub he: String,
}

/// What a job that gives up its place in line is told.
pub const CANCELLED: &str = "Cancelled while waiting for another heavy job.";

/// Why new jobs are refused while memory is short (`LOW_MEMORY` of the TypeScript).
pub fn low_memory_label() -> Label {
    Label { en: "The computer is low on memory".into(), he: "המחשב עמוס בזיכרון".into() }
}

/// The sentence a waiting job shows, naming the one that holds the gate.
pub fn waiting_for(running: &Label, he: bool) -> String {
    if he { format!("ממתין ל: {}", running.he) } else { format!("Waiting for: {}", running.en) }
}

/// What became of a job that asked for a turn.
#[derive(Debug, Clone, PartialEq)]
pub enum Turn {
    /// It runs now.
    Run(u64),
    /// It waits in line.
    Wait(u64),
    /// Refused for low memory.
    Refused(Label),
}

/// The gate.
#[derive(Debug, Default)]
pub struct HeavyGate {
    current: Option<(u64, Label, u64)>,
    queue: VecDeque<(u64, Label)>,
    pressure: Option<Label>,
    next: u64,
}

impl HeavyGate {
    /// Sets or clears "low on memory".
    pub fn set_pressure(&mut self, why: Option<Label>) {
        self.pressure = why;
    }
    /// What runs, and since when.
    pub fn running(&self) -> Option<(&Label, u64)> {
        self.current.as_ref().map(|(_, label, since)| (label, *since))
    }
    /// What waits, first first.
    pub fn waiting(&self) -> impl Iterator<Item = &Label> {
        self.queue.iter().map(|(_, label)| label)
    }
    /// Why new jobs are refused.
    pub fn low_memory(&self) -> Option<&Label> {
        self.pressure.as_ref()
    }
    /// Asks for a turn.
    pub fn enter(&mut self, label: Label, now_ms: u64) -> Turn {
        if let Some(why) = &self.pressure {
            return Turn::Refused(why.clone());
        }
        self.next += 1;
        if self.current.is_some() {
            self.queue.push_back((self.next, label));
            Turn::Wait(self.next)
        } else {
            self.current = Some((self.next, label, now_ms));
            Turn::Run(self.next)
        }
    }
    /// Leaves the line; whether it was waiting.
    pub fn cancel(&mut self, ticket: u64) -> bool {
        let at = self.queue.iter().position(|(t, _)| *t == ticket);
        at.and_then(|i| self.queue.remove(i)).is_some()
    }
    /// Ends the running job. Answers who follows: [`Turn::Run`] for the next, or every waiter refused because memory
    /// ran short while it waited, each with its ticket.
    pub fn release(&mut self, ticket: u64, now_ms: u64) -> Vec<(u64, Turn)> {
        let mut told = Vec::new();
        if self.current.as_ref().is_none_or(|c| c.0 != ticket) {
            return told;
        }
        self.current = None;
        while let Some((next, label)) = self.queue.pop_front() {
            if let Some(why) = &self.pressure {
                told.push((next, Turn::Refused(why.clone())));
                continue;
            }
            self.current = Some((next, label, now_ms));
            told.push((next, Turn::Run(next)));
            break;
        }
        told
    }
}
