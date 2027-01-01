//! The app's commands on an open chat (docs/KESHERD.md has the table). The K38 ones are the routes' own rules
//! (`port/library_turns.rs`); the others are the app's run writing into the chat.

use crate::json::Value;
use crate::port::{self, LiveChat};
use crate::api::Response;

use super::chat::{read_messages, Held};
use super::facts::Facts;
use super::{error, object, pump, Answer, SessionHost};

const KEPT: [&str; 4] = ["id", "messages", "events", "updatedAt"];

fn ok() -> Answer {
    (200, object(vec![("ok", Value::Bool(true))]))
}

fn of(response: Response) -> Answer {
    (response.status, Value::parse(&response.body).unwrap_or(Value::Null))
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn list(value: &Value, key: &str) -> Vec<Value> {
    match value.get(key) {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

impl SessionHost {
    /// Runs one command: `{status, body, items}`.
    pub(crate) fn command(&self, id: &str, command: &Value) -> Answer {
        let Some(chat) = self.get(id) else { return error(404, "not open") };
        let mut held = Held::new(id, &chat, &self.given);
        // Closed while this command waited for the chat.
        if held.state().closed {
            return error(404, "not open");
        }
        let command_id = text(command, "commandId");
        // Sent again after a lost answer: done once, answered the same.
        if let Some(answer) = held.state().answered_before(command_id) {
            return (200, answer);
        }
        let was_busy = held.state().busy();
        let (status, body) = self.dispatch(&mut held, command);
        // The last card closed, or the run ended: the next queued message may go.
        if was_busy && !held.state().busy() && !held.state().closed {
            LiveChat::drain(&mut held);
        }
        let _ = held.state_mut().flush(id, &self.given, false);
        if held.state().stale {
            drop(held);
            self.forget(id, &chat);
            return error(404, "not open");
        }
        let items = held.state_mut().fresh_items();
        let answer = object(vec![("status", Value::number(f64::from(status))), ("body", body), ("items", Value::Arr(items))]);
        if !command_id.is_empty() {
            held.state_mut().remember(command_id, answer.clone());
        }
        drop(held);
        chat.changed.notify_all();
        (200, answer)
    }

    fn dispatch(&self, held: &mut Held<'_>, command: &Value) -> Answer {
        let empty = object(Vec::new());
        let body = command.get("body").unwrap_or(&empty);
        let queued = text(command, "id");
        match text(command, "cmd") {
            "send" => send(held, command, body),
            "queue.resume" => of(port::resume_queue(Some(held))),
            "queue.clear" => of(port::clear_queue(Some(held))),
            "queue.edit" => of(port::edit_queued(Some(held), queued, body)),
            "queue.move" => of(port::move_queued(Some(held), queued, body)),
            "queue.now" => of(port::send_queued_now(Some(held), queued)),
            "queue.remove" => of(port::unqueue(Some(held), queued)),
            "stop" => of(port::stop_chat(Some(held), body)),
            "regenerate" => of(port::regenerate(Some(held))),
            "retry" => of(port::retry(Some(held))),
            "approval" => self.approval(held, command, body),
            "approval.number" => {
                let mut facts = Facts::read(command.get("facts"));
                let local = command.get("local") == Some(&Value::Bool(true));
                let ttl = command.get("ttlMs").and_then(Value::as_f64).unwrap_or_default() as u64;
                of(port::match_number(Some(held), &mut facts, &mut super::locked(&self.codes), text(command, "request"), local, ttl))
            }
            "answer" => of(port::answer_question(Some(held), text(command, "question"), body)),
            "begin" => {
                let state = held.state_mut();
                if state.running {
                    return error(409, "The agent is still working.");
                }
                (state.running, state.steerable) = (true, command.get("steerable") != Some(&Value::Bool(false)));
                ok()
            }
            "append" => append(held, command),
            "replace" => {
                let raw = list(command, "messages");
                let Some(read) = read_messages(&raw) else { return error(400, "a bad message") };
                held.state_mut().replace_messages(raw, read);
                ok()
            }
            "set" => {
                let Some(Value::Obj(members)) = command.get("members") else { return error(400, "members is required") };
                let nulls = list(command, "nulls");
                let nulls: Vec<&str> = nulls.iter().filter_map(Value::as_str).collect();
                if members.iter().map(|(k, _)| k.as_str()).chain(nulls.iter().copied()).any(|k| KEPT.contains(&k)) {
                    return error(400, "a member kesherd keeps");
                }
                for (key, value) in members {
                    held.state_mut().set(key, value.clone());
                }
                for key in nulls {
                    held.state_mut().set_null(key);
                }
                ok()
            }
            "steer.take" => {
                let steers = held.state_mut().take_steers();
                if !steers.is_empty() {
                    held.queue_changed();
                }
                let list = steers.into_iter().map(|q| object(vec![("id", Value::Str(q.id)), ("text", Value::Str(q.text)), ("data", q.data)]));
                (200, object(vec![("messages", Value::Arr(list.collect()))]))
            }
            "turn" => self.turn(held, command),
            "reply" => match (&held.state().turn, command.get("answer")) {
                (Some(turn), Some(answer)) => {
                    turn.answer(answer.clone());
                    ok()
                }
                _ => error(409, "No turn asks anything."),
            },
            "done" => {
                let state = held.state_mut();
                (state.running, state.turn) = (false, None);
                // Also when no run was going: a queue left waiting moves on.
                LiveChat::drain(held);
                ok()
            }
            _ => error(400, "unknown command"),
        }
    }

    fn approval(&self, held: &mut Held<'_>, command: &Value, body: &Value) -> Answer {
        let mut facts = Facts::read(command.get("facts"));
        facts.saver = self.rules.clone();
        held.edit = facts.edit.clone();
        let local = command.get("local") == Some(&Value::Bool(true));
        let id = held.id;
        let mut codes = super::locked(&self.codes);
        let (status, mut answer) = of(port::approval(Some(held), &mut facts, &mut codes, id, text(command, "request"), body, local));
        if let Value::Obj(members) = &mut answer {
            if !facts.keep.is_empty() {
                members.push(("keep".to_string(), Value::Arr(facts.keep)));
            }
        }
        (status, answer)
    }

    fn turn(&self, held: &mut Held<'_>, command: &Value) -> Answer {
        if !held.state().running || held.state().turn.is_some() {
            return error(409, "No run waits for a turn.");
        }
        let Some(start) = command.get("start") else { return error(400, "start is required") };
        match self.turns.start(start) {
            Ok(turn) => {
                held.state_mut().turn = Some(turn.clone());
                pump::spawn(held.id.to_string(), self.get(held.id), self.given.clone(), turn);
                ok()
            }
            Err(e) => error(409, &e),
        }
    }
}

/// `send`, with the app's extra options kept beside the route's own.
fn send(held: &mut Held<'_>, command: &Value, body: &Value) -> Answer {
    held.prepared = command.get("prepared").and_then(Value::as_str).map(str::to_string);
    if let Some(Value::Obj(extra)) = command.get("options") {
        held.extra = extra.clone();
    }
    of(port::send_message(Some(held), body))
}

/// Events and messages of the app's run; nothing is added when one of them is bad.
fn append(held: &mut Held<'_>, command: &Value) -> Answer {
    let (events, raw) = (list(command, "events"), list(command, "messages"));
    let Some(read) = read_messages(&raw) else { return error(400, "a bad message") };
    if events.iter().any(|e| !matches!(e, Value::Obj(_)) || text(e, "type").is_empty()) {
        return error(400, "a bad event");
    }
    let clock = held.given.clock.as_ref();
    let mut stamped = Vec::new();
    for event in events {
        let Value::Obj(members) = &event else { continue };
        let persist = event.get("persist") != Some(&Value::Bool(false));
        let added = held.state_mut().add_event(text(&event, "type"), members.clone(), persist, clock);
        stamped.push(crate::json::Wire::to_value(&added));
    }
    if !raw.is_empty() {
        held.state_mut().add_messages(raw, read);
    }
    (200, object(vec![("events", Value::Arr(stamped))]))
}
