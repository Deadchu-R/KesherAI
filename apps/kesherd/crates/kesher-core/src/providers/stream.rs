//! Reading a model's stream (K153), as packages/providers/src/sse.ts, think-split.ts, text-tool-calls.ts,
//! tool-args.ts and stable-tools.ts do it: change them together. `tests/provider_stream.rs` replays what the
//! TypeScript writes. The requests themselves and redirects are not here.

use crate::agent_rules::js_space;
use crate::json::Value;

/// A Server-Sent Events stream, fed in pieces cut anywhere: the payload of every event's `data:` lines.
#[derive(Debug, Default)]
pub struct SseReader {
    buffer: Vec<u8>,
    data: Vec<String>,
    started: bool,
}

impl SseReader {
    /// Takes the next bytes. Answers the events they finished.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buffer.extend_from_slice(chunk);
        let mut events = Vec::new();
        while let Some(at) = self.buffer.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buffer.drain(..=at).collect();
            let line = line.strip_suffix(b"\n").unwrap_or(&line);
            let line = String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(line));
            let mut line = line.as_ref();
            // The decoder drops a byte order mark at the very start.
            if !std::mem::replace(&mut self.started, true) {
                line = line.strip_prefix('\u{feff}').unwrap_or(line);
            }
            if line.is_empty() {
                if !self.data.is_empty() {
                    events.push(self.data.join("\n"));
                    self.data.clear();
                }
            } else if let Some(rest) = line.strip_prefix("data:") {
                self.data.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
            }
        }
        events
    }

    /// The stream ended: the last event, when no empty line closed it. A line with no end is dropped.
    pub fn end(&mut self) -> Option<String> {
        let last = (!self.data.is_empty()).then(|| self.data.join("\n"));
        *self = SseReader::default();
        last
    }
}

/// Splits a streamed answer into thinking (an inline `<think>` block) and reply; a tag cut in half waits.
#[derive(Debug, Default)]
pub struct ThinkSplitter {
    inside: bool,
    held: String,
}

impl ThinkSplitter {
    /// `starts_inside`: the template already opened the block.
    pub fn new(starts_inside: bool) -> Self {
        ThinkSplitter { inside: starts_inside, held: String::new() }
    }

    /// Takes a piece. Answers `(reply, thinking)`.
    pub fn push(&mut self, chunk: &str) -> (String, String) {
        let mut buffer = std::mem::take(&mut self.held) + chunk;
        let (mut text, mut reasoning) = (String::new(), String::new());
        loop {
            let tag = if self.inside { "</think>" } else { "<think>" };
            let into = if self.inside { &mut reasoning } else { &mut text };
            if let Some(at) = buffer.find(tag) {
                into.push_str(&buffer[..at]);
                buffer.drain(..at + tag.len());
                self.inside = !self.inside;
                continue;
            }
            // The tags are plain letters, so a tail that starts one is found by bytes.
            let keep = (1..tag.len()).rev().find(|&n| buffer.as_bytes().ends_with(&tag.as_bytes()[..n])).unwrap_or(0);
            let cut = buffer.len() - keep;
            into.push_str(&buffer[..cut]);
            self.held = buffer[cut..].to_string();
            return (text, reasoning);
        }
    }

    /// The stream ended: what was held comes out, as `(reply, thinking)`.
    pub fn flush(&mut self) -> (String, String) {
        let rest = std::mem::take(&mut self.held);
        if self.inside {
            (String::new(), rest)
        } else {
            (rest, String::new())
        }
    }
}

/// The array index an object key is, which JavaScript walks first.
fn index(key: &str) -> Option<u32> {
    key.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == key)
}

/// The value as `JSON.stringify` writes it after `JSON.parse`: numbers in JavaScript's form and index keys first.
/// With `sorted`, every other key is in code unit order too.
fn js_value(v: &Value, sorted: bool, depth: u32) -> Value {
    if depth > 64 {
        return v.clone();
    }
    match v {
        Value::Num(_) => v.as_f64().map_or_else(|| v.clone(), Value::number),
        Value::Arr(a) => Value::Arr(a.iter().map(|x| js_value(x, sorted, depth + 1)).collect()),
        Value::Obj(members) => {
            let mut out: Vec<(String, Value)> = Vec::new();
            for (k, x) in members {
                let x = js_value(x, sorted, depth + 1);
                match out.iter_mut().find(|(key, _)| key == k) {
                    Some(slot) => slot.1 = x,
                    None => out.push((k.clone(), x)),
                }
            }
            if sorted {
                out.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
            }
            out.sort_by_key(|(k, _)| index(k).map_or((1, 0), |n| (0, n)));
            Value::Obj(out)
        }
        other => other.clone(),
    }
}

fn parse(text: &str) -> Option<Value> {
    Value::parse(text).map(|v| js_value(&v, false, 0))
}

/// A copy with every object's keys in sorted order; arrays keep theirs.
pub fn sort_keys_deep(value: &Value) -> Value {
    js_value(value, true, 0)
}

/// The order of tool names, the same on every machine (by UTF-16 code units).
pub fn tool_name_order(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// A tool call's arguments; bad JSON is kept under `_invalidJson` so the model can be told.
pub fn parse_tool_arguments(raw: &str) -> Value {
    if raw.trim_matches(js_space).is_empty() {
        return Value::Obj(Vec::new());
    }
    match parse(raw) {
        Some(object @ Value::Obj(_)) => object,
        Some(other) => Value::Obj(vec![("value".to_string(), other)]),
        None => Value::Obj(vec![("_invalidJson".to_string(), Value::text(raw))]),
    }
}

/// A tool call a model wrote as text.
#[derive(Debug, Clone, PartialEq)]
pub struct TextCall {
    /// The tool.
    pub name: String,
    /// Its arguments.
    pub arguments: Value,
}

/// `<open>name>` at the start of `s`: the name and what follows it.
fn tag_name<'a>(s: &'a str, open: &str) -> Option<(&'a str, &'a str)> {
    let rest = s.strip_prefix(open)?;
    let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || "_.-".contains(c)))?;
    let (name, after) = rest.split_at(end);
    let after = after.strip_prefix('>')?;
    (!name.is_empty()).then_some((name, after))
}

/// A parameter's value: JSON when it looks like one and reads as one, else the text.
fn parameter_value(raw: &str) -> Value {
    let t = raw.trim_matches(js_space);
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let n = t.strip_prefix('-').unwrap_or(t);
    let number = n.split_once('.').map_or_else(|| digits(n), |(a, b)| digits(a) && digits(b));
    let looks = (t.starts_with('{') && t.ends_with('}')) || (t.starts_with('[') && t.ends_with(']')) || number || ["true", "false", "null"].contains(&t);
    looks.then(|| parse(raw)).flatten().unwrap_or_else(|| Value::text(raw))
}

/// The Qwen3-Coder XML calls, taken out of the text.
fn xml_calls(text: &str, calls: &mut Vec<TextCall>) -> String {
    let mut rest = String::new();
    let (mut done, mut from) = (0, 0);
    while let Some(at) = text[from..].find("<function=").map(|i| from + i) {
        let Some((name, after)) = tag_name(&text[at..], "<function=") else {
            from = at + 1;
            continue;
        };
        let body_at = text.len() - after.len();
        let (body, mut end) = match after.find("</function>") {
            Some(i) => (&after[..i], body_at + i + "</function>".len()),
            None => (after, text.len()),
        };
        let tail = text[end..].trim_start_matches(js_space);
        if let Some(left) = tail.strip_prefix("</tool_call>") {
            end = text.len() - left.len();
        }
        let before = text[done..at].trim_end_matches(js_space);
        let start = if before.ends_with("<tool_call>") { done + before.len() - "<tool_call>".len() } else { at };
        let mut args: Vec<(String, Value)> = Vec::new();
        let mut next = 0;
        while let Some(p) = body[next..].find("<parameter=").map(|i| next + i) {
            let found = tag_name(&body[p..], "<parameter=").and_then(|(key, value)| {
                let value = value.strip_prefix('\n').unwrap_or(value);
                let close = value.find("</parameter>")?;
                Some((key, &value[..close], body.len() - value.len() + close + "</parameter>".len()))
            });
            let Some((key, raw, after)) = found else {
                next = p + 1;
                continue;
            };
            let value = parameter_value(raw.strip_suffix('\n').unwrap_or(raw));
            match args.iter_mut().find(|(k, _)| k == key) {
                Some(slot) => slot.1 = value,
                None => args.push((key.to_string(), value)),
            }
            next = after;
        }
        calls.push(TextCall { name: name.to_string(), arguments: js_value(&Value::Obj(args), false, 0) });
        rest.push_str(&text[done..start]);
        done = end;
        from = end;
    }
    rest.push_str(&text[done..]);
    rest
}

/// The call a Hermes block holds.
fn hermes_call(json: &str) -> Option<TextCall> {
    let o = parse(json)?;
    let name = o.get("name")?.as_str()?.to_string();
    let given = |key: &str| o.get(key).filter(|v| **v != Value::Null);
    let arguments = match given("arguments").or_else(|| given("parameters")) {
        Some(Value::Str(s)) => parse(s)?,
        Some(other) => other.clone(),
        None => Value::Obj(Vec::new()),
    };
    let arguments = if matches!(arguments, Value::Obj(_) | Value::Arr(_)) { arguments } else { Value::Obj(Vec::new()) };
    Some(TextCall { name, arguments })
}

/// Tool calls a local model wrote into its answer, and the answer without them (unchanged when there are none).
pub fn text_tool_calls(text: &str) -> (Vec<TextCall>, String) {
    let mut calls = Vec::new();
    if !text.contains("<function=") && !text.contains("<tool_call>") {
        return (calls, text.to_string());
    }
    let after_xml = xml_calls(text, &mut calls);
    let mut rest = String::new();
    let (mut done, mut from) = (0, 0);
    while let Some(at) = after_xml[from..].find("<tool_call>").map(|i| from + i) {
        let open = after_xml[at + "<tool_call>".len()..].trim_start_matches(js_space);
        let json_at = after_xml.len() - open.len();
        // The first `}` that the closing tag follows.
        let block = open.starts_with('{').then(|| {
            open.match_indices('}').find_map(|(i, _)| {
                let tail = open[i + 1..].trim_start_matches(js_space).strip_prefix("</tool_call>")?;
                Some((json_at + i + 1, after_xml.len() - tail.len()))
            })
        });
        let Some(Some((json_end, end))) = block else {
            from = at + 1;
            continue;
        };
        if let Some(call) = hermes_call(&after_xml[json_at..json_end]) {
            calls.push(call);
            rest.push_str(&after_xml[done..at]);
            done = end;
        }
        from = end;
    }
    rest.push_str(&after_xml[done..]);
    let mut clean = rest.replace("<tool_call>", "").replace("</tool_call>", "");
    while clean.contains("\n\n\n") {
        clean = clean.replace("\n\n\n", "\n\n");
    }
    let clean = clean.trim_matches(js_space).to_string();
    let shown = if calls.is_empty() { text.to_string() } else { clean };
    (calls, shown)
}
