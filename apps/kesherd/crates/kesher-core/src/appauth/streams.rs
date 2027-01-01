//! The open connections of each key (FG-02): a removed device or watch, a rotated token or a changed scope ends what it
//! still has open, as device-keys.ts `closeLive` does. A connection is tracked by the key it presented, also from this
//! computer, where the app does not look at the key. A watch's connection also ends by itself when its key stops
//! working for not being used: a thread waits for that time while any such connection is open.

use std::collections::BTreeMap;
use std::net::{Shutdown, TcpStream};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use super::app_auth::{same, AuthState};
use crate::hash::sha256;

/// Which key holds a connection open, by its hash.
#[derive(Clone, PartialEq, Eq)]
pub enum Held {
    /// A paired device, with the scope it had.
    Device(String, Option<String>),
    /// A paired watch.
    Watch(String),
    /// The shared remote token.
    Shared(String),
    /// An access key of the model APIs.
    Api(String),
}

impl Held {
    /// What a presented key is now; `None` for a key that is none of these.
    pub fn of(key: &str, state: &AuthState) -> Option<Held> {
        let hash = sha256(key.as_bytes());
        if let Some(d) = state.devices.iter().find(|d| same(&d.hash, &hash)) {
            return Some(Held::Device(hash, d.scope.clone()));
        }
        if state.watches.iter().any(|w| same(&w.hash, &hash)) {
            return Some(Held::Watch(hash));
        }
        if state.api_key_hashes.iter().any(|h| same(&h.to_ascii_lowercase(), &hash)) {
            return Some(Held::Api(hash));
        }
        state.token.as_deref().filter(|t| !t.is_empty() && same(t, key)).map(|_| Held::Shared(hash))
    }

    /// When the key stops working if it is not used again.
    fn until(&self, state: &AuthState) -> Option<u64> {
        let Held::Watch(hash) = self else { return None };
        state.watches.iter().find(|w| same(&w.hash, hash)).and_then(|w| w.until)
    }

    /// Whether the key is still what it was.
    fn holds(&self, state: &AuthState) -> bool {
        match self {
            Held::Device(hash, scope) => state.devices.iter().any(|d| same(&d.hash, hash) && d.scope == *scope),
            Held::Watch(hash) => state.watches.iter().any(|w| same(&w.hash, hash)),
            Held::Api(hash) => state.api_key_hashes.iter().any(|h| same(&h.to_ascii_lowercase(), hash)),
            Held::Shared(hash) => state.token.as_deref().is_some_and(|t| same(&sha256(t.as_bytes()), hash)),
        }
    }
}

/// The longest the waiting thread sleeps at once: the computer's clock can jump over a sleep of the computer.
const LOOK_EVERY: Duration = Duration::from_secs(60);

/// When a connection ends by itself. Both clocks count: one stands still while the computer sleeps, the other can be set.
struct End {
    /// The key's end as the state said it.
    until: u64,
    steady: Instant,
    wall: SystemTime,
}

impl End {
    fn new(until: u64, now: u64) -> End {
        let left = Duration::from_millis(until.saturating_sub(now));
        End { until, steady: Instant::now() + left, wall: SystemTime::now() + left }
    }

    /// Moves the end later when the key was used again.
    fn extend(&mut self, until: u64) {
        if until > self.until {
            let more = Duration::from_millis(until - self.until);
            (self.until, self.steady, self.wall) = (until, self.steady + more, self.wall + more);
        }
    }

    fn left(&self) -> Duration {
        self.steady.saturating_duration_since(Instant::now()).min(self.wall.duration_since(SystemTime::now()).unwrap_or_default())
    }
}

struct Open {
    held: Held,
    stream: TcpStream,
    end: Option<End>,
}

#[derive(Default)]
struct Table {
    next: u64,
    open: BTreeMap<u64, Open>,
    /// The waiting thread runs.
    waiting: bool,
}

/// The tracked connections.
#[derive(Default)]
pub struct Streams {
    table: Mutex<Table>,
    changed: Condvar,
}

/// One tracked connection; dropping it forgets it.
pub struct Tracked {
    streams: Arc<Streams>,
    id: u64,
}

impl Tracked {
    /// Whether no sweep has ended it.
    pub fn live(&self) -> bool {
        self.streams.table().open.contains_key(&self.id)
    }
}

impl Drop for Tracked {
    fn drop(&mut self) {
        self.streams.table().open.remove(&self.id);
        self.streams.changed.notify_all();
    }
}

impl Streams {
    fn table(&self) -> MutexGuard<'_, Table> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Tracks a connection let in at `now` (ms since 1970) by a key of `state`.
    ///
    /// # Errors
    /// The connection cannot be duplicated, or the waiting thread cannot start: it must not be served then, as it could
    /// not be closed.
    pub fn track(self: &Arc<Self>, held: Held, state: &AuthState, now: u64, stream: &TcpStream) -> std::io::Result<Tracked> {
        let end = held.until(state).map(|until| End::new(until, now));
        let stream = stream.try_clone()?;
        let mut table = self.table();
        if end.is_some() && !table.waiting {
            let streams = Arc::clone(self);
            std::thread::Builder::new().name("stream-ends".into()).spawn(move || streams.wait_for_ends())?;
            table.waiting = true;
        }
        table.next += 1;
        let id = table.next;
        table.open.insert(id, Open { held, stream, end });
        self.changed.notify_all();
        Ok(Tracked { streams: Arc::clone(self), id })
    }

    /// Ends each connection at its time, until none has one.
    fn wait_for_ends(&self) {
        let mut table = self.table();
        loop {
            table.open.retain(|_, open| {
                let over = open.end.as_ref().is_some_and(|end| end.left().is_zero());
                if over {
                    let _ = open.stream.shutdown(Shutdown::Both);
                }
                !over
            });
            let Some(next) = table.open.values().filter_map(|open| open.end.as_ref().map(End::left)).min() else { break };
            table = self.changed.wait_timeout(table, next.min(LOOK_EVERY)).unwrap_or_else(PoisonError::into_inner).0;
        }
        table.waiting = false;
    }

    /// Ends every connection whose key is not what it was. Returns how many.
    pub fn sweep(&self, state: &AuthState) -> usize {
        let mut table = self.table();
        let before = table.open.len();
        table.open.retain(|_, open| {
            if !open.held.holds(state) {
                let _ = open.stream.shutdown(Shutdown::Both);
                return false;
            }
            if let (Some(end), Some(until)) = (open.end.as_mut(), open.held.until(state)) {
                end.extend(until);
            }
            true
        });
        self.changed.notify_all();
        before - table.open.len()
    }
}
