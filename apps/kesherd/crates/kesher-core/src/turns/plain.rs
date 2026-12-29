//! A plain chat answer, no tools (`POST /api/chat`, K47; `/v1/chat/completions` without tools, K48), as the providers'
//! `chat` writes and reads it (`providers/openai_request.rs`, `providers/anthropic_request.rs`). The app's route writes
//! the client's events; kesherd hands it the provider's, each as `out`.
//!
//! The turn asks `step` (the app's request, after its gate), and for a cloud connection `send` (only then is the key
//! given). A call that fails before its first event ends in an error, and the app's provider makes it.

use std::sync::atomic::AtomicBool;

use super::cloud::{anthropic_headers, openai_call_headers, stream_cloud, stream_openai, Upstream};
use super::model::{stream_local, Server};
use super::{item, list, llama_of, Start, Turn};
use crate::json::{Value, Wire};
use crate::providers::anthropic_request::{self, Settings};
use crate::providers::anthropic_stream;
use crate::providers::api::{ChatMessage, ChatRequest, HttpRequest, StreamEvent, Thinking};
use crate::providers::openai_request::{self, may_think_less, LlamaCpp};
use crate::providers::openai_stream::{self, THINKING_BUDGET_MESSAGE};

fn out(turn: &Turn, event: &StreamEvent) {
    turn.put(item("out", event.to_value()));
}

pub(super) fn run(turn: &Turn, start: &Start) -> Result<(), String> {
    let step = turn.ask(Value::Obj(vec![("kind".to_string(), Value::text("step")), ("messages".to_string(), Value::Arr(Vec::new())), ("tools".to_string(), Value::Arr(Vec::new()))]))?;
    let request = step.get("request").and_then(ChatRequest::from_value).ok_or("the answer has no request")?;
    match &start.upstream {
        Some(upstream) => cloud(turn, upstream, request),
        None => local(turn, start, request, llama_of(&step)),
    }
}

fn local(turn: &Turn, start: &Start, mut request: ChatRequest, llama: Option<LlamaCpp>) -> Result<(), String> {
    let server = Server { port: start.port, localhost: start.localhost, home: start.home.as_deref(), key: start.key.as_deref() };
    loop {
        let body = openai_request::chat_body(&request, llama);
        if !openai(turn, may_think_less(request.thinking), |push| stream_local(&server, &body, &turn.stop, push))? {
            return Ok(());
        }
        request.thinking = Some(Thinking::Low);
    }
}

/// Reads an OpenAI-compatible answer from `send`, which feeds it each payload. With `again`, an answer of thinking
/// only is not ended: true asks the caller to send it once more with less.
fn openai(turn: &Turn, again: bool, send: impl FnOnce(&mut dyn FnMut(&str) -> Result<(), String>) -> Result<(), String>) -> Result<bool, String> {
    let mut answer = openai_stream::ChatAnswer::default();
    send(&mut |data| {
        answer.push(data)?.iter().for_each(|event| out(turn, event));
        Ok(())
    })?;
    for event in answer.finish() {
        if again && matches!(&event, StreamEvent::Error(why) if why == THINKING_BUDGET_MESSAGE) {
            return Ok(true);
        }
        out(turn, &event);
    }
    Ok(false)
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
        let headers = openai_call_headers(&upstream.base, &said, key);
        let mut asked = request.clone();
        loop {
            let http = HttpRequest { method: "POST", url: url.clone(), headers: headers.clone(), body: openai_request::chat_body(&asked, None).into_bytes() };
            if !openai(turn, may_think_less(asked.thinking), |push| stream_openai(http, stop, push))? {
                return Ok(());
            }
            asked.thinking = Some(Thinking::Low);
        }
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
