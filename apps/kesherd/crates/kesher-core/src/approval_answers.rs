//! Answers to waiting cards from outside the chat's own card: `routes/inbox.ts` (`/api/approvals`,
//! `/api/inbox/answer`), `conversations.ts` `pendingApprovals` and `hub-approvals.ts` `answerFromHub`.
//! Library only: no route is mounted.

use crate::approval_grants::{high_risk_ask, hub_rules, phone_approve_blocked, SavedRules};
use crate::json::Value;
use crate::port::PHONE_REFUSED;
use kesher_base::js;

/// A status and its body.
pub type Answer = (u16, Value);

/// The chats, as far as answering a card needs them. Each call may open the chat.
pub trait AskedChats {
    /// The chat's `approval_request` event of this request, waiting or not.
    fn ask(&mut self, chat: &str, request: &str) -> Option<Value>;
    /// The first decision of a request already answered or expired.
    fn outcome(&mut self, chat: &str, request: &str) -> Option<String>;
    /// Whether this request's card waits for an answer now.
    fn waiting(&mut self, chat: &str, request: &str) -> bool;
    /// Answers a waiting card; `false` when none waits.
    fn approve(&mut self, chat: &str, request: &str, decision: &str) -> bool;
}

/// The self-work run's own server.
pub trait SelfWork {
    /// Passes the answer on: the status and body, or `None` when it did not answer. With `from_phone` the request body
    /// says `fromPhone: true`, and the worker applies the phone rule for high-risk steps.
    fn approve(&mut self, request: &str, decision: &str, from_phone: bool) -> Option<(u16, Option<Value>)>;
}

/// Who asks, and the setting that limits another device.
#[derive(Debug, Clone, Copy)]
pub struct From {
    /// The request is from this computer.
    pub local: bool,
    /// `blockHighRiskPhone`.
    pub block_high_risk: bool,
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, message: &str) -> Answer {
    (status, obj(vec![("error", Value::text(message))]))
}

fn ok() -> Answer {
    (200, obj(vec![("ok", Value::Bool(true))]))
}

fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// `String(value ?? "")` for text and numbers; anything else is no id.
fn id_of(body: &Value, key: &str) -> String {
    match body.get(key) {
        Some(Value::Str(s)) => s.clone(),
        Some(number) if number.as_f64().is_some() => number.write(),
        _ => String::new(),
    }
}

/// `POST /api/inbox/answer`. `self_work` is `None` while no self-work server runs.
pub fn inbox_answer(chats: &mut dyn AskedChats, self_work: Option<&mut dyn SelfWork>, body: &Value, from: From) -> Answer {
    let request = id_of(body, "requestId");
    let decision = if string(body, "decision") == "allow" { "allow" } else { "deny" };
    if !(8..=64).contains(&request.len()) || !request.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return error(400, "Which request?");
    }
    let chat = id_of(body, "conversationId");
    if let Some(worker) = self_work.filter(|_| string(body, "kind") == "self-work") {
        return match worker.approve(&request, decision, !from.local) {
            None => error(502, "Self-work did not answer. Is it still running?"),
            Some((200..=299, _)) => ok(),
            Some((status, said)) => (status, said.unwrap_or_else(|| error(status, "That request is no longer waiting.").1)),
        };
    }
    if !chat.is_empty() {
        if let Some(ask) = chats.ask(&chat, &request) {
            if phone_approve_blocked(&ask, from.block_high_risk, from.local, decision, high_risk_ask(&ask)) {
                return (403, obj(vec![("error", Value::text(PHONE_REFUSED)), ("desktopOnly", Value::Bool(true))]));
            }
        }
        if chats.approve(&chat, &request, decision) {
            return ok();
        }
        if let Some(first) = chats.outcome(&chat, &request) {
            return (200, obj(vec![("ok", Value::Bool(true)), ("duplicate", Value::Bool(true)), ("decision", Value::Str(first))]));
        }
    }
    error(404, "That request is no longer waiting.")
}

/// `answerFromHub`: a hub's yes or no to a chat's card, with "Allow for a while". Returns whether a waiting card was
/// answered. Only a waiting card keeps a rule.
///
/// # Errors
/// The rule was not saved: the card still waits.
pub fn answer_from_hub(chats: &mut dyn AskedChats, rules: &dyn SavedRules, chat: &str, request: &str, allow: bool, for_minutes: Option<f64>, now: u64) -> Result<bool, String> {
    let Some(ask) = chats.ask(chat, request) else { return Ok(false) };
    if !chats.waiting(chat, request) {
        return Ok(false);
    }
    let decision = if allow { "allow" } else { "deny" };
    let timed = |saved: &[Value]| hub_rules(&ask, saved, decision, for_minutes, chat, now);
    if timed(&[]).is_some() {
        rules.change(&|saved| timed(saved).unwrap_or_else(|| saved.to_vec()))?;
    }
    Ok(chats.approve(chat, request, decision))
}

/// One open chat with cards waiting.
#[derive(Debug, Clone, Copy)]
pub struct Open<'a> {
    pub id: &'a str,
    pub title: &'a str,
    /// The requests still waiting.
    pub pending: &'a [String],
    pub events: &'a [Value],
}

fn by_time(cards: &mut [Value]) {
    cards.sort_by(|a, b| string(a, "at").cmp(string(b, "at")));
}

/// `pendingApprovals`: every card that waits in an open chat, oldest first.
pub fn pending_approvals(chats: &[Open<'_>]) -> Vec<Value> {
    let mut out = Vec::new();
    for chat in chats {
        for e in chat.events {
            let request = string(e, "requestId");
            if string(e, "type") != "approval_request" || !chat.pending.iter().any(|p| p == request) {
                continue;
            }
            let field = |key: &str| e.get(key).cloned().unwrap_or(Value::Null);
            let mut card = vec![("conversationId", Value::text(chat.id)), ("title", Value::text(chat.title)), ("requestId", Value::text(request)), ("tool", field("name"))];
            card.push(("preview", Value::text(js::head(string(e, "preview"), 4000))));
            card.push(("reason", field("reason")));
            if !string(e, "purpose").is_empty() {
                card.push(("purpose", field("purpose")));
            }
            if let Some(title) = e.get("helper").and_then(|h| h.get("title")) {
                card.push(("helper", title.clone()));
            }
            let control = e.get("control");
            if let Some(why @ Value::Arr(_)) = control.and_then(|c| c.get("why")) {
                card.push(("why", why.clone()));
            }
            if let Some(edit) = control.and_then(|c| c.get("editField")).filter(|f| f.as_str().is_some_and(|f| !f.is_empty())) {
                card.push(("editField", edit.clone()));
            }
            card.push(("at", field("at")));
            out.push(obj(card));
        }
    }
    by_time(&mut out);
    out
}

fn set(card: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = card else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, old)) => *old = value,
        None => members.push((key.to_string(), value)),
    }
}

/// `GET /api/approvals`: the chats' cards and the self-work server's, oldest first. `working` is the chat self-work runs
/// in here.
pub fn approval_list(mut here: Vec<Value>, working: Option<&str>, worker: Vec<Value>) -> Vec<Value> {
    for card in &mut here {
        let mine = working.is_some_and(|w| string(card, "conversationId") == w);
        set(card, "kind", Value::text(if mine { "self-work" } else { "chat" }));
    }
    for mut card in worker {
        set(&mut card, "kind", Value::text("self-work"));
        if string(&card, "title").is_empty() {
            set(&mut card, "title", Value::text("Self-work"));
        }
        here.push(card);
    }
    by_time(&mut here);
    here
}
