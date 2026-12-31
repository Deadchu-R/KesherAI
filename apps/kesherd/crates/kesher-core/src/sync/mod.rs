//! Keeps the library and the KesherAI folder of a cloud in step (packages/core/src/drive-sync.ts): a change here is
//! pushed two seconds later, and a pass brings both sides up to date (the newer `updatedAt` wins). A delete the cloud
//! has not taken yet is kept in the status, tried again on every pass, and its file is not downloaded meanwhile.
//! Change both sides together. The two clouds are in [`clouds`], the library on disk in [`files`].
//!
//! Nothing calls it yet: the app is the one that syncs. [`host`] runs it for real (timer, change events, sync folder).
//! As in the app, so that nothing is lost: a download does not
//! replace a chat that became newer while it was on its way, content older than the local one (a cloud time that says
//! otherwise) is not applied and the local one is uploaded again, and pushes and passes take turns.

pub mod clouds;
pub mod files;
pub mod host;
pub mod status;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::json::Value;
use crate::sessions_usage::iso_ms;

/// How long after a change it is pushed; a further change starts the wait again.
pub const DEBOUNCE: Duration = Duration::from_secs(2);

/// What a library item is; also the folder it is kept in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Kind {
    Projects,
    Conversations,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Projects => "projects",
            Kind::Conversations => "conversations",
        }
    }

    pub fn parse(text: &str) -> Option<Kind> {
        [Kind::Projects, Kind::Conversations].into_iter().find(|k| k.as_str() == text)
    }
}

/// A file a cloud holds.
#[derive(Debug, Clone, PartialEq)]
pub struct RemoteItem {
    pub file_id: String,
    pub kind: Kind,
    pub id: String,
    pub updated_at: String,
}

/// An item of the local library.
#[derive(Debug, Clone, PartialEq)]
pub struct LocalItem {
    pub kind: Kind,
    pub id: String,
    pub updated_at: String,
}

/// A cloud folder the library can be kept in step with.
pub trait CloudStore: Send + Sync {
    /// Whether the user is signed in.
    fn connected(&self) -> bool;
    fn list(&self) -> Result<Vec<RemoteItem>, String>;
    fn download(&self, file_id: &str) -> Result<Value, String>;
    fn upload(&self, kind: Kind, id: &str, value: &Value) -> Result<(), String>;
    fn remove(&self, kind: Kind, id: &str) -> Result<(), String>;
}

/// The local library as a pass needs it.
pub trait LocalLibrary: Send + Sync {
    fn items(&self) -> Vec<LocalItem>;
    fn read(&self, kind: Kind, id: &str) -> Option<Value>;
    /// Stores an item from the cloud with its own `updatedAt`, telling no one. `wanted` gets the `updatedAt` held here
    /// now (none: not here) and is asked under the library's own lock; a host tells [`DriveSync::changed`] of a delete
    /// before it gives that lock up. Returns whether the item was stored.
    fn apply_remote(&self, kind: Kind, value: &Value, wanted: &mut dyn FnMut(Option<&str>) -> bool) -> Result<bool, String>;
}

/// The part of the cloud's config section that Settings shows, and the deletes the cloud still owes (`kind/id`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SyncStatus {
    pub last_sync: Option<String>,
    pub last_error: Option<String>,
    pub pending_deletes: Vec<String>,
}

/// Saves the status into the config. It must not call back into the sync.
pub trait StatusStore: Send + Sync {
    fn save(&self, status: &SyncStatus) -> Result<(), String>;
}

/// How many items a pass moved each way.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Counts {
    pub downloaded: usize,
    pub uploaded: usize,
}

struct Timer {
    due: Instant,
    kind: Kind,
    id: String,
    deleted: bool,
}

#[derive(Default)]
struct State {
    status: SyncStatus,
    /// While a pass runs: what it must not download (deleted here before or during it).
    skip: Option<BTreeSet<String>>,
    timers: BTreeMap<String, Timer>,
}

#[derive(Default)]
struct Running {
    busy: bool,
    finished: u64,
    last: Option<Result<Counts, String>>,
}

/// The sync of one cloud.
pub struct DriveSync<C: CloudStore, L: LocalLibrary, S: StatusStore> {
    cloud: C,
    library: L,
    store: S,
    now: Box<dyn Fn() -> String + Send + Sync>,
    state: Mutex<State>,
    /// Held while the cloud is written: a push and a pass at once could each make the same new file.
    turn: Mutex<()>,
    running: Mutex<Running>,
    done: Condvar,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whole seconds: some clouds keep file times without milliseconds.
fn seconds(iso: &str) -> Option<i64> {
    iso_ms(iso.as_bytes()).map(|ms| (ms / 1000.0).floor() as i64)
}

/// `a` is older than `b`; false when either cannot be read.
fn older(a: &str, b: &str) -> bool {
    matches!((seconds(a), seconds(b)), (Some(a), Some(b)) if a < b)
}

fn key_of(kind: Kind, id: &str) -> String {
    format!("{}/{id}", kind.as_str())
}

/// Adds or drops a delete the cloud still owes; whether the list changed.
fn owe(status: &mut SyncStatus, key: &str, on: bool) -> bool {
    let has = status.pending_deletes.iter().any(|k| k == key);
    if has == on {
        return false;
    }
    if on {
        status.pending_deletes.push(key.to_string());
    } else {
        status.pending_deletes.retain(|k| k != key);
    }
    true
}

/// Wakes the callers that wait for the running pass, however it ended.
struct Finish<'a>(&'a Mutex<Running>, &'a Condvar);

impl Drop for Finish<'_> {
    fn drop(&mut self) {
        let mut running = lock(self.0);
        running.busy = false;
        running.finished += 1;
        self.1.notify_all();
    }
}

impl<C: CloudStore, L: LocalLibrary, S: StatusStore> DriveSync<C, L, S> {
    /// `status` is what the config holds; `now` gives the time as an ISO string.
    pub fn new(cloud: C, library: L, store: S, status: SyncStatus, now: impl Fn() -> String + Send + Sync + 'static) -> Self {
        let state = State { status, ..State::default() };
        DriveSync { cloud, library, store, now: Box::new(now), state: Mutex::new(state), turn: Mutex::new(()), running: Mutex::default(), done: Condvar::new() }
    }

    pub fn cloud(&self) -> &C {
        &self.cloud
    }

    pub fn library(&self) -> &L {
        &self.library
    }

    pub fn status(&self) -> SyncStatus {
        lock(&self.state).status.clone()
    }

    /// The library's change event. A delete is noted and saved before anything is sent, so neither a failure nor
    /// closing the app loses it.
    pub fn changed(&self, kind: Kind, id: &str, deleted: bool, at: Instant) {
        let key = key_of(kind, id);
        let connected = self.cloud.connected();
        let mut state = lock(&self.state);
        // A delete is kept signed out too; a cloud that never synced holds nothing of ours.
        let synced = connected || state.status.last_sync.is_some();
        let note = if deleted {
            if let Some(skip) = &mut state.skip {
                skip.insert(key.clone());
            }
            synced && owe(&mut state.status, &key, true)
        } else {
            owe(&mut state.status, &key, false)
        };
        if note {
            // A failed save leaves the note in memory; the next one writes it.
            let _ = self.store.save(&state.status);
        }
        if connected {
            state.timers.insert(key, Timer { due: at + DEBOUNCE, kind, id: id.to_string(), deleted });
        }
    }

    /// When [`Self::push_due`] next has something to do.
    pub fn next_due(&self) -> Option<Instant> {
        lock(&self.state).timers.values().map(|t| t.due).min()
    }

    /// Pushes what has waited long enough; how each push went is in the status.
    pub fn push_due(&self, now: Instant) {
        let _turn = lock(&self.turn);
        let mut due: Vec<Timer> = {
            let mut state = lock(&self.state);
            let keys: Vec<String> = state.timers.iter().filter(|(_, t)| t.due <= now).map(|(k, _)| k.clone()).collect();
            keys.iter().filter_map(|k| state.timers.remove(k)).collect()
        };
        due.sort_by_key(|t| t.due);
        for timer in due {
            let pushed = self.push_one(&timer);
            // A config that could not be saved is tried again with the next record.
            let _ = self.record(pushed.err());
        }
    }

    fn push_one(&self, timer: &Timer) -> Result<(), String> {
        if timer.deleted {
            self.cloud.remove(timer.kind, &timer.id)?;
            owe(&mut lock(&self.state).status, &key_of(timer.kind, &timer.id), false);
        } else if let Some(value) = self.library.read(timer.kind, &timer.id) {
            self.cloud.upload(timer.kind, &timer.id, &value)?;
        }
        Ok(())
    }

    fn record(&self, error: Option<String>) -> Result<(), String> {
        let mut state = lock(&self.state);
        if error.is_none() {
            state.status.last_sync = Some((self.now)());
        }
        state.status.last_error = error;
        self.store.save(&state.status)
    }

    /// Downloads what is newer in the cloud and uploads what is newer here. A call during a pass waits for it and gets
    /// its answer.
    ///
    /// # Errors
    /// The first failure that ended the pass; it is also in the status.
    pub fn sync_now(&self) -> Result<Counts, String> {
        {
            let mut running = lock(&self.running);
            if running.busy {
                let seen = running.finished;
                while running.finished == seen {
                    running = self.done.wait(running).unwrap_or_else(PoisonError::into_inner);
                }
                return running.last.clone().unwrap_or_else(|| Err("The sync did not finish.".into()));
            }
            running.busy = true;
            running.last = None;
        }
        let _finish = Finish(&self.running, &self.done);
        let _turn = lock(&self.turn);
        {
            let mut state = lock(&self.state);
            state.skip = Some(state.status.pending_deletes.iter().cloned().collect());
        }
        let result = match self.pass() {
            Ok((counts, owed)) => self.record(owed).map(|()| counts),
            Err(why) => {
                let _ = self.record(Some(why.clone()));
                Err(why)
            }
        };
        lock(&self.state).skip = None;
        lock(&self.running).last = Some(result.clone());
        result
    }

    fn skipped(&self, key: &str) -> bool {
        lock(&self.state).skip.as_ref().is_some_and(|s| s.contains(key))
    }

    /// The counts, and the failure of an owed delete (which does not end the pass).
    fn pass(&self) -> Result<(Counts, Option<String>), String> {
        let remote = self.cloud.list()?;
        // Deletes that have not reached the cloud yet, before anything is downloaded.
        let mut owed = None;
        for key in self.status().pending_deletes {
            // Saved again meanwhile: nothing to delete any more.
            if !self.status().pending_deletes.contains(&key) {
                continue;
            }
            let there = remote.iter().find(|r| key_of(r.kind, &r.id) == key);
            match there.map_or(Ok(()), |r| self.cloud.remove(r.kind, &r.id)) {
                Ok(()) => {
                    owe(&mut lock(&self.state).status, &key, false);
                }
                Err(why) => owed = Some(why),
            }
        }
        let local = self.library.items();
        let held: HashMap<String, &str> = local.iter().map(|l| (key_of(l.kind, &l.id), l.updated_at.as_str())).collect();
        let mut counts = Counts::default();
        // The time of each cloud file: as listed, or as its content says when that is older than what is here.
        let mut there: HashMap<String, String> = remote.iter().map(|r| (key_of(r.kind, &r.id), r.updated_at.clone())).collect();
        for item in &remote {
            let key = key_of(item.kind, &item.id);
            if self.skipped(&key) || held.get(&key).is_some_and(|at| !older(at, &item.updated_at)) {
                continue;
            }
            let value = self.cloud.download(&item.file_id)?;
            // Deleted while it was on its way.
            if self.skipped(&key) {
                continue;
            }
            let content = value.get("updatedAt").and_then(Value::as_str).unwrap_or(&item.updated_at).to_string();
            let mut stale = None;
            let stored = self.library.apply_remote(item.kind, &value, &mut |current| {
                if self.skipped(&key) {
                    return false;
                }
                // Newer here than the content: saved while it was on its way, or the cloud's time is not the content's.
                stale = current.filter(|at| older(&content, at)).map(|_| content.clone());
                stale.is_none()
            })?;
            if stored {
                counts.downloaded += 1;
            }
            if let Some(content) = stale {
                there.insert(key, content);
            }
        }
        // Read again: what was saved during the downloads is newer than the first reading says.
        for l in self.library.items() {
            let key = key_of(l.kind, &l.id);
            let newer = there.get(&key).is_none_or(|at| older(at, &l.updated_at));
            if newer {
                if let Some(value) = self.library.read(l.kind, &l.id) {
                    self.cloud.upload(l.kind, &l.id, &value)?;
                    counts.uploaded += 1;
                }
            }
        }
        Ok((counts, owed))
    }
}
