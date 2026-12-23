//! Interfaces of the agent loop (packages/agent/src/session.ts and packages/shared/src/agent.ts): the messages a model
//! reads, one model turn, running a tool, where events go and where a run's old files are kept, each with a fake for
//! tests. Change the types together with the TypeScript. The loop itself is later items.

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};

use crate::json::{Nullable, Value, Wire};
use crate::{record, string_union};

record! {
    /// A tool call a model asked for.
    ToolCall { id: String => "id", name: String => "name", arguments: Value => "arguments", }
}

record! {
    /// A picture for the model, base64.
    Image { mime_type: String => "mimeType", data: String => "data", }
}

string_union! {
    /// Who a message is from.
    Role { System => "system", User => "user", Assistant => "assistant", Tool => "tool", }
}

record! {
    /// One message of a conversation, in no provider's own shape.
    AgentMessage {
        role: Role => "role",
        content: String => "content",
        tool_calls: Option<Vec<ToolCall>> => "toolCalls",
        tool_call_id: Option<String> => "toolCallId",
        tool_name: Option<String> => "toolName",
        images: Option<Vec<Image>> => "images",
        original: Option<String> => "original",
    }
}

record! {
    /// A tool as offered to a model. `inputSchema` is JSON Schema.
    ToolSpec {
        name: String => "name",
        description: String => "description",
        input_schema: Value => "inputSchema",
        defer_loading: Option<bool> => "defer_loading",
    }
}

record! {
    /// Tokens one model call used.
    Usage {
        input_tokens: Option<f64> => "inputTokens",
        output_tokens: Option<f64> => "outputTokens",
        cached_tokens: Option<f64> => "cachedTokens",
        cache_write_tokens: Option<f64> => "cacheWriteTokens",
        cache_ttl_ms: Option<f64> => "cacheTtlMs",
    }
}

record! {
    /// One finished model turn.
    ModelReply {
        text: String => "text",
        tool_calls: Vec<ToolCall> => "toolCalls",
        usage: Option<Usage> => "usage",
        truncated: Option<bool> => "truncated",
    }
}

record! {
    /// The one call a retry after broken JSON is held to.
    JsonSchema { name: String => "name", schema: Value => "schema", }
}

record! {
    /// What one model turn is given.
    ModelRequest {
        messages: Vec<AgentMessage> => "messages",
        tools: Vec<ToolSpec> => "tools",
        max_tokens: Option<f64> => "maxTokens",
        json_schema: Option<JsonSchema> => "jsonSchema",
        thinking_budget: Option<f64> => "thinkingBudget",
        temperature: Option<f64> => "temperature",
    }
}

/// One model turn: the conversation and tools in, text and tool calls out.
pub trait ModelTurn {
    /// Runs it, handing text to `on_text` as it comes, until it ends or `stop` is set.
    fn turn(&mut self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String>;
}

record! {
    /// What a tool returns.
    ToolOutput {
        output: String => "output",
        diff: Option<String> => "diff",
        asset_ids: Option<Vec<String>> => "assetIds",
        video_ids: Option<Vec<String>> => "videoIds",
        prompt_used: Option<String> => "promptUsed",
        audio_ids: Option<Vec<String>> => "audioIds",
        files: Option<Vec<String>> => "files",
        cards: Option<Value> => "cards",
        images: Option<Vec<Image>> => "images",
    }
}

/// Runs the tools the model calls.
pub trait ToolRunner {
    /// The tools offered now.
    fn specs(&self) -> Vec<ToolSpec>;
    /// Runs one call; the error is told to the model.
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String>;
}

/// One event of a session. It is carried whole, in the order the TypeScript wrote its members (`type`, its own, then
/// `seq` and `at`), so it is written back byte for byte.
#[derive(Debug, Clone, PartialEq)]
pub struct Event(Value);

impl Event {
    /// An event of this `type` with its own members; `seq` and `at` come after them, as `push` adds them.
    pub fn new(kind: &str, members: Vec<(String, Value)>, seq: u64, at: &str) -> Event {
        let mut all = vec![("type".to_string(), Value::text(kind))];
        all.extend(members);
        all.push(("seq".to_string(), Value::number(seq as f64)));
        all.push(("at".to_string(), Value::text(at)));
        Event(Value::Obj(all))
    }
    /// Its `type`.
    pub fn kind(&self) -> &str {
        self.0.get("type").and_then(Value::as_str).unwrap_or_default()
    }
    /// Its place in the session, from 1 (0: not saved).
    pub fn seq(&self) -> u64 {
        self.0.get("seq").and_then(Value::as_f64).unwrap_or_default() as u64
    }
    /// A member of it.
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.0.get(key)
    }
}

impl Wire for Event {
    fn from_value(value: &Value) -> Option<Self> {
        value.get("type")?.as_str()?;
        value.get("seq")?.as_f64()?;
        value.get("at")?.as_str()?;
        Some(Event(value.clone()))
    }
    fn to_value(&self) -> Value {
        self.0.clone()
    }
}

/// Where the events of a session go.
pub trait EventSink {
    /// Takes one; `persist` is false for live output that is not saved.
    fn push(&mut self, event: Event, persist: bool);
}

record! {
    /// A file as it was before a run (`null`: there was none) and a fingerprint of it as the run left it.
    RunFile { path: String => "path", before: Nullable<String> => "before", after: String => "after", }
}

record! {
    /// The files a run changed.
    RunFiles { files: Vec<RunFile> => "files", }
}

/// Where the files a run changed are kept, by run id.
pub trait UndoStore {
    /// Keeps them.
    fn save(&mut self, run: &str, files: &RunFiles) -> Result<(), String>;
    /// What was kept.
    fn load(&self, run: &str) -> Result<Option<RunFiles>, String>;
    /// Forgets a run.
    fn remove(&mut self, run: &str) -> Result<(), String>;
}

/// Answers with the next scripted reply and records what it was asked.
#[derive(Debug, Default)]
pub struct FakeModelTurn {
    /// The next replies; with none left a turn fails.
    pub replies: VecDeque<ModelReply>,
    /// What was asked.
    pub asked: Vec<ModelRequest>,
}

impl ModelTurn for FakeModelTurn {
    fn turn(&mut self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        self.asked.push(request.clone());
        if stop.load(Ordering::Relaxed) {
            return Err("stopped".to_string());
        }
        let reply = self.replies.pop_front().ok_or("no reply was scripted")?;
        on_text(&reply.text);
        Ok(reply)
    }
}

/// Offers the given tools and answers each call from the script.
#[derive(Debug, Default)]
pub struct FakeToolRunner {
    /// The tools offered.
    pub tools: Vec<ToolSpec>,
    /// The next results; with none left a call fails.
    pub results: VecDeque<Result<ToolOutput, String>>,
    /// The calls made.
    pub called: Vec<ToolCall>,
}

impl ToolRunner for FakeToolRunner {
    fn specs(&self) -> Vec<ToolSpec> {
        self.tools.clone()
    }
    fn run(&mut self, call: &ToolCall, _stop: &AtomicBool) -> Result<ToolOutput, String> {
        self.called.push(call.clone());
        self.results.pop_front().unwrap_or_else(|| Err("no result was scripted".to_string()))
    }
}

/// Keeps the saved events.
#[derive(Debug, Default)]
pub struct FakeEventSink(pub Vec<Event>);

impl EventSink for FakeEventSink {
    fn push(&mut self, event: Event, persist: bool) {
        if persist {
            self.0.push(event);
        }
    }
}

/// Undo files in memory.
#[derive(Debug, Default)]
pub struct FakeUndoStore(pub BTreeMap<String, RunFiles>);

impl UndoStore for FakeUndoStore {
    fn save(&mut self, run: &str, files: &RunFiles) -> Result<(), String> {
        self.0.insert(run.to_string(), files.clone());
        Ok(())
    }
    fn load(&self, run: &str) -> Result<Option<RunFiles>, String> {
        Ok(self.0.get(run).cloned())
    }
    fn remove(&mut self, run: &str) -> Result<(), String> {
        self.0.remove(run);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::test_lines::round_trip;

    const FIXTURES: &str = include_str!("../../tests/fixtures/agent.jsonl");

    #[test]
    fn typescript_values_round_trip() {
        round_trip::<AgentMessage>(FIXTURES, "AgentMessage");
        round_trip::<ToolSpec>(FIXTURES, "ToolSpec");
        round_trip::<ModelRequest>(FIXTURES, "ModelRequest");
        round_trip::<ModelReply>(FIXTURES, "ModelReply");
        round_trip::<ToolOutput>(FIXTURES, "ToolOutput");
        round_trip::<RunFiles>(FIXTURES, "RunFiles");
        round_trip::<Event>(FIXTURES, "AgentEvent");
    }

    #[test]
    fn the_fakes_behave() {
        let stop = AtomicBool::new(false);
        let call = ToolCall { id: "1".into(), name: "read_file".into(), arguments: Value::Obj(vec![]) };
        let mut model = FakeModelTurn::default();
        model.replies.push_back(ModelReply { text: "hi".into(), tool_calls: vec![call.clone()], usage: None, truncated: None });
        let request = ModelRequest { messages: vec![], tools: vec![], max_tokens: None, json_schema: None, thinking_budget: None, temperature: None };
        let mut text = String::new();
        assert_eq!(model.turn(&request, &stop, &mut |t| text.push_str(t)).unwrap().tool_calls, std::slice::from_ref(&call));
        assert_eq!(text, "hi");
        assert!(model.turn(&request, &stop, &mut |_| {}).is_err());

        let mut tools = FakeToolRunner::default();
        assert!(tools.run(&call, &stop).is_err());
        assert_eq!((tools.called.len(), tools.specs().len()), (1, 0));

        let mut sink = FakeEventSink::default();
        let event = Event::new("user", vec![("text".to_string(), Value::text("x"))], 1, "2026-01-01T00:00:00.000Z");
        assert_eq!(event.to_value().write(), r#"{"type":"user","text":"x","seq":1,"at":"2026-01-01T00:00:00.000Z"}"#);
        sink.push(event.clone(), true);
        sink.push(Event::new("tool_output", vec![], 0, ""), false);
        assert_eq!((sink.0.len(), sink.0[0].kind(), sink.0[0].seq()), (1, "user", 1));

        let mut undo = FakeUndoStore::default();
        let files = RunFiles { files: vec![RunFile { path: "a".into(), before: Nullable(None), after: "none".into() }] };
        undo.save("r", &files).unwrap();
        assert_eq!(undo.load("r").unwrap(), Some(files));
        undo.remove("r").unwrap();
        assert_eq!(undo.load("r").unwrap(), None);
    }
}
