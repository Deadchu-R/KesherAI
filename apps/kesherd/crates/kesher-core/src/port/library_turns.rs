//! The chat's queue, messages, side chat, approvals, answers, regenerate, retry and stop (K38;
//! packages/core/src/routes/library.ts, conversations.ts, side-chat.ts, shared chat-queue.ts and number-match.ts), as a
//! library over small interfaces. **No route is registered** (`ROUTES` is empty): these act on an open session, which
//! the app holds until the live-chat owner moves (D5), so the app answers every one of them. Nothing here writes a file.
//! The owner implements [`LiveChat`] and [`Gate`] and calls these; the tests use a fake.

// Nothing calls it until the owner does.
#![cfg_attr(not(test), allow(dead_code))]

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::AtomicBool;

use super::Route;
use crate::agent::api::{AgentMessage, Event, ModelRequest, ModelTurn, Role};
use crate::agent::js;
use crate::api::{Json, Response};
use crate::store::api::ChatStore;

pub(super) static ROUTES: &[Route] = &[];

/// shared chat-queue.ts `QUEUED_MAX_CHARS`.
const QUEUED_MAX: usize = 100_000;
/// shared voice-handoff.ts `VOICE_CUT_MAX`.
const VOICE_CUT_MAX: usize = 300;
/// side-chat.ts `CONTEXT_CHARS`.
const CONTEXT_CHARS: usize = 12_000;
/// approval-broker.ts `PHONE_HIGH_RISK_REFUSED`.
pub(crate) const PHONE_REFUSED: &str = "אישור פעולה מסוכנת רק מהמחשב / High-risk steps are approved on the computer only";
/// delegate.ts `HELPER_RULE`.
const HELPER_RULE: &str = "helper:";

/// One message waiting for the answer to end.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Queued {
    pub(crate) id: String,
    pub(crate) text: String,
    pub(crate) steer: bool,
    /// The send options kept with it (`web`, `voice`, `guest`, …).
    pub(crate) data: Json,
}

/// A chat's queue.
#[derive(Debug, Default, Clone, PartialEq)]
pub(crate) struct Waiting {
    pub(crate) list: Vec<Queued>,
    pub(crate) paused: bool,
}

/// An open chat's queue and turn.
pub(crate) trait LiveChat {
    fn waiting(&mut self) -> &mut Waiting;
    fn busy(&self) -> bool;
    /// Whether the running turn takes steering (an outside agent's does not).
    fn can_steer(&self) -> bool;
    /// Pushes the `queue` event (not saved).
    fn queue_changed(&mut self);
    /// Sends the next waiting message once the chat is free and the queue is not paused.
    fn drain(&mut self);
    /// Sends a message now; the error is shown to the user.
    fn send_now(&mut self, text: &str, options: &Json) -> Result<(), String>;
    /// A new queued message's id.
    fn new_id(&mut self) -> String;
    /// Aborts the turn, denies what waits for an answer, and stops the chat's helpers.
    fn stop_turn(&mut self);
    /// Waits for a stopped turn to end; `false` if it did not within `ms`.
    fn wait_idle(&mut self, ms: u64) -> bool;
    fn events(&self) -> &[Event];
    /// What the model holds.
    fn messages(&self) -> &[AgentMessage];
    fn model_id(&self) -> &str;
    /// The person is using this chat (stuck-run guard, computer control's action count).
    fn touched(&mut self);
    /// The message as sent: a Game Helper chat puts its picture before the typed text.
    fn prepare(&mut self, typed: &str) -> String {
        typed.to_string()
    }
    /// Keeps the first `keep` model messages, pushes `regenerated` for that message and runs the turn again. A guest's
    /// message gets the guest's tools and view here, as conversations.ts `regenerate` sets them.
    fn regenerate(&mut self, keep: usize, of_user: u64) -> Result<(), String>;
    /// The first decision of a request already answered or expired.
    fn outcome(&self, request: &str) -> Option<String>;
    /// `false` when no such request waits.
    fn approve(&mut self, request: &str, decision: &str, feedback: Option<&str>) -> bool;
    /// Approval card v2's "Edit": checked again by the same policy, allowed once.
    fn approve_edited(&mut self, request: &str, edit: &Json, feedback: Option<&str>) -> Result<(), EditRefused>;
    /// `false` when no such question waits.
    fn answer(&mut self, question: &str, text: &str) -> bool;
}

/// Why an edited approval was not taken.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum EditRefused {
    Gone(String),
    /// The edit itself is wrong.
    Invalid(String),
    Blocked(String),
}

/// What decides about approvals and keeps what was decided (the app's policy and settings).
pub(crate) trait Gate {
    /// Settings: a high-risk ask answered on another device needs the matching number.
    fn number_match_on(&self) -> bool;
    /// notify.ts `askRisk`.
    fn high_risk(&self, ask: &Event) -> bool;
    /// approval-broker.ts `phoneApproveBlocked`.
    fn phone_blocked(&self, ask: &Event, local: bool, decision: &str) -> bool;
    /// approval-grants.ts `grantFor` and `withGrant`, saved.
    fn keep_grant(&mut self, choice: &str, ask: &Event, chat: &str, command: Option<&str>) -> Result<(), String>;
    /// Saves an "Always" rule, replacing the same one and dropping ended ones.
    fn keep_rule(&mut self, rule: Json) -> Result<(), String>;
    /// `new Date(ms).toISOString()`.
    fn iso(&self, ms: u64) -> String;
    /// Now, in milliseconds.
    fn now(&self) -> u64;
    /// A secure random number below `n`.
    fn random(&mut self, n: u32) -> u32;
}

fn ok() -> Response {
    Response::ok(&obj(vec![("ok", Json::Bool(true))]))
}

fn obj(members: Vec<(&str, Json)>) -> Json {
    Json::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(body: &'a Json, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Json::as_str)
}

fn flag(body: &Json, key: &str) -> bool {
    body.get(key) == Some(&Json::Bool(true))
}

fn not_queued() -> Response {
    Response::error(404, "Not in the queue")
}

fn no_chat() -> Response {
    Response::error(404, "Conversation not found")
}

// ---- Messages and the queue ----

/// `POST /messages`: sends, or queues while the chat is busy.
pub(crate) fn send(chat: Option<&mut dyn LiveChat>, body: &Json) -> Response {
    let typed = js::trim(text(body, "text").unwrap_or_default());
    if typed.is_empty() {
        return Response::error(400, "Empty message");
    }
    let Some(chat) = chat else { return no_chat() };
    let message = chat.prepare(typed);
    chat.touched();
    let mut options = vec![("web", Json::Bool(flag(body, "web")))];
    if flag(body, "voice") {
        options.push(("voice", Json::Bool(true)));
        if let Some(cut) = text(body, "voiceCut").filter(|c| !js::trim(c).is_empty()) {
            options.push(("voiceCut", Json::text(js::head(cut, VOICE_CUT_MAX))));
        }
    }
    let options = obj(options);
    if chat.busy() || !chat.waiting().list.is_empty() {
        let steer = flag(body, "steer") && chat.busy() && chat.can_steer();
        let id = chat.new_id();
        let waiting = chat.waiting();
        waiting.list.push(Queued { id, text: message, steer, data: options });
        waiting.paused = false;
        chat.queue_changed();
        if !chat.busy() {
            chat.drain();
        }
        let queued = chat.waiting().list.len();
        return Response::ok(&obj(vec![("ok", Json::Bool(true)), ("queued", Json::number(queued as f64))]));
    }
    chat.waiting().paused = false;
    match chat.send_now(&message, &options) {
        Ok(()) => ok(),
        Err(e) => Response::error(if e.to_lowercase().contains("not found") { 404 } else { 409 }, &e),
    }
}

/// `POST /queue/resume`.
pub(crate) fn resume(chat: Option<&mut dyn LiveChat>) -> Response {
    if let Some(chat) = chat {
        chat.waiting().paused = false;
        chat.queue_changed();
        chat.drain();
    }
    ok()
}

fn clear_queue(chat: &mut dyn LiveChat) -> usize {
    let waiting = chat.waiting();
    let n = waiting.list.len();
    if n > 0 {
        waiting.list.clear();
        waiting.paused = false;
        chat.queue_changed();
    }
    n
}

/// `DELETE /queue`.
pub(crate) fn clear(chat: Option<&mut dyn LiveChat>) -> Response {
    let removed = chat.map_or(0, clear_queue);
    Response::ok(&obj(vec![("removed", Json::number(removed as f64))]))
}

/// The waiting message's place, with its chat.
fn found<'a>(chat: Option<&'a mut (dyn LiveChat + 'a)>, id: &str) -> Option<(&'a mut dyn LiveChat, usize)> {
    let chat = chat?;
    let at = chat.waiting().list.iter().position(|q| q.id == id)?;
    Some((chat, at))
}

/// `PATCH /queue/:qid`.
pub(crate) fn edit(chat: Option<&mut dyn LiveChat>, id: &str, body: &Json) -> Response {
    let new = js::trim(text(body, "text").unwrap_or_default());
    if new.is_empty() {
        return Response::error(400, "Empty message");
    }
    let Some((chat, at)) = found(chat, id) else { return not_queued() };
    chat.waiting().list[at].text = js::head(new, QUEUED_MAX).to_string();
    chat.queue_changed();
    ok()
}

/// `POST /queue/:qid/move`.
pub(crate) fn move_to(chat: Option<&mut dyn LiveChat>, id: &str, body: &Json) -> Response {
    let Some(to) = body.get("to").and_then(Json::as_f64).filter(|n| n.fract() == 0.0) else {
        return Response::error(400, "Bad position");
    };
    let Some((chat, from)) = found(chat, id) else { return not_queued() };
    let list = &mut chat.waiting().list;
    let at = (to.max(0.0) as usize).min(list.len() - 1);
    if at == from {
        return not_queued();
    }
    let item = list.remove(from);
    list.insert(at, item);
    chat.queue_changed();
    ok()
}

/// `POST /queue/:qid/now`: "Send now".
pub(crate) fn send_queued_now(chat: Option<&mut dyn LiveChat>, id: &str) -> Response {
    let Some((chat, at)) = found(chat, id) else { return not_queued() };
    let can_steer = chat.can_steer();
    let waiting = chat.waiting();
    let mut item = waiting.list.remove(at);
    // A guest's message never joins the owner's running turn.
    item.steer = can_steer && matches!(item.data.get("guest"), None | Some(Json::Null));
    waiting.list.insert(0, item);
    waiting.paused = false;
    chat.queue_changed();
    if !chat.busy() {
        chat.drain();
    }
    ok()
}

/// `DELETE /queue/:qid`.
pub(crate) fn unqueue(chat: Option<&mut dyn LiveChat>, id: &str) -> Response {
    let Some((chat, at)) = found(chat, id) else { return not_queued() };
    chat.waiting().list.remove(at);
    chat.queue_changed();
    ok()
}

// ---- Stop, regenerate, retry ----

fn stop_after(chat: &mut dyn LiveChat, after: Option<&str>) {
    if after == Some("clear") {
        clear_queue(chat);
    }
    let go_on = after == Some("next") && !chat.waiting().list.is_empty();
    if go_on {
        let waiting = chat.waiting();
        waiting.list.iter_mut().for_each(|q| q.steer = false);
        waiting.paused = false;
        chat.queue_changed();
    } else if !chat.waiting().list.is_empty() {
        chat.waiting().paused = true;
        chat.queue_changed();
    }
    chat.stop_turn();
    if go_on {
        chat.drain();
    }
}

/// `POST /stop`.
pub(crate) fn stop(chat: Option<&mut dyn LiveChat>, body: &Json) -> Response {
    let Some(chat) = chat else { return no_chat() };
    stop_after(chat, text(body, "after"));
    ok()
}

/// How many model messages stay, and which user event is answered again (session.ts `regenerate`). Everything after
/// that message is dropped from what the model holds, so it is found exactly or refused.
pub(crate) fn regenerate_cut(events: &[Event], messages: &[AgentMessage]) -> Result<(usize, u64), &'static str> {
    let user = events
        .iter()
        .rev()
        .find(|e| e.kind() == "user" && e.get("steered") != Some(&Json::Bool(true)))
        .ok_or("There is no message to answer again.")?;
    let said = user.get("text").and_then(Json::as_str).unwrap_or_default();
    let at = messages.iter().rposition(|m| m.role == Role::User && m.content.starts_with(said));
    Ok((at.ok_or("That answer is too far back to write again.")? + 1, user.seq()))
}

fn write_again(chat: &mut dyn LiveChat) -> Result<(), String> {
    if chat.busy() {
        return Err("The agent is still working. Wait for it, or press Stop.".to_string());
    }
    let (keep, of_user) = regenerate_cut(chat.events(), chat.messages())?;
    chat.regenerate(keep, of_user)
}

fn refused_409(done: Result<(), String>) -> Response {
    done.map_or_else(|e| Response::error(409, &e), |()| ok())
}

/// `POST /regenerate`: "Another answer".
pub(crate) fn regenerate(chat: Option<&mut dyn LiveChat>) -> Response {
    let Some(chat) = chat else { return Response::error(409, "Conversation not found") };
    refused_409(write_again(chat))
}

/// `POST /retry`: stop whatever runs, then answer the last message again.
pub(crate) fn retry(chat: Option<&mut dyn LiveChat>) -> Response {
    let Some(chat) = chat else { return Response::error(409, "Conversation not found") };
    if chat.busy() {
        stop_after(chat, None);
        if !chat.wait_idle(15_000) {
            return Response::error(409, "The chat did not stop. Try again in a moment.");
        }
    }
    refused_409(write_again(chat))
}

// ---- Approvals and answers ----

/// shared number-match.ts `NumberMatchStore`: a 2-digit code for one ask, spent by any answer.
#[derive(Debug, Default)]
pub(crate) struct NumberMatch(VecDeque<(String, Code)>);

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Code {
    pub(crate) code: String,
    pub(crate) choices: Vec<String>,
    pub(crate) expires_at: u64,
    used: bool,
}

impl NumberMatch {
    /// The ask's code, made once; `None` when it was spent or ended.
    pub(crate) fn issue(&mut self, ask: &str, ttl_ms: u64, gate: &mut dyn Gate) -> Option<Code> {
        let now = gate.now();
        self.0.retain(|(_, c)| c.expires_at >= now.saturating_sub(60_000));
        if let Some((_, old)) = self.0.iter().find(|(id, _)| id == ask) {
            return (!old.used && old.expires_at > now).then(|| old.clone());
        }
        let code = (10 + gate.random(90)).to_string();
        let mut choices = vec![code.clone()];
        while choices.len() < 3 {
            let other = (10 + gate.random(90)).to_string();
            if !choices.contains(&other) {
                choices.push(other);
            }
        }
        for i in (1..choices.len()).rev() {
            choices.swap(i, gate.random(i as u32 + 1) as usize);
        }
        let made = Code { code, choices, expires_at: now + ttl_ms.max(1), used: false };
        self.0.push_back((ask.to_string(), made.clone()));
        if self.0.len() > 200 {
            self.0.pop_front();
        }
        Some(made)
    }

    /// Forgets the ask's code (the ask ended some other way).
    pub(crate) fn drop_ask(&mut self, ask: &str) {
        self.0.retain(|(id, _)| id != ask);
    }

    /// `ok`, `wrong`, `expired`, `used` or `none`.
    pub(crate) fn check(&mut self, ask: &str, picked: &str, now: u64) -> &'static str {
        let Some((_, entry)) = self.0.iter_mut().find(|(id, _)| id == ask) else { return "none" };
        if entry.used {
            return "used";
        }
        if entry.expires_at <= now {
            return "expired";
        }
        entry.used = true;
        let (a, b) = (entry.code.as_bytes(), js::head(picked, 8).as_bytes());
        let differs = (0..a.len().max(b.len())).fold(a.len() ^ b.len(), |d, i| d | usize::from(a.get(i).unwrap_or(&0) ^ b.get(i).unwrap_or(&0)));
        if differs == 0 {
            "ok"
        } else {
            "wrong"
        }
    }
}

fn asked<'a>(events: &'a [Event], request: &str) -> Option<&'a Event> {
    events.iter().find(|e| e.kind() == "approval_request" && e.get("requestId").and_then(Json::as_str) == Some(request))
}

/// The waiting ask that needs a number: the setting is on, it is high risk and it has no result yet.
fn match_ask<'a>(events: &'a [Event], request: &str, gate: &dyn Gate) -> Option<&'a Event> {
    let ask = asked(events, request).filter(|e| gate.number_match_on() && gate.high_risk(e))?;
    let settled = events.iter().any(|e| e.kind() == "approval_result" && e.get("requestId").and_then(Json::as_str) == Some(request));
    (!settled).then_some(ask)
}

/// `GET /approvals/:requestId/match`. `ttl_ms` is the ask's time to live.
pub(crate) fn number(chat: Option<&mut dyn LiveChat>, gate: &mut dyn Gate, codes: &mut NumberMatch, request: &str, local: bool, ttl_ms: u64) -> Response {
    let Some(chat) = chat else { return no_chat() };
    let required = |on: bool, more: Vec<(&str, Json)>| {
        let mut members = vec![("required", Json::Bool(on))];
        members.extend(more);
        Response::ok(&obj(members))
    };
    if asked(chat.events(), request).is_some_and(|ask| gate.phone_blocked(ask, local, "allow")) {
        return required(false, vec![("phoneBlocked", Json::Bool(true))]);
    }
    if match_ask(chat.events(), request, gate).is_none() {
        return required(false, Vec::new());
    }
    let Some(made) = codes.issue(request, ttl_ms, gate) else { return required(true, vec![("spent", Json::Bool(true))]) };
    let mut view = vec![("askId", Json::text(request))];
    // The code goes only to this computer; the phone gets the numbers to choose from.
    if local {
        view.push(("code", Json::text(made.code)));
    }
    view.push(("choices", Json::Arr(made.choices.into_iter().map(Json::text).collect())));
    view.push(("expiresAt", Json::number(made.expires_at as f64)));
    required(true, view)
}

/// `POST /approvals/:requestId`. `chat_id` names the chat in a kept rule.
pub(crate) fn approval(chat: Option<&mut dyn LiveChat>, gate: &mut dyn Gate, codes: &mut NumberMatch, chat_id: &str, request: &str, body: &Json, local: bool) -> Response {
    let Some(chat) = chat else { return no_chat() };
    let Some(mut decision) = text(body, "decision").filter(|d| matches!(*d, "allow" | "always" | "deny")) else {
        return Response::error(400, "decision must be allow, always or deny");
    };
    chat.touched();
    let ask = asked(chat.events(), request).cloned();
    if ask.as_ref().is_some_and(|ask| gate.phone_blocked(ask, local, decision)) {
        return Response { status: 403, ..Response::ok(&obj(vec![("error", Json::text(PHONE_REFUSED)), ("desktopOnly", Json::Bool(true))])) };
    }
    let duplicate = |first: String| Response::ok(&obj(vec![("ok", Json::Bool(true)), ("duplicate", Json::Bool(true)), ("decision", Json::text(first))]));
    if let Some(first) = chat.outcome(request) {
        return duplicate(first);
    }
    let refused = |status: u16, error: &str, key: &str, value: Json| Response { status, ..Response::ok(&obj(vec![("error", Json::text(error)), (key, value)])) };
    if decision != "deny" && !local && match_ask(chat.events(), request, gate).is_some() {
        let Some(picked) = text(body, "match").filter(|p| !p.is_empty()) else {
            return refused(428, "Pick the number shown on the computer first.", "needsMatch", Json::Bool(true));
        };
        match codes.check(request, picked, gate.now()) {
            "ok" => {}
            "wrong" => {
                chat.approve(request, "deny", Some("Wrong number picked on the phone"));
                return refused(403, "Wrong number: the ask was denied.", "denied", Json::Bool(true));
            }
            other => return refused(409, "That code is no longer valid.", "match", Json::text(other)),
        }
    }
    let feedback = text(body, "feedback");
    if let Some(edited) = body.get("edit") {
        if decision == "deny" {
            return Response::error(400, "An edit is an Allow answer.");
        }
        return match chat.approve_edited(request, edited, feedback) {
            Ok(()) => ok(),
            Err(EditRefused::Gone(e)) => Response::error(404, &e),
            Err(EditRefused::Invalid(e)) => Response::error(400, &e),
            Err(EditRefused::Blocked(e)) => refused(409, &e, "blocked", Json::Bool(true)),
        };
    }
    if let Some(grant) = body.get("grant").filter(|_| decision != "deny") {
        let Some(choice) = grant.as_str().filter(|c| matches!(*c, "once" | "chat" | "hour" | "day" | "revoke")) else {
            return Response::error(400, "grant must be once, chat, hour, day or revoke");
        };
        if let Some(ask) = &ask {
            if let Err(e) = gate.keep_grant(choice, ask, chat_id, text(body, "command")) {
                return Response::error(500, &e);
            }
        }
        decision = "allow";
    }
    // A request with a `scope` (a site) is remembered by the session itself, never as a rule for the whole tool.
    if let Some(ask) = ask.as_ref().filter(|a| decision == "always" && text_of(a, "scope").is_none()) {
        let helper = ask.get("helper").is_some_and(|h| !matches!(h, Json::Null | Json::Bool(false)) && h.as_str() != Some(""));
        let scope = match body.get("scope") {
            None | Some(Json::Null) => Json::text("conversation"),
            Some(s) if helper && s.as_str() == Some("model") => Json::text("conversation"),
            Some(s) => s.clone(),
        };
        let name = ask.get("name").and_then(Json::as_str).unwrap_or_default();
        let mut rule = vec![("tool", Json::text(format!("{}{name}", if helper { HELPER_RULE } else { "" }))), ("scope", scope.clone())];
        match scope.as_str() {
            Some("conversation") => rule.push(("conversationId", Json::text(chat_id))),
            Some("model") => rule.push(("modelId", Json::text(chat.model_id()))),
            _ => {}
        }
        let now = gate.now();
        rule.push(("createdAt", Json::text(gate.iso(now))));
        // `Number(minutes) > 0`: a number, or its text.
        let minutes = body.get("minutes").and_then(|m| m.as_f64().or_else(|| m.as_str().and_then(|s| js::trim(s).parse().ok()))).filter(|m: &f64| *m > 0.0);
        if let Some(m) = minutes {
            rule.push(("until", Json::text(gate.iso(now + (m.min(366.0 * 24.0 * 60.0) * 60_000.0) as u64))));
        }
        if let Some(command) = text(body, "command").map(js::trim).filter(|c| !c.is_empty()) {
            rule.push(("command", Json::text(js::head(command, 200))));
        }
        if let Err(e) = gate.keep_rule(obj(rule)) {
            return Response::error(500, &e);
        }
        // A rule that ends by itself: the session keeps no copy of its own.
        if minutes.is_some() {
            decision = "allow";
        }
    }
    if chat.approve(request, decision, feedback) {
        return ok();
    }
    match chat.outcome(request) {
        Some(first) => duplicate(first),
        None => Response::error(404, "That request is no longer waiting"),
    }
}

fn text_of<'a>(event: &'a Event, key: &str) -> Option<&'a str> {
    event.get(key).and_then(Json::as_str).filter(|s| !s.is_empty())
}

/// `POST /answers/:questionId`.
pub(crate) fn answer(chat: Option<&mut dyn LiveChat>, question: &str, body: &Json) -> Response {
    let Some(chat) = chat else { return no_chat() };
    if !chat.answer(question, text(body, "text").unwrap_or_default()) {
        return Response::error(404, "That question is no longer waiting");
    }
    ok()
}

// ---- The side chat ----

/// The side threads, in memory only, one per chat.
#[derive(Debug, Default)]
pub(crate) struct SideChats(HashMap<String, Vec<(Role, String)>>);

/// The models a side question can be asked of.
pub(crate) trait SideModels {
    /// The active chat model, for a chat that names none.
    fn active(&self) -> Option<String>;
    /// One model's turn.
    fn turn(&mut self, model: &str) -> Result<&mut dyn ModelTurn, String>;
}

/// What the model is asked for a side question (side-chat.ts): the chat's events as context, the side thread so far and
/// the question. `None` is the app's: a guest's words go marked as untrusted (shared-chat.ts), and a context cut in the
/// middle of a character is not written the same.
pub(crate) fn side_messages(events: &[Json], thread: &[(Role, String)], question: &str) -> Option<Vec<AgentMessage>> {
    let mut lines = Vec::new();
    for event in events {
        let said = text(event, "text").unwrap_or_default();
        match text(event, "type") {
            Some("user") if said.starts_with("[Guest: ") => return None,
            Some("user") => lines.push(format!("User: {said}")),
            Some("assistant") if !js::trim(said).is_empty() => lines.push(format!("Assistant: {said}")),
            _ => {}
        }
    }
    let mut context = lines.join("\n\n");
    if js::len(&context) > CONTEXT_CHARS {
        let tail = js::tail(&context, CONTEXT_CHARS);
        if js::len(tail) != CONTEXT_CHARS {
            return None;
        }
        context = format!("…{tail}");
    }
    if context.is_empty() {
        context = "(empty)".to_string();
    }
    let system = format!("You answer a side question about the conversation below. It is a quick aside: answer it briefly and do not continue the conversation's task, do not use tools, and do not repeat the conversation. Reply in the user's language.\n\n--- The conversation (for context only) ---\n{context}");
    let message = |role, content: &str| AgentMessage { role, content: content.to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None };
    let mut messages = vec![message(Role::System, &system)];
    messages.extend(thread.iter().map(|(role, said)| message(*role, said)));
    messages.push(message(Role::User, question));
    Some(messages)
}

/// The answer without its `<think>…</think>` blocks and the space after each.
pub(crate) fn side_answer(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, tail)) = rest.split_once("<think>") {
        let Some((_, after)) = tail.split_once("</think>") else { break };
        out.push_str(before);
        rest = after.trim_start_matches(|c: char| js::trim(c.encode_utf8(&mut [0; 4])).is_empty());
    }
    out.push_str(rest);
    js::trim(&out).to_string()
}

impl SideChats {
    fn thread(&self, chat: &str) -> Json {
        let turn = |(role, text): &(Role, String)| obj(vec![("role", Json::text(role.as_str())), ("text", Json::text(text.as_str()))]);
        Json::Arr(self.0.get(chat).into_iter().flatten().map(turn).collect())
    }

    /// `GET /side`.
    pub(crate) fn get(&self, chat: &str) -> Response {
        Response::ok(&obj(vec![("thread", self.thread(chat))]))
    }

    /// `DELETE /side`.
    pub(crate) fn clear(&mut self, chat: &str) -> Response {
        self.0.remove(chat);
        ok()
    }

    /// `POST /side`: a question beside the chat, which is read and never written. `stop` ends it (the app: 180 s).
    pub(crate) fn ask(&mut self, chats: &dyn ChatStore, models: &mut dyn SideModels, id: &str, body: &Json, stop: &AtomicBool) -> Response {
        let question = js::head(js::trim(text(body, "text").unwrap_or_default()), 4000).to_string();
        if question.is_empty() {
            return Response::error(400, "Empty question");
        }
        let chat = match chats.get(id) {
            Ok(Some(chat)) => chat.0,
            Ok(None) => return no_chat(),
            Err(_) => return Response::declined(),
        };
        let model = text(&chat, "modelId").filter(|m| !m.is_empty()).map(str::to_string).or_else(|| models.active());
        let Some(model) = model.filter(|m| !m.is_empty() && !m.starts_with("agent/")) else {
            return Response::error(400, "This chat has no model that can answer a side question.");
        };
        let events = match chat.get("events") {
            Some(Json::Arr(events)) => events.as_slice(),
            _ => &[],
        };
        let mut thread = self.0.get(id).cloned().unwrap_or_default();
        let Some(messages) = side_messages(events, &thread, &question) else { return Response::declined() };
        let request = ModelRequest { messages, tools: Vec::new(), max_tokens: None, json_schema: None, thinking_budget: None, temperature: None };
        let reply = match models.turn(&model).and_then(|turn| turn.turn(&request, stop, &mut |_| {})) {
            Ok(reply) => reply,
            Err(e) => return Response::error(502, &e),
        };
        let answer = side_answer(&reply.text);
        thread.push((Role::User, question));
        thread.push((Role::Assistant, answer.clone()));
        thread.drain(..thread.len().saturating_sub(20));
        self.0.insert(id.to_string(), thread);
        Response::ok(&obj(vec![("answer", Json::text(answer)), ("thread", self.thread(id))]))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, HashSet};
    use std::sync::atomic::Ordering;

    use super::*;
    use crate::agent::api::{FakeModelTurn, ModelReply};
    use crate::json::Wire;
    use crate::store::api::{ChatRecord, FakeChatStore};

    /// An open chat in memory, doing what `AgentSession` does for these routes.
    #[derive(Default)]
    struct Fake {
        waiting: Waiting,
        busy: bool,
        stops: bool,
        outside: bool,
        events: Vec<Event>,
        messages: Vec<AgentMessage>,
        model: String,
        pushed: Vec<Json>,
        settled: BTreeMap<String, String>,
        sent: Vec<(String, Json)>,
        again: Vec<(usize, u64)>,
        stopped: usize,
        ids: usize,
    }

    impl Fake {
        fn pending(&self, request: &str) -> bool {
            asked(&self.events, request).is_some() && !self.settled.contains_key(request)
        }
    }

    impl LiveChat for Fake {
        fn waiting(&mut self) -> &mut Waiting {
            &mut self.waiting
        }
        fn busy(&self) -> bool {
            self.busy
        }
        fn can_steer(&self) -> bool {
            !self.outside
        }
        fn queue_changed(&mut self) {
            self.pushed.push(obj(vec![("type", Json::text("queue"))]));
        }
        fn drain(&mut self) {
            if !self.busy && !self.waiting.paused && !self.waiting.list.is_empty() {
                let next = self.waiting.list.remove(0);
                self.queue_changed();
                self.sent.push((next.text, next.data));
                self.busy = true;
            }
        }
        fn send_now(&mut self, text: &str, options: &Json) -> Result<(), String> {
            self.sent.push((text.to_string(), options.clone()));
            Ok(())
        }
        fn new_id(&mut self) -> String {
            self.ids += 1;
            format!("q{}", self.ids)
        }
        fn stop_turn(&mut self) {
            self.stopped += 1;
        }
        fn wait_idle(&mut self, _ms: u64) -> bool {
            self.busy = !self.stops;
            !self.busy
        }
        fn events(&self) -> &[Event] {
            &self.events
        }
        fn messages(&self) -> &[AgentMessage] {
            &self.messages
        }
        fn model_id(&self) -> &str {
            &self.model
        }
        fn touched(&mut self) {}
        fn regenerate(&mut self, keep: usize, of_user: u64) -> Result<(), String> {
            self.again.push((keep, of_user));
            Ok(())
        }
        fn outcome(&self, request: &str) -> Option<String> {
            self.settled.get(request).cloned()
        }
        fn approve(&mut self, request: &str, decision: &str, feedback: Option<&str>) -> bool {
            if !self.pending(request) {
                return false;
            }
            self.settled.insert(request.to_string(), decision.to_string());
            let mut event = vec![("type", Json::text("approval_result")), ("requestId", Json::text(request)), ("decision", Json::text(decision))];
            event.extend(feedback.map(|f| ("feedback", Json::text(f))));
            self.pushed.push(obj(event));
            true
        }
        fn approve_edited(&mut self, request: &str, edit: &Json, _feedback: Option<&str>) -> Result<(), EditRefused> {
            if edit.as_str() == Some("") {
                Err(EditRefused::Invalid("empty".into()))
            } else if self.pending(request) {
                Err(EditRefused::Blocked("blocked".into()))
            } else {
                Err(EditRefused::Gone("That request is no longer waiting.".into()))
            }
        }
        fn answer(&mut self, _question: &str, _text: &str) -> bool {
            false
        }
    }

    #[derive(Default)]
    struct Rules {
        match_on: bool,
        risky: HashSet<String>,
        rules: Vec<Json>,
        grants: Vec<String>,
        now: u64,
        numbers: Vec<u32>,
        used: usize,
    }

    impl Gate for Rules {
        fn number_match_on(&self) -> bool {
            self.match_on
        }
        fn high_risk(&self, ask: &Event) -> bool {
            ask.get("name").and_then(Json::as_str).is_some_and(|n| self.risky.contains(n))
        }
        fn phone_blocked(&self, ask: &Event, local: bool, decision: &str) -> bool {
            !local && decision != "deny" && ask.get("name").and_then(Json::as_str) == Some("wipe")
        }
        fn keep_grant(&mut self, choice: &str, _ask: &Event, _chat: &str, _command: Option<&str>) -> Result<(), String> {
            self.grants.push(choice.to_string());
            Ok(())
        }
        fn keep_rule(&mut self, rule: Json) -> Result<(), String> {
            self.rules.push(rule);
            Ok(())
        }
        fn iso(&self, ms: u64) -> String {
            format!("T{ms}")
        }
        fn now(&self) -> u64 {
            self.now
        }
        fn random(&mut self, n: u32) -> u32 {
            self.used += 1;
            self.numbers.get((self.used - 1) % self.numbers.len().max(1)).map_or(0, |x| x % n)
        }
    }

    struct Models(FakeModelTurn);

    impl SideModels for Models {
        fn active(&self) -> Option<String> {
            Some("fake/m".into())
        }
        fn turn(&mut self, _model: &str) -> Result<&mut dyn ModelTurn, String> {
            Ok(&mut self.0)
        }
    }

    fn events(value: &Json) -> Vec<Event> {
        let Json::Arr(all) = value else { panic!("events") };
        all.iter().map(|e| Event::from_value(e).expect("an event")).collect()
    }

    fn cases() -> Vec<Json> {
        include_str!("../../tests/fixtures/chat-turns.jsonl").lines().map(|l| Json::parse(l).expect("JSON")).collect()
    }

    fn str_of<'a>(case: &'a Json, key: &str) -> &'a str {
        text(case, key).unwrap_or_default()
    }

    /// The same request on the same chat gives the app's answer, events and queue.
    #[test]
    fn replays_the_apps_steps() {
        let mut chats: BTreeMap<String, Fake> = BTreeMap::new();
        let (mut gate, mut codes, mut steps) = (Rules::default(), NumberMatch::default(), 0);
        for case in cases() {
            let scenario = str_of(&case, "scenario").to_string();
            match str_of(&case, "kind") {
                "chat" => {
                    let chat = Fake { events: events(case.get("events").unwrap()), model: str_of(&case, "model").into(), busy: true, ..Fake::default() };
                    chats.insert(scenario, chat);
                }
                "rule" => {
                    let want = case.get("rule").unwrap();
                    let got = gate.rules.pop().expect("a kept rule");
                    let Json::Obj(mut members) = want.clone() else { panic!("a rule") };
                    for (key, value) in &mut members {
                        match key.as_str() {
                            "createdAt" => *value = Json::text("T0"),
                            // The chat's id: the fake's calls pass the scenario's name.
                            "conversationId" => *value = Json::text("chat"),
                            _ => {}
                        }
                    }
                    assert_eq!(got.write(), Json::Obj(members).write());
                }
                "step" => {
                    let chat = chats.entry(scenario.clone()).or_insert_with(|| Fake { busy: true, ..Fake::default() });
                    let body = case.get("body").unwrap();
                    let path = str_of(&case, "path").replace(['{', '}'], "");
                    let parts: Vec<&str> = path.split('/').skip(1).collect();
                    let live: Option<&mut dyn LiveChat> = Some(chat);
                    let got = match (str_of(&case, "method"), parts.as_slice()) {
                        ("POST", ["messages"]) => send(live, body),
                        ("POST", ["queue", "resume"]) => resume(live),
                        ("DELETE", ["queue"]) => clear(live),
                        ("PATCH", ["queue", id]) => edit(live, id, body),
                        ("POST", ["queue", id, "move"]) => move_to(live, id, body),
                        ("POST", ["queue", id, "now"]) => send_queued_now(live, id),
                        ("DELETE", ["queue", id]) => unqueue(live, id),
                        ("POST", ["regenerate"]) => regenerate(live),
                        ("POST", ["stop"]) => stop(live, body),
                        ("POST", ["approvals", id]) => approval(live, &mut gate, &mut codes, "chat", id, body, true),
                        ("POST", ["answers", id]) => answer(live, id, body),
                        other => panic!("{other:?}"),
                    };
                    let at = format!("{scenario} {path} {}", body.write());
                    assert_eq!(f64::from(got.status), case.get("status").and_then(Json::as_f64).unwrap(), "{at}");
                    assert_eq!(got.body, str_of(&case, "response"), "{at}");
                    assert_eq!(Json::Arr(std::mem::take(&mut chat.pushed)).write(), case.get("events").unwrap().write(), "{at}");
                    let queued = chat.waiting.list.iter().map(|q| {
                        let mut members = vec![("id", Json::text(q.id.as_str())), ("text", Json::text(q.text.as_str()))];
                        if q.steer {
                            members.push(("steer", Json::Bool(true)));
                        }
                        obj(members)
                    });
                    assert_eq!(Json::Arr(queued.collect()).write(), case.get("queued").unwrap().write(), "{at}");
                    assert_eq!(chat.waiting.paused, flag(&case, "paused"), "{at}");
                    steps += 1;
                }
                _ => {}
            }
        }
        assert_eq!(steps, 48);
    }

    #[test]
    fn keeps_what_the_app_keeps_of_a_regenerated_chat() {
        let mut seen = 0;
        for case in cases().iter().filter(|c| str_of(c, "kind") == "regenerate") {
            let Some(Json::Arr(list)) = case.get("messages") else { panic!("messages") };
            let messages: Vec<AgentMessage> = list.iter().map(|m| AgentMessage::from_value(m).expect("a message")).collect();
            let cut = regenerate_cut(&events(case.get("events").unwrap()), &messages).unwrap();
            assert_eq!(cut.0 as f64, case.get("keep").and_then(Json::as_f64).unwrap());
            assert_eq!(cut.1 as f64, case.get("ofUser").and_then(Json::as_f64).unwrap());
            seen += 1;
        }
        assert!(seen > 0);
    }

    #[test]
    fn asks_the_side_model_what_the_app_asks() {
        let (mut store, mut side, mut models) = (FakeChatStore::default(), SideChats::default(), Models(FakeModelTurn::default()));
        let stop = AtomicBool::new(false);
        let mut seen = 0;
        for case in cases() {
            if str_of(&case, "kind") == "chat" && str_of(&case, "scenario") == "side" {
                let record = obj(vec![("id", Json::text("s")), ("modelId", case.get("model").unwrap().clone()), ("events", case.get("events").unwrap().clone())]);
                store.save(ChatRecord(record)).unwrap();
            }
            if str_of(&case, "kind") != "side" {
                continue;
            }
            if let Some(reply) = text(&case, "reply") {
                models.0.replies.push_back(ModelReply { text: reply.into(), tool_calls: Vec::new(), usage: None, truncated: None });
            }
            let before = models.0.asked.len();
            let got = match str_of(&case, "method") {
                "GET" => side.get("s"),
                "DELETE" => side.clear("s"),
                _ => side.ask(&store, &mut models, "s", case.get("body").unwrap(), &stop),
            };
            assert_eq!(f64::from(got.status), case.get("status").and_then(Json::as_f64).unwrap());
            assert_eq!(got.body, str_of(&case, "response"));
            if let Some(Json::Arr(want)) = case.get("asked") {
                let asked: Vec<Json> = models.0.asked[before].messages.iter().map(|m| obj(vec![("role", Json::text(m.role.as_str())), ("content", Json::text(m.content.as_str()))])).collect();
                assert_eq!(Json::Arr(asked).write(), Json::Arr(want.clone()).write());
                assert!(models.0.asked[before].tools.is_empty());
                seen += 1;
            }
        }
        assert_eq!(seen, 2);
        // A guest's words are marked by the app, so the question is left to it.
        store.save(ChatRecord(Json::parse(r#"{"id":"g","events":[{"type":"user","text":"[Guest: A]\nhi"}]}"#).unwrap())).unwrap();
        let body = obj(vec![("text", Json::text("x"))]);
        assert_eq!(side.ask(&store, &mut models, "g", &body, &stop), Response::declined());
        assert_eq!(side.ask(&store, &mut models, "none", &body, &stop).status, 404);
        stop.store(true, Ordering::Relaxed);
        assert_eq!(side.ask(&store, &mut models, "s", &body, &stop).status, 502);
        assert_eq!(side.get("s").body, r#"{"thread":[]}"#, "a failed question is not kept");
    }

    #[test]
    fn matches_numbers_as_the_app_does() {
        let (mut gate, mut codes) = (Rules::default(), NumberMatch::default());
        for case in cases().iter().filter(|c| str_of(c, "kind") == "match") {
            let Some(Json::Arr(random)) = case.get("random") else { panic!("numbers") };
            gate.numbers = random.iter().map(|n| n.as_f64().unwrap() as u32).collect();
            gate.now = case.get("now").and_then(Json::as_f64).unwrap() as u64;
            let ask = str_of(case, "ask");
            let got = if str_of(case, "op") == "issue" {
                codes.issue(ask, case.get("arg").and_then(Json::as_f64).unwrap() as u64, &mut gate).map_or(Json::Null, |c| {
                    let choices = Json::Arr(c.choices.into_iter().map(Json::text).collect());
                    obj(vec![("askId", Json::text(ask)), ("code", Json::text(c.code)), ("choices", choices), ("expiresAt", Json::number(c.expires_at as f64))])
                })
            } else {
                Json::text(codes.check(ask, str_of(case, "arg"), gate.now))
            };
            assert_eq!(got.write(), case.get("out").unwrap().write(), "{}", case.write());
        }
    }

    fn asks(names: &[&str]) -> Fake {
        let events = names.iter().enumerate().map(|(i, name)| Event::new("approval_request", vec![("requestId".into(), Json::text(*name)), ("name".into(), Json::text(*name))], i as u64 + 1, "t"));
        Fake { events: events.collect(), model: "m".into(), ..Fake::default() }
    }

    fn body(text: &str) -> Json {
        Json::parse(text).unwrap()
    }

    #[test]
    fn a_phone_needs_the_number_and_never_approves_what_is_blocked() {
        let mut chat = asks(&["risk", "wipe", "edit"]);
        let mut gate = Rules { match_on: true, risky: ["risk".to_string()].into(), numbers: vec![1, 2, 3], now: 5, ..Rules::default() };
        let mut codes = NumberMatch::default();
        let post = |chat: &mut Fake, gate: &mut Rules, codes: &mut NumberMatch, id: &str, json: &str, local| approval(Some(chat), gate, codes, "c", id, &body(json), local);
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "wipe", r#"{"decision":"allow"}"#, false).status, 403);
        assert_eq!(number(Some(&mut chat), &mut gate, &mut codes, "wipe", false, 1000).body, r#"{"required":false,"phoneBlocked":true}"#);
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "risk", r#"{"decision":"allow"}"#, false).status, 428);
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "risk", r#"{"decision":"allow","match":"11"}"#, false).status, 409, "no code yet");
        let phone = number(Some(&mut chat), &mut gate, &mut codes, "risk", false, 1000);
        assert!(phone.body.contains("choices") && !phone.body.contains("\"code\""), "{}", phone.body);
        assert!(chat.settled.is_empty());
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "risk", r#"{"decision":"allow","match":"00"}"#, false).status, 403);
        assert_eq!(chat.settled["risk"], "deny");
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "edit", r#"{"decision":"deny","edit":"x"}"#, true).status, 400);
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "edit", r#"{"decision":"allow","edit":"x"}"#, true).status, 409);
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "edit", r#"{"decision":"allow","edit":""}"#, true).status, 400);
        assert!(!chat.settled.contains_key("edit"), "a refused edit leaves the card waiting");
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "edit", r#"{"decision":"allow","grant":"week"}"#, true).status, 400);
        assert_eq!(post(&mut chat, &mut gate, &mut codes, "edit", r#"{"decision":"always","grant":"hour"}"#, true).status, 200);
        assert_eq!((chat.settled["edit"].as_str(), gate.grants.as_slice(), gate.rules.len()), ("allow", ["hour".to_string()].as_slice(), 0));
    }

    #[test]
    fn a_rule_for_a_while_is_answered_as_once_and_a_helpers_is_kept_apart() {
        let mut chat = asks(&["run"]);
        chat.events = vec![Event::new("approval_request", vec![("requestId".into(), Json::text("run")), ("name".into(), Json::text("run")), ("helper".into(), Json::text("h"))], 1, "t")];
        let mut gate = Rules { now: 1000, ..Rules::default() };
        let got = approval(Some(&mut chat), &mut gate, &mut NumberMatch::default(), "c", "run", &body(r#"{"decision":"always","scope":"model","minutes":"2"}"#), true);
        assert_eq!((got.status, chat.settled["run"].as_str()), (200, "allow"));
        assert_eq!(gate.rules[0].write(), r#"{"tool":"helper:run","scope":"conversation","conversationId":"c","createdAt":"T1000","until":"T121000"}"#);
    }

    #[test]
    fn a_free_chat_sends_and_a_stopped_queue_waits() {
        let mut chat = Fake::default();
        assert_eq!(send(Some(&mut chat), &body(r#"{"text":" hi ","voiceCut":"x"}"#)).body, r#"{"ok":true}"#);
        assert_eq!((chat.sent[0].0.as_str(), chat.sent[0].1.write().as_str()), ("hi", r#"{"web":false}"#));
        assert_eq!(send(None, &body(r#"{"text":"hi"}"#)).status, 404);
        chat.busy = true;
        send(Some(&mut chat), &body(r#"{"text":"next","steer":true}"#));
        chat.outside = true;
        send_queued_now(Some(&mut chat), "q1");
        assert!(!chat.waiting.list[0].steer, "an outside agent takes no message mid-turn");
        stop(Some(&mut chat), &body("{}"));
        chat.busy = false;
        chat.drain();
        assert_eq!((chat.sent.len(), chat.waiting.paused, chat.stopped), (1, true, 1));
        resume(Some(&mut chat));
        assert_eq!(chat.sent[1].0, "next");
    }

    #[test]
    fn retry_stops_first_and_refuses_what_it_cannot_find() {
        let said = |content: &str| AgentMessage::from_value(&body(&format!(r#"{{"role":"user","content":"{content}"}}"#))).unwrap();
        let user = |text: &str, seq| Event::new("user", vec![("text".into(), Json::text(text))], seq, "t");
        let steered = Event::new("user", vec![("text".into(), Json::text("steer")), ("steered".into(), Json::Bool(true))], 2, "t");
        let mut chat = Fake { busy: true, events: vec![user("ask", 1), steered], messages: vec![said("ask"), said("steer")], ..Fake::default() };
        assert_eq!(retry(Some(&mut chat)).status, 409, "it does not stop");
        chat.stops = true;
        assert_eq!(retry(Some(&mut chat)).status, 200);
        assert_eq!(chat.again, vec![(1, 1)]);
        chat.messages.clear();
        assert_eq!(retry(Some(&mut chat)).body, r#"{"error":"That answer is too far back to write again."}"#);
        chat.events.clear();
        assert!(regenerate(Some(&mut chat)).body.contains("no message to answer"));
        assert_eq!(regenerate(None).status, 409);
    }
}
