//! A turn's items into its chat: messages are kept, everything else is the app's to read. The turn's notes and answer go
//! on as `turnEvent`, because the app finishes them (links, language) before it appends them.

use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::json::Value;

use super::chat::{read_messages, Chat, Given};
use super::ports::TurnRun;

/// How long one wait for items lasts, so a closed chat ends its pump.
const WAIT: Duration = Duration::from_millis(500);

/// Follows `turn` until it ends, or until the chat no longer holds it.
pub(super) fn spawn(id: String, chat: Option<Arc<Chat>>, given: Arc<Given>, turn: Arc<dyn TurnRun>) {
    let Some(chat) = chat else { return };
    thread::spawn(move || loop {
        let (items, ended) = turn.next(WAIT);
        if !follow(&id, &chat, &given, &turn, items) || ended {
            break;
        }
    });
}

/// `false` once the chat has another turn or none.
fn follow(id: &str, chat: &Chat, given: &Given, turn: &Arc<dyn TurnRun>, items: Vec<Value>) -> bool {
    let mut state = chat.lock();
    if state.closed || !state.turn.as_ref().is_some_and(|t| Arc::ptr_eq(t, turn)) {
        return false;
    }
    for item in items {
        let Value::Obj(members) = item else { continue };
        for (kind, value) in members {
            match kind.as_str() {
                "event" => state.put("turnEvent", value),
                "message" => {
                    state.put("message", value.clone());
                    if let Some(read) = read_messages(std::slice::from_ref(&value)) {
                        state.add_messages(vec![value], read);
                    }
                }
                "end" => {
                    state.turn = None;
                    state.put("end", value);
                }
                _ => state.put(&kind, value),
            }
        }
    }
    let _ = state.flush(id, given, false);
    let held = state.turn.is_some();
    drop(state);
    chat.changed.notify_all();
    held
}
