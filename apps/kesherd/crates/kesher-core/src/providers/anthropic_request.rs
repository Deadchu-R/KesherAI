//! The requests of the Anthropic provider and their cache marks (K151), as packages/providers/src/anthropic.ts builds
//! them: change them together. `tests/provider_anthropic.rs` compares the bytes with what the TypeScript writes. The
//! headers, the key, the sending, the token pre-check and the model switch are not here.

use crate::agent::api::{AgentMessage, Role};
use crate::json::{Value, Wire};
use crate::providers::api::{ChatRequest, ToolChatRequest};
use crate::providers::cache::TtlMode;
use crate::providers::stream::{sort_keys_deep, tool_name_order};

/// The API version header.
pub const API_VERSION: &str = "2023-06-01";
/// The marks a request may carry.
const MAX_BREAKPOINTS: usize = 4;

/// What the provider's settings say.
#[derive(Debug, Clone, Copy)]
pub struct Settings {
    /// `options.defaultMaxTokens`, else 4096.
    pub default_max_tokens: f64,
    /// Cache marks are written.
    pub prompt_cache: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { default_max_tokens: 4096.0, prompt_cache: true }
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text_block(text: &str) -> Value {
    obj(vec![("type", Value::text("text")), ("text", Value::text(text))])
}

/// A message of the Anthropic shape: its role and blocks.
#[derive(Debug, Clone)]
pub struct Turn {
    /// `user` or `assistant`.
    pub role: &'static str,
    /// Its content blocks.
    pub content: Vec<Value>,
}

/// The system texts, and the other messages with neighbours of one role joined.
pub fn to_anthropic_messages(messages: &[AgentMessage]) -> (Vec<String>, Vec<Turn>) {
    let system = messages.iter().filter(|m| m.role == Role::System).map(|m| m.content.clone()).collect();
    let mut out: Vec<Turn> = Vec::new();
    for m in messages.iter().filter(|m| m.role != Role::System) {
        let role = if m.role == Role::Assistant { "assistant" } else { "user" };
        let pictures: Vec<Value> = m
            .images
            .iter()
            .flatten()
            .map(|i| obj(vec![("type", Value::text("image")), ("source", obj(vec![("type", Value::text("base64")), ("media_type", Value::text(&i.mime_type)), ("data", Value::text(&i.data))]))]))
            .collect();
        let mut blocks = Vec::new();
        if m.role == Role::Tool {
            let text = if m.content.is_empty() { "(no output)" } else { &m.content };
            let content = if pictures.is_empty() { Value::text(text) } else { Value::Arr(std::iter::once(text_block(text)).chain(pictures).collect()) };
            blocks.push(obj(vec![("type", Value::text("tool_result")), ("tool_use_id", Value::text(m.tool_call_id.as_deref().unwrap_or_default())), ("content", content)]));
        } else {
            if !m.content.is_empty() {
                blocks.push(text_block(&m.content));
            }
            blocks.extend(pictures);
            for call in m.tool_calls.iter().flatten() {
                blocks.push(obj(vec![("type", Value::text("tool_use")), ("id", Value::text(&call.id)), ("name", Value::text(&call.name)), ("input", call.arguments.clone())]));
            }
        }
        if blocks.is_empty() {
            continue;
        }
        match out.last_mut().filter(|last| last.role == role) {
            Some(last) => last.content.extend(blocks),
            None => out.push(Turn { role, content: blocks }),
        }
    }
    (system, out)
}

fn marked(block: &Value, ttl: TtlMode) -> Value {
    let mut mark = vec![("type", Value::text("ephemeral"))];
    if ttl == TtlMode::Long {
        mark.push(("ttl", Value::text("1h")));
    }
    let mut members = match block {
        Value::Obj(m) => m.clone(),
        _ => Vec::new(),
    };
    members.push(("cache_control".to_string(), obj(mark)));
    Value::Obj(members)
}

/// Marks the last tool, the first system text and the last two user turns, at most four marks. Changes in place and
/// answers the system blocks.
pub fn add_cache_breakpoints(system: &[String], turns: &mut [Turn], tools: &mut [Value], ttl: TtlMode) -> Vec<Value> {
    let mut left = MAX_BREAKPOINTS;
    if let Some(last) = tools.last_mut() {
        *last = marked(last, ttl);
        left -= 1;
    }
    let mut blocks: Vec<Value> = system.iter().filter(|t| !t.is_empty()).map(|t| text_block(t)).collect();
    if let Some(first) = blocks.first_mut() {
        *first = marked(first, ttl);
        left -= 1;
    }
    for turn in turns.iter_mut().rev().filter(|t| t.role == "user").take(2.min(left)) {
        if let Some(last) = turn.content.last_mut() {
            *last = marked(last, ttl);
        }
    }
    blocks
}

fn messages_value(turns: Vec<Turn>) -> Value {
    Value::Arr(turns.into_iter().map(|t| obj(vec![("role", Value::text(t.role)), ("content", Value::Arr(t.content))])).collect())
}

/// The body of a plain chat answer.
pub fn chat_body(request: &ChatRequest, settings: &Settings) -> String {
    let system = request.messages.iter().filter(|m| m.role == Role::System).map(|m| m.content.as_str()).collect::<Vec<_>>().join("\n\n");
    let messages = request.messages.iter().filter(|m| matches!(m.role, Role::User | Role::Assistant)).map(|m| obj(vec![("role", m.role.to_value()), ("content", Value::text(&m.content))])).collect();
    let mut body = vec![("model", Value::text(&request.provider_model_id)), ("max_tokens", Value::number(request.max_tokens.unwrap_or(settings.default_max_tokens)))];
    if let Some(t) = request.temperature {
        body.push(("temperature", Value::number(t)));
    }
    if !system.is_empty() {
        body.push(("system", Value::Str(system)));
    }
    body.push(("messages", Value::Arr(messages)));
    body.push(("stream", Value::Bool(true)));
    obj(body).write()
}

/// The body of a turn that may call tools, for `model` (the asked one or a fallback). `prewarm` refreshes the cache
/// without an answer.
pub fn tool_body(request: &ToolChatRequest, model: &str, settings: &Settings, ttl: TtlMode, prewarm: bool) -> String {
    let (system, mut turns) = to_anthropic_messages(&request.messages);
    let mut specs: Vec<_> = request.tools.iter().collect();
    specs.sort_by(|a, b| tool_name_order(&a.name, &b.name));
    let mut tools: Vec<Value> = specs.iter().map(|t| obj(vec![("name", Value::text(&t.name)), ("description", Value::text(&t.description)), ("input_schema", sort_keys_deep(&t.input_schema))])).collect();
    let system = if settings.prompt_cache {
        let blocks = add_cache_breakpoints(&system, &mut turns, &mut tools, ttl);
        (!blocks.is_empty()).then_some(Value::Arr(blocks))
    } else {
        Some(system.join("\n\n")).filter(|s| !s.is_empty()).map(Value::Str)
    };
    let max = if prewarm { 0.0 } else { request.max_tokens.unwrap_or(settings.default_max_tokens.max(8192.0)) };
    let mut body = vec![("model", Value::text(model)), ("max_tokens", Value::number(max))];
    if let Some(t) = request.temperature {
        body.push(("temperature", Value::number(t)));
    }
    if let Some(stop) = request.stop.as_ref().filter(|s| !s.is_empty()) {
        body.push(("stop_sequences", stop.to_value()));
    }
    if let Some(system) = system {
        body.push(("system", system));
    }
    body.push(("messages", messages_value(turns)));
    if !tools.is_empty() {
        body.push(("tools", Value::Arr(tools)));
    }
    if !prewarm {
        body.push(("stream", Value::Bool(true)));
    }
    obj(body).write()
}
