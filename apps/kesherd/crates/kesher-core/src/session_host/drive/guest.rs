//! A guest's turn (shared-chat.ts `guestTurnTools`, `guestThread`), in its strictest form: no tools, and the model sees
//! only the chat's visible thread before it, not the owner's tool results, attached files or web results. The app's
//! "guests may use tools" is not ported, so a guest gets no tools here even where the owner allows them.

use std::sync::atomic::AtomicBool;

use crate::agent::api::{AgentMessage, Event, Role, ToolCall, ToolOutput, ToolSpec};
use crate::agent::execute::CallInfo;
use crate::json::Value;
use crate::session_host::chat::GUEST;
use crate::turns::chat_run::RunTools;

/// Whether the message a run answers is a guest's: the last `user` event that did not steer a turn.
pub(super) fn asked_by_guest(events: &[Event]) -> bool {
    let asked = events.iter().rev().find(|e| e.kind() == "user" && e.get("steered") != Some(&Value::Bool(true)));
    asked.and_then(|e| e.get("text")).and_then(Value::as_str).is_some_and(|t| t.starts_with(GUEST))
}

/// What a guest's turn reads: what was shown, ending with the guest's own message.
pub(super) fn thread(events: &[Event]) -> Vec<AgentMessage> {
    let said = |event: &Event| {
        let role = match event.kind() {
            "user" => Role::User,
            "assistant" => Role::Assistant,
            _ => return None,
        };
        let text = event.get("text").and_then(Value::as_str).unwrap_or_default().trim();
        (!text.is_empty()).then(|| AgentMessage { role, content: text.to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None })
    };
    // Up to the guest's own message: "Another answer" does not show it the answer it replaces.
    let asked = events.iter().rposition(|e| e.kind() == "user" && e.get("steered") != Some(&Value::Bool(true)));
    events[..asked.map_or(events.len(), |at| at + 1)].iter().filter_map(said).collect()
}

/// No tools at all.
pub(super) struct NoTools;

impl RunTools for NoTools {
    fn specs(&self) -> Vec<ToolSpec> {
        Vec::new()
    }
    fn info(&self, _: &ToolCall) -> Option<CallInfo> {
        None
    }
    fn run(&mut self, _: &ToolCall, _: &AtomicBool) -> Result<ToolOutput, String> {
        Err("Not available in a guest's turn.".to_string())
    }
    fn receipt(&mut self) -> Option<Vec<(String, Value)>> {
        None
    }
    fn asks_every_change(&self) -> bool {
        true
    }
}
