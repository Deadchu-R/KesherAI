//! A watch's list of waiting approvals and its yes or no, as packages/core/src/routes/watch-pairing.ts (DH2.2). Who may
//! ask is decided before (the app's auth hook): here only what may be answered. A high-risk step can only be denied from
//! a watch, and a step the phone may not approve, a watch may not either. Nothing is answered unless a yes or a no was
//! sent: a step left waiting stays refused. Change both sides together.

use crate::approval_grants::{high_risk_ask, phone_approve_blocked, user_only};
use crate::json::Value;
use kesher_base::js;

/// One waiting approval (conversations.ts `pendingApprovals`).
#[derive(Debug, Clone, Default)]
pub struct Pending {
    /// Its chat.
    pub conversation_id: String,
    /// The chat's title.
    pub title: String,
    /// The step.
    pub request_id: String,
    /// The tool.
    pub tool: String,
    /// The guard's words.
    pub reason: String,
    /// Why-codes of a browser or computer step.
    pub why: Vec<String>,
    /// When it was asked, as the app writes it.
    pub at: String,
}

/// The app's chats, as the watch routes need them.
pub trait WatchApprovals {
    /// The approvals waiting, oldest first.
    fn pending(&self) -> Vec<Pending>;
    /// Whether this waiting step is a browser or computer step.
    fn is_control(&self, request_id: &str) -> bool;
    /// The `approval_request` event of a step that still waits.
    fn live_step(&self, conversation_id: &str, request_id: &str) -> Option<Value>;
    /// Settings > Phone: a high-risk step is not approved from another device.
    fn blocks_high_risk(&self) -> bool;
    /// Answers the step; `false` when it no longer waits.
    fn answer(&mut self, conversation_id: &str, request_id: &str, allow: bool) -> bool;
}

/// `watchRisk`: whether a watch may only deny it.
fn high_risk(chats: &dyn WatchApprovals, a: &Pending) -> bool {
    let why: Vec<&str> = a.why.iter().map(String::as_str).collect();
    // `user_only` also covers a command that always asks (`isDangerousReason`).
    chats.is_control(&a.request_id) || user_only(&a.tool, &a.reason, &why)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `GET /api/watch/approvals`: short titles and risk only, never a step's text.
pub fn list(chats: &dyn WatchApprovals) -> Value {
    let rows = chats.pending().into_iter().map(|a| {
        let risk = if high_risk(chats, &a) { "high" } else { "low" };
        object(vec![
            ("conversationId", Value::text(a.conversation_id.clone())),
            ("requestId", Value::text(a.request_id.clone())),
            ("title", Value::text(js::head(&a.title, 60))),
            ("tool", Value::text(js::head(&a.tool, 40))),
            ("risk", Value::text(risk)),
            ("at", Value::text(a.at.clone())),
        ])
    });
    object(vec![("approvals", Value::Arr(rows.collect()))])
}

/// `POST /api/watch/approvals/:conv/:request/:action`.
pub fn answer(chats: &mut dyn WatchApprovals, conversation_id: &str, request_id: &str, action: &str) -> (u16, Value) {
    let error = |status, message| (status, object(vec![("error", Value::text(message))]));
    let gone = (410, object(vec![("error", Value::text("Already answered")), ("answered", Value::Bool(true))]));
    let allow = match action {
        "approve" => true,
        "deny" => false,
        _ => return error(404, "Not found"),
    };
    let Some(a) = chats.pending().into_iter().find(|p| p.conversation_id == conversation_id && p.request_id == request_id) else {
        return gone;
    };
    if allow {
        let blocked = || {
            chats.live_step(conversation_id, request_id).is_some_and(|step| phone_approve_blocked(&step, chats.blocks_high_risk(), false, "allow", high_risk_ask(&step)))
        };
        if high_risk(chats, &a) || blocked() {
            return error(403, "Approve this one on the phone.");
        }
    }
    if !chats.answer(conversation_id, request_id, allow) {
        return gone;
    }
    (200, object(vec![("ok", Value::Bool(true))]))
}
