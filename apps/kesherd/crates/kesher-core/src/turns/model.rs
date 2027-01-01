//! One turn of a local model on this computer (openai-compatible.ts `toolTurn`): the request's body as the app's
//! provider writes it, sent to `/v1/chat/completions` on this computer (127.0.0.1, or `localhost`) and nowhere else.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use super::cloud::{connection, thinking_less};
use crate::agent::api::{ModelReply, ModelRequest, ModelTurn};
use crate::json::Value;
use crate::net::loopback::{Limits, Loopback};
use crate::providers::api::ToolChatRequest;
use crate::providers::local::parse_engine_url;
use crate::providers::openai_request::{constrained, tool_body, LlamaCpp};
use crate::providers::openai_stream::ToolTurn;
use crate::providers::stream::SseReader;

/// What the app resolved for the next call: the whole request (messages and tools are the loop's) and, for
/// llama.cpp, its slots.
#[derive(Clone)]
pub struct Template {
    /// The request as the app's provider would send it.
    pub request: ToolChatRequest,
    /// The same without tools (another sampling preset), for a retry that offers none.
    pub bare: Option<ToolChatRequest>,
    /// Set for llama.cpp's server.
    pub llama: Option<LlamaCpp>,
}

/// The model of one run.
pub struct LocalModel<'a> {
    /// The engine's port on 127.0.0.1.
    pub port: u16,
    /// Reached as `localhost`.
    pub localhost: bool,
    /// A server on the home network instead ([`home_of`]).
    pub home: Option<String>,
    /// The engine's key, when it has one.
    pub key: Option<String>,
    /// Set by the app before each step.
    pub template: Arc<Mutex<Option<Template>>>,
    /// Hands over the answer's text as it comes.
    pub delta: &'a dyn Fn(&str),
}

/// The app's request of the step with what the loop asks of this call.
pub(super) fn asked(template: &Mutex<Option<Template>>, request: &ModelRequest) -> Result<ToolChatRequest, String> {
    let template = template.lock().unwrap_or_else(PoisonError::into_inner).clone().ok_or("no request was given")?;
    let mut asked = match template.bare {
        Some(bare) if request.tools.is_empty() => bare,
        _ => template.request,
    };
    asked.messages = request.messages.clone();
    asked.tools = request.tools.clone();
    asked.json_schema = request.json_schema.clone();
    asked.max_tokens = request.max_tokens.or(asked.max_tokens);
    asked.thinking_budget = request.thinking_budget.or(asked.thinking_budget);
    asked.temperature = request.temperature.or(asked.temperature);
    Ok(asked)
}

/// An id for a call the server gave none: nine letters and digits, as the strictest provider asks.
pub(crate) fn new_id() -> String {
    let mut x = RandomState::new().build_hasher().finish();
    (0..9)
        .map(|_| {
            let c = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[(x % 62) as usize];
            x /= 62;
            char::from(c)
        })
        .collect()
}

/// The address of the connection `id` in the app's settings, when it is a model server on the home network: plain
/// `http` to a private IPv4 literal, ending in `/v1`, with no headers of its own, not marked as cloud. An external
/// local engine's address is read as local-engine.ts saves it. `None` for anything else, and the app runs the turn.
pub fn home_of(app: &Path, id: &str) -> Option<String> {
    let entry = connection(app, id)?;
    if entry.get("options").and_then(|o| o.get("headers")).is_some() || entry.get("location").and_then(Value::as_str) == Some("cloud") {
        return None;
    }
    let written = entry.get("baseUrl").and_then(Value::as_str)?;
    let base = match entry.get("type").and_then(Value::as_str)? {
        "local-engine" => parse_engine_url(written).ok()?.url,
        "openai-compatible" => {
            let base = written.trim_end_matches('/');
            (parse_engine_url(base).ok()?.url == base).then(|| base.to_string())?
        }
        _ => return None,
    };
    Loopback::home(&base).is_ok().then_some(base)
}

/// Where a call to a model server goes: this computer, or `home` on the home network.
pub(super) struct Server<'a> {
    pub port: u16,
    pub localhost: bool,
    pub home: Option<&'a str>,
    pub key: Option<&'a str>,
}

/// Posts a chat request's `body` and hands each payload of the answer to `push`.
pub(super) fn stream_local(at: &Server, body: &str, stop: &AtomicBool, push: &mut dyn FnMut(&str) -> Result<(), String>) -> Result<(), String> {
    let host = if at.localhost { "localhost" } else { "127.0.0.1" };
    let (server, path) = match at.home {
        Some(base) => (Loopback::home(base)?, "/chat/completions"),
        None => (Loopback::parse(&format!("http://{host}:{}", at.port))?, "/v1/chat/completions"),
    };
    let auth = at.key.map(|k| format!("Bearer {k}"));
    let mut headers = vec![("Content-Type", "application/json")];
    if let Some(auth) = &auth {
        headers.push(("Authorization", auth));
    }
    let mut reader = SseReader::default();
    let (mut failed, mut done, mut start) = (None, false, Vec::new());
    let response = server.stream_until("POST", path, &headers, body.as_bytes(), LIMITS, stop, &mut |piece| {
        if start.len() < 500 {
            start.extend_from_slice(&piece[..piece.len().min(500 - start.len())]);
        }
        for data in reader.push(piece) {
            if data == "[DONE]" {
                done = true;
            }
            if done {
                break;
            }
            if let Err(e) = push(&data) {
                failed = Some(e);
                return false;
            }
        }
        !stop.load(Ordering::Relaxed)
    });
    if stop.load(Ordering::Relaxed) {
        return Err("Stopped.".to_string());
    }
    if let Some(e) = failed {
        return Err(e);
    }
    let status = response?.status;
    if !(200..300).contains(&status) {
        return Err(format!("{status}: {}", String::from_utf8_lossy(&start)));
    }
    match reader.end().filter(|d| !done && d != "[DONE]") {
        Some(data) => push(&data),
        None => Ok(()),
    }
}

/// A model that reads a long prompt is silent for minutes, and a long answer takes many.
const LIMITS: Limits = Limits { timeout: Duration::from_secs(3600), max: 64 * 1024 * 1024 };

impl ModelTurn for LocalModel<'_> {
    fn turn(&mut self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let llama = self.template.lock().unwrap_or_else(PoisonError::into_inner).as_ref().and_then(|t| t.llama);
        let mut asked = asked(&self.template, request)?;
        let delta = self.delta;
        let mut say = |t: &str| {
            delta(t);
            on_text(t);
        };
        let server = Server { port: self.port, localhost: self.localhost, home: self.home.as_deref(), key: self.key.as_deref() };
        thinking_less(&mut asked, stop, |asked| {
            let held = constrained(asked, llama.is_some()).then(|| asked.json_schema.as_ref().map(|s| s.name.clone())).flatten();
            let mut turn = ToolTurn::new(held.as_deref());
            stream_local(&server, &tool_body(asked, llama), stop, &mut |data| turn.push(data, &mut say))?;
            turn.finish(false, !asked.tools.is_empty(), &mut new_id, &mut say)
        })
    }
}
