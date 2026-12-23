//! Runs (design D5, docs/KESHERD.md): long work that starts and lives in kesherd and is followed by its number
//! (`/v1/runs`). The kinds are a fixed list: a request chooses one and its arguments, never a program. Kept in memory
//! only, so after a restart a number is unknown and the app does the work itself.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

use crate::json::Value;

/// The most runs at work at once.
pub const MAX_RUNNING: usize = 4;
/// The finished runs kept, so their result can be read.
pub const KEPT: usize = 8;

/// Where a run stands.
#[derive(Debug, Clone, PartialEq)]
pub enum State {
    /// Still at work.
    Running,
    /// Ended with this result.
    Done(Arc<Value>),
    /// Ended without one.
    Failed,
}

impl State {
    /// `running`, `done` or `failed`.
    pub fn as_str(&self) -> &'static str {
        match self {
            State::Running => "running",
            State::Done(_) => "done",
            State::Failed => "failed",
        }
    }
}

/// One run.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    /// Its number, from 1.
    pub id: u64,
    /// The kind, from the fixed list.
    pub kind: &'static str,
    /// Where it stands.
    pub state: State,
}

#[derive(Debug)]
struct Table {
    last: u64,
    runs: Vec<Run>,
}

/// The table of runs.
#[derive(Debug)]
pub struct Runs {
    table: Mutex<Table>,
    ended: Condvar,
}

/// The daemon's runs.
pub static RUNS: Runs = Runs::new();

impl Default for Runs {
    fn default() -> Self {
        Runs::new()
    }
}

impl Runs {
    /// An empty table.
    pub const fn new() -> Self {
        Runs { table: Mutex::new(Table { last: 0, runs: Vec::new() }), ended: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, Table> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts `work` on its own thread; `None` when [`MAX_RUNNING`] are at work. Work that returns `None` or panics
    /// has failed.
    pub fn start(&'static self, kind: &'static str, work: impl FnOnce() -> Option<Value> + Send + 'static) -> Option<u64> {
        let id = {
            let mut table = self.lock();
            if table.runs.iter().filter(|r| r.state == State::Running).count() >= MAX_RUNNING {
                return None;
            }
            table.last += 1;
            let id = table.last;
            table.runs.push(Run { id, kind, state: State::Running });
            id
        };
        let spawned = thread::Builder::new().name(format!("run-{kind}")).spawn(move || {
            let result = catch_unwind(AssertUnwindSafe(work)).ok().flatten();
            self.end(id, result.map_or(State::Failed, |v| State::Done(Arc::new(v))));
        });
        if spawned.is_err() {
            self.end(id, State::Failed);
        }
        Some(id)
    }

    fn end(&self, id: u64, state: State) {
        let mut table = self.lock();
        if let Some(run) = table.runs.iter_mut().find(|r| r.id == id) {
            run.state = state;
        }
        // The oldest finished runs go first.
        let mut over = table.runs.iter().filter(|r| r.state != State::Running).count().saturating_sub(KEPT);
        table.runs.retain(|r| {
            let drop = over > 0 && r.state != State::Running;
            over -= usize::from(drop);
            !drop
        });
        drop(table);
        self.ended.notify_all();
    }

    /// The run, at once when it has ended, else when it ends or `wait` is over. `None` for an unknown number.
    pub fn follow(&self, id: u64, wait: Duration) -> Option<Run> {
        let running = |table: &mut Table| table.runs.iter().any(|r| r.id == id && r.state == State::Running);
        let (table, _) = self.ended.wait_timeout_while(self.lock(), wait, running).unwrap_or_else(PoisonError::into_inner);
        table.runs.iter().find(|r| r.id == id).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    const LONG: Duration = Duration::from_secs(10);

    #[test]
    fn a_run_is_followed_to_its_end() {
        static TABLE: Runs = Runs::new();
        let (go, waiting) = mpsc::channel::<()>();
        let id = TABLE.start("test", move || waiting.recv().ok().map(|()| Value::Null)).unwrap();
        assert_eq!(TABLE.follow(id, Duration::ZERO).unwrap().state, State::Running);
        go.send(()).unwrap();
        assert_eq!(TABLE.follow(id, LONG).unwrap().state.as_str(), "done");
        assert_eq!(TABLE.follow(id + 1, LONG), None);
        let failed = TABLE.start("test", || panic!("on purpose")).unwrap();
        assert_eq!(TABLE.follow(failed, LONG).unwrap().state, State::Failed);
    }

    #[test]
    fn only_so_many_run_and_only_so_many_are_kept() {
        static TABLE: Runs = Runs::new();
        let held: Vec<_> = (0..MAX_RUNNING)
            .map(|_| {
                let (go, waiting) = mpsc::channel::<()>();
                (TABLE.start("test", move || waiting.recv().ok().map(|()| Value::Null)).unwrap(), go)
            })
            .collect();
        assert_eq!(TABLE.start("test", || None), None);
        for (id, go) in held {
            go.send(()).unwrap();
            TABLE.follow(id, LONG).unwrap();
        }
        for _ in 0..KEPT {
            let id = TABLE.start("test", || None).unwrap();
            TABLE.follow(id, LONG).unwrap();
        }
        assert_eq!(TABLE.follow(1, Duration::ZERO), None);
        assert_eq!(TABLE.lock().runs.len(), KEPT);
    }
}
