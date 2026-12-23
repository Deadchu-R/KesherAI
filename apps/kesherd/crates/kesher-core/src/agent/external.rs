//! An outside agent answering a turn, and a teammate's one-shot turn (session.ts `runExternal`, `askTeammate`).
//! Speaking to the outside agent (its process and protocol) is the implementer's.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};

use super::api::{AgentMessage, ModelRequest, ModelTurn, Role};
use super::execute::{truncate, user, Chat};
use super::js::{tail, trim};
use super::text::without_notes;
use crate::json::Value;

/// A step an outside agent reports.
#[derive(Debug, Clone, Default)]
pub struct Step {
    /// Its id.
    pub id: String,
    /// The tool.
    pub name: String,
    /// Its input.
    pub input: Option<Value>,
    /// Set once it ended.
    pub ok: Option<bool>,
    /// What it gave.
    pub output: String,
    /// The diff of a file change.
    pub diff: String,
}

/// What the outside agent can show and ask.
pub trait ExternalIo {
    /// A piece of its answer.
    fn text(&mut self, delta: &str);
    /// A step it started or ended.
    fn tool(&mut self, step: Step);
    /// Its plan.
    fn plan(&mut self, text: &str);
    /// Asks the user: `allow`, `always` or `deny`.
    fn approve(&mut self, call_id: &str, name: &str, preview: &str, reason: &str) -> String;
}

/// An agent that runs elsewhere.
pub trait ExternalAgent {
    /// Answers one message.
    fn turn(&mut self, text: &str, io: &mut dyn ExternalIo, stop: &AtomicBool) -> Result<(), String>;
}

struct Io<'c, 'a> {
    chat: &'c mut Chat<'a>,
    stop: &'c AtomicBool,
    turn: u32,
    said: String,
    seen: HashSet<String>,
    asked: u32,
    workspace: Option<&'c str>,
}

impl ExternalIo for Io<'_, '_> {
    fn text(&mut self, delta: &str) {
        if delta.is_empty() {
            return;
        }
        self.said.push_str(delta);
        self.chat.push("assistant_delta", vec![("turn", Value::number(f64::from(self.turn))), ("text", Value::text(delta))], false);
    }

    fn tool(&mut self, step: Step) {
        if self.seen.insert(step.id.clone()) {
            let input = step.input.clone().unwrap_or(Value::Obj(vec![]));
            self.chat.push("tool_call", vec![("callId", Value::text(&step.id)), ("name", Value::text(&step.name)), ("input", input)], true);
        }
        if let Some(ok) = step.ok {
            let mut members = vec![("callId", Value::text(&step.id)), ("name", Value::text(&step.name)), ("ok", Value::Bool(ok)), ("output", Value::text(truncate(&step.output)))];
            if !step.diff.is_empty() {
                members.push(("diff", Value::text(&step.diff)));
            }
            self.chat.push("tool_result", members, true);
        }
    }

    fn plan(&mut self, text: &str) {
        self.chat.note(text);
    }

    fn approve(&mut self, call_id: &str, name: &str, preview: &str, reason: &str) -> String {
        self.asked += 1;
        let id = format!("x-{}-{}", self.turn, self.asked);
        let mut members = vec![("requestId", Value::text(&id)), ("callId", Value::text(call_id)), ("name", Value::text(name)), ("input", Value::Obj(vec![])), ("preview", Value::text(preview)), ("reason", Value::text(reason))];
        let purpose = tail(trim(&self.said), 400).to_string();
        if !purpose.is_empty() {
            members.push(("purpose", Value::text(purpose)));
        }
        members.extend(self.workspace.map(|w| ("folder", Value::text(w))));
        let request = self.chat.push("approval_request", members, true);
        self.chat.status("waiting", None);
        let (decision, feedback) = self.chat.asker.approve(&request);
        let mut members = vec![("requestId", Value::text(&id)), ("decision", Value::text(&decision))];
        if !feedback.is_empty() {
            members.push(("feedback", Value::text(&feedback)));
        }
        self.chat.push("approval_result", members, true);
        if !self.stop.load(Ordering::Relaxed) {
            self.chat.status("running", None);
        }
        if decision == "allow" || decision == "always" {
            decision
        } else {
            "deny".to_string()
        }
    }
}

/// Lets the outside agent answer the last message. `turn` numbers the answer.
pub fn run_external(chat: &mut Chat, agent: &mut dyn ExternalAgent, turn: u32, workspace: Option<&str>, stop: &AtomicBool) {
    chat.status("running", None);
    let request = without_notes(chat.messages.iter().rev().find(|m| m.role == Role::User).map_or("", |m| &m.content));
    let mut io = Io { chat, stop, turn, said: String::new(), seen: HashSet::new(), asked: 0, workspace };
    let ended = agent.turn(&request, &mut io, stop);
    let said = std::mem::take(&mut io.said);
    let stopped = stop.load(Ordering::Relaxed);
    let chat = io.chat;
    match ended {
        Ok(()) => {
            if !said.is_empty() {
                chat.push("assistant", vec![("turn", Value::number(f64::from(turn))), ("text", Value::text(&said))], true);
                chat.messages.push(AgentMessage { role: Role::Assistant, ..user(said.clone()) });
                chat.last_said = said;
            }
            if stopped {
                chat.note("Stopped.");
            }
            chat.status("idle", None);
        }
        Err(_) if stopped => {
            chat.note("Stopped.");
            chat.status("idle", None);
        }
        Err(e) => chat.status("error", Some(&e)),
    }
}

/// The text without a reasoning model's `<think>` blocks.
fn without_thinking(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, from)) = rest.split_once("<think>") {
        let Some((_, after)) = from.split_once("</think>") else { break };
        out.push_str(before);
        rest = after;
    }
    out.push_str(rest);
    trim(&out).to_string()
}

/// Whether a reviewer's answer starts with APPROVED.
pub fn approved(text: &str) -> bool {
    text.trim_start_matches(super::js::js_space).trim_start_matches('*').to_ascii_uppercase().starts_with("APPROVED")
}

/// A teammate: the planner or the reviewer.
pub struct Teammate<'m> {
    /// Its role.
    pub role: &'m str,
    /// Its model's id.
    pub model_id: &'m str,
    /// Its model.
    pub model: &'m mut dyn ModelTurn,
}

/// A teammate's one-shot turn (no tools), shown in the chat. A failure is a note, unless the run was stopped.
pub fn ask_teammate(chat: &mut Chat, member: Teammate, system: &str, content: &str, review: bool, stop: &AtomicBool) -> Result<Option<String>, String> {
    let Teammate { role, model_id, model } = member;
    let messages = vec![AgentMessage { role: Role::System, ..user(system.to_string()) }, user(content.to_string())];
    let request = ModelRequest { messages, tools: vec![], max_tokens: None, json_schema: None, thinking_budget: None, temperature: None };
    match model.turn(&request, stop, &mut |_| {}) {
        Ok(reply) => {
            let text = without_thinking(&reply.text);
            if text.is_empty() {
                return Ok(None);
            }
            let mut members = vec![("role", Value::text(role)), ("modelId", Value::text(model_id)), ("text", Value::text(&text))];
            if review {
                members.push(("approved", Value::Bool(approved(&text))));
            }
            chat.push("teammate", members, true);
            Ok(Some(text))
        }
        Err(e) if stop.load(Ordering::Relaxed) => Err(e),
        Err(e) => {
            chat.note(&format!("The {role} ({model_id}) could not answer: {e}"));
            Ok(None)
        }
    }
}
