//! A plain chat answer, no tools (`POST /api/chat`, K47; `/v1/chat/completions` without tools, K48), as the providers'
//! `chat` writes and reads it (`providers/openai_request.rs`, `providers/anthropic_request.rs`). The app's route writes
//! the client's events; kesherd hands it the provider's, each as `out`.
//!
//! The turn asks `step` (the app's request, after its gate), and for a cloud connection `send` (only then is the key
//! given). A call that fails before its first event ends in an error, and the app's provider makes it.

use std::sync::atomic::AtomicBool;

use super::cloud::{anthropic_headers, openai_call_headers, stream_cloud, Upstream};
use super::model::{stream_local, Server};
use super::{item, list, llama_of, Start, Turn};
use crate::json::{Value, Wire};
use crate::providers::anthropic_request::{self, Settings};
use crate::providers::anthropic_stream;
use crate::providers::api::{ChatMessage, ChatRequest, HttpRequest, StreamEvent};
use crate::providers::openai_request::{self, LlamaCpp};
use crate::providers::openai_stream;

fn out(turn: &Turn, event: &StreamEvent) {
    turn.put(item("out", event.to_value()));
}

pub(super) fn run(turn: &Turn, start: &Start) -> Result<(), String> {
    let step = turn.ask(Value::Obj(vec![("kind".to_string(), Value::text("step")), ("messages".to_string(), Value::Arr(Vec::new())), ("tools".to_string(), Value::Arr(Vec::new()))]))?;
    let request = step.get("request").and_then(ChatRequest::from_value).ok_or("the answer has no request")?;
    match &start.upstream {
        Some(upstream) => cloud(turn, upstream, request),
        None => local(turn, start, &request, llama_of(&step)),
    }
}

fn local(turn: &Turn, start: &Start, request: &ChatRequest, llama: Option<LlamaCpp>) -> Result<(), String> {
    let body = openai_request::chat_body(request, llama);
    let server = Server { port: start.port, localhost: start.localhost, home: start.home.as_deref(), key: start.key.as_deref() };
    openai(turn, |push| stream_local(&server, &body, &turn.stop, push))
}

/// Reads an OpenAI-compatible answer from `send`, which feeds it each payload.
fn openai(turn: &Turn, send: impl FnOnce(&mut dyn FnMut(&str) -> Result<(), String>) -> Result<(), String>) -> Result<(), String> {
    let mut answer = openai_stream::ChatAnswer::default();
    send(&mut |data| {
        answer.push(data)?.iter().for_each(|event| out(turn, event));
        Ok(())
    })?;
    answer.finish().iter().for_each(|event| out(turn, event));
    Ok(())
}

fn cloud(turn: &Turn, upstream: &Upstream, mut request: ChatRequest) -> Result<(), String> {
    // The app sees the messages before anything is sent, and hands over the key with them.
    let messages = Value::Arr(request.messages.iter().map(Wire::to_value).collect());
    let allowed = turn.ask(Value::Obj(vec![("kind".to_string(), Value::text("send")), ("messages".to_string(), messages), ("tools".to_string(), Value::Arr(Vec::new()))]))?;
    request.messages = list::<ChatMessage>(&allowed, "messages").map_err(|_| "the app did not let this be sent")?;
    let key = allowed.get("key").and_then(Value::as_str);
    let stop: &AtomicBool = &turn.stop;
    if !upstream.anthropic {
        let said: Vec<(&str, &str)> = request.messages.iter().map(|m| (m.role.as_str(), m.content.as_str())).collect();
        let url = format!("{}/chat/completions", upstream.base);
        let http = HttpRequest { method: "POST", url, headers: openai_call_headers(&upstream.base, &said, key), body: openai_request::chat_body(&request, None).into_bytes() };
        return openai(turn, |push| stream_cloud(http, stop, push));
    }
    let key = key.ok_or("the app gave no key")?;
    let default = Settings::default();
    let settings = Settings { default_max_tokens: allowed.get("defaultMaxTokens").and_then(Value::as_f64).unwrap_or(default.default_max_tokens), ..default };
    let http = HttpRequest { method: "POST", url: format!("{}/messages", upstream.base), headers: anthropic_headers(key), body: anthropic_request::chat_body(&request, &settings).into_bytes() };
    let mut answer = anthropic_stream::ChatAnswer::default();
    stream_cloud(http, stop, &mut |data| {
        if let Some(event) = answer.push(data)? {
            out(turn, &event);
        }
        Ok(())
    })?;
    if let Some(event) = answer.finish() {
        out(turn, &event);
    }
    Ok(())
}
