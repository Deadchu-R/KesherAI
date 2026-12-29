//! K48, what the OpenAI and Anthropic routes answer (routes/openai.ts, routes/anthropic.ts), on the shapes of
//! `compat_api`: which model, which status, what a failure says and what streams. A library only: no route is mounted,
//! and it takes a request only after the app's access-key check (server.ts), which stays the app's. A declined answer
//! is left to the app. Change both sides together; `tests/fixtures/compat-routes.jsonl` holds them.

#![allow(dead_code)]

use std::sync::atomic::AtomicBool;

use crate::agent::api::{AgentMessage, ModelReply, ModelRequest, ToolSpec, Usage};
use crate::api::Response;
use crate::json::{Value, Wire};

use super::compat_api::{
    anthropic_error, anthropic_message, anthropic_tools, estimate, from_openai_messages, model_list, openai_event, openai_tools, plain_messages, to_agent_messages, AnthropicStream, Completion, OPENAI_DONE,
};
use super::Route;

pub(super) static ROUTES: &[Route] = &[];

/// A model found by its name.
pub(crate) struct Found {
    /// The provider's own name of it.
    pub provider_model: String,
    /// It can answer in a chat.
    pub chat: bool,
    /// It can call tools.
    pub tools: bool,
}

/// One piece of a plain (no tools) answer.
pub(crate) enum Piece {
    Delta(String),
    Reasoning(String),
    Done(Option<Usage>),
    Error(String),
}

/// What the routes need of the app: the models and their two kinds of turn.
pub(crate) trait Models {
    /// `{ id, name, providerId, category }` of every model.
    fn list(&self) -> Vec<Value>;
    /// A model by KesherAI's id, or why not.
    fn find(&self, name: &str) -> Result<Found, String>;
    /// The active chat model.
    fn active_chat(&self) -> Option<String>;
    /// A turn with the model's own tool calling.
    fn turn(&mut self, found: &str, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String>;
    /// A streamed chat without tools.
    fn plain(&mut self, found: &str, request: &ModelRequest, stop: &AtomicBool, on: &mut dyn FnMut(Piece));
}

/// The random id and the time of one answer.
pub(crate) struct Stamp<'a> {
    /// `chatcmpl-…` or `msg_…`.
    pub id: &'a str,
    /// Seconds since 1970 (OpenAI's `created`).
    pub created: f64,
}

/// How a request was answered: whole, or already streamed to `send`.
pub(crate) enum Answer {
    Whole(Response),
    Streamed,
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn whole(status: u16, body: &Value) -> Answer {
    Answer::Whole(Response { status, body: body.write(), file: None, bytes: None })
}

fn declined() -> Answer {
    Answer::Whole(Response::declined())
}

fn openai_error(message: &str) -> Value {
    obj(vec![("error", obj(vec![("message", Value::text(message))]))])
}

fn invalid(message: &str) -> Value {
    obj(vec![("error", obj(vec![("message", Value::text(message)), ("type", Value::text("invalid_request_error"))]))])
}

fn api_error(status: u16, kind: &str, message: &str) -> Answer {
    whole(status, &anthropic_error(kind, message))
}

/// A number, absent, or (`Err`) something else, which the app passes on as it is.
fn number(body: &Value, key: &str) -> Result<Option<f64>, ()> {
    match body.get(key) {
        None => Ok(None),
        Some(v) => v.as_f64().map(Some).ok_or(()),
    }
}

fn request(messages: Vec<AgentMessage>, tools: Vec<ToolSpec>, temperature: Option<f64>, max_tokens: Option<f64>) -> ModelRequest {
    ModelRequest { messages, tools, max_tokens, json_schema: None, thinking_budget: None, temperature }
}

/// `GET /v1/models`.
pub(crate) fn models(models: &dyn Models, anthropic: bool) -> Response {
    Response::ok(&model_list(&models.list(), anthropic))
}

/// `POST /v1/chat/completions`.
pub(crate) fn chat_completions(body: &Value, stamp: &Stamp<'_>, models: &mut dyn Models, stop: &AtomicBool, send: &mut dyn FnMut(&str)) -> Answer {
    let (Some(model), Some(Value::Arr(messages))) = (body.get("model").and_then(Value::as_str), body.get("messages")) else { return declined() };
    let found = match models.find(model) {
        Ok(found) => found,
        Err(e) => return whole(404, &invalid(&e)),
    };
    if !found.chat {
        return whole(400, &invalid(&format!("{model} is not a chat model")));
    }
    let (Ok(temperature), Ok(max_tokens)) = (number(body, "temperature"), number(body, "max_tokens")) else { return declined() };
    let stream = body.get("stream") == Some(&Value::Bool(true));
    let completion = Completion { id: stamp.id, created: stamp.created, model };
    let role = obj(vec![("role", Value::text("assistant"))]);
    let tools = openai_tools(body.get("tools"));
    let tool_turns = messages.iter().any(|m| {
        m.get("role").and_then(Value::as_str) == Some("tool") || matches!(m.get("tool_calls"), Some(Value::Arr(calls)) if !calls.is_empty())
    });

    if (!tools.is_empty() || tool_turns) && found.tools {
        let Some(messages) = from_openai_messages(messages) else { return declined() };
        let asked = request(messages, tools, temperature, max_tokens);
        if !stream {
            return match models.turn(&found.provider_model, &asked, stop, &mut |_| {}) {
                Ok(reply) => whole(200, &completion.tool_answer(&reply)),
                Err(e) => whole(502, &openai_error(&e)),
            };
        }
        send(&openai_event(&completion.chunk(role, None, None)));
        let done = models.turn(&found.provider_model, &asked, stop, &mut |text| send(&openai_event(&completion.chunk(obj(vec![("content", Value::text(text))]), None, None))));
        match done {
            Ok(reply) => {
                if !reply.tool_calls.is_empty() {
                    send(&openai_event(&completion.calls_chunk(&reply.tool_calls)));
                }
                let finish = if reply.tool_calls.is_empty() { "stop" } else { "tool_calls" };
                send(&openai_event(&completion.chunk(obj(vec![]), Some(finish), reply.usage.as_ref())));
                send(OPENAI_DONE);
            }
            Err(e) => send(&openai_event(&openai_error(&e))),
        }
        return Answer::Streamed;
    }

    let Value::Arr(plain) = plain_messages(messages) else { return declined() };
    let Some(plain) = plain.iter().map(AgentMessage::from_value).collect::<Option<Vec<_>>>() else { return declined() };
    let asked = request(plain, Vec::new(), temperature, max_tokens);
    if stream {
        send(&openai_event(&completion.chunk(role, None, None)));
        models.plain(&found.provider_model, &asked, stop, &mut |piece| {
            let delta = |key, text: &str| openai_event(&completion.chunk(obj(vec![(key, Value::text(text))]), None, None));
            match piece {
                Piece::Delta(text) => send(&delta("content", &text)),
                Piece::Reasoning(text) => send(&delta("reasoning_content", &text)),
                Piece::Error(e) => send(&openai_event(&openai_error(&e))),
                Piece::Done(_) => {}
            }
        });
        send(&openai_event(&completion.chunk(obj(vec![]), Some("stop"), None)));
        send(OPENAI_DONE);
        return Answer::Streamed;
    }
    let (mut text, mut usage, mut failed) = (String::new(), None, None);
    models.plain(&found.provider_model, &asked, stop, &mut |piece| match piece {
        Piece::Delta(more) if failed.is_none() => text.push_str(&more),
        Piece::Done(used) if failed.is_none() => usage = used,
        Piece::Error(e) => failed = failed.take().or(Some(e)),
        _ => {}
    });
    match failed {
        Some(e) => whole(502, &openai_error(&e)),
        None => whole(200, &completion.text_answer(&text, usage.as_ref())),
    }
}

const NEEDS_MESSAGES: &str = "messages: an array is required";

fn has_messages(body: &Value) -> bool {
    matches!(body.get("messages"), Some(Value::Arr(_)))
}

/// `POST /v1/messages/count_tokens`.
pub(crate) fn count_tokens(body: &Value) -> Answer {
    if !has_messages(body) {
        return api_error(400, "invalid_request_error", NEEDS_MESSAGES);
    }
    match to_agent_messages(body) {
        Some(messages) => whole(200, &obj(vec![("input_tokens", Value::number(estimate(&messages, &anthropic_tools(body.get("tools")))))])),
        None => declined(),
    }
}

/// `POST /v1/messages`.
pub(crate) fn messages(body: &Value, stamp: &Stamp<'_>, models: &mut dyn Models, stop: &AtomicBool, send: &mut dyn FnMut(&str)) -> Answer {
    if !has_messages(body) {
        return api_error(400, "invalid_request_error", NEEDS_MESSAGES);
    }
    // The answer names the model as it was asked for; only a name can be put back.
    let Some(name) = body.get("model").and_then(Value::as_str) else { return declined() };
    // A name KesherAI does not know goes to the active chat model.
    let found = match models.find(name) {
        Ok(found) => found,
        Err(_) => match models.active_chat().filter(|active| !active.is_empty()) {
            None => return api_error(404, "not_found_error", &format!("Unknown model {name}, and no chat model is active in KesherAI.")),
            Some(active) => match models.find(&active) {
                Ok(found) => found,
                Err(_) => return declined(),
            },
        },
    };
    let Some(said) = to_agent_messages(body) else { return declined() };
    let tools = anthropic_tools(body.get("tools"));
    let input = estimate(&said, &tools);
    let asked = request(said, tools, None, None);
    if body.get("stream") != Some(&Value::Bool(true)) {
        return match models.turn(&found.provider_model, &asked, stop, &mut |_| {}) {
            Ok(reply) => whole(200, &anthropic_message(stamp.id, name, &reply, input)),
            Err(e) => api_error(502, "api_error", &e),
        };
    }
    let (mut stream, started) = AnthropicStream::start(stamp.id, name, input);
    send(&started);
    let done = models.turn(&found.provider_model, &asked, stop, &mut |text| {
        let more = stream.text(text);
        if !more.is_empty() {
            send(&more);
        }
    });
    send(&match done {
        Ok(reply) => stream.finish(&reply),
        Err(e) => stream.fail(&e),
    });
    Answer::Streamed
}

#[cfg(test)]
#[path = "../compat_routes_tests.rs"]
mod tests;
