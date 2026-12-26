//! One turn of a cloud model: an OpenAI-compatible service (openai-compatible.ts `toolTurn`) or Anthropic's
//! (anthropic.ts `chatWithTools`). The address is the one the app's `config.json` has for the connection; a request
//! names only the connection. Before every call kesherd asks
//! the app (`send`) with the very messages it is about to send, and sends what the app answers (its privacy guard's
//! output, with the key the app chose) or nothing. The key is used for that one call and kept nowhere.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use super::model::{asked, new_id, Template};
use super::{list, Turn};
use crate::agent::api::{AgentMessage, ModelReply, ModelRequest, ModelTurn};
use crate::json::{Value, Wire};
use crate::net::loopback::Loopback;
use crate::providers::anthropic_request::{self, Settings, API_VERSION};
use crate::providers::anthropic_stream;
use crate::providers::api::{HttpRequest, ToolChatRequest, Transport};
use crate::providers::cache::TtlMode;
use crate::providers::openai_request::{self, conversation_key};
use crate::providers::openai_stream;
use crate::providers::registry::{host_of, openai_headers, valid_id};
use crate::providers::stream::SseReader;
use crate::providers::transport::Net;

/// Where a cloud turn goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Upstream {
    /// The connection's address.
    pub base: String,
    /// It speaks Anthropic's API, not OpenAI's.
    pub anthropic: bool,
}

/// The entry of the connection `id` in the app's `config.json`.
pub(super) fn connection(app: &Path, id: &str) -> Option<Value> {
    if !valid_id(id) {
        return None;
    }
    let config = Value::parse(&std::fs::read_to_string(app.join("config.json")).ok()?)?;
    let Some(Value::Arr(providers)) = config.get("providers") else { return None };
    providers.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(id)).cloned()
}

/// The connection `id` in the app's settings: an OpenAI-compatible one with no headers of its own, or an Anthropic one,
/// over `https` (or `http` on this computer). `None` for anything else, and the app runs the turn itself.
pub fn upstream_of(app: &Path, id: &str) -> Option<Upstream> {
    let entry = connection(app, id)?;
    let written = entry.get("baseUrl").and_then(Value::as_str);
    let (anthropic, base) = match entry.get("type").and_then(Value::as_str)? {
        "openai-compatible" if entry.get("options").and_then(|o| o.get("headers")).is_none() => (false, written?),
        // anthropic.ts's own default.
        "anthropic" => (true, written.unwrap_or("https://api.anthropic.com/v1")),
        _ => return None,
    };
    let base = base.trim_end_matches('/');
    let safe = base.starts_with("https://") || base.starts_with("http://") && Loopback::parse(base).is_ok();
    (safe && !base.contains(['?', '#', '@'])).then(|| Upstream { base: base.to_string(), anthropic })
}

/// Sends one request and hands each event of the answer to `push`.
pub(super) fn stream_cloud(request: HttpRequest, stop: &AtomicBool, push: &mut dyn FnMut(&str) -> Result<(), String>) -> Result<(), String> {
    let mut reader = SseReader::default();
    let (mut failed, mut done, mut start) = (None, false, Vec::new());
    let status = Net::system()?.send(&request, stop, &mut |piece| {
        if start.len() < 500 {
            start.extend_from_slice(&piece[..piece.len().min(500 - start.len())]);
        }
        for data in reader.push(piece) {
            done = done || data == "[DONE]";
            if done || failed.is_some() {
                break;
            }
            failed = push(&data).err();
        }
    });
    if stop.load(Ordering::Relaxed) {
        return Err("Stopped.".to_string());
    }
    if let Some(e) = failed {
        return Err(e);
    }
    let status = status?;
    if !(200..300).contains(&status) {
        return Err(format!("{status}: {}", String::from_utf8_lossy(&start)));
    }
    match reader.end().filter(|d| !done && d != "[DONE]") {
        Some(data) => push(&data),
        None => Ok(()),
    }
}

/// The headers of an OpenAI-compatible cloud call; `said` is each message's role and content.
pub(super) fn openai_call_headers(base: &str, said: &[(&str, &str)], key: Option<&str>) -> Vec<(String, String)> {
    let mut headers: Vec<(String, String)> = openai_headers(base, &[], key).into_iter().collect();
    // Some services' gateways refuse a request that names no program.
    if !headers.iter().any(|(name, _)| name == "user-agent") {
        headers.push(("user-agent".to_string(), "KesherAI/1.0".to_string()));
    }
    if host_of(base).is_some_and(|h| h == "opencode.ai" || h.ends_with(".opencode.ai")) {
        let said: Vec<(&str, Value)> = said.iter().map(|(role, content)| (*role, Value::text(*content))).collect();
        let said: Vec<(&str, &Value)> = said.iter().map(|(role, content)| (*role, content)).collect();
        headers.push(("x-opencode-session".to_string(), conversation_key(&said)));
    }
    headers
}

/// The headers of an Anthropic call.
pub(super) fn anthropic_headers(key: &str) -> Vec<(String, String)> {
    let headers = [("x-api-key", key), ("anthropic-version", API_VERSION), ("content-type", "application/json"), ("user-agent", "KesherAI/1.0")];
    headers.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect()
}

/// The model of one run.
pub struct CloudModel<'a> {
    /// Asked before every call.
    pub turn: &'a Turn,
    /// The connection, from the settings.
    pub upstream: Upstream,
    /// Set by the app before each step.
    pub template: std::sync::Arc<std::sync::Mutex<Option<Template>>>,
    /// Hands over the answer's text as it comes.
    pub delta: &'a dyn Fn(&str),
}

impl CloudModel<'_> {
    /// Asks the app about this call: the messages it lets it carry, and its answer (the key and, for Anthropic, the
    /// model and the cache settings).
    fn allowed(&self, asked: &ToolChatRequest) -> Result<(Vec<AgentMessage>, Value), String> {
        let messages = Value::Arr(asked.messages.iter().map(Wire::to_value).collect());
        let tools = Value::Arr(asked.tools.iter().map(|t| Value::text(&t.name)).collect());
        let answer = self.turn.ask(Value::Obj(vec![("kind".to_string(), Value::text("send")), ("messages".to_string(), messages), ("tools".to_string(), tools)]))?;
        let messages = list(&answer, "messages").map_err(|_| "the app did not let this be sent")?;
        Ok((messages, answer))
    }

    fn openai(&self, asked: &ToolChatRequest, key: Option<&str>, stop: &AtomicBool, say: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let base = &self.upstream.base;
        let said: Vec<(&str, &str)> = asked.messages.iter().map(|m| (m.role.as_str(), m.content.as_str())).collect();
        let headers = openai_call_headers(base, &said, key);
        let request = HttpRequest { method: "POST", url: format!("{base}/chat/completions"), headers, body: openai_request::tool_body(asked, None).into_bytes() };
        let mut turn = openai_stream::ToolTurn::new(None);
        stream_cloud(request, stop, &mut |data| turn.push(data, say))?;
        turn.finish(true, !asked.tools.is_empty(), &mut new_id, say)
    }

    fn anthropic(&self, asked: &ToolChatRequest, answer: &Value, stop: &AtomicBool, say: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let key = answer.get("key").and_then(Value::as_str).ok_or("the app gave no key")?;
        let model = answer.get("model").and_then(Value::as_str).unwrap_or(&asked.provider_model_id);
        let ttl = if answer.get("ttl").and_then(Value::as_str) == Some("1h") { TtlMode::Long } else { TtlMode::Short };
        let default = Settings::default();
        let settings = Settings {
            default_max_tokens: answer.get("defaultMaxTokens").and_then(Value::as_f64).unwrap_or(default.default_max_tokens),
            prompt_cache: answer.get("promptCache").map_or(default.prompt_cache, |v| *v == Value::Bool(true)),
        };
        let headers = anthropic_headers(key);
        let body = anthropic_request::tool_body(asked, model, &settings, ttl, false).into_bytes();
        let request = HttpRequest { method: "POST", url: format!("{}/messages", self.upstream.base), headers, body };
        let mut turn = anthropic_stream::ToolTurn::default();
        stream_cloud(request, stop, &mut |data| turn.push(data, say))?;
        Ok(turn.finish())
    }
}

impl ModelTurn for CloudModel<'_> {
    fn turn(&mut self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let mut asked = asked(&self.template, request)?;
        let (messages, answer) = self.allowed(&asked)?;
        asked.messages = messages;
        let delta = self.delta;
        let mut say = |t: &str| {
            delta(t);
            on_text(t);
        };
        if self.upstream.anthropic {
            self.anthropic(&asked, &answer, stop, &mut say)
        } else {
            self.openai(&asked, answer.get("key").and_then(Value::as_str), stop, &mut say)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_comes_from_the_settings_only() {
        let app = std::env::temp_dir().join(format!("kesher-turns-cloud-{}", std::process::id()));
        std::fs::create_dir_all(&app).unwrap();
        let entry = |id: &str, kind: &str, url: &str, more: &str| format!(r#"{{"id":"{id}","type":"{kind}","baseUrl":"{url}"{more}}}"#);
        let providers = [
            entry("a", "openai-compatible", "https://api.example.com/v1/", ""),
            entry("local", "openai-compatible", "http://127.0.0.1:4000/v1", ""),
            entry("plain", "openai-compatible", "http://api.example.com/v1", ""),
            entry("own", "openai-compatible", "https://api.example.com/v1", r#","options":{"headers":{"x":"1"}}"#),
            entry("other", "comfyui", "https://api.example.com/v1", ""),
            entry("claude", "anthropic", "https://relay.example.com/v1", ""),
            r#"{"id":"anthropic","type":"anthropic"}"#.to_string(),
            entry("user", "openai-compatible", "https://u@api.example.com/v1", ""),
        ];
        std::fs::write(app.join("config.json"), format!(r#"{{"providers":[{}]}}"#, providers.join(","))).unwrap();
        let found = |id: &str| upstream_of(&app, id).map(|u| (u.base, u.anthropic));
        assert_eq!(found("a"), Some(("https://api.example.com/v1".into(), false)));
        assert_eq!(found("local"), Some(("http://127.0.0.1:4000/v1".into(), false)));
        assert_eq!(found("claude"), Some(("https://relay.example.com/v1".into(), true)));
        assert_eq!(found("anthropic"), Some(("https://api.anthropic.com/v1".into(), true)));
        for id in ["plain", "own", "other", "user", "missing", "../a"] {
            assert_eq!(found(id), None, "{id}");
        }
        std::fs::remove_dir_all(&app).unwrap();
    }
}
