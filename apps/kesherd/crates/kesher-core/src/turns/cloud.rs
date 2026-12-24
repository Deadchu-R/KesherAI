//! One turn of a cloud model with an OpenAI-compatible service (openai-compatible.ts `toolTurn`). The address is the one
//! the app's `config.json` has for the connection; a request names only the connection. Before every call kesherd asks
//! the app (`send`) with the very messages it is about to send, and sends what the app answers (its privacy guard's
//! output, with the key the app chose) or nothing. The key is used for that one call and kept nowhere.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use super::model::{asked, new_id, Template};
use super::{item, list, Turn};
use crate::agent::api::{AgentMessage, ModelReply, ModelRequest, ModelTurn};
use crate::json::{Value, Wire};
use crate::net::loopback::Loopback;
use crate::providers::api::{HttpRequest, Transport};
use crate::providers::openai_request::{conversation_key, tool_body};
use crate::providers::openai_stream::ToolTurn;
use crate::providers::registry::{host_of, openai_headers, valid_id};
use crate::providers::stream::SseReader;
use crate::providers::transport::Net;

/// The address of the connection `id` in the app's settings: an OpenAI-compatible one over `https` (or `http` on this
/// computer) with no headers of its own. `None` for anything else, and the app runs the turn itself.
pub fn base_of(app: &Path, id: &str) -> Option<String> {
    if !valid_id(id) {
        return None;
    }
    let config = Value::parse(&std::fs::read_to_string(app.join("config.json")).ok()?)?;
    let Some(Value::Arr(providers)) = config.get("providers") else { return None };
    let entry = providers.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(id))?;
    if entry.get("type").and_then(Value::as_str) != Some("openai-compatible") || entry.get("options").and_then(|o| o.get("headers")).is_some() {
        return None;
    }
    let base = entry.get("baseUrl").and_then(Value::as_str)?.trim_end_matches('/');
    let safe = base.starts_with("https://") || base.starts_with("http://") && Loopback::parse(base).is_ok();
    (safe && !base.contains(['?', '#', '@'])).then(|| base.to_string())
}

/// The model of one run.
pub struct CloudModel<'a> {
    /// Asked before every call.
    pub turn: &'a Turn,
    /// The connection's address, from the settings.
    pub base: String,
    /// Set by the app before each step.
    pub template: std::sync::Arc<std::sync::Mutex<Option<Template>>>,
}

impl CloudModel<'_> {
    /// The messages and the key the app lets this call carry.
    fn allowed(&self, messages: &[AgentMessage]) -> Result<(Vec<AgentMessage>, Option<String>), String> {
        let messages = Value::Arr(messages.iter().map(Wire::to_value).collect());
        let answer = self.turn.ask(Value::Obj(vec![("kind".to_string(), Value::text("send")), ("messages".to_string(), messages)]))?;
        let messages = list(&answer, "messages").map_err(|_| "the app did not let this be sent")?;
        Ok((messages, answer.get("key").and_then(Value::as_str).map(str::to_string)))
    }
}

impl ModelTurn for CloudModel<'_> {
    fn turn(&mut self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let mut asked = asked(&self.template, request)?;
        let (messages, key) = self.allowed(&asked.messages)?;
        asked.messages = messages;
        let body = tool_body(&asked, None);
        let mut headers: Vec<(String, String)> = openai_headers(&self.base, &[], key.as_deref()).into_iter().collect();
        // Some services' gateways refuse a request that names no program.
        if !headers.iter().any(|(name, _)| name == "user-agent") {
            headers.push(("user-agent".to_string(), "KesherAI/1.0".to_string()));
        }
        if host_of(&self.base).is_some_and(|h| h == "opencode.ai" || h.ends_with(".opencode.ai")) {
            let said: Vec<(&str, Value)> = asked.messages.iter().map(|m| (m.role.as_str(), Value::text(&m.content))).collect();
            let said: Vec<(&str, &Value)> = said.iter().map(|(role, content)| (*role, content)).collect();
            headers.push(("x-opencode-session".to_string(), conversation_key(&said)));
        }
        let url = format!("{}/chat/completions", self.base);
        let mut turn = ToolTurn::new(None);
        let mut reader = SseReader::default();
        let turn_of = self.turn;
        let mut say = |t: &str| {
            turn_of.put(item("delta", Value::text(t)));
            on_text(t);
        };
        let (mut failed, mut done, mut start) = (None, false, Vec::new());
        let status = Net::system()?.send(&HttpRequest { method: "POST", url, headers, body: body.into_bytes() }, stop, &mut |piece| {
            if start.len() < 500 {
                start.extend_from_slice(&piece[..piece.len().min(500 - start.len())]);
            }
            for data in reader.push(piece) {
                done = done || data == "[DONE]";
                if done || failed.is_some() {
                    break;
                }
                failed = turn.push(&data, &mut say).err();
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
        if let Some(data) = reader.end().filter(|d| !done && d != "[DONE]") {
            turn.push(&data, &mut say)?;
        }
        turn.finish(true, !asked.tools.is_empty(), &mut new_id, &mut say)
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
            entry("other", "anthropic", "https://api.example.com/v1", ""),
            entry("user", "openai-compatible", "https://u@api.example.com/v1", ""),
        ];
        std::fs::write(app.join("config.json"), format!(r#"{{"providers":[{}]}}"#, providers.join(","))).unwrap();
        assert_eq!(base_of(&app, "a").as_deref(), Some("https://api.example.com/v1"));
        assert_eq!(base_of(&app, "local").as_deref(), Some("http://127.0.0.1:4000/v1"));
        for id in ["plain", "own", "other", "user", "missing", "../a"] {
            assert_eq!(base_of(&app, id), None, "{id}");
        }
        std::fs::remove_dir_all(&app).unwrap();
    }
}
