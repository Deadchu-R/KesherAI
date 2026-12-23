//! The streamed answers of the Anthropic provider (K152), as anthropic.ts reads them: change them together.
//! `tests/provider_anthropic.rs` replays what the TypeScript reads from recorded streams. Feed each `data:` payload of
//! [`crate::providers::stream::SseReader`].

use crate::agent::api::{ModelReply, ToolCall, Usage};
use crate::json::Value;
use crate::providers::api::StreamEvent;
use crate::providers::stream::parse_tool_arguments;

/// The counts a stream reports; the input includes what was read from and written to the cache.
#[derive(Debug, Default)]
pub struct UsageReader {
    input: Option<f64>,
    output: Option<f64>,
    cached: Option<f64>,
    written: Option<f64>,
}

impl UsageReader {
    /// Takes `message_start` and `message_delta` events.
    pub fn read(&mut self, event: &Value) {
        let usage = match event.get("type").and_then(Value::as_str) {
            Some("message_start") => event.get("message").and_then(|m| m.get("usage")),
            Some("message_delta") => event.get("usage"),
            _ => None,
        };
        let Some(usage) = usage else { return };
        let number = |key: &str| usage.get(key).and_then(Value::as_f64);
        self.input = number("input_tokens").or(self.input);
        self.output = number("output_tokens").or(self.output);
        self.cached = number("cache_read_input_tokens").or(self.cached);
        self.written = number("cache_creation_input_tokens").or(self.written);
    }

    /// The totals.
    pub fn result(&self) -> Usage {
        let known = self.cached.is_some() || self.written.is_some();
        Usage {
            input_tokens: self.input.map(|i| i + self.cached.unwrap_or(0.0) + self.written.unwrap_or(0.0)),
            output_tokens: self.output,
            cached_tokens: known.then(|| self.cached.unwrap_or(0.0)),
            cache_write_tokens: known.then(|| self.written.unwrap_or(0.0)),
            cache_ttl_ms: None,
        }
    }
}

fn event(data: &str) -> Result<Value, String> {
    Value::parse(data).ok_or_else(|| "The API sent a line that is not JSON.".to_string())
}

fn kind(v: Option<&Value>) -> Option<&str> {
    v.and_then(|v| v.get("type")).and_then(Value::as_str)
}

fn text<'a>(v: Option<&'a Value>, key: &str) -> &'a str {
    v.and_then(|v| v.get(key)).and_then(Value::as_str).unwrap_or_default()
}

fn error_message(e: &Value) -> String {
    e.get("error").and_then(|x| x.get("message")).and_then(Value::as_str).unwrap_or("Anthropic API error").to_string()
}

/// A plain chat answer being read.
#[derive(Default)]
pub struct ChatAnswer {
    usage: UsageReader,
    failed: bool,
}

impl ChatAnswer {
    /// Takes one payload.
    pub fn push(&mut self, data: &str) -> Result<Option<StreamEvent>, String> {
        if self.failed {
            return Ok(None);
        }
        let e = event(data)?;
        self.usage.read(&e);
        let delta = e.get("delta");
        let said = text(delta, "text");
        Ok(match kind(Some(&e)) {
            Some("content_block_delta") if kind(delta) == Some("text_delta") && !said.is_empty() => Some(StreamEvent::Delta(said.to_string())),
            Some("error") => {
                self.failed = true;
                Some(StreamEvent::Error(error_message(&e)))
            }
            _ => None,
        })
    }

    /// The end: `Done`, unless it failed. The cache writes are not told here.
    pub fn finish(self) -> Option<StreamEvent> {
        (!self.failed).then(|| StreamEvent::Done(Some(Usage { cache_write_tokens: None, ..self.usage.result() })))
    }
}

/// A turn that may call tools, being read.
#[derive(Default)]
pub struct ToolTurn {
    text: String,
    /// Index, id, name and the arguments' JSON.
    blocks: Vec<(f64, String, String, String)>,
    usage: UsageReader,
}

impl ToolTurn {
    /// Takes one payload; answer text goes to `on_text`. The error is the API's own.
    pub fn push(&mut self, data: &str, on_text: &mut dyn FnMut(&str)) -> Result<(), String> {
        let e = event(data)?;
        if kind(Some(&e)) == Some("error") {
            return Err(error_message(&e));
        }
        self.usage.read(&e);
        let index = e.get("index").and_then(Value::as_f64);
        match kind(Some(&e)) {
            Some("content_block_start") if kind(e.get("content_block")) == Some("tool_use") => {
                let block = e.get("content_block");
                let index = index.unwrap_or(self.blocks.len() as f64);
                self.blocks.retain(|b| b.0 != index);
                self.blocks.push((index, text(block, "id").to_string(), text(block, "name").to_string(), String::new()));
            }
            Some("content_block_delta") => {
                let delta = e.get("delta");
                let said = text(delta, "text");
                if kind(delta) == Some("text_delta") && !said.is_empty() {
                    self.text.push_str(said);
                    on_text(said);
                } else if kind(delta) == Some("input_json_delta") {
                    if let Some(block) = self.blocks.iter_mut().find(|b| Some(b.0) == index) {
                        block.3.push_str(text(delta, "partial_json"));
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// The finished turn.
    pub fn finish(mut self) -> ModelReply {
        self.blocks.sort_by(|a, b| a.0.total_cmp(&b.0));
        let tool_calls = self.blocks.into_iter().map(|(_, id, name, json)| ToolCall { id, name, arguments: parse_tool_arguments(&json) }).collect();
        ModelReply { text: self.text, tool_calls, usage: Some(self.usage.result()), truncated: None }
    }
}
