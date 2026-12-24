//! Runs (design D5, docs/KESHERD.md): long work that starts and lives in kesherd and is followed by its number
//! (`/v1/runs`). The kinds are a fixed list: a request chooses one and its arguments, never a program. Kept in memory
//! only, so after a restart a number is unknown and the app does the work itself. A run's work reads its [`Control`]:
//! it reports progress there and stops when a cancel was asked.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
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
    /// Stopped because it was asked to.
    Cancelled,
}

impl State {
    /// `running`, `done`, `failed` or `cancelled`.
    pub fn as_str(&self) -> &'static str {
        match self {
            State::Running => "running",
            State::Done(_) => "done",
            State::Failed => "failed",
            State::Cancelled => "cancelled",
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
    /// How far it is; zeros for a kind that does not say.
    pub progress: Progress,
}

/// How far a run is.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Progress {
    /// Folders read.
    pub folders: u64,
    /// Bytes counted.
    pub bytes: u64,
    /// The part of the work, for a kind with more than one (`dupes`: then `folders` is the files done in it and
    /// `bytes` the files of the step); else empty.
    pub step: &'static str,
}

/// What a run's work is given.
#[derive(Debug)]
pub struct Control {
    runs: &'static Runs,
    id: u64,
    cancel: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
}

impl Control {
    /// Whether to stop: the work then returns, and whatever it returns is dropped.
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    /// Whether to end early and answer what was found so far; also true when [`Control::cancelled`].
    pub fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed) || self.cancelled()
    }

    /// The cancel flag itself, for work that waits on a program.
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.cancel
    }

    /// Says how far the work is.
    pub fn progress(&self, progress: Progress) {
        if let Some(run) = self.runs.lock().runs.iter_mut().find(|r| r.id == self.id) {
            run.progress = progress;
        }
    }
}

#[derive(Debug)]
struct Table {
    last: u64,
    runs: Vec<Run>,
    /// The cancel flag of every run at work.
    flags: Vec<(u64, Arc<AtomicBool>)>,
    /// The end-early flag of every run at work.
    stops: Vec<(u64, Arc<AtomicBool>)>,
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
        Runs { table: Mutex::new(Table { last: 0, runs: Vec::new(), flags: Vec::new(), stops: Vec::new() }), ended: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, Table> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts `work` on its own thread; `None` when [`MAX_RUNNING`] are at work. Work that returns `None` or panics
    /// has failed.
    pub fn start(&'static self, kind: &'static str, work: impl FnOnce(&Control) -> Option<Value> + Send + 'static) -> Option<u64> {
        let cancel = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let id = {
            let mut table = self.lock();
            if table.runs.iter().filter(|r| r.state == State::Running).count() >= MAX_RUNNING {
                return None;
            }
            table.last += 1;
            let id = table.last;
            table.runs.push(Run { id, kind, state: State::Running, progress: Progress::default() });
            table.flags.push((id, cancel.clone()));
            table.stops.push((id, stop.clone()));
            id
        };
        let spawned = thread::Builder::new().name(format!("run-{kind}")).spawn(move || {
            let control = Control { runs: self, id, cancel, stop };
            let result = catch_unwind(AssertUnwindSafe(|| work(&control))).ok().flatten();
            self.end(id, result.map_or(State::Failed, |v| State::Done(Arc::new(v))));
        });
        if spawned.is_err() {
            self.end(id, State::Failed);
        }
        Some(id)
    }

    fn end(&self, id: u64, state: State) {
        let mut table = self.lock();
        // A cancel that came before the end wins, whatever the work returned.
        let cancelled = table.flags.iter().any(|(n, flag)| *n == id && flag.load(Ordering::Relaxed));
        table.flags.retain(|(n, _)| *n != id);
        table.stops.retain(|(n, _)| *n != id);
        if let Some(run) = table.runs.iter_mut().find(|r| r.id == id) {
            run.state = if cancelled { State::Cancelled } else { state };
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

    /// Asks a run to stop, and answers it as it stands: still `running` until its work has returned. An ended run is
    /// left as it is. `None` for an unknown number.
    pub fn cancel(&self, id: u64) -> Option<Run> {
        let table = self.lock();
        if let Some((_, flag)) = table.flags.iter().find(|(n, _)| *n == id) {
            flag.store(true, Ordering::Relaxed);
        }
        table.runs.iter().find(|r| r.id == id).cloned()
    }

    /// Asks a run to end early and keep what it found (for a kind that answers partial results); else as
    /// [`Runs::cancel`].
    pub fn stop(&self, id: u64) -> Option<Run> {
        let table = self.lock();
        if let Some((_, flag)) = table.stops.iter().find(|(n, _)| *n == id) {
            flag.store(true, Ordering::Relaxed);
        }
        table.runs.iter().find(|r| r.id == id).cloned()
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
        let id = TABLE.start("test", move |_| waiting.recv().ok().map(|()| Value::Null)).unwrap();
        assert_eq!(TABLE.follow(id, Duration::ZERO).unwrap().state, State::Running);
        go.send(()).unwrap();
        assert_eq!(TABLE.follow(id, LONG).unwrap().state.as_str(), "done");
        assert_eq!(TABLE.follow(id + 1, LONG), None);
        let failed = TABLE.start("test", |_| panic!("on purpose")).unwrap();
        assert_eq!(TABLE.follow(failed, LONG).unwrap().state, State::Failed);
    }

    #[test]
    fn only_so_many_run_and_only_so_many_are_kept() {
        static TABLE: Runs = Runs::new();
        let held: Vec<_> = (0..MAX_RUNNING)
            .map(|_| {
                let (go, waiting) = mpsc::channel::<()>();
                (TABLE.start("test", move |_| waiting.recv().ok().map(|()| Value::Null)).unwrap(), go)
            })
            .collect();
        assert_eq!(TABLE.start("test", |_| None), None);
        for (id, go) in held {
            go.send(()).unwrap();
            TABLE.follow(id, LONG).unwrap();
        }
        for _ in 0..KEPT {
            let id = TABLE.start("test", |_| None).unwrap();
            TABLE.follow(id, LONG).unwrap();
        }
        assert_eq!(TABLE.follow(1, Duration::ZERO), None);
        assert_eq!(TABLE.lock().runs.len(), KEPT);
    }

    #[test]
    fn a_cancelled_run_stops_and_drops_its_result() {
        static TABLE: Runs = Runs::new();
        let id = TABLE
            .start("test", |control| {
                control.progress(Progress { folders: 2, bytes: 5, ..Progress::default() });
                while !control.cancelled() {
                    thread::sleep(Duration::from_millis(1));
                }
                Some(Value::Null)
            })
            .unwrap();
        assert_eq!(TABLE.cancel(id + 1), None);
        while TABLE.follow(id, Duration::ZERO).unwrap().progress == Progress::default() {
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(TABLE.cancel(id).unwrap().progress, Progress { folders: 2, bytes: 5, ..Progress::default() });
        assert_eq!(TABLE.follow(id, LONG).unwrap().state, State::Cancelled);
        assert_eq!(TABLE.cancel(id).unwrap().state, State::Cancelled);
        let done = TABLE.start("test", |_| Some(Value::Null)).unwrap();
        TABLE.follow(done, LONG).unwrap();
        assert_eq!(TABLE.cancel(done).unwrap().state.as_str(), "done", "an ended run stays as it was");
    }
}
