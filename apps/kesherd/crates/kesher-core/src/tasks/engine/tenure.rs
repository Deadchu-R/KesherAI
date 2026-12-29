//! kesherd's side of the task inbox's owner lock (TR11; [`crate::group_lock`]): the lock beside the queue file and the
//! runs alive under it. A run starts only while the lock is held, and the lock is given up only when no run is alive,
//! so the app's runner can never work beside one of kesherd's.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::group_lock::{GroupLock, Owner, Refused};

/// The queue file, the store the lock lies beside.
const STORE: &str = "task-inbox.json";

#[derive(Debug, Default)]
struct State {
    lock: Option<GroupLock>,
    runs: usize,
}

/// The lock of one data folder.
#[derive(Debug)]
pub struct Tenure {
    store: PathBuf,
    state: Mutex<State>,
}

/// One run alive under the lock; dropping it ends the count.
pub struct Run(Arc<Tenure>);

impl Drop for Run {
    fn drop(&mut self) {
        let mut state = self.0.state();
        state.runs = state.runs.saturating_sub(1);
    }
}

impl Tenure {
    /// Nothing taken yet.
    pub fn new(data: &Path) -> Arc<Tenure> {
        Arc::new(Tenure { store: data.join(STORE), state: Mutex::default() })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the lock, or keeps it with a new heartbeat.
    ///
    /// # Errors
    /// Why not: another owner lives, or the records cannot be read or written.
    pub fn take(&self) -> Result<(), &'static str> {
        let mut state = self.state();
        if state.lock.as_mut().is_some_and(GroupLock::beat) {
            return Ok(());
        }
        state.lock = None;
        match GroupLock::claim(&self.store, Owner::Kesherd) {
            Ok(lock) => {
                state.lock = Some(lock);
                Ok(())
            }
            Err(Refused::Held(_)) => Err("The app still runs the task inbox."),
            Err(Refused::Failed(why)) => {
                eprintln!("[tasks] {why}");
                Err("The task inbox's owner record cannot be used, so kesherd starts nothing.")
            }
        }
    }

    /// Whether the lock is held.
    pub fn held(&self) -> bool {
        self.state().lock.as_ref().is_some_and(GroupLock::held)
    }

    /// A run that begins now; `None` without the lock.
    pub fn begin(self: &Arc<Self>) -> Option<Run> {
        let mut state = self.state();
        if !state.lock.as_ref().is_some_and(GroupLock::held) {
            return None;
        }
        state.runs += 1;
        Some(Run(Arc::clone(self)))
    }

    /// Whether no run is alive.
    pub fn idle(&self) -> bool {
        self.state().runs == 0
    }

    /// Gives the lock up when no run is alive. True when it is not held afterwards.
    pub fn give_up(&self) -> bool {
        let mut state = self.state();
        if state.runs == 0 {
            state.lock = None;
        }
        state.lock.is_none()
    }
}
