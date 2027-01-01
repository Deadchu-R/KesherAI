//! The owner of open chats (slice 3.7.4, docs/KESHERD.md "the `SessionHost` interface"), mounted by `port/sessions.rs`.
//! It holds each open chat ([`chat`]), runs the K38 rules on the app's commands, and pumps a turn's items into the chat.
//! The app stays the one that knows models, prompts, tools and permissions.
//! [`drive`] plays the app's part here too, over ports: nothing calls it yet.

mod chat;
mod commands;
pub mod drive;
mod facts;
mod ports;
mod pump;
mod watch;

use crate::approval_grants::SavedRules;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::json::Value;
use crate::port::{NumberMatch, OpenChat};
use crate::store::owner::Clock;

use chat::{Chat, Given, Held, State};
pub use ports::{SessionStore, Stamped, CONFLICT};
pub(crate) use ports::{CopyTo, LocalTurns, OwnedStore, TurnStarter};
#[cfg(test)]
pub(crate) use ports::TurnRun;

/// An answer to a call: the status and the body.
pub type Answer = (u16, Value);

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, message: &str) -> Answer {
    (status, object(vec![("error", Value::text(message))]))
}

fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The chats that are open.
pub(crate) struct SessionHost {
    given: Arc<Given>,
    turns: Box<dyn TurnStarter>,
    chats: Mutex<HashMap<String, Arc<Chat>>>,
    codes: Mutex<NumberMatch>,
    /// Where this host saves rules itself; `None` while the app saves what an answer's `keep` names.
    rules: Option<Arc<dyn SavedRules>>,
}

impl SessionHost {
    /// A host with no chat open. `new_id` names a queued message.
    pub(crate) fn new(store: Box<dyn SessionStore>, turns: Box<dyn TurnStarter>, clock: Box<dyn Clock + Send + Sync>, new_id: Box<dyn Fn() -> String + Send + Sync>) -> Self {
        SessionHost { given: Arc::new(Given { store, clock, new_id }), turns, chats: Mutex::default(), codes: Mutex::default(), rules: None }
    }

    /// The host saves grants and "Always" rules itself. Only for who owns the settings file.
    #[must_use]
    pub(crate) fn saving_rules(mut self, rules: Arc<dyn SavedRules>) -> Self {
        self.rules = Some(rules);
        self
    }

    /// An id as a queued message's is made.
    pub(crate) fn random_id() -> String {
        format!("{:08x}", facts::random_u32())
    }

    fn get(&self, id: &str) -> Option<Arc<Chat>> {
        locked(&self.chats).get(id).cloned()
    }

    /// Whether the chat is open here.
    pub(crate) fn is_open(&self, id: &str) -> bool {
        self.get(id).is_some()
    }

    /// Runs one K39 operation on a chat, opening it from its file when it is not open, and writes what it changed. The
    /// operation gets the chat's record as it was opened. `Err` is the answer when the chat cannot be opened or written.
    pub(crate) fn operate<R>(&self, id: &str, operation: impl FnOnce(&Value, &mut dyn OpenChat) -> R) -> Result<R, Answer> {
        if !self.is_open(id) {
            let (status, body) = self.open(id);
            if status != 200 {
                return Err((status, body));
            }
        }
        let Some(chat) = self.get(id) else { return Err(error(404, "Conversation not found")) };
        let mut held = Held::new(id, &chat, &self.given);
        let record = held.state().record();
        let done = operation(&record, &mut held);
        let saved = held.save();
        drop(held);
        chat.changed.notify_all();
        saved.map_err(|e| error(500, &e))?;
        Ok(done)
    }

    /// Opens a chat from its file, or gives the open one.
    pub(crate) fn open(&self, id: &str) -> Answer {
        // One lock over the load, so two opens cannot make two chats.
        let mut chats = locked(&self.chats);
        let chat = match chats.get(id) {
            Some(chat) => chat.clone(),
            None => {
                let file = match self.given.store.load(id) {
                    Ok(Some(file)) => file,
                    Ok(None) => return error(404, "Conversation not found"),
                    Err(_) => return error(503, "left to the app"),
                };
                let Some(mut state) = State::open(id, &file) else { return error(503, "left to the app") };
                state.expire_unanswered(self.given.clock.as_ref());
                let chat = Arc::new(Chat { state: Mutex::new(state), ..Chat::default() });
                chats.insert(id.to_string(), chat.clone());
                chat
            }
        };
        drop(chats);
        let state = chat.lock();
        (200, object(vec![("record", state.record()), ("queue", state.queue()), ("busy", Value::Bool(state.busy()))]))
    }

    /// Tells the watchers of a passing event, which the chat does not keep.
    fn tell(&self, id: &str, event: &crate::agent::api::Event) {
        if let Some(chat) = self.get(id) {
            chat.lock().tell(event);
        }
    }

    /// Writes what waits of a chat now.
    fn save(&self, id: &str) -> Result<(), String> {
        let Some(chat) = self.get(id) else { return Ok(()) };
        let done = chat.lock().flush(id, &self.given, true);
        done
    }

    /// Forgets a chat another writer took over.
    fn forget(&self, id: &str, chat: &Arc<Chat>) {
        let mut chats = locked(&self.chats);
        if chats.get(id).is_some_and(|c| Arc::ptr_eq(c, chat)) {
            chats.remove(id);
        }
        drop(chats);
        chat.changed.notify_all();
    }

    /// The items for the app ([`chat::State::take_items`]), waiting up to `wait` for the first one.
    pub(crate) fn next(&self, id: &str, wait: Duration, after: Option<u64>) -> Answer {
        let Some(chat) = self.get(id) else { return error(404, "not open") };
        let deadline = Instant::now() + wait;
        let mut state = chat.lock();
        loop {
            let _ = state.flush(id, &self.given, false);
            let left = deadline.saturating_duration_since(Instant::now());
            if state.has_items(after) || state.closed || left.is_zero() {
                break;
            }
            // Woken to write what waits, too.
            state = chat.changed.wait_timeout(state, left.min(chat::SAVE_AFTER)).unwrap_or_else(PoisonError::into_inner).0;
        }
        if state.stale {
            drop(state);
            self.forget(id, &chat);
            return error(404, "not open");
        }
        (200, object(vec![("items", Value::Arr(state.take_items(after)))]))
    }

    /// Lets a chat go, writing what is left unless `discard` (a deleted chat). A chat that cannot be written stays.
    pub(crate) fn close(&self, id: &str, discard: bool) -> Answer {
        let Some(chat) = self.get(id) else { return error(404, "not open") };
        {
            let mut state = chat.lock();
            if let Some(turn) = state.turn.take() {
                turn.cancel();
            }
            if !discard {
                if let Err(e) = state.flush(id, &self.given, true) {
                    // A chat another writer changed is dropped, or it would be kept for ever.
                    if !state.stale {
                        return error(500, &e);
                    }
                }
            }
            state.let_go();
        }
        locked(&self.chats).remove(id);
        chat.changed.notify_all();
        (200, object(vec![("ok", Value::Bool(true))]))
    }
}

#[cfg(test)]
mod tests;
