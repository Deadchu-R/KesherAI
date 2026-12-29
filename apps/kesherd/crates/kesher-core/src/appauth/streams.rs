//! The open connections of each key (FG-02): a removed device or watch, a rotated token or a changed scope ends what it
//! still has open, as device-keys.ts `closeLive` does. A connection is tracked by the key it presented, also from this
//! computer, where the app does not look at the key.

use std::collections::BTreeMap;
use std::net::{Shutdown, TcpStream};
use std::sync::{Arc, Mutex, PoisonError};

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

#[derive(Default)]
struct Table {
    next: u64,
    open: BTreeMap<u64, (Held, TcpStream)>,
}

/// The tracked connections.
#[derive(Default)]
pub struct Streams {
    table: Mutex<Table>,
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
    }
}

impl Streams {
    fn table(&self) -> std::sync::MutexGuard<'_, Table> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Tracks a connection.
    ///
    /// # Errors
    /// The connection cannot be duplicated: it must not be served then, as it could not be closed.
    pub fn track(self: &Arc<Self>, held: Held, stream: &TcpStream) -> std::io::Result<Tracked> {
        let copy = stream.try_clone()?;
        let mut table = self.table();
        table.next += 1;
        let id = table.next;
        table.open.insert(id, (held, copy));
        Ok(Tracked { streams: Arc::clone(self), id })
    }

    /// Ends every connection whose key is not what it was. Returns how many.
    pub fn sweep(&self, state: &AuthState) -> usize {
        let mut table = self.table();
        let stale: Vec<u64> = table.open.iter().filter(|(_, (held, _))| !held.holds(state)).map(|(id, _)| *id).collect();
        for id in &stale {
            if let Some((_, stream)) = table.open.remove(id) {
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
        stale.len()
    }
}
