//! The calls to an OpenAI-compatible server (KS-10): the model list and one turn that may call tools, over a
//! [`Transport`], from the request and answer rules of [`crate::providers::openai_request`] and
//! [`crate::providers::openai_stream`] (packages/providers/src/openai-compatible.ts). `tests/provider_calls.rs` replays
//! the recording of the model connections. A library nothing calls yet.
//!
//! Not as the app: the text is handed on when the answer is whole, because a [`Transport`] tells the status at the
//! end; a turn without its own answer limit sends none (the app may send the limit the model's list states),
//! and pictures a model refuses are not dropped and asked again: the failure goes to the caller.

use std::sync::atomic::AtomicBool;

use crate::agent::api::ModelReply;
use crate::json::{Value, Wire};
use crate::providers::api::{HttpRequest, Location, ModelInfo, ToolChatRequest, Transport};
use crate::providers::openai_request::{conversation_key, tool_body, without_effort, without_limit};
use crate::providers::openai_stream::ToolTurn;
use crate::providers::registry::{host_of, openai_headers};
use crate::providers::stream::SseReader;
use kesher_base::js;

/// The most of a refusal that is kept.
const MAX_REFUSAL: usize = 64 * 1024;

/// A connection's address and what is sent with every call. No `Debug`: it holds a key.
#[derive(Clone, Copy)]
pub struct Endpoint<'a> {
    /// The address up to the API's version.
    pub base_url: &'a str,
    /// The connection's own headers.
    pub headers: &'a [(String, String)],
    /// Its key.
    pub key: Option<&'a str>,
}

/// A call that failed. The message may repeat what the server said, so a caller that shows it redacts it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Failure {
    /// What happened, as sse.ts `fetchOk` words it (without the status text).
    pub message: String,
    /// The status, when the server answered.
    pub status: Option<u16>,
    /// The answer's rate-limit headers.
    pub headers: Vec<(String, String)>,
}

impl Failure {
    fn said(message: impl Into<String>) -> Self {
        Failure { message: message.into(), ..Default::default() }
    }
}

impl Endpoint<'_> {
    fn request(&self, method: &'static str, path: &str, body: String) -> HttpRequest {
        let url = format!("{}{path}", self.base_url.trim_end_matches('/'));
        let headers = openai_headers(self.base_url, self.headers, self.key).into_iter().collect();
        HttpRequest { method, url, headers, body: body.into_bytes() }
    }
}

/// Sends once. A status that is not 2xx is a failure with the answer's start; `on_bytes` gets only a good answer.
fn send(transport: &mut dyn Transport, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<(), Failure> {
    // The transport tells the status at the end, so the body is held until then.
    let mut body = Vec::new();
    let status = transport.send(request, stop, &mut |piece| body.extend_from_slice(piece)).map_err(Failure::said)?;
    if !(200..300).contains(&status) {
        return Err(refused(transport, request, status, &body[..body.len().min(MAX_REFUSAL)]));
    }
    on_bytes(&body);
    Ok(())
}

/// [`send`] with each piece handed on as it arrives. The status is known only at the end: a refusal's body has no
/// event lines, so a reader of events takes nothing from it.
fn send_live(transport: &mut dyn Transport, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<(), Failure> {
    let mut start = Vec::new();
    let status = transport
        .send(request, stop, &mut |piece| {
            start.extend_from_slice(&piece[..piece.len().min(MAX_REFUSAL.saturating_sub(start.len()))]);
            on_bytes(piece);
        })
        .map_err(Failure::said)?;
    if !(200..300).contains(&status) {
        return Err(refused(transport, request, status, &start));
    }
    Ok(())
}

/// The failure of a status that is not 2xx, with the answer's start.
fn refused(transport: &dyn Transport, request: &HttpRequest, status: u16, body: &[u8]) -> Failure {
    let text = String::from_utf8_lossy(body);
    let message = format!("{} {} → {status} : {}", request.method, request.url, js::head(&text, 300));
    Failure { message, status: Some(status), headers: transport.rate_headers() }
}

/// The connection's models (`listModels`).
pub fn list_models(transport: &mut dyn Transport, id: &str, location: Location, endpoint: Endpoint<'_>, stop: &AtomicBool) -> Result<Vec<ModelInfo>, Failure> {
    let mut body = Vec::new();
    send(transport, &endpoint.request("GET", "/models", String::new()), stop, &mut |b| body.extend_from_slice(b))?;
    let json = Value::parse(&String::from_utf8_lossy(&body)).ok_or_else(|| Failure::said("The model list is not JSON."))?;
    let Some(Value::Arr(rows)) = json.get("data") else { return Ok(Vec::new()) };
    Ok(rows
        .iter()
        .filter_map(|row| {
            let model = row.get("id")?.as_str()?;
            let details = row.get("owned_by").and_then(Value::as_str).filter(|o| !o.is_empty()).map(|o| Value::Obj(vec![("ownedBy".to_string(), Value::text(o))]));
            Some(ModelInfo {
                id: format!("{id}/{model}"),
                provider_id: id.to_string(),
                provider_model_id: model.to_string(),
                name: model.to_string(),
                category: if model.to_ascii_lowercase().contains("embed") { "embedding" } else { "chat" }.to_string(),
                location,
                details,
                privacy: None,
            })
        })
        .collect())
}

/// One turn that may call tools. A service that refuses `reasoning_effort` or the answer limit is asked again without.
/// `new_id` names the calls the server left unnamed.
pub fn tool_turn(
    transport: &mut dyn Transport,
    endpoint: Endpoint<'_>,
    request: &ToolChatRequest,
    stop: &AtomicBool,
    new_id: &mut dyn FnMut() -> String,
    on_text: &mut dyn FnMut(&str),
) -> Result<ModelReply, Failure> {
    let mut body = tool_body(request, None);
    let mut left = 3;
    loop {
        let mut call = endpoint.request("POST", "/chat/completions", body.clone());
        if host_of(endpoint.base_url).is_some_and(|h| h == "opencode.ai" || h.ends_with(".opencode.ai")) {
            let written: Vec<Value> = request.messages.iter().map(Wire::to_value).collect();
            let turns: Vec<(&str, &Value)> = written.iter().filter_map(|m| Some((m.get("role")?.as_str()?, m.get("content")?))).collect();
            call.headers.push(("x-opencode-session".to_string(), conversation_key(&turns)));
        }
        let (mut reader, mut turn) = (SseReader::default(), ToolTurn::new(None));
        let (mut done, mut failed) = (false, None);
        // Read as it comes, so the text is handed over while the model writes.
        match send_live(transport, &call, stop, &mut |b| {
            for data in reader.push(b) {
                done |= data == "[DONE]";
                if !done && failed.is_none() {
                    failed = turn.push(&data, on_text).err();
                }
            }
        }) {
            Ok(()) => {
                if let Some(why) = failed {
                    return Err(Failure::said(why));
                }
                let cloud = !crate::providers::registry::is_own_network_url(endpoint.base_url, "");
                return turn.finish(cloud, !request.tools.is_empty(), new_id, on_text).map_err(Failure::said);
            }
            Err(failure) => {
                let status = failure.status.unwrap_or(0);
                let without = (left > 0).then(|| without_effort(status, &failure.message, &body).or_else(|| without_limit(status, &failure.message, &body))).flatten();
                body = without.ok_or(failure)?;
                left -= 1;
            }
        }
    }
}
