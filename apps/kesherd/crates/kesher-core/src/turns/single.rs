//! One model call for a model route (K47: inline suggestion, next edit, span edit; K48: the OpenAI and Anthropic
//! shaped API; K93: the git panel's commit message, review and pull request texts; K38: a chat's side question). No agent loop and no tools run here. kesherd builds the prompt and shapes the answer
//! (`port/generate.rs`, `port/compat_api.rs`, `port/git.rs`); the app keeps the route, its limits, the model choice and the access keys.
//!
//! The turn asks `job` (the route's input, which may be larger than a start request) and `step` (the app's request for
//! these messages), then hands over `out` (what the route may stream on), `reply` (for the app's usage records) and
//! `result`. A call that fails before anything a client would see was handed over ends in an error, and the app makes
//! the call itself.

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use super::model::Template;
use super::{item, template_of, Turn};
use crate::agent::api::{AgentMessage, ModelReply, ModelRequest, ModelTurn, Role, ToolSpec};
use crate::json::{Value, Wire};
use crate::port::{self, AnthropicStream, Completion, SpanEdit};

/// The route a single call is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// `POST /api/code/complete`.
    Inline,
    /// `POST /api/code/next-edit`.
    NextEdit,
    /// `POST /api/span-edit`.
    SpanEdit,
    /// `POST /v1/messages`.
    Messages,
    /// `POST /v1/chat/completions` with tools.
    Chat,
    /// A plain chat answer (`POST /api/chat`, `/v1/chat/completions` without tools): [`super::plain`] runs it.
    Plain,
    /// `POST /api/conversations/:id/git/message`.
    Commit,
    /// `POST /api/conversations/:id/git/review`.
    Review,
    /// `POST /api/conversations/:id/git/pr-text`.
    PrText,
    /// `POST /api/conversations/:id/side` (K38's side chat); the app keeps the thread.
    Side,
}

impl Kind {
    /// The name a start request uses.
    pub fn parse(name: &str) -> Option<Kind> {
        Some(match name {
            "inline" => Kind::Inline,
            "nextEdit" => Kind::NextEdit,
            "spanEdit" => Kind::SpanEdit,
            "messages" => Kind::Messages,
            "chat" => Kind::Chat,
            "plain" => Kind::Plain,
            "commit" => Kind::Commit,
            "review" => Kind::Review,
            "prText" => Kind::PrText,
            "side" => Kind::Side,
            _ => return None,
        })
    }
}

const BAD: &str = "kesherd cannot take this request";

fn member<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or("")
}

fn request(messages: Vec<AgentMessage>, tools: Vec<ToolSpec>) -> ModelRequest {
    ModelRequest { messages, tools, max_tokens: None, json_schema: None, thinking_budget: None, temperature: None }
}

fn said(prompt: String) -> ModelRequest {
    request(vec![AgentMessage { role: Role::User, content: prompt, tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }], Vec::new())
}

fn result(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// Asks the app for its request for these messages, then makes the call. Text goes to `on_text` as it comes.
fn call(turn: &Turn, template: &Mutex<Option<Template>>, model: &mut dyn ModelTurn, asked: &ModelRequest, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
    let step = result(vec![
        ("kind", Value::text("step")),
        ("messages", Value::Arr(asked.messages.iter().map(Wire::to_value).collect())),
        ("tools", Value::Arr(asked.tools.iter().map(Wire::to_value).collect())),
    ]);
    let answer = turn.ask(step)?;
    *template.lock().unwrap_or_else(PoisonError::into_inner) = Some(template_of(&answer)?);
    let mut first = None;
    let reply = model.turn(asked, &turn.stop, &mut |t| {
        first.get_or_insert_with(Instant::now);
        on_text(t);
    })?;
    let mut said = vec![("reply", reply.to_value()), ("extra", Value::Bool(false))];
    if let Some(first) = first {
        said.push(("writeMs", Value::number(first.elapsed().as_millis() as f64)));
    }
    turn.put(item("reply", result(said)));
    Ok(reply)
}

fn out(turn: &Turn, text: String) {
    turn.put(item("out", Value::Str(text)));
}

pub(super) fn run(turn: &Turn, kind: Kind, template: &Arc<Mutex<Option<Template>>>, model: &mut dyn ModelTurn) -> Result<(), String> {
    let input = turn.ask(result(vec![("kind", Value::text("job"))]))?;
    let stream = input.get("stream") == Some(&Value::Bool(true));
    let answer = match kind {
        Kind::Inline => {
            let (prefix, suffix) = (member(&input, "prefix"), member(&input, "suffix"));
            let asked = said(port::inline_prompt(member(&input, "language"), member(&input, "path"), prefix, suffix));
            let (mut streamed, mut cut) = (String::new(), false);
            let reply = call(turn, template, model, &asked, &mut |t| {
                streamed.push_str(t);
                out(turn, t.to_string());
                // A suggestion is short: stop the model once it has written enough.
                if port::enough(&streamed) {
                    cut = true;
                    turn.stop.store(true, Ordering::Relaxed);
                }
            });
            let text = match reply {
                Ok(reply) if !reply.text.is_empty() => reply.text,
                Ok(_) => streamed,
                Err(_) if cut => streamed,
                Err(e) => return Err(e),
            };
            result(vec![("text", Value::Str(port::clean_inline(&text, prefix, suffix)))])
        }
        Kind::NextEdit => {
            let text = member(&input, "text");
            let line = input.get("cursorLine").and_then(Value::as_f64).unwrap_or(1.0).max(1.0) as usize;
            let asked = said(port::next_edit_prompt(member(&input, "language"), member(&input, "path"), text, line));
            let reply = call(turn, template, model, &asked, &mut |_| {})?;
            let edit = port::parse_next_edit(&reply.text, text).map_or(Value::Null, |e| {
                let line = |n: usize| Value::number(n as f64);
                result(vec![("startLine", line(e.start_line)), ("endLine", line(e.end_line)), ("text", Value::Str(e.text))])
            });
            result(vec![("edit", edit)])
        }
        Kind::SpanEdit => {
            let (before, after) = (member(&input, "before"), member(&input, "after"));
            let asked = said(port::span_edit_prompt(&SpanEdit {
                code: member(&input, "kind") == "code",
                language: member(&input, "language"),
                title: member(&input, "title"),
                before,
                selected: member(&input, "selected"),
                after,
                instruction: member(&input, "instruction"),
            }));
            let mut so_far = String::new();
            let reply = call(turn, template, model, &asked, &mut |t| {
                if stream {
                    so_far.push_str(t);
                    out(turn, port::clean_span_partial(&so_far));
                }
            })?;
            let mut text = port::strip_context_echo(&port::clean_span_answer(&reply.text), before, after);
            if input.get("fenced") == Some(&Value::Bool(true)) {
                text = port::without_fence_lines(&text);
            }
            result(vec![("text", Value::Str(text))])
        }
        Kind::Commit => {
            let asked = said(port::commit_asked(&input).ok_or(BAD)?);
            port::commit_answer(&call(turn, template, model, &asked, &mut |_| {})?.text)
        }
        Kind::Review => {
            let (prompt, files) = port::review_asked(&input).ok_or(BAD)?;
            port::review_answer(&call(turn, template, model, &said(prompt), &mut |_| {})?.text, &files)
        }
        Kind::PrText => {
            let asked = said(port::pr_asked(&input).ok_or(BAD)?);
            port::pr_answer(&call(turn, template, model, &asked, &mut |_| {})?.text)
        }
        Kind::Side => {
            let list = |key| match input.get(key) {
                Some(Value::Arr(items)) => items.as_slice(),
                _ => &[],
            };
            let thread: Vec<(Role, String)> = list("thread")
                .iter()
                .map(|t| (if member(t, "role") == "assistant" { Role::Assistant } else { Role::User }, member(t, "text").to_string()))
                .collect();
            let asked = port::side_messages(list("events"), &thread, member(&input, "question")).ok_or(BAD)?;
            let reply = call(turn, template, model, &request(asked, Vec::new()), &mut |_| {})?;
            result(vec![("answer", Value::Str(port::side_answer(&reply.text)))])
        }
        Kind::Messages => return messages(turn, &input, stream, template, model),
        Kind::Chat => return chat(turn, &input, stream, template, model),
        Kind::Plain => return Err(BAD.to_string()),
    };
    turn.put(item("result", answer));
    Ok(())
}

fn messages(turn: &Turn, input: &Value, stream: bool, template: &Arc<Mutex<Option<Template>>>, model: &mut dyn ModelTurn) -> Result<(), String> {
    let body = input.get("body").ok_or(BAD)?;
    let (id, name) = (member(input, "id"), member(input, "model"));
    let messages = port::to_agent_messages(body).ok_or(BAD)?;
    let tools = port::anthropic_tools(body.get("tools"));
    let estimate = port::estimate(&messages, &tools);
    let asked = request(messages, tools);
    if !stream {
        let reply = call(turn, template, model, &asked, &mut |_| {})?;
        turn.put(item("result", result(vec![("answer", port::anthropic_message(id, name, &reply, estimate))])));
        return Ok(());
    }
    // `message_start` goes with the first piece, so that a call that fails before it is still the app's to make.
    let (mut events, first) = AnthropicStream::start(id, name, estimate);
    let mut start = Some(first);
    let reply = call(turn, template, model, &asked, &mut |t| {
        let piece = events.text(t);
        if !piece.is_empty() {
            out(turn, start.take().unwrap_or_default() + &piece);
        }
    });
    match reply {
        Ok(reply) => out(turn, start.take().unwrap_or_default() + &events.finish(&reply)),
        Err(e) if start.is_none() => out(turn, events.fail(&e)),
        Err(e) => return Err(e),
    }
    turn.put(item("result", result(vec![])));
    Ok(())
}

fn chat(turn: &Turn, input: &Value, stream: bool, template: &Arc<Mutex<Option<Template>>>, model: &mut dyn ModelTurn) -> Result<(), String> {
    let body = input.get("body").ok_or(BAD)?;
    let Some(Value::Arr(said)) = body.get("messages") else { return Err(BAD.to_string()) };
    let mut asked = request(port::from_openai_messages(said).ok_or(BAD)?, port::openai_tools(body.get("tools")));
    // Anything but a plain number is left to the app.
    let number = |key: &str, least: f64| match body.get(key) {
        None => Ok(None),
        Some(v) => v.as_f64().filter(|n| *n >= least).map(Some).ok_or(BAD),
    };
    asked.temperature = number("temperature", 0.0)?;
    asked.max_tokens = number("max_tokens", 1.0)?;
    let completion = Completion { id: member(input, "id"), created: input.get("created").and_then(Value::as_f64).ok_or(BAD)?, model: member(body, "model") };
    if !stream {
        let reply = call(turn, template, model, &asked, &mut |_| {})?;
        turn.put(item("result", result(vec![("answer", completion.tool_answer(&reply))])));
        return Ok(());
    }
    let role = port::openai_event(&completion.chunk(result(vec![("role", Value::text("assistant"))]), None, None));
    let mut start = Some(role);
    let reply = call(turn, template, model, &asked, &mut |t| {
        let chunk = completion.chunk(result(vec![("content", Value::text(t))]), None, None);
        out(turn, start.take().unwrap_or_default() + &port::openai_event(&chunk));
    });
    match reply {
        Ok(reply) => {
            let mut end = start.take().unwrap_or_default();
            if !reply.tool_calls.is_empty() {
                end.push_str(&port::openai_event(&completion.calls_chunk(&reply.tool_calls)));
            }
            let finish = if reply.tool_calls.is_empty() { "stop" } else { "tool_calls" };
            end.push_str(&port::openai_event(&completion.chunk(result(vec![]), Some(finish), reply.usage.as_ref())));
            end.push_str(port::OPENAI_DONE);
            out(turn, end);
        }
        Err(e) if start.is_none() => out(turn, port::openai_event(&result(vec![("error", result(vec![("message", Value::Str(e))]))]))),
        Err(e) => return Err(e),
    }
    turn.put(item("result", result(vec![])));
    Ok(())
}
