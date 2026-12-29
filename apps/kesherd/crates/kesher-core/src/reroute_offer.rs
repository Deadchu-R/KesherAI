//! The one-tap reroute to the free cloud (docs/research SYNTHESIS CH-14): the pure parts of
//! `packages/core/src/reroute-offer.ts` — the silence timer that notices "no first word" and the
//! out-of-memory check. Nothing calls this module yet.

use std::collections::HashSet;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::Duration;

use kesher_base::json::Value;
use kesher_base::js::{found, pattern};

/// How long a local model may stay silent before the chat offers the free cloud (ms).
pub const REROUTE_SLOW_MS: u64 = 8000;

/// Whether a model server's error means it ran out of memory (GPU or RAM) or context while loading or answering.
pub fn is_out_of_memory(message: &str) -> bool {
    found(
        &pattern(
            "out of memory|{B}OOM{B}|cudaMalloc|failed to allocate|insufficient memory|not enough memory|alloc.*failed",
            true,
        ),
        message,
    )
}

/// A running silence timer for one model call.
pub struct SlowWatch {
    cancel: mpsc::Sender<()>,
}

impl SlowWatch {
    /// The first word arrived: the offer is no longer needed. Safe to call again.
    pub fn word(&self) {
        // An error means the timer already ended.
        let _ = self.cancel.send(());
    }

    /// The call ended (success, error or stop): drop the timer, without waiting for it. Safe to call again.
    pub fn stop(&self) {
        self.word();
    }
}

/// Starts a timer for one model call: when no word has come after `after_ms`, `offer("slow")` is called once. Dropping
/// the returned watch cancels the timer too.
pub fn watch_first_word<F: FnOnce(&str) + Send + 'static>(offer: F, after_ms: u64) -> SlowWatch {
    let (cancel, cancelled) = mpsc::channel();
    thread::spawn(move || {
        if cancelled.recv_timeout(Duration::from_millis(after_ms)) == Err(RecvTimeoutError::Timeout) {
            offer("slow");
        }
    });
    SlowWatch { cancel }
}

/// Whether the turn that runs (or just ended) has already shown the offer: one `reroute_offer` after the last user
/// message is enough, however many model calls the turn makes.
pub fn offer_shown(events: &[kesher_base::json::Value]) -> bool {
    for e in events.iter().rev() {
        if e.get("type").and_then(|v| v.as_str()) == Some("user") {
            if !matches!(e.get("steered"), Some(Value::Bool(true))) {
                return false;
            }
        } else if e.get("type").and_then(|v| v.as_str()) == Some("reroute_offer") {
            return true;
        }
    }
    false
}

/// The chats whose current turn goes through the free cloud because the user tapped the offer (one turn only).
#[derive(Default)]
pub struct RerouteMarks {
    marked: HashSet<String>,
}

impl RerouteMarks {
    /// Marks a chat.
    pub fn mark(&mut self, chat_id: &str) {
        self.marked.insert(chat_id.to_string());
    }

    /// Whether the chat's model calls go through the free cloud now.
    pub fn has(&self, chat_id: &str) -> bool {
        self.marked.contains(chat_id)
    }

    /// The rerouted turn is over.
    pub fn clear(&mut self, chat_id: &str) {
        self.marked.remove(chat_id);
    }
}
