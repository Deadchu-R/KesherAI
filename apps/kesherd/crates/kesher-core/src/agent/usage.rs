//! What a model call used (session.ts `recordUsage`, `learnRatio`, `watchPrefix`, `pinOutput`, and prefix-watch.ts):
//! the usage event, the characters per token learned from the model, the stable prefix and the pinned results.
//! Pruning and masking are in [`super::budget`] and [`super::projection`].

use std::collections::BTreeSet;

use super::api::{AgentMessage, Event, ModelReply, Role, ToolSpec};
use super::js::len;
use crate::json::{Value, Wire};

/// About four characters per token for English and code.
pub const CHARS_PER_TOKEN: f64 = 4.0;

/// The approximate size of messages, in characters (a picture costs about 6000).
pub fn size_of(messages: &[AgentMessage]) -> usize {
    messages
        .iter()
        .map(|m| len(&m.content) + m.tool_calls.as_ref().map_or(0, |c| len(&c.to_value().write())) + m.images.as_ref().map_or(0, Vec::len) * 6000 + 16)
        .sum()
}

/// What this call is, besides what was sent and answered.
#[derive(Debug, Clone, Default)]
pub struct Call<'a> {
    /// The model that answered.
    pub model_id: &'a str,
    /// `main`, or the teammate's role.
    pub role: &'a str,
    /// Whether it is the chat's own model.
    pub own_model: bool,
    /// Waiting and writing time, in milliseconds.
    pub timing: Option<(u64, u64)>,
    /// The stable prefix's size in tokens.
    pub prefix: Option<u64>,
    /// The context window, sent with `prefix`.
    pub window: u64,
    /// Characters the token budget left out of the last fitted prompt (pruned and capped).
    pub left_out_chars: usize,
}

/// The numbers of one chat.
#[derive(Debug, Clone)]
pub struct Meter {
    /// Characters per token for this model, learned from what it reports.
    pub chars_per_token: f64,
    /// Tokens the budget left out of all main-model calls.
    pub saved_tokens: f64,
    prefix: PrefixWatch,
}

impl Default for Meter {
    fn default() -> Self {
        Meter { chars_per_token: CHARS_PER_TOKEN, saved_tokens: 0.0, prefix: PrefixWatch::default() }
    }
}

impl Meter {
    /// The members of the `usage` event of one call, learning the ratio on the way.
    pub fn record(&mut self, call: &Call, sent: &[AgentMessage], reply: &ModelReply, specs: &[ToolSpec]) -> Vec<(String, Value)> {
        let usage = reply.usage.as_ref();
        let reported_in = usage.and_then(|u| u.input_tokens);
        let reported_out = usage.and_then(|u| u.output_tokens);
        if call.role == "main" && call.own_model && reported_in.is_some_and(|n| n > 500.0) {
            let chars = size_of(sent) + len(&specs.to_vec().to_value().write());
            self.chars_per_token = (chars as f64 / reported_in.unwrap_or_default()).clamp(1.5, 6.0);
        }
        let input = reported_in.unwrap_or_else(|| (size_of(sent) as f64 / CHARS_PER_TOKEN).round());
        let output = reported_out.unwrap_or_else(|| ((len(&reply.text) + len(&reply.tool_calls.to_value().write())) as f64 / CHARS_PER_TOKEN).round());
        let cached = usage.and_then(|u| u.cached_tokens).filter(|c| *c >= 0.0);
        let cache_write = usage.and_then(|u| u.cache_write_tokens).filter(|c| *c > 0.0);
        let cache_ttl = usage.and_then(|u| u.cache_ttl_ms).filter(|ms| *ms > 0.0).map(|ms| (ms / 1000.0).round()).filter(|s| *s != 0.0);
        let cached_share = cached.filter(|_| input > 0.0).map(|c| (c.min(input) / input * 1000.0).round() / 1000.0);
        let pruned = if call.role == "main" { (call.left_out_chars as f64 / self.chars_per_token).round() } else { 0.0 };
        self.saved_tokens += pruned;
        let images: usize = sent.iter().map(|m| m.images.as_ref().map_or(0, Vec::len)).sum();

        let mut out: Vec<(String, Value)> = Vec::new();
        let mut add = |key: &str, value: Value| out.push((key.to_string(), value));
        add("modelId", Value::text(call.model_id));
        add("role", Value::text(call.role));
        add("input", Value::number(input));
        add("output", Value::number(output));
        add("estimated", Value::Bool(reported_in.is_none() || reported_out.is_none()));
        add("tools", Value::Arr(reply.tool_calls.iter().map(|c| Value::text(&c.name)).collect()));
        if let Some((wait, write)) = call.timing {
            add("waitMs", Value::number(wait as f64));
            add("writeMs", Value::number(write as f64));
        }
        if let Some(c) = cached {
            add("cached", Value::number(c.min(input)));
        }
        if let Some(share) = cached_share {
            add("cachedShare", Value::number(share));
        }
        if let Some(w) = cache_write {
            add("cacheWrite", Value::number(w.min(input)));
        }
        if let Some(t) = cache_ttl {
            add("cacheTtl", Value::number(t));
        }
        if pruned > 0.0 {
            add("pruned", Value::number(pruned));
        }
        if images > 0 {
            add("images", Value::number(images as f64));
        }
        if let Some(p) = call.prefix {
            add("prefix", Value::number(p as f64));
            add("window", Value::number(call.window as f64));
        }
        out
    }

    /// Checks the system turn and tool list against the last turn's; the changed blocks (first change only) and the
    /// prefix's size in tokens.
    pub fn watch_prefix(&mut self, sent: &[AgentMessage], specs: &[ToolSpec]) -> (Vec<String>, u64) {
        let system = sent.first().filter(|m| m.role == Role::System).map_or("", |m| m.content.as_str());
        let tools = specs.to_vec().to_value().write();
        let blocks = [("system prompt", system), ("tools", tools.as_str())];
        (self.prefix.check(&blocks), prefix_tokens(&blocks, self.chars_per_token))
    }
}

/// Remembers the last turn's prefix blocks of one chat and reports the first change.
#[derive(Debug, Clone, Default)]
pub struct PrefixWatch {
    last: Option<Vec<(String, u64)>>,
    warned: bool,
}

impl PrefixWatch {
    /// The names of the blocks that changed since the last call, only the first time a change is seen.
    pub fn check(&mut self, blocks: &[(&str, &str)]) -> Vec<String> {
        use std::hash::{DefaultHasher, Hash, Hasher};
        // A fingerprint in memory only: the text is not kept (it can be long and private).
        let fingerprint = |text: &str| {
            let mut h = DefaultHasher::new();
            text.hash(&mut h);
            h.finish()
        };
        let now: Vec<(String, u64)> = blocks.iter().map(|(name, text)| (name.to_string(), fingerprint(text))).collect();
        let before = self.last.replace(now.clone());
        let Some(before) = before.filter(|_| !self.warned) else { return Vec::new() };
        let changed: Vec<String> = now.iter().filter(|b| !before.contains(b)).map(|b| b.0.clone()).collect();
        self.warned = !changed.is_empty();
        changed
    }
}

/// The size of the stable prefix in tokens, from its characters.
pub fn prefix_tokens(blocks: &[(&str, &str)], chars_per_token: f64) -> u64 {
    let chars: usize = blocks.iter().map(|(_, text)| len(text)).sum();
    (chars as f64 / chars_per_token.max(1.0)).round() as u64
}

/// The results the user pinned, from the `tool_pin` events.
pub fn pinned_outputs(events: &[Event]) -> BTreeSet<String> {
    let mut pinned = BTreeSet::new();
    for e in events.iter().filter(|e| e.kind() == "tool_pin") {
        let Some(id) = e.get("callId").and_then(Value::as_str).filter(|id| !id.is_empty()) else { continue };
        if e.get("pinned") == Some(&Value::Bool(true)) {
            pinned.insert(id.to_string());
        } else {
            pinned.remove(id);
        }
    }
    pinned
}

/// The members of the `tool_pin` event, refused when the chat has no such result.
pub fn pin_output(messages: &[AgentMessage], call_id: &str, pinned: bool) -> Result<Vec<(String, Value)>, &'static str> {
    if !messages.iter().any(|m| m.role == Role::Tool && m.tool_call_id.as_deref() == Some(call_id)) {
        return Err("No such tool result in this chat.");
    }
    Ok(vec![("callId".to_string(), Value::text(call_id)), ("pinned".to_string(), Value::Bool(pinned))])
}
