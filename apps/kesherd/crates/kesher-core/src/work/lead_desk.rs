//! The host of the lead chat's desk ([`crate::lead_chat`], UA-16): the routing and the duplicate check run here; the
//! task chat's desk, the context inputs, the Claude usage and the small model are asked of the app. Only answers to an
//! ask, so it has no timer. A model reply comes whole (no partial text over a host call).

#![allow(dead_code)]

use std::sync::Arc;
use std::time::Duration;

use crate::json::Value;
use crate::lead_chat::{LeadChat, LeadChatHost, ASK_MAX_TOKENS, ASK_MODEL_MS, ASK_TEMPERATURE};

use super::app_calls::{object, why, AppCalls};
use super::lead_calls::{post, safe_for_model, SOON};

/// The task chat may ask its own model.
const DESK: Duration = Duration::from_secs(120);

struct Desk {
    app: Arc<dyn AppCalls>,
}

impl Desk {
    fn answer(&self, name: &str, args: Value, ask: &Value) -> Value {
        self.app.ask(name, args, DESK).unwrap_or_else(|e| {
            let mut members: Vec<(&str, Value)> = ask.get("chatId").map(|id| ("chatId", id.clone())).into_iter().collect();
            members.extend([("kind", Value::text("reply")), ("text", Value::text(why(e)))]);
            object(members)
        })
    }
}

impl LeadChatHost for Desk {
    fn handle_task(&mut self, ask: &Value) -> Value {
        self.answer("lead.task", object(vec![("ask", ask.clone())]), ask)
    }

    fn propose_actions(&mut self, ask: &Value, text: &str, actions: &[Value]) -> Value {
        let args = object(vec![("ask", ask.clone()), ("text", Value::text(text)), ("actions", Value::Arr(actions.to_vec()))]);
        self.answer("lead.propose", args, ask)
    }

    fn gather(&mut self) -> Result<Value, String> {
        self.app.ask("lead.gather", object(Vec::new()), SOON).map_err(why)
    }

    fn claude_quota(&mut self) -> Option<Value> {
        self.app.ask("lead.quota", object(Vec::new()), SOON).ok().filter(|q| *q != Value::Null)
    }

    fn has_model(&self) -> bool {
        self.app.ask("lead.hasModel", object(Vec::new()), SOON).is_ok_and(|v| v == Value::Bool(true))
    }

    fn complete(&mut self, messages: &[Value], _on_text: &mut dyn FnMut(&str)) -> Result<String, String> {
        if !messages.iter().all(|m| m.get("content").and_then(Value::as_str).is_some_and(safe_for_model)) {
            return Err("the text looks like it holds a key or a token".into());
        }
        let args = object(vec![
            ("messages", Value::Arr(messages.to_vec())),
            ("maxTokens", Value::number(f64::from(ASK_MAX_TOKENS))),
            ("temperature", Value::number(ASK_TEMPERATURE)),
        ]);
        let answer = self.app.ask("lead.complete", args, Duration::from_millis(ASK_MODEL_MS + 5_000)).map_err(why)?;
        answer.as_str().map(str::to_string).ok_or_else(|| "KesherAI's answer could not be read.".into())
    }

    fn for_claude(&mut self, kind: &str, text: &str) -> bool {
        self.app.connected() && post(&*self.app, kind, text)
    }

    /// The route's name only, never a text.
    fn log(&mut self, line: &str) {
        eprintln!("{line}");
    }
}

/// The desk: one ask at a time.
pub(crate) struct DeskRunner {
    chat: LeadChat,
    desk: Desk,
}

impl DeskRunner {
    /// Over the app.
    pub(crate) fn new(app: Arc<dyn AppCalls>) -> DeskRunner {
        DeskRunner { chat: LeadChat::default(), desk: Desk { app } }
    }

    /// One ask of the owner's page.
    pub(crate) fn handle(&mut self, ask: &Value, now: f64) -> Value {
        self.chat.handle(ask, now, &mut |_| {}, &mut self.desk)
    }
}
