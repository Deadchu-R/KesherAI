//! K48, the OpenAI and Anthropic compatible API (routes/openai.ts, routes/anthropic.ts): the request and answer shapes,
//! as a library. The routes run a model turn and check the app's keys, so they stay in TypeScript until the live owner
//! and the model registry are kesherd's; the app does not ask for anything here yet.
#![allow(dead_code)] // the app does not call it yet

use crate::agent::api::{AgentMessage, Image, ModelReply, Role, ToolCall, ToolSpec, Usage};
use crate::agent_rules::js_space;
use crate::json::{Value, Wire};

use super::Route;

pub(super) static ROUTES: &[Route] = &[];

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn s(text: impl Into<String>) -> Value {
    Value::Str(text.into())
}

fn n(x: f64) -> Value {
    Value::number(x)
}

fn items(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn text_member<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

fn empty_schema() -> Value {
    obj(vec![("type", s("object")), ("properties", obj(vec![]))])
}

fn parts_text(parts: &[Value], join: &str) -> String {
    parts.iter().map(|p| text_member(p, "text").unwrap_or("")).collect::<Vec<_>>().join(join)
}

/// `textOf`: a message's `content` as one string.
pub(super) fn text_of(content: Option<&Value>) -> String {
    match content {
        Some(Value::Str(t)) => t.clone(),
        other => parts_text(items(other), ""),
    }
}

/// The picture of a `data:<type>;base64,<data>` URL.
fn data_url(url: &str) -> Option<Image> {
    let (mime, data) = url.strip_prefix("data:")?.split_once(";base64,")?;
    let mime_ok = !mime.is_empty() && mime.chars().all(|c| c.is_ascii_alphanumeric() || "_/+.-".contains(c));
    let data_ok = !data.is_empty() && !data.contains(['\n', '\r', '\u{2028}', '\u{2029}']);
    (mime_ok && data_ok).then(|| Image { mime_type: mime.to_string(), data: data.to_string() })
}

/// An OpenAI message's role; `None` for one KesherAI does not have.
fn role(name: Option<&str>) -> Option<Role> {
    Role::from_value(&s(name?))
}

fn message(role: Role, content: String) -> AgentMessage {
    AgentMessage { role, content, tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }
}

/// `fromOpenAIMessages`. `None` when a role is not one of the four (the app then answers).
pub(super) fn from_openai_messages(messages: &[Value]) -> Option<Vec<AgentMessage>> {
    messages
        .iter()
        .map(|m| {
            let role = role(text_member(m, "role"))?;
            let mut out = message(role, text_of(m.get("content")));
            let images: Vec<Image> = items(m.get("content"))
                .iter()
                .filter(|p| text_member(p, "type") == Some("image_url"))
                .filter_map(|p| data_url(text_member(p.get("image_url")?, "url")?))
                .collect();
            out.images = (!images.is_empty()).then_some(images);
            if role == Role::Tool {
                out.tool_call_id = Some(text_member(m, "tool_call_id").unwrap_or("").to_string());
                out.tool_name = text_member(m, "name").filter(|t| !t.is_empty()).map(str::to_string);
            }
            let calls = items(m.get("tool_calls"));
            if role == Role::Assistant && !calls.is_empty() {
                out.tool_calls = Some(
                    calls
                        .iter()
                        .enumerate()
                        .map(|(i, call)| {
                            let function = call.get("function");
                            let raw = function.and_then(|f| text_member(f, "arguments")).filter(|t| !t.is_empty()).unwrap_or("{}");
                            let arguments = Value::parse(raw).filter(|v| matches!(v, Value::Obj(_))).unwrap_or_else(|| obj(vec![]));
                            ToolCall {
                                id: text_member(call, "id").filter(|t| !t.is_empty()).map_or_else(|| format!("call_{i}"), str::to_string),
                                name: function.and_then(|f| text_member(f, "name")).unwrap_or("").to_string(),
                                arguments,
                            }
                        })
                        .collect(),
                );
            }
            Some(out)
        })
        .collect()
}

/// The messages of a plain (no tools) turn: tool results left out, content as text.
pub(super) fn plain_messages(messages: &[Value]) -> Value {
    Value::Arr(
        messages
            .iter()
            .filter(|m| text_member(m, "role") != Some("tool"))
            .map(|m| obj(vec![("role", s(text_member(m, "role").unwrap_or(""))), ("content", s(text_of(m.get("content"))))]))
            .collect(),
    )
}

fn spec(name: &str, description: Option<&str>, schema: Option<&Value>) -> ToolSpec {
    let input_schema = schema.filter(|v| **v != Value::Null).cloned().unwrap_or_else(empty_schema);
    ToolSpec { name: name.to_string(), description: description.unwrap_or("").to_string(), input_schema, defer_loading: None }
}

/// `toolSpecs` of routes/openai.ts.
pub(super) fn openai_tools(tools: Option<&Value>) -> Vec<ToolSpec> {
    items(tools)
        .iter()
        .filter_map(|t| {
            let f = t.get("function")?;
            let name = text_member(f, "name").filter(|t| !t.is_empty())?;
            Some(spec(name, text_member(f, "description"), f.get("parameters")))
        })
        .collect()
}

/// `toolsOf` of routes/anthropic.ts: the web search tools of the API are left out.
pub(super) fn anthropic_tools(tools: Option<&Value>) -> Vec<ToolSpec> {
    items(tools)
        .iter()
        .filter(|t| !text_member(t, "type").is_some_and(|k| k.starts_with("web_search")))
        .filter_map(|t| {
            let name = text_member(t, "name").filter(|t| !t.is_empty())?;
            Some(spec(name, text_member(t, "description"), t.get("input_schema")))
        })
        .collect()
}

/// `toAgentMessages`: an Anthropic request's `system` and `messages`. `None` for a role that is not one of the four.
pub(super) fn to_agent_messages(body: &Value) -> Option<Vec<AgentMessage>> {
    let mut out = Vec::new();
    let system = match body.get("system") {
        Some(Value::Str(t)) => t.clone(),
        other => parts_text(items(other), "\n\n"),
    };
    if !system.chars().all(js_space) {
        out.push(message(Role::System, system));
    }
    for m in items(body.get("messages")) {
        let role = role(text_member(m, "role"))?;
        if let Some(t) = text_member(m, "content") {
            out.push(message(role, t.to_string()));
            continue;
        }
        let (mut texts, mut images, mut calls) = (Vec::new(), Vec::new(), Vec::new());
        for b in items(m.get("content")) {
            match text_member(b, "type") {
                Some("text") => texts.push(text_member(b, "text").unwrap_or("undefined")),
                Some("image") => {
                    let source = b.get("source")?;
                    if let (Some("base64"), Some(data)) = (text_member(source, "type"), text_member(source, "data").filter(|d| !d.is_empty())) {
                        let mime = text_member(source, "media_type").unwrap_or("image/png");
                        images.push(Image { mime_type: mime.to_string(), data: data.to_string() });
                    }
                }
                Some("tool_use") => calls.push(ToolCall {
                    id: text_member(b, "id")?.to_string(),
                    name: text_member(b, "name")?.to_string(),
                    arguments: b.get("input").filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| obj(vec![])),
                }),
                Some("tool_result") => {
                    let content = match b.get("content") {
                        Some(Value::Str(t)) => t.clone(),
                        other => parts_text(items(other), "\n"),
                    };
                    let failed = b.get("is_error") == Some(&Value::Bool(true));
                    let mut result = message(Role::Tool, if failed { format!("Error: {content}") } else { content });
                    result.tool_call_id = Some(text_member(b, "tool_use_id")?.to_string());
                    out.push(result);
                }
                _ => {}
            }
        }
        if !texts.is_empty() || !images.is_empty() || !calls.is_empty() {
            let mut said = message(role, texts.join("\n"));
            said.images = (!images.is_empty()).then_some(images);
            said.tool_calls = (!calls.is_empty()).then_some(calls);
            out.push(said);
        }
    }
    // Tool results name their tool (some models need it).
    let names: Vec<(String, String)> = out.iter().flat_map(|m| m.tool_calls.iter().flatten()).map(|c| (c.id.clone(), c.name.clone())).collect();
    for m in out.iter_mut().filter(|m| m.role == Role::Tool) {
        let id = m.tool_call_id.as_deref().filter(|id| !id.is_empty());
        m.tool_name = id.and_then(|id| names.iter().rev().find(|(i, _)| i == id)).map(|(_, name)| name.clone());
    }
    Some(out)
}

/// The rough token count of `count_tokens`: a quarter of the characters, 6000 for each picture.
pub(super) fn estimate(messages: &[AgentMessage], tools: &[ToolSpec]) -> f64 {
    let said: usize = messages.iter().map(|m| units(&m.content) + m.images.as_ref().map_or(0, Vec::len) * 6000).sum();
    let tools = Value::Arr(tools.iter().map(Wire::to_value).collect()).write();
    ((said + units(&tools)) as f64 / 4.0).ceil()
}

/// Text without its `<think>…</think>` parts and the spaces after each.
pub(super) fn without_think(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(open) = rest.find("<think>") {
        let Some(close) = rest[open + 7..].find("</think>") else { break };
        out.push_str(&rest[..open]);
        rest = rest[open + 7 + close + 8..].trim_start_matches(js_space);
    }
    out.push_str(rest);
    out
}

fn tool_use_id(id: &str) -> String {
    if id.starts_with("toolu_") {
        id.to_string()
    } else {
        format!("toolu_{id}")
    }
}

fn stop_reason(calls: &[ToolCall]) -> Value {
    s(if calls.is_empty() { "end_turn" } else { "tool_use" })
}

/// The answer of `/v1/messages` without streaming. `input` is [`estimate`]'s, for a model that reports no usage.
pub(super) fn anthropic_message(id: &str, model: &str, reply: &ModelReply, input: f64) -> Value {
    let text = without_think(&reply.text);
    let mut content = Vec::new();
    if !text.is_empty() {
        content.push(obj(vec![("type", s("text")), ("text", s(&text))]));
    }
    for c in &reply.tool_calls {
        content.push(obj(vec![("type", s("tool_use")), ("id", s(tool_use_id(&c.id))), ("name", s(&c.name)), ("input", c.arguments.clone())]));
    }
    let usage = reply.usage.as_ref();
    obj(vec![
        ("id", s(id)),
        ("type", s("message")),
        ("role", s("assistant")),
        ("model", s(model)),
        ("content", Value::Arr(content)),
        ("stop_reason", stop_reason(&reply.tool_calls)),
        ("stop_sequence", Value::Null),
        (
            "usage",
            obj(vec![
                ("input_tokens", n(usage.and_then(|u| u.input_tokens).unwrap_or(input))),
                ("output_tokens", n(usage.and_then(|u| u.output_tokens).unwrap_or_else(|| (units(&text) as f64 / 4.0).ceil()))),
            ]),
        ),
    ])
}

/// An error in Anthropic's shape.
pub(super) fn anthropic_error(kind: &str, text: &str) -> Value {
    obj(vec![("type", s("error")), ("error", obj(vec![("type", s(kind)), ("message", s(text))]))])
}

fn event(name: &str, data: Vec<(&str, Value)>) -> String {
    let mut members = vec![("type", s(name))];
    members.extend(data);
    format!("event: {name}\ndata: {}\n\n", obj(members).write())
}

/// The server-sent events of one streamed `/v1/messages` answer: [`Self::start`], [`Self::text`] for every piece, then
/// [`Self::finish`] or [`Self::fail`]. A `<think>` part at the start is left out.
#[derive(Default)]
pub(super) struct AnthropicStream {
    raw: String,
    /// UTF-16 units of the visible text already sent, as the TypeScript counts them.
    shown: usize,
    open: bool,
    index: i32,
    out: usize,
}

impl AnthropicStream {
    pub(super) fn start(id: &str, model: &str, input: f64) -> (Self, String) {
        let message = obj(vec![
            ("id", s(id)),
            ("type", s("message")),
            ("role", s("assistant")),
            ("model", s(model)),
            ("content", Value::Arr(vec![])),
            ("stop_reason", Value::Null),
            ("stop_sequence", Value::Null),
            ("usage", obj(vec![("input_tokens", n(input)), ("output_tokens", n(0.0))])),
        ]);
        (Self { index: -1, ..Self::default() }, event("message_start", vec![("message", message)]))
    }

    pub(super) fn text(&mut self, piece: &str) -> String {
        self.raw.push_str(piece);
        self.flush()
    }

    fn flush(&mut self) -> String {
        let visible = without_think(&self.raw);
        if visible.trim_start_matches(js_space).starts_with("<think>") && !self.raw.contains("</think>") {
            return String::new();
        }
        let all: Vec<u16> = visible.encode_utf16().collect();
        let delta = all.get(self.shown..).unwrap_or(&[]);
        if delta.is_empty() {
            return String::new();
        }
        let mut sent = String::new();
        if !self.open {
            self.index += 1;
            self.open = true;
            let block = obj(vec![("type", s("text")), ("text", s(""))]);
            sent.push_str(&event("content_block_start", vec![("index", n(self.index.into())), ("content_block", block)]));
        }
        let piece = obj(vec![("type", s("text_delta")), ("text", s(String::from_utf16_lossy(delta)))]);
        sent.push_str(&event("content_block_delta", vec![("index", n(self.index.into())), ("delta", piece)]));
        self.shown += delta.len();
        self.out += delta.len();
        sent
    }

    pub(super) fn finish(mut self, reply: &ModelReply) -> String {
        let mut sent = String::new();
        if self.raw.is_empty() && !reply.text.is_empty() {
            sent = self.text(&reply.text);
        }
        if self.open {
            sent.push_str(&event("content_block_stop", vec![("index", n(self.index.into()))]));
        }
        for c in &reply.tool_calls {
            self.index += 1;
            let index = || n(self.index.into());
            let block = obj(vec![("type", s("tool_use")), ("id", s(tool_use_id(&c.id))), ("name", s(&c.name)), ("input", obj(vec![]))]);
            sent.push_str(&event("content_block_start", vec![("index", index()), ("content_block", block)]));
            let delta = obj(vec![("type", s("input_json_delta")), ("partial_json", s(c.arguments.write()))]);
            sent.push_str(&event("content_block_delta", vec![("index", index()), ("delta", delta)]));
            sent.push_str(&event("content_block_stop", vec![("index", index())]));
        }
        let used = reply.usage.as_ref().and_then(|u| u.output_tokens).unwrap_or_else(|| (self.out as f64 / 4.0).ceil());
        let delta = obj(vec![("stop_reason", stop_reason(&reply.tool_calls)), ("stop_sequence", Value::Null)]);
        sent.push_str(&event("message_delta", vec![("delta", delta), ("usage", obj(vec![("output_tokens", n(used))]))]));
        sent.push_str(&event("message_stop", vec![]));
        sent
    }

    pub(super) fn fail(self, text: &str) -> String {
        event("error", vec![("error", obj(vec![("type", s("api_error")), ("message", s(text))]))])
    }
}

/// One `data:` line of an OpenAI stream.
pub(super) fn openai_event(data: &Value) -> String {
    format!("data: {}\n\n", data.write())
}

/// The end of an OpenAI stream.
pub(super) const OPENAI_DONE: &str = "data: [DONE]\n\n";

fn openai_usage(usage: Option<&Usage>) -> Value {
    let input = usage.and_then(|u| u.input_tokens).unwrap_or(0.0);
    let output = usage.and_then(|u| u.output_tokens).unwrap_or(0.0);
    obj(vec![("prompt_tokens", n(input)), ("completion_tokens", n(output)), ("total_tokens", n(input + output))])
}

fn openai_calls(calls: &[ToolCall]) -> Value {
    Value::Arr(
        calls
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let function = obj(vec![("name", s(&c.name)), ("arguments", s(c.arguments.write()))]);
                obj(vec![("index", n(i as f64)), ("id", s(&c.id)), ("type", s("function")), ("function", function)])
            })
            .collect(),
    )
}

/// What every chunk and answer of one chat completion carries.
pub(super) struct Completion<'a> {
    pub id: &'a str,
    pub created: f64,
    pub model: &'a str,
}

impl Completion<'_> {
    fn head(&self, object: &str, choice: Value) -> Vec<(&'static str, Value)> {
        vec![("id", s(self.id)), ("object", s(object)), ("created", n(self.created)), ("model", s(self.model)), ("choices", Value::Arr(vec![choice]))]
    }

    /// One `chat.completion.chunk`; `usage` goes on the last one of a turn with tools.
    pub(super) fn chunk(&self, delta: Value, finish: Option<&str>, usage: Option<&Usage>) -> Value {
        let choice = obj(vec![("index", n(0.0)), ("delta", delta), ("finish_reason", finish.map_or(Value::Null, s))]);
        let mut members = self.head("chat.completion.chunk", choice);
        if let Some(u) = usage {
            members.push(("usage", openai_usage(Some(u))));
        }
        obj(members)
    }

    /// The chunk that carries a turn's tool calls.
    pub(super) fn calls_chunk(&self, calls: &[ToolCall]) -> Value {
        self.chunk(obj(vec![("tool_calls", openai_calls(calls))]), None, None)
    }

    /// The whole answer of a turn with tools.
    pub(super) fn tool_answer(&self, reply: &ModelReply) -> Value {
        let mut said = vec![("role", s("assistant")), ("content", if reply.text.is_empty() { Value::Null } else { s(&reply.text) })];
        if !reply.tool_calls.is_empty() {
            said.push(("tool_calls", openai_calls(&reply.tool_calls)));
        }
        let finish = s(if reply.tool_calls.is_empty() { "stop" } else { "tool_calls" });
        let choice = obj(vec![("index", n(0.0)), ("message", obj(said)), ("finish_reason", finish)]);
        let mut members = self.head("chat.completion", choice);
        members.push(("usage", openai_usage(reply.usage.as_ref())));
        obj(members)
    }

    /// The whole answer of a plain turn.
    pub(super) fn text_answer(&self, text: &str, usage: Option<&Usage>) -> Value {
        let said = obj(vec![("role", s("assistant")), ("content", s(text))]);
        let choice = obj(vec![("index", n(0.0)), ("message", said), ("finish_reason", s("stop"))]);
        let mut members = self.head("chat.completion", choice);
        members.push(("usage", openai_usage(usage)));
        obj(members)
    }
}

/// `GET /v1/models` from the registry's models (`{ id, name, providerId, category }`): another computer's are left out,
/// and `anthropic` picks the list Anthropic's SDKs read.
pub(super) fn model_list(models: &[Value], anthropic: bool) -> Value {
    let chat = models.iter().filter(|m| {
        !text_member(m, "providerId").unwrap_or("").starts_with("device-") && text_member(m, "category") == Some("chat")
    });
    let member = |m: &Value, k: &str| s(text_member(m, k).unwrap_or(""));
    if anthropic {
        let data: Vec<Value> = chat
            .map(|m| obj(vec![("type", s("model")), ("id", member(m, "id")), ("display_name", member(m, "name")), ("created_at", s("2025-01-01T00:00:00Z"))]))
            .collect();
        let end = |m: Option<&Value>| m.and_then(|m| m.get("id")).cloned().unwrap_or(Value::Null);
        let (first, last) = (end(data.first()), end(data.last()));
        return obj(vec![("data", Value::Arr(data)), ("has_more", Value::Bool(false)), ("first_id", first), ("last_id", last)]);
    }
    let data = chat.map(|m| obj(vec![("id", member(m, "id")), ("object", s("model")), ("created", n(0.0)), ("owned_by", member(m, "providerId"))])).collect();
    obj(vec![("object", s("list")), ("data", Value::Arr(data))])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shapes_are_those_of_the_typescript() {
        let values = |v: &[AgentMessage]| Value::Arr(v.iter().map(Wire::to_value).collect());
        let specs = |v: &[ToolSpec]| Value::Arr(v.iter().map(Wire::to_value).collect());
        let mut count = 0;
        for (function, input, out, line) in super::super::golden(include_str!("../../tests/fixtures/compat-api.jsonl")) {
            count += 1;
            let reply = || ModelReply::from_value(input.get("reply").expect("reply")).expect("a reply");
            let got = match function.as_str() {
                "fromOpenAI" => values(&from_openai_messages(items(input.get("messages"))).expect("roles")),
                "toAgent" => values(&to_agent_messages(&input).expect("roles")),
                "openaiTools" => specs(&openai_tools(input.get("tools"))),
                "count" => {
                    let messages = to_agent_messages(&input).expect("roles");
                    n(estimate(&messages, &anthropic_tools(input.get("tools"))))
                }
                "message" => anthropic_message("msg_1", "m", &reply(), 7.0),
                "stream" => {
                    let (mut stream, mut sent) = AnthropicStream::start("msg_1", "m", 7.0);
                    for piece in items(input.get("pieces")) {
                        sent.push_str(&stream.text(piece.as_str().expect("a piece")));
                    }
                    sent.push_str(&stream.finish(&reply()));
                    s(sent)
                }
                "toolStream" => {
                    let c = Completion { id: "chatcmpl-1", created: 5.0, model: "p/m" };
                    let reply = reply();
                    let mut sent = openai_event(&c.chunk(obj(vec![("role", s("assistant"))]), None, None));
                    if !reply.tool_calls.is_empty() {
                        sent.push_str(&openai_event(&c.calls_chunk(&reply.tool_calls)));
                    }
                    let finish = if reply.tool_calls.is_empty() { "stop" } else { "tool_calls" };
                    sent.push_str(&openai_event(&c.chunk(obj(vec![]), Some(finish), reply.usage.as_ref())));
                    sent.push_str(OPENAI_DONE);
                    s(sent)
                }
                "answers" => {
                    let c = Completion { id: "chatcmpl-1", created: 5.0, model: "p/m" };
                    let reply = reply();
                    Value::Arr(vec![c.tool_answer(&reply), c.text_answer(&reply.text, reply.usage.as_ref())])
                }
                "plain" => plain_messages(items(input.get("messages"))),
                "models" => Value::Arr(vec![model_list(items(input.get("models")), false), model_list(items(input.get("models")), true)]),
                other => panic!("unknown function {other}"),
            };
            // A message's member order is never sent: only the events and answers are compared byte for byte.
            let same = if matches!(function.as_str(), "fromOpenAI" | "toAgent") { super::super::sorted(&got) == super::super::sorted(&out) } else { got.write() == out.write() };
            assert!(same, "{line}\n  rust: {}", got.write());
        }
        assert!(count > 20, "{count}");
    }
}
