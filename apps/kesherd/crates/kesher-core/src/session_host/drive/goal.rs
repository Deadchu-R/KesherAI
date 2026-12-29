//! "Keep going until done" (conversations.ts `checkGoal`): after a run, the model judges the goal against the work
//! shown, and the chat is sent back to it at most six times.

use std::sync::atomic::AtomicBool;

use crate::agent::api::{AgentMessage, Event, ModelRequest, Role};
use crate::json::Value;
use crate::turns::chat_run::ChatModel;

const CHECK: &str = "You check whether a goal is fully done, strictly, from the work shown. Reply with JSON only: {\"done\": true|false, \"missing\": \"what is still missing, in one sentence\"}.";
const SHOWN_EVENTS: usize = 40;
const SHOWN_CHARS: usize = 12_000;
const MOST_ROUNDS: u32 = 6;
/// A guest's message in a shared chat starts so.
pub(super) const GUEST: &str = "[Guest: ";

/// What follows a check.
pub(super) enum Next {
    /// The goal ends, with this line.
    Ended(String),
    /// Another round: the line, the round's number and the message to send.
    Again(String, u32, String),
}

fn text<'a>(event: &'a Event, key: &str) -> &'a str {
    event.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn head(text: &str, most: usize) -> &str {
    text.char_indices().nth(most).map_or(text, |(at, _)| &text[..at])
}

fn line(event: &Event) -> Option<String> {
    Some(match event.kind() {
        "assistant" => format!("Assistant: {}", text(event, "text")),
        "tool_call" => format!("Tool: {}", text(event, "name")),
        "tool_result" => format!("Result of {}: {} {}", text(event, "name"), if event.get("ok") == Some(&Value::Bool(true)) { "ok" } else { "failed" }, head(text(event, "output"), 300)),
        // A guest's words are not shown to the check: they are not the owner's work.
        "user" if !text(event, "text").starts_with(GUEST) => format!("User: {}", text(event, "text")),
        _ => return None,
    })
}

fn message(role: Role, content: String) -> AgentMessage {
    AgentMessage { role, content, tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }
}

/// The answer's JSON, without what the model thought first.
fn verdict(reply: &str) -> Result<(bool, String), String> {
    let mut rest = reply.to_string();
    while let Some(start) = rest.find("<think>") {
        let Some(end) = rest[start..].find("</think>") else { break };
        rest.replace_range(start..start + end + "</think>".len(), "");
    }
    let (Some(from), Some(to)) = (rest.find('{'), rest.rfind('}')) else { return Ok((false, String::new())) };
    let value = rest.get(from..=to).and_then(Value::parse).ok_or("the answer was not JSON")?;
    let missing = value.get("missing").and_then(Value::as_str).unwrap_or_default();
    Ok((value.get("done") == Some(&Value::Bool(true)), missing.to_string()))
}

/// Asks the model about `goal`, which had `rounds` rounds already.
pub(super) fn check(model: &dyn ChatModel, goal: &str, rounds: u32, events: &[Event], stop: &AtomicBool) -> Result<Next, String> {
    let from = events.len().saturating_sub(SHOWN_EVENTS);
    let work = events[from..].iter().filter_map(line).collect::<Vec<_>>().join("\n");
    let skip = work.chars().count().saturating_sub(SHOWN_CHARS);
    let work: String = work.chars().skip(skip).collect();
    let messages = vec![message(Role::System, CHECK.to_string()), message(Role::User, format!("Goal: {goal}\n\nThe work so far (latest last):\n{work}"))];
    let request = ModelRequest { messages, tools: Vec::new(), max_tokens: None, json_schema: None, thinking_budget: None, temperature: None };
    let (done, missing) = verdict(&model.turn(&request, stop)?.text)?;
    if done {
        let word = if rounds == 0 { "round" } else { "rounds" };
        return Ok(Next::Ended(format!("Goal reached ✓ (checked after {} {word}).", rounds + 1)));
    }
    let round = rounds + 1;
    if round > MOST_ROUNDS {
        let why = if missing.is_empty() { ".".to_string() } else { format!(": {missing}") };
        return Ok(Next::Ended(format!("Stopped after 7 rounds; the goal is not met yet{why} Say how to go on.")));
    }
    let missing = if missing.is_empty() { "the check did not find it done".to_string() } else { head(&missing, 500).to_string() };
    let send = format!("[KesherAI goal check] The goal is not met yet: {missing}\nKeep going until it is: {goal}");
    Ok(Next::Again(format!("Goal check {round}: not done yet. {missing}"), round, send))
}
