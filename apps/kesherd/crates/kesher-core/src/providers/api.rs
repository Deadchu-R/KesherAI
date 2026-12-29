//! Interfaces of the model providers (packages/providers/src/provider.ts): the settings, the requests, the streamed
//! events, the [`Provider`] trait and the [`Transport`] it sends through, each with a fake for tests. Messages and tool
//! calls are those of [`crate::agent::api`]. Pictures and videos are not here. Change the types together with the
//! TypeScript.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::agent::api::{AgentMessage, JsonSchema, ModelReply, Role, ToolSpec, Usage};
use crate::json::{Value, Wire};
use crate::{record, string_union};

/// A key. It is never printed by `Debug`.
#[derive(Clone, PartialEq)]
pub struct Secret(pub String);

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(…)")
    }
}

impl Wire for Secret {
    fn from_value(value: &Value) -> Option<Self> {
        String::from_value(value).map(Secret)
    }
    fn to_value(&self) -> Value {
        Value::text(&self.0)
    }
}

string_union! {
    /// Where a provider's models run.
    Location { Local => "local", Server => "server", Cloud => "cloud", }
}

string_union! {
    /// How much a local model thinks.
    Thinking { Off => "off", Low => "low", High => "high", }
}

string_union! {
    /// Which agent asks, so each keeps its own slot.
    SlotKind { Main => "main", Helper => "helper", Other => "other", }
}

record! {
    /// One provider's settings, as the config file stores them.
    ProviderConfig {
        id: String => "id",
        kind: String => "type",
        name: Option<String> => "name",
        base_url: Option<String> => "baseUrl",
        api_key: Option<Secret> => "apiKey",
        location: Option<Location> => "location",
        options: Option<Value> => "options",
    }
}

record! {
    /// What a provider can do.
    Capabilities {
        chat: Option<bool> => "chat",
        image: Option<bool> => "image",
        tools: Option<bool> => "tools",
        video: Option<bool> => "video",
    }
}

record! {
    /// A model as the rest of the app sees it.
    ModelInfo {
        id: String => "id",
        provider_id: String => "providerId",
        provider_model_id: String => "providerModelId",
        name: String => "name",
        category: String => "category",
        location: Location => "location",
        details: Option<Value> => "details",
        privacy: Option<Value> => "privacy",
    }
}

record! {
    /// One plain chat message.
    ChatMessage { role: Role => "role", content: String => "content", tool_call_id: Option<String> => "toolCallId", }
}

record! {
    /// A chat completion to stream.
    ChatRequest {
        provider_model_id: String => "providerModelId",
        messages: Vec<ChatMessage> => "messages",
        temperature: Option<f64> => "temperature",
        max_tokens: Option<f64> => "maxTokens",
        thinking: Option<Thinking> => "thinking",
    }
}

record! {
    /// One model turn that may call tools. Each entry of `logitBias` is a `[text, bias]` pair.
    ToolChatRequest {
        provider_model_id: String => "providerModelId",
        messages: Vec<AgentMessage> => "messages",
        tools: Vec<ToolSpec> => "tools",
        temperature: Option<f64> => "temperature",
        top_p: Option<f64> => "topP",
        top_k: Option<f64> => "topK",
        min_p: Option<f64> => "minP",
        presence_penalty: Option<f64> => "presencePenalty",
        stop: Option<Vec<String>> => "stop",
        max_tokens: Option<f64> => "maxTokens",
        logit_bias: Option<Value> => "logitBias",
        slot_kind: Option<SlotKind> => "slotKind",
        thinking: Option<Thinking> => "thinking",
        json_schema: Option<JsonSchema> => "jsonSchema",
        thinking_budget: Option<f64> => "thinkingBudget",
    }
}

/// The finished turn: the same shape the agent loop reads.
pub type ToolChatResult = ModelReply;

/// One event of a streamed chat answer.
#[derive(Debug, Clone, PartialEq)]
pub enum StreamEvent {
    /// Text of the answer.
    Delta(String),
    /// The model's thinking.
    Reasoning(String),
    /// The end, with the tokens used when the server says.
    Done(Option<Usage>),
    /// It failed.
    Error(String),
}

impl Wire for StreamEvent {
    fn from_value(value: &Value) -> Option<Self> {
        let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string);
        Some(match value.get("type")?.as_str()? {
            "delta" => StreamEvent::Delta(text("text")?),
            "reasoning" => StreamEvent::Reasoning(text("text")?),
            "done" => StreamEvent::Done(match value.get("usage") {
                Some(u) => Some(Usage::from_value(u)?),
                None => None,
            }),
            "error" => StreamEvent::Error(text("message")?),
            _ => return None,
        })
    }
    fn to_value(&self) -> Value {
        let (kind, member) = match self {
            StreamEvent::Delta(t) => ("delta", Some(("text", Value::text(t)))),
            StreamEvent::Reasoning(t) => ("reasoning", Some(("text", Value::text(t)))),
            StreamEvent::Done(u) => ("done", u.as_ref().map(|u| ("usage", u.to_value()))),
            StreamEvent::Error(m) => ("error", Some(("message", Value::text(m)))),
        };
        let mut members = vec![("type".to_string(), Value::text(kind))];
        members.extend(member.map(|(k, v)| (k.to_string(), v)));
        Value::Obj(members)
    }
}

/// A source of models. Every call ends early when `stop` is set.
pub trait Provider {
    /// The id of its settings.
    fn id(&self) -> &str;
    /// Where its models run.
    fn location(&self) -> Location;
    /// What it can do.
    fn capabilities(&self) -> Capabilities;
    /// Whether the server answers.
    fn check_health(&mut self, stop: &AtomicBool) -> bool;
    /// The models it serves now.
    fn list_models(&mut self, stop: &AtomicBool) -> Result<Vec<ModelInfo>, String>;
    /// Streams a chat answer, ending with one `Done` or `Error` event.
    fn chat(&mut self, request: &ChatRequest, stop: &AtomicBool, on_event: &mut dyn FnMut(StreamEvent));
    /// Runs one turn that may call tools, handing text to `on_text` as it comes.
    fn chat_with_tools(&mut self, request: &ToolChatRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ToolChatResult, String>;
}

/// A request to a model server.
#[derive(Clone, PartialEq)]
pub struct HttpRequest {
    /// `GET` or `POST`.
    pub method: &'static str,
    /// The whole address.
    pub url: String,
    /// Its headers (they may hold a key).
    pub headers: Vec<(String, String)>,
    /// The body, else empty.
    pub body: Vec<u8>,
}

// No derive: a header or the address may hold a key.
impl std::fmt::Debug for HttpRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "HttpRequest {{ method: {}, body: {} bytes }}", self.method, self.body.len())
    }
}

/// Sends a request and hands the answer's body over in pieces, so it can be read as it streams.
pub trait Transport {
    /// The answer's status; the error is that no answer came. The body goes to `on_bytes`.
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String>;

    /// The rate-limit headers of the last answer (`retry-after`, `ratelimit-*`, `x-ratelimit-*`), lower-case names.
    /// None for a transport that does not keep them.
    fn rate_headers(&self) -> Vec<(String, String)> {
        Vec::new()
    }
}

/// Answers from a script and records what was sent.
#[derive(Debug, Default)]
pub struct FakeTransport {
    /// The next answers: a status and the pieces of the body.
    pub answers: VecDeque<(u16, Vec<Vec<u8>>)>,
    /// What was sent.
    pub sent: Vec<HttpRequest>,
}

impl Transport for FakeTransport {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        if stop.load(Ordering::Relaxed) {
            return Err("stopped".to_string());
        }
        self.sent.push(request.clone());
        let (status, pieces) = self.answers.pop_front().ok_or("no answer was scripted")?;
        pieces.iter().for_each(|p| on_bytes(p));
        Ok(status)
    }
}

/// A provider with scripted turns.
#[derive(Debug, Default)]
pub struct FakeProvider {
    /// What `list_models` answers.
    pub models: Vec<ModelInfo>,
    /// The next chat answers; with none left a chat ends with an error.
    pub chats: VecDeque<Vec<StreamEvent>>,
    /// The next tool turns.
    pub turns: VecDeque<ToolChatResult>,
}

impl Provider for FakeProvider {
    fn id(&self) -> &str {
        "fake"
    }
    fn location(&self) -> Location {
        Location::Local
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities { chat: Some(true), image: None, tools: Some(true), video: None }
    }
    fn check_health(&mut self, _stop: &AtomicBool) -> bool {
        true
    }
    fn list_models(&mut self, _stop: &AtomicBool) -> Result<Vec<ModelInfo>, String> {
        Ok(self.models.clone())
    }
    fn chat(&mut self, _request: &ChatRequest, _stop: &AtomicBool, on_event: &mut dyn FnMut(StreamEvent)) {
        let events = self.chats.pop_front().unwrap_or_else(|| vec![StreamEvent::Error("no answer was scripted".to_string())]);
        events.into_iter().for_each(on_event);
    }
    fn chat_with_tools(&mut self, _request: &ToolChatRequest, _stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ToolChatResult, String> {
        let reply = self.turns.pop_front().ok_or("no reply was scripted")?;
        on_text(&reply.text);
        Ok(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::test_lines::round_trip;

    const FIXTURES: &str = include_str!("../../tests/fixtures/providers.jsonl");

    #[test]
    fn typescript_values_round_trip() {
        round_trip::<ProviderConfig>(FIXTURES, "ProviderConfig");
        round_trip::<Capabilities>(FIXTURES, "ProviderCapabilities");
        round_trip::<ModelInfo>(FIXTURES, "ModelInfo");
        round_trip::<ChatRequest>(FIXTURES, "ProviderChatRequest");
        round_trip::<ToolChatRequest>(FIXTURES, "ProviderToolChatRequest");
        round_trip::<ToolChatResult>(FIXTURES, "ProviderToolChatResult");
        round_trip::<StreamEvent>(FIXTURES, "ChatStreamEvent");
    }

    #[test]
    fn keys_are_not_printed() {
        let config = ProviderConfig::from_value(&Value::parse(r#"{"id":"a","type":"t","apiKey":"made-up-key"}"#).unwrap()).unwrap();
        let request = HttpRequest { method: "GET", url: "http://x/?key=made-up-key".into(), headers: vec![("authorization".into(), "made-up-key".into())], body: vec![] };
        assert!(!format!("{config:?}{request:?}").contains("made-up-key"));
    }

    #[test]
    fn the_fakes_behave() {
        let stop = AtomicBool::new(false);
        let mut transport = FakeTransport::default();
        transport.answers.push_back((200, vec![b"da".to_vec(), b"ta".to_vec()]));
        let request = HttpRequest { method: "GET", url: "http://127.0.0.1/".into(), headers: vec![], body: vec![] };
        let mut body = Vec::new();
        assert_eq!(transport.send(&request, &stop, &mut |b| body.extend_from_slice(b)), Ok(200));
        assert_eq!((body.as_slice(), transport.sent.len()), (&b"data"[..], 1));
        assert!(transport.send(&request, &stop, &mut |_| {}).is_err());

        let mut provider = FakeProvider::default();
        let chat = ChatRequest { provider_model_id: "m".into(), messages: vec![], temperature: None, max_tokens: None, thinking: None };
        let mut events = Vec::new();
        provider.chat(&chat, &stop, &mut |e| events.push(e));
        assert!(matches!(events.as_slice(), [StreamEvent::Error(_)]));
        assert!(provider.check_health(&stop) && provider.list_models(&stop).unwrap().is_empty());
    }
}
