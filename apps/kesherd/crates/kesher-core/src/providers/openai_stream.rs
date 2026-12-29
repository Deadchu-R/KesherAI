//! The streamed answers of the OpenAI-compatible provider (K150), as openai-compatible.ts reads them: change them
//! together. `tests/provider_openai.rs` replays what the TypeScript reads from recorded streams. Feed each `data:`
//! payload of [`crate::providers::stream::SseReader`] until `[DONE]`.

use crate::agent::api::{ModelReply, ToolCall, Usage};
use crate::agent_rules::js_space;
use crate::json::Value;
use crate::providers::api::StreamEvent;
use crate::providers::stream::{parse_tool_arguments, text_tool_calls, TextCall, ThinkSplitter};

/// What is said when the tokens ran out in the thinking.
pub const THINKING_BUDGET_MESSAGE: &str = "The model used all its tokens thinking and wrote no answer. Lower the reasoning effort for this model, or raise the token limit.";
/// How long a cloud keeps its prompt cache.
pub const CLOUD_CACHE_TTL_MS: f64 = 5.0 * 60_000.0;
const MAX_KEPT_REASONING: usize = 32_000;

fn given<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    v.and_then(|v| v.get(key)).filter(|v| **v != Value::Null)
}

fn text_of<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a str> {
    given(v, key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn first_choice(chunk: &Value) -> Option<&Value> {
    match chunk.get("choices") {
        Some(Value::Arr(a)) => a.first(),
        _ => None,
    }
}

/// The tokens a chunk reports, over those of earlier chunks (`usage`, or llama.cpp's `timings`).
pub fn read_usage(chunk: &Value, prev: Option<Usage>) -> Option<Usage> {
    let usage = given(Some(chunk), "usage");
    let timings = given(Some(chunk), "timings");
    if usage.is_none() && timings.is_none() {
        return prev;
    }
    let number = |v: Option<&Value>, key: &str| given(v, key).and_then(Value::as_f64);
    let mut out = prev.unwrap_or(Usage { input_tokens: None, output_tokens: None, cached_tokens: None, cache_write_tokens: None, cache_ttl_ms: None });
    out.input_tokens = number(usage, "prompt_tokens").or(out.input_tokens);
    out.output_tokens = number(usage, "completion_tokens").or(out.output_tokens);
    out.cached_tokens = number(given(usage, "prompt_tokens_details"), "cached_tokens").or(out.cached_tokens);
    if timings.is_some() {
        let cached = number(timings, "cache_n");
        out.cached_tokens = cached.or(out.cached_tokens);
        out.input_tokens = out.input_tokens.or_else(|| number(timings, "prompt_n").map(|n| n + cached.unwrap_or(0.0)));
        out.output_tokens = out.output_tokens.or_else(|| number(timings, "predicted_n"));
    }
    Some(out)
}

/// A plain chat answer being read.
#[derive(Default)]
pub struct ChatAnswer {
    usage: Option<Usage>,
    answered: bool,
    thought: bool,
    cut_off: bool,
    split: ThinkSplitter,
}

impl ChatAnswer {
    fn say(&mut self, (text, reasoning): (String, String), events: &mut Vec<StreamEvent>) {
        if !reasoning.is_empty() {
            self.thought = true;
            events.push(StreamEvent::Reasoning(reasoning));
        }
        if !text.is_empty() {
            self.answered = true;
            events.push(StreamEvent::Delta(text));
        }
    }

    /// Takes one payload. An error is a payload that is not JSON.
    pub fn push(&mut self, data: &str) -> Result<Vec<StreamEvent>, String> {
        let chunk = Value::parse(data).ok_or("The model server sent a line that is not JSON.")?;
        let choice = first_choice(&chunk);
        let delta = given(choice, "delta");
        self.cut_off |= text_of(choice, "finish_reason") == Some("length");
        let mut events = Vec::new();
        let think = given(delta, "reasoning_content").or_else(|| given(delta, "reasoning")).and_then(Value::as_str);
        if let Some(think) = think.filter(|t| !t.is_empty()) {
            self.thought = true;
            events.push(StreamEvent::Reasoning(think.to_string()));
        }
        if let Some(content) = text_of(delta, "content") {
            let part = self.split.push(content);
            self.say(part, &mut events);
        }
        self.usage = read_usage(&chunk, self.usage.take());
        Ok(events)
    }

    /// The stream ended: what was held, then `Done` or why there is no answer.
    pub fn finish(mut self) -> Vec<StreamEvent> {
        let mut events = Vec::new();
        let rest = self.split.flush();
        self.say(rest, &mut events);
        events.push(if self.cut_off && !self.answered && self.thought { StreamEvent::Error(THINKING_BUDGET_MESSAGE.to_string()) } else { StreamEvent::Done(self.usage) });
        events
    }
}

struct Call {
    index: f64,
    id: String,
    name: String,
    args: String,
}

/// A turn that may call tools, being read. `constrained` names the tool the schema holds the answer to.
#[derive(Default)]
pub struct ToolTurn {
    constrained: Option<String>,
    text: String,
    calls: Vec<Call>,
    usage: Option<Usage>,
    truncated: bool,
    thought: bool,
    reasoning: String,
    kept: usize,
    split: ThinkSplitter,
}

impl ToolTurn {
    /// A new turn.
    pub fn new(constrained: Option<&str>) -> Self {
        ToolTurn { constrained: constrained.map(str::to_string), ..ToolTurn::default() }
    }

    fn keep(&mut self, part: &str) {
        self.thought = true;
        if self.kept < MAX_KEPT_REASONING {
            self.kept += part.encode_utf16().count();
            self.reasoning.push_str(part);
        }
    }

    /// Takes one payload; answer text to show goes to `on_text`. The error is the server's own.
    pub fn push(&mut self, data: &str, on_text: &mut dyn FnMut(&str)) -> Result<(), String> {
        let chunk = Value::parse(data).ok_or("The model server sent a line that is not JSON.")?;
        if let Some(error) = given(Some(&chunk), "error").filter(|e| !matches!(e, Value::Bool(false)) && e.as_str() != Some("")) {
            return Err(error.get("message").and_then(Value::as_str).unwrap_or("Model server error").to_string());
        }
        let choice = first_choice(&chunk);
        let delta = given(choice, "delta");
        self.truncated |= text_of(choice, "finish_reason") == Some("length");
        if text_of(delta, "reasoning_content").is_some() || text_of(delta, "reasoning").is_some() {
            let part = given(delta, "reasoning_content").or_else(|| given(delta, "reasoning")).and_then(Value::as_str).unwrap_or_default();
            self.keep(part);
        }
        if let Some(content) = text_of(delta, "content") {
            let (text, reasoning) = self.split.push(content);
            if !reasoning.is_empty() {
                self.keep(&reasoning);
            }
            if !text.is_empty() {
                self.text.push_str(&text);
                if self.constrained.is_none() {
                    on_text(&text);
                }
            }
        }
        if let Some(Value::Arr(calls)) = given(delta, "tool_calls") {
            for tc in calls {
                let index = given(Some(tc), "index").and_then(Value::as_f64).unwrap_or(self.calls.len() as f64);
                let at = self.calls.iter().position(|c| c.index == index).unwrap_or_else(|| {
                    self.calls.push(Call { index, id: String::new(), name: String::new(), args: String::new() });
                    self.calls.len() - 1
                });
                let call = &mut self.calls[at];
                if let Some(id) = text_of(Some(tc), "id") {
                    call.id = id.to_string();
                }
                let function = given(Some(tc), "function");
                call.name.push_str(text_of(function, "name").unwrap_or_default());
                call.args.push_str(text_of(function, "arguments").unwrap_or_default());
            }
        }
        self.usage = read_usage(&chunk, self.usage.take());
        Ok(())
    }

    /// The finished turn. `cloud` marks how long the cache lasts, `has_tools` lets a call written as text run, and
    /// `new_id` makes the ids the server left out.
    pub fn finish(mut self, cloud: bool, has_tools: bool, new_id: &mut dyn FnMut() -> String, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let (text, reasoning) = self.split.flush();
        if !reasoning.is_empty() {
            self.keep(&reasoning);
        }
        if !text.is_empty() {
            self.text.push_str(&text);
            on_text(&text);
        }
        let truncated = self.truncated.then_some(true);
        let empty = self.text.trim_matches(js_space).is_empty();
        if self.truncated && self.thought && empty && !self.calls.iter().any(|c| !c.name.is_empty()) {
            return Err(THINKING_BUDGET_MESSAGE.to_string());
        }
        let mut usage = self.usage.take();
        if let Some(u) = usage.as_mut().filter(|u| cloud && u.cached_tokens.unwrap_or(0.0) > 0.0) {
            u.cache_ttl_ms = Some(CLOUD_CACHE_TTL_MS);
        }
        let reply = |text: String, tool_calls: Vec<ToolCall>| ModelReply { text, tool_calls, usage: usage.clone(), truncated };
        if let Some(name) = self.constrained.take() {
            let call = ToolCall { id: new_id(), name, arguments: parse_tool_arguments(&self.text) };
            return Ok(reply(String::new(), vec![call]));
        }
        self.calls.sort_by(|a, b| a.index.total_cmp(&b.index));
        let calls: Vec<ToolCall> = self
            .calls
            .iter()
            .filter(|c| !c.name.is_empty())
            .map(|c| ToolCall { id: if c.id.is_empty() { new_id() } else { c.id.clone() }, name: c.name.clone(), arguments: parse_tool_arguments(&c.args) })
            .collect();
        if calls.is_empty() && has_tools {
            let numbered = |found: Vec<TextCall>| found.into_iter().enumerate().map(|(n, c)| ToolCall { id: format!("text_call_{n}"), name: c.name, arguments: c.arguments }).collect::<Vec<_>>();
            let (found, rest) = text_tool_calls(&self.text);
            if !found.is_empty() {
                return Ok(reply(rest, numbered(found)));
            }
            // Nothing visible at all, but the call was written inside the thinking.
            if empty && !self.reasoning.is_empty() {
                let (found, _) = text_tool_calls(&self.reasoning);
                if !found.is_empty() {
                    return Ok(reply(String::new(), numbered(found)));
                }
            }
        }
        Ok(reply(self.text.clone(), calls))
    }
}
