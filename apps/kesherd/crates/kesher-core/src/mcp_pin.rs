//! MCP tool-list pinning and description cleaning (CX1.2), as a library: the same rules as
//! packages/core/src/mcp-pin.ts, which stays the one in use: change both together. Nothing calls it yet.
//! `tests/mcp_pin.rs` replays a fixture that the TypeScript writes (tools/identity/fixtures/mcp-pin.ts).
//!
//! A tool list is taken as its JSON text. Where this cannot compute what the TypeScript would (half a surrogate pair,
//! which a Rust string cannot hold; layouts deeper than the reader's limit; a tool that is not an object with a text
//! name), there is no hash, and the list counts as changed: its tools stay blocked.

use crate::hash::sha256;
use crate::json::Value;

/// Whether a code point is invisible: what a description may hide instructions in (`INVISIBLE_RANGES`).
fn invisible(c: char) -> bool {
    matches!(
        u32::from(c),
        0xe0000..=0xe007f
            | 0xe0100..=0xe01ef
            | 0x200b..=0x200f
            | 0x202a..=0x202e
            | 0x2060..=0x2064
            | 0x2066..=0x2069
            | 0x00ad
            | 0x180e
            | 0xfeff
            | 0xfe00..=0xfe0f
            | 0x0000..=0x0008
            | 0x000b..=0x001f
            | 0x007f..=0x009f
    )
}

/// Removes invisible characters from text bound for the model (tabs and newlines stay).
pub fn strip_invisible(text: &str) -> String {
    text.chars().filter(|c| !invisible(*c)).collect()
}

fn tag(c: char) -> bool {
    matches!(c, '\u{e0000}'..='\u{e007f}')
}

/// Removes Unicode tag characters (`stripTagChars`, packages/shared/src/hidden-chars.ts).
pub fn strip_tag_chars(text: &str) -> String {
    text.chars().filter(|c| !tag(*c)).collect()
}

/// Whether text holds Unicode tag characters.
pub fn has_tag_chars(text: &str) -> bool {
    text.chars().any(tag)
}

/// The number a key is when JavaScript treats it as an array index, which it lists before every other key.
fn index(key: &str) -> Option<u32> {
    key.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == key)
}

/// Puts members in the order a JavaScript object lists them, given the order they were added in.
fn js_order(members: &mut [(String, Value)]) {
    members.sort_by_key(|(key, _)| index(key).map_or((1, 0), |n| (0, n)));
}

/// The value as `JSON.parse` holds it: a repeated key keeps its last value, numbers are written as JavaScript does.
fn parsed(value: &Value) -> Value {
    match value {
        Value::Num(text) => match text.parse::<f64>() {
            // Not `Null`: `??` keeps an infinite number, and `JSON.stringify` then writes it as `null`.
            Ok(x) if !x.is_finite() => Value::Num("null".to_string()),
            Ok(x) => Value::number(x),
            Err(_) => value.clone(),
        },
        Value::Arr(items) => Value::Arr(items.iter().map(parsed).collect()),
        Value::Obj(members) => {
            let mut at = std::collections::HashMap::new();
            let mut out: Vec<(String, Value)> = Vec::new();
            for (key, v) in members {
                match at.get(key.as_str()) {
                    Some(&i) => {
                        let slot: &mut (String, Value) = &mut out[i];
                        slot.1 = parsed(v);
                    }
                    None => {
                        at.insert(key.as_str(), out.len());
                        out.push((key.clone(), parsed(v)));
                    }
                }
            }
            js_order(&mut out);
            Value::Obj(out)
        }
        other => other.clone(),
    }
}

/// A copy of a tool's input schema with every `description` and `title` string cleaned; a schema nested deeper than 32
/// levels is kept as it is there.
pub fn clean_schema(schema: &Value) -> Value {
    clean(&parsed(schema), 0)
}

fn clean(schema: &Value, depth: usize) -> Value {
    if depth > 32 {
        return schema.clone();
    }
    match schema {
        Value::Arr(items) => Value::Arr(items.iter().map(|x| clean(x, depth + 1)).collect()),
        Value::Obj(members) => Value::Obj(
            members
                .iter()
                // Assigning `__proto__` in JavaScript adds no member.
                .filter(|(key, _)| key != "__proto__")
                .map(|(key, v)| match v {
                    Value::Str(s) if key == "description" || key == "title" => (key.clone(), Value::Str(strip_invisible(s))),
                    _ => (key.clone(), clean(v, depth + 1)),
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

/// Object keys sorted at every level (by UTF-16 units, as `sort()` does).
fn canonical(value: &Value, depth: usize) -> Value {
    if depth > 64 {
        return value.clone();
    }
    match value {
        Value::Arr(items) => Value::Arr(items.iter().map(|x| canonical(x, depth + 1)).collect()),
        Value::Obj(members) => {
            let mut out: Vec<(String, Value)> = members.iter().map(|(k, v)| (k.clone(), canonical(v, depth + 1))).collect();
            out.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
            js_order(&mut out);
            Value::Obj(out)
        }
        other => other.clone(),
    }
}

/// Whether a JSON text escapes half a surrogate pair.
pub(crate) fn half_surrogate(json: &str) -> bool {
    let mut chars = json.chars();
    let mut high = false;
    while let Some(c) = chars.next() {
        let unit = match c {
            '\\' => match chars.next() {
                Some('u') => u16::from_str_radix(&chars.by_ref().take(4).collect::<String>(), 16).ok(),
                _ => None,
            },
            _ => None,
        };
        let low = matches!(unit, Some(0xdc00..=0xdfff));
        // A low half must follow a high half, and nothing else may.
        if high != low {
            return true;
        }
        high = matches!(unit, Some(0xd800..=0xdbff));
    }
    high
}

/// The tools of a list with their names, when the list is one this can hash.
fn read(tools_json: &str) -> Option<Vec<(String, Value)>> {
    if half_surrogate(tools_json) {
        return None;
    }
    let Value::Arr(tools) = parsed(&Value::parse(tools_json)?) else { return None };
    tools.into_iter().map(|tool| Some((tool.get("name")?.as_str()?.to_string(), tool))).collect()
}

fn hash(tools: &[(String, Value)]) -> String {
    // `??`: a missing or null member gives the fallback.
    let or = |v: Option<&Value>, fallback: Value| v.filter(|v| **v != Value::Null).cloned().unwrap_or(fallback);
    let mut sorted: Vec<&(String, Value)> = tools.iter().collect();
    sorted.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    let rows = sorted
        .into_iter()
        .map(|(name, tool)| {
            let title = tool.get("annotations").and_then(|a| a.get("title"));
            let visibility = tool.get("_meta").and_then(|m| m.get("ui")).and_then(|u| u.get("visibility"));
            Value::Obj(vec![
                ("name".to_string(), Value::text(name.as_str())),
                ("description".to_string(), or(tool.get("description"), Value::text(""))),
                ("title".to_string(), or(title, Value::text(""))),
                ("inputSchema".to_string(), or(tool.get("inputSchema"), Value::Obj(Vec::new()))),
                ("visibility".to_string(), or(visibility, Value::Null)),
            ])
        })
        .collect();
    sha256(canonical(&Value::Arr(rows), 0).write().as_bytes())
}

/// The SHA-256 of a server's tool list as the model would see it, in name order, before any cleaning. `None` when it
/// cannot be computed as the TypeScript does (see the module's note).
pub fn tools_sha256(tools_json: &str) -> Option<String> {
    read(tools_json).map(|tools| hash(&tools))
}

/// A server's pinned tool list (`mcp-pins.json`).
#[derive(Debug, Clone, PartialEq)]
pub struct McpPin {
    /// [`tools_sha256`] of the approved list.
    pub sha256: String,
    /// When it was approved (ms).
    pub at: f64,
    /// The approved tools' names.
    pub tools: Vec<String>,
}

/// What a server's tool list is, against its pin.
#[derive(Debug, Clone, PartialEq)]
pub enum PinCheck {
    /// Never approved: pin it now.
    New,
    /// The approved list.
    Same,
    /// Block the tools. Both lists empty: a tool's text changed, or the list cannot be hashed.
    Changed {
        /// Names not in the pin.
        added: Vec<String>,
        /// Pinned names now gone.
        removed: Vec<String>,
    },
}

/// Compares a server's tool list with its pin. A list that cannot be hashed is `Changed`, pinned or not.
pub fn check_pin(pin: Option<&McpPin>, tools_json: &str) -> PinCheck {
    let Some(tools) = read(tools_json) else { return PinCheck::Changed { added: Vec::new(), removed: Vec::new() } };
    let Some(pin) = pin else { return PinCheck::New };
    if hash(&tools) == pin.sha256 {
        return PinCheck::Same;
    }
    let added = tools.iter().filter(|(n, _)| !pin.tools.contains(n)).map(|(n, _)| n.clone()).collect();
    let removed = pin.tools.iter().filter(|n| !tools.iter().any(|(now, _)| now == *n)).cloned().collect();
    PinCheck::Changed { added, removed }
}

/// A pin for a tool list (the user's approval of it); `None` for a list that cannot be hashed.
pub fn make_pin(tools_json: &str, at: f64) -> Option<McpPin> {
    let tools = read(tools_json)?;
    Some(McpPin { sha256: hash(&tools), at, tools: tools.iter().take(500).map(|(n, _)| n.clone()).collect() })
}
