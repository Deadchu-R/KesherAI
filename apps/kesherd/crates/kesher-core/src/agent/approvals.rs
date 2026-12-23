//! Approval cards, questions and grants (session.ts `approve`, `answerApproval`, `relayApproval`, `answer`,
//! `handOver`, `expireUnanswered`, `askedLately`, `grant`). The TypeScript waits on promises; here the caller asks,
//! and later hands the answer in. The first answer counts: a second tap changes nothing.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};

use super::api::{AgentMessage, Event, Role};
use super::js::trim;
use super::text::without_notes;
use crate::json::Value;

/// An event to push: its type, its members, and whether it is saved.
#[derive(Debug, Clone, PartialEq)]
pub struct Push {
    /// `type`.
    pub kind: &'static str,
    /// The other members, in order.
    pub members: Vec<(String, Value)>,
    /// Whether it is kept in the chat (status lines are not).
    pub persist: bool,
}

fn push(kind: &'static str, members: &[(&str, &str)]) -> Push {
    Push { kind, members: members.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect(), persist: true }
}

fn status(value: &str) -> Push {
    Push { persist: value == "error", ..push("status", &[("status", value)]) }
}

/// How an answer to an approval went.
#[derive(Debug, Clone, PartialEq)]
pub enum Answered {
    /// This answer counted.
    Applied(String),
    /// Settled before; the first decision.
    Duplicate(String),
    /// No such request.
    Gone,
}

/// The cards of one chat.
#[derive(Debug, Default)]
pub struct Cards {
    /// Waiting approvals; true for one relayed from a sub-agent.
    approvals: HashMap<String, bool>,
    settled: VecDeque<(String, String)>,
    questions: HashSet<String>,
    /// Whether a run is going (a settled relayed card goes back to it).
    pub running: bool,
    waiting_status: bool,
}

impl Cards {
    /// Whether nothing waits for the user.
    pub fn nothing_waits(&self) -> bool {
        self.approvals.is_empty() && self.questions.is_empty()
    }

    /// Notes a request the run itself waits on.
    pub fn wait_for_approval(&mut self, request_id: &str) {
        self.approvals.insert(request_id.to_string(), false);
    }

    /// Notes a question the run waits on.
    pub fn wait_for_answer(&mut self, question_id: &str) {
        self.questions.insert(question_id.to_string());
    }

    fn remember(&mut self, request_id: &str, decision: &str) {
        if self.settled.iter().any(|(id, _)| id == request_id) {
            return;
        }
        self.settled.push_back((request_id.to_string(), decision.to_string()));
        if self.settled.len() > 200 {
            self.settled.pop_front();
        }
    }

    fn close_relayed(&mut self, request_id: &str, decision: &str, feedback: &str) -> Vec<Push> {
        let mut members = vec![("requestId", request_id), ("decision", decision)];
        if !feedback.is_empty() {
            members.push(("feedback", feedback));
        }
        let mut out = vec![push("approval_result", &members)];
        if self.waiting_status && self.nothing_waits() {
            self.waiting_status = false;
            out.push(status(if self.running { "running" } else { "idle" }));
        }
        out
    }

    /// Answers a waiting request (`allow`, `always`, `deny`): the events of a relayed one. `None` when none waits.
    pub fn approve(&mut self, request_id: &str, decision: &str, feedback: &str) -> Option<Vec<Push>> {
        let relayed = self.approvals.remove(request_id)?;
        self.remember(request_id, decision);
        Some(if relayed { self.close_relayed(request_id, decision, feedback) } else { Vec::new() })
    }

    /// The first decision of a request already answered or expired.
    pub fn outcome(&self, request_id: &str) -> Option<&str> {
        if self.approvals.contains_key(request_id) {
            return None;
        }
        self.settled.iter().find(|(id, _)| id == request_id).map(|(_, d)| d.as_str())
    }

    /// Answers, or reports the first decision.
    pub fn answer_approval(&mut self, request_id: &str, decision: &str, feedback: &str) -> (Answered, Vec<Push>) {
        match self.approve(request_id, decision, feedback) {
            Some(events) => (Answered::Applied(decision.to_string()), events),
            None => (self.outcome(request_id).map_or(Answered::Gone, |d| Answered::Duplicate(d.to_string())), Vec::new()),
        }
    }

    /// Shows a sub-agent's request on this chat's card. `request` is the event's members without `requestId`;
    /// `new_id` is used when `own_id` is absent or already waiting. Returns the id used.
    pub fn relay(&mut self, request: Vec<(String, Value)>, own_id: &str, new_id: &str, stopped: bool) -> (String, Vec<Push>) {
        let id = if !own_id.is_empty() && !self.approvals.contains_key(own_id) { own_id } else { new_id }.to_string();
        self.approvals.insert(id.clone(), true);
        if stopped {
            let events = self.expire_relayed(&id);
            return (id, events);
        }
        let mut members = request;
        members.retain(|(k, _)| k != "requestId");
        members.push(("requestId".to_string(), Value::text(&id)));
        self.waiting_status = true;
        (id, vec![Push { kind: "approval_request", members, persist: true }, status("waiting")])
    }

    /// The sub-agent stopped: its card closes as expired.
    pub fn expire_relayed(&mut self, request_id: &str) -> Vec<Push> {
        match self.approvals.remove(request_id) {
            Some(_) => self.close_relayed(request_id, "expired", ""),
            None => Vec::new(),
        }
    }

    /// Takes a question's answer; false when none waits.
    pub fn answer(&mut self, question_id: &str) -> bool {
        self.questions.remove(question_id)
    }

    /// The "Sign in needed" card.
    pub fn hand_over(&mut self, question_id: &str, question: &str, sign_in: Value) -> Vec<Push> {
        self.wait_for_answer(question_id);
        let mut card = push("question", &[("questionId", question_id), ("question", question), ("kind", "signin")]);
        card.members.push(("signIn".to_string(), sign_in));
        vec![card, status("waiting")]
    }

    /// The card's end: the answer (`continue`, `cancel`, `(timed out)`, …), and the run goes on unless stopped.
    pub fn handed_back(&mut self, question_id: &str, text: &str, stopped: bool) -> Vec<Push> {
        self.questions.remove(question_id);
        let mut out = vec![push("answer", &[("questionId", question_id), ("text", text)])];
        if !stopped {
            out.push(status("running"));
        }
        out
    }
}

/// The closing events of the cards a restart left open.
pub fn expire_unanswered(events: &[Event]) -> Vec<Push> {
    let text = |e: &Event, key: &str| e.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let answered: HashSet<String> = events
        .iter()
        .filter_map(|e| match e.kind() {
            "approval_result" => Some(text(e, "requestId")),
            "answer" => Some(text(e, "questionId")),
            _ => None,
        })
        .collect();
    events
        .iter()
        .filter_map(|e| match e.kind() {
            "approval_request" => Some(text(e, "requestId")).filter(|id| !answered.contains(id)).map(|id| push("approval_result", &[("requestId", &id), ("decision", "expired")])),
            "question" => Some(text(e, "questionId")).filter(|id| !answered.contains(id)).map(|id| push("answer", &[("questionId", &id), ("text", "(expired)")])),
            _ => None,
        })
        .collect()
}

/// The owner's last three messages as typed, oldest first. `untrusted` says a message is someone else's; `typed` gives
/// the typed words of a user message, `None` for one the app wrote (shared `typedByUser`).
pub fn asked_lately(messages: &[AgentMessage], untrusted: &dyn Fn(&str) -> bool, typed: &dyn Fn(&str) -> Option<String>) -> Vec<String> {
    let all: Vec<String> = messages
        .iter()
        .filter(|m| m.role == Role::User && !untrusted(&m.content))
        .filter_map(|m| typed(&without_notes(&m.content)))
        .map(|t| trim(t.split("\n\n---\n").next().unwrap_or_default()).to_string())
        .collect();
    all[all.len().saturating_sub(3)..].to_vec()
}

/// Grants a folder or file: its full path, and the `access` event when it is new.
pub fn grant(path: &str, grants: &[PathBuf]) -> Result<(PathBuf, Option<Push>), String> {
    let absolute = std::path::absolute(Path::new(path)).map_err(|e| e.to_string())?;
    // `path.resolve` also folds `..` by text.
    let mut folded = PathBuf::new();
    for part in absolute.components() {
        match part {
            std::path::Component::ParentDir => {
                folded.pop();
            }
            part => folded.push(part),
        }
    }
    if folded.metadata().is_err() {
        return Err(format!("{path} does not exist."));
    }
    let event = (!grants.contains(&folded)).then(|| push("access", &[("path", &folded.to_string_lossy())]));
    Ok((folded, event))
}
