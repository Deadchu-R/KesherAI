//! `GET /events` of a hosted chat: the events after `after`, an `info` frame, then each new event with the chat's `info`
//! after it (not after a text delta). The route's ping and the SSE writing are the server's.

use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::Arc;

use crate::json::{Value, Wire};
use crate::session_host::chat::State;

use super::{error, locked, object, Answer, Inner, Sessions};

/// Frames a watcher may leave unread before it is dropped: its page then opens the stream again, from its last `seq`.
const UNREAD: usize = 4096;

/// A watcher's frames: the ones there were, then the new ones.
pub struct Watch {
    /// What to send at once.
    pub replay: Vec<Value>,
    /// What comes later.
    pub live: Receiver<Value>,
}

/// The `info` frame (session.ts `info()`, as far as the host knows it).
fn info(inner: &Inner, id: &str, state: &State) -> Value {
    let (status, since) = locked(&inner.live).get(id).map_or_else(|| ("idle".to_string(), String::new()), |l| l.shown.clone());
    let queue = state.queue();
    let mut members = vec![("type", Value::text("info")), ("id", Value::text(id)), ("status", Value::Str(status)), ("statusSince", Value::Str(since))];
    for key in ["modelId", "mode", "workspace"] {
        members.extend(state.member(key).filter(|v| v.as_str().is_some()).map(|v| (key, v.clone())));
    }
    members.push(("pendingApprovals", Value::Arr(state.open_cards("approval_request", "approval_result", "requestId"))));
    members.push(("pendingQuestions", Value::Arr(state.open_cards("question", "answer", "questionId"))));
    members.push(("queued", queue.get("list").cloned().unwrap_or(Value::Arr(Vec::new()))));
    if queue.get("paused") == Some(&Value::Bool(true)) {
        members.push(("queuePaused", Value::Bool(true)));
    }
    object(members)
}

impl Sessions {
    /// Follows a chat from the event after `after`.
    pub fn watch(&self, id: &str, after: u64) -> Result<Watch, Answer> {
        let (status, opened) = self.0.open(id);
        if status != 200 {
            return Err((status, opened));
        }
        let Some(chat) = self.0.host.get(id) else { return Err(error(404, "Conversation not found")) };
        let (send, live) = sync_channel(UNREAD);
        // One lock over the replay and the joining, so no event is missed or sent twice.
        let mut state = chat.lock();
        let mut replay: Vec<Value> = state.events.iter().filter(|e| e.get("seq").and_then(Value::as_f64).is_some_and(|seq| seq > after as f64)).map(Wire::to_value).collect();
        replay.push(info(&self.0, id, &state));
        // Weak: a watcher must not keep the sessions alive.
        let (inner, id) = (Arc::downgrade(&self.0), id.to_string());
        state.watchers.push(Box::new(move |event, state| {
            let Some(inner) = inner.upgrade() else { return false };
            let told = send.try_send(event.to_value()).is_ok();
            told && (event.kind() == "assistant_delta" || send.try_send(info(&inner, &id, state)).is_ok())
        }));
        Ok(Watch { replay, live })
    }

    /// `GET /conversations/:id`: the chat's members, its `session` as [`Sessions::watch`] tells it, and its events.
    pub fn record(&self, id: &str) -> Answer {
        let (status, opened) = self.0.open(id);
        if status != 200 {
            return (status, opened);
        }
        let Some(chat) = self.0.host.get(id) else { return error(404, "Conversation not found") };
        let interrupted = super::lists::interrupted(self.0.ports.lists.as_ref(), id);
        let state = chat.lock();
        let Value::Obj(mut members) = state.record() else { return error(503, "left to the app") };
        members.retain(|(k, _)| !matches!(k.as_str(), "messages" | "events"));
        let Value::Obj(mut session) = info(&self.0, id, &state) else { return error(503, "left to the app") };
        session.retain(|(k, _)| k != "type");
        members.push(("session".to_string(), Value::Obj(session)));
        members.push(("events".to_string(), Value::Arr(state.events.iter().map(Wire::to_value).collect())));
        if let Some(entry) = interrupted {
            members.extend(entry.get("at").map(|at| ("interruptedAt".to_string(), at.clone())));
            if entry.get("why").and_then(Value::as_str) == Some("stuck") {
                members.push(("interruptedWhy".to_string(), Value::text("stuck")));
            }
        }
        (200, Value::Obj(members))
    }
}
