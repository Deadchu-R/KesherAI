//! The requests of the OpenAI-compatible provider (K149), as packages/providers/src/openai-compatible.ts builds them:
//! change them together. `tests/provider_openai.rs` compares the bytes with what the TypeScript writes. The headers,
//! the key and the sending are not here.

use crate::agent::api::{AgentMessage, Role};
use crate::agent_rules::js_space;
use crate::json::{Value, Wire};
use crate::providers::api::{ChatMessage, ChatRequest, SlotKind, Thinking, ToolChatRequest};
use crate::providers::stream::{sort_keys_deep, tool_name_order};

/// What a llama.cpp server is asked besides: its slots and the chats at once.
#[derive(Debug, Clone, Copy)]
pub struct LlamaCpp {
    /// Slots the server has.
    pub slots: u64,
    /// Chats answered at once.
    pub parallel_chats: u64,
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn push(body: &mut Vec<(String, Value)>, key: &str, value: Option<Value>) {
    if let Some(value) = value {
        body.push((key.to_string(), value));
    }
}

/// Whether a Nemotron model on llama.cpp must be told `/no_think`.
fn no_think(model: &str, thinking: Option<Thinking>, llama: bool) -> bool {
    llama && thinking == Some(Thinking::Off) && model.to_ascii_lowercase().contains("nemotron")
}

/// Puts `/no_think` in the first system message, or adds one.
fn mark_no_think<M: Clone>(messages: &mut Vec<M>, system: impl Fn(&M) -> Option<&String>, with: impl Fn(Option<&M>, String) -> M) {
    let Some(at) = messages.iter().position(|m| system(m).is_some()) else {
        messages.insert(0, with(None, "/no_think".to_string()));
        return;
    };
    let content = system(&messages[at]).cloned().unwrap_or_default();
    if !content.trim_start_matches(js_space).starts_with("/no_think") {
        messages[at] = with(Some(&messages[at]), format!("/no_think\n{content}"));
    }
}

/// The messages of a turn in the OpenAI format. A tool's pictures follow as a user message.
pub fn to_openai_messages(messages: &[AgentMessage]) -> Vec<Value> {
    let mut out = Vec::new();
    for m in messages {
        let pictures: Vec<Value> = m.images.iter().flatten().map(|i| obj(vec![("type", Value::text("image_url")), ("image_url", obj(vec![("url", Value::Str(format!("data:{};base64,{}", i.mime_type, i.data)))]))])).collect();
        let with_text = |text: String| {
            let mut content = vec![obj(vec![("type", Value::text("text")), ("text", Value::Str(text))])];
            content.extend(pictures.clone());
            obj(vec![("role", Value::text("user")), ("content", Value::Arr(content))])
        };
        if m.role == Role::Tool {
            let mut tool = vec![("role".to_string(), Value::text("tool"))];
            push(&mut tool, "tool_call_id", m.tool_call_id.as_ref().map(Value::text));
            tool.push(("content".to_string(), Value::text(&m.content)));
            out.push(Value::Obj(tool));
            if !pictures.is_empty() {
                out.push(with_text(format!("(The picture from {}.)", m.tool_name.as_deref().unwrap_or("the tool"))));
            }
        } else if !pictures.is_empty() && m.role == Role::User {
            out.push(with_text(m.content.clone()));
        } else if let Some(calls) = m.tool_calls.as_ref().filter(|c| m.role == Role::Assistant && !c.is_empty()) {
            let calls = calls.iter().map(|c| obj(vec![("id", Value::text(&c.id)), ("type", Value::text("function")), ("function", obj(vec![("name", Value::text(&c.name)), ("arguments", Value::Str(c.arguments.write()))]))])).collect();
            let content = if m.content.is_empty() { Value::Null } else { Value::text(&m.content) };
            out.push(obj(vec![("role", Value::text("assistant")), ("content", content), ("tool_calls", Value::Arr(calls))]));
        } else {
            out.push(obj(vec![("role", m.role.to_value()), ("content", Value::text(&m.content))]));
        }
    }
    out
}

/// Keeps the prompt cache, and a slot per agent kind when there are three (the main chat only when it is alone).
fn llama_fields(body: &mut Vec<(String, Value)>, kind: Option<SlotKind>, llama: LlamaCpp) {
    let kind = kind.unwrap_or(SlotKind::Other);
    body.push(("cache_prompt".to_string(), Value::Bool(true)));
    if llama.slots >= 3 && (kind != SlotKind::Main || llama.parallel_chats <= 1) {
        let slot = match kind {
            SlotKind::Main => 0.0,
            SlotKind::Helper => 1.0,
            SlotKind::Other => 2.0,
        };
        body.push(("id_slot".to_string(), Value::number(slot)));
    }
}

/// How much to think, as the server takes it.
fn thinking_fields(body: &mut Vec<(String, Value)>, level: Option<Thinking>, llama: bool) {
    let Some(level) = level else { return };
    if llama {
        let effort = if level == Thinking::Off { Thinking::Low } else { level };
        body.push(("chat_template_kwargs".to_string(), obj(vec![("enable_thinking", Value::Bool(level != Thinking::Off)), ("reasoning_effort", effort.to_value())])));
    } else if level != Thinking::Off {
        body.push(("reasoning_effort".to_string(), level.to_value()));
    }
}

fn start(body: &mut Vec<(String, Value)>) {
    body.push(("stream".to_string(), Value::Bool(true)));
    body.push(("stream_options".to_string(), obj(vec![("include_usage", Value::Bool(true))])));
}

/// The body of a plain chat answer. `llama` is set for a llama.cpp server.
pub fn chat_body(request: &ChatRequest, llama: Option<LlamaCpp>) -> String {
    let mut messages = request.messages.clone();
    if no_think(&request.provider_model_id, request.thinking, llama.is_some()) {
        mark_no_think(&mut messages, |m| (m.role == Role::System).then_some(&m.content), |old, content| ChatMessage { role: Role::System, content, tool_call_id: old.and_then(|m| m.tool_call_id.clone()) });
    }
    let messages = messages
        .iter()
        .map(|m| {
            let mut out = vec![("role".to_string(), m.role.to_value()), ("content".to_string(), Value::text(&m.content))];
            push(&mut out, "tool_call_id", m.tool_call_id.as_deref().filter(|id| !id.is_empty()).map(Value::text));
            Value::Obj(out)
        })
        .collect();
    let mut body = vec![("model".to_string(), Value::text(&request.provider_model_id)), ("messages".to_string(), Value::Arr(messages))];
    push(&mut body, "temperature", request.temperature.map(Value::number));
    push(&mut body, "max_tokens", request.max_tokens.map(Value::number));
    start(&mut body);
    if let Some(llama) = llama {
        llama_fields(&mut body, None, llama);
    }
    thinking_fields(&mut body, request.thinking, llama.is_some());
    Value::Obj(body).write()
}

/// Whether the turn is held to one schema (only llama.cpp takes it).
pub fn constrained(request: &ToolChatRequest, llama: bool) -> bool {
    llama && request.json_schema.is_some()
}

/// The body of a turn that may call tools.
pub fn tool_body(request: &ToolChatRequest, llama: Option<LlamaCpp>) -> String {
    let mut messages = request.messages.clone();
    if no_think(&request.provider_model_id, request.thinking, llama.is_some()) {
        mark_no_think(&mut messages, |m| (m.role == Role::System).then_some(&m.content), |old, content| match old {
            Some(m) => AgentMessage { content, ..m.clone() },
            None => AgentMessage { role: Role::System, content, tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None },
        });
    }
    let held = constrained(request, llama.is_some());
    let mut body = vec![("model".to_string(), Value::text(&request.provider_model_id)), ("messages".to_string(), Value::Arr(to_openai_messages(&messages)))];
    if !request.tools.is_empty() && !held {
        let mut tools: Vec<_> = request.tools.iter().collect();
        tools.sort_by(|a, b| tool_name_order(&a.name, &b.name));
        let tools = tools.iter().map(|t| obj(vec![("type", Value::text("function")), ("function", obj(vec![("name", Value::text(&t.name)), ("description", Value::text(&t.description)), ("parameters", sort_keys_deep(&t.input_schema))]))])).collect();
        body.push(("tools".to_string(), Value::Arr(tools)));
    }
    push(&mut body, "json_schema", request.json_schema.as_ref().filter(|_| held).map(|s| s.schema.clone()));
    push(&mut body, "thinking_budget_tokens", request.thinking_budget.filter(|b| llama.is_some() && *b != 0.0).map(Value::number));
    let numbers = [("temperature", request.temperature), ("top_p", request.top_p), ("top_k", request.top_k), ("min_p", request.min_p), ("presence_penalty", request.presence_penalty)];
    for (key, value) in numbers {
        push(&mut body, key, value.map(Value::number));
    }
    push(&mut body, "stop", request.stop.as_ref().filter(|s| !s.is_empty()).map(Wire::to_value));
    push(&mut body, "logit_bias", request.logit_bias.clone().filter(|b| matches!(b, Value::Arr(a) if !a.is_empty())));
    push(&mut body, "max_tokens", request.max_tokens.map(Value::number));
    start(&mut body);
    if let Some(llama) = llama {
        llama_fields(&mut body, request.slot_kind, llama);
    }
    thinking_fields(&mut body, request.thinking, llama.is_some());
    Value::Obj(body).write()
}

/// The body to send again when a service refused `reasoning_effort` (400 or 422, naming it).
pub fn without_effort(status: u16, message: &str, body: &str) -> Option<String> {
    let text = message.to_ascii_lowercase();
    let named = ["reasoningeffort", "reasoning_effort", "reasoning effort", "reasoning.effort"].iter().any(|w| text.contains(w));
    if !(status == 400 || status == 422) || !named {
        return None;
    }
    let Some(Value::Obj(mut members)) = Value::parse(body) else { return None };
    let at = members.iter().position(|(k, _)| k == "reasoning_effort")?;
    members.remove(at);
    Some(Value::Obj(members).write())
}

/// The body to send again when a service refused the answer limit (output-limits.ts `withoutLimit`): under the other
/// field name when it asks for that one, else without it.
pub fn without_limit(status: u16, message: &str, body: &str) -> Option<String> {
    let text = message.to_ascii_lowercase();
    let named = ["max_tokens", "max_completion_tokens", "max_output_tokens", "tokens per minute", "request too large"].iter().any(|w| text.contains(w));
    if ![400, 402, 413, 422].contains(&status) || !named {
        return None;
    }
    let Some(Value::Obj(mut members)) = Value::parse(body) else { return None };
    let mut take = |name: &str| members.iter().position(|(k, _)| k == name).map(|at| members.remove(at).1);
    let (old, new) = (take("max_tokens"), take("max_completion_tokens"));
    // `use max_completion_tokens`, with at most three characters (quotes) between.
    let wants_other = text.match_indices("max_completion_tokens").any(|(at, _)| (0..=3).any(|gap| text.get(..at.saturating_sub(gap)).is_some_and(|b| b.ends_with("use "))));
    match old {
        Some(limit) if wants_other => members.push(("max_completion_tokens".to_string(), limit)),
        None if new.is_none() => return None,
        _ => {}
    }
    Some(Value::Obj(members).write())
}

/// Whether a request can be sent again with less reasoning, after a model spent all its tokens thinking.
pub fn may_think_less(level: Option<Thinking>) -> bool {
    !matches!(level, Some(Thinking::Low | Thinking::Off))
}

/// A stable id of a conversation from its first two messages (`role` and `content`), for services that ask for one.
pub fn conversation_key(messages: &[(&str, &Value)]) -> String {
    let head = messages
        .iter()
        .take(2)
        .map(|(role, content)| format!("{role}:{}", content.as_str().map_or_else(|| content.write(), str::to_string)))
        .collect::<Vec<_>>()
        .join("\n");
    let (mut h1, mut h2) = (0x811c_9dc5_u32, 0x050c_5d1f_u32);
    for (i, c) in head.encode_utf16().enumerate() {
        h1 = (h1 ^ u32::from(c)).wrapping_mul(0x0100_0193);
        h2 = (h2 ^ (u32::from(c) + i as u32)).wrapping_mul(0x0100_0193);
    }
    format!("kesher-{h1:08x}{h2:08x}")
}
