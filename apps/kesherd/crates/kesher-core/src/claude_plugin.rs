//! Claude Code plugin manifest loading. The caller provides filesystem access and shared parsers.

use kesher_base::json::Value;

const COMPONENT_KEYS: [&str; 6] = ["skills", "commands", "agents", "hooks", "mcpServers", "userConfig"];
const INFO_KEYS: [&str; 4] = ["version", "description", "author", "homepage"];
const MAX_INLINE: usize = 200 * 1024;

type Object = Vec<(String, Value)>;

fn entries(value: &Value) -> Option<&Object> {
    if let Value::Obj(entries) = value {
        Some(entries)
    } else {
        None
    }
}

/// Keeps just the supported marketplace fields, within the inline size limit.
pub fn inline_parts(entry: &Value) -> Option<Value> {
    let fields: Object = COMPONENT_KEYS
        .into_iter()
        .chain(INFO_KEYS)
        .filter_map(|key| entry.get(key).map(|value| (key.into(), value.clone())))
        .collect();
    if fields.is_empty() {
        return None;
    }
    let value = object(fields);
    (value.stringify().encode_utf16().count() <= MAX_INLINE).then_some(value)
}

use std::cmp::Ordering;
use std::io;
use std::path::{Component, MAIN_SEPARATOR, Path, PathBuf};

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::pattern;

const MAX_FILE: u64 = 256 * 1024;
const PROMPT_EVENTS: [&str; 5] = ["PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop", "SubagentStop"];
const COMMAND_ONLY_EVENTS: [&str; 3] = ["Notification", "SessionStart", "PreCompact"];

fn object(mut fields: Object) -> Value {
    fields.sort_by_key(|(key, _)| array_index(key));
    Value::Obj(fields)
}

fn array_index(key: &str) -> u32 {
    key.parse::<u32>()
        .ok()
        .filter(|index| index.to_string() == key)
        .unwrap_or(u32::MAX)
}

fn props(value: &Value) -> Vec<&(String, Value)> {
    let mut fields: Vec<_> = entries(value).into_iter().flatten().collect();
    fields.sort_by_key(|(key, _)| array_index(key));
    fields
}

fn set(fields: &mut Object, key: &str, value: Value) {
    if let Some((_, old)) = fields.iter_mut().find(|(name, _)| name == key) {
        *old = value;
    } else {
        fields.push((key.into(), value));
    }
}

fn array(value: Option<&Value>) -> Option<&[Value]> {
    match value {
        Some(Value::Arr(items)) => Some(items),
        _ => None,
    }
}

fn string(value: Option<&Value>) -> Option<&str> {
    match value {
        Some(Value::Str(text)) => Some(text),
        _ => None,
    }
}

fn js_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn trim(text: &str) -> &str {
    text.trim_matches(js_space)
}

fn slice(text: &str, limit: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(limit).collect::<Vec<_>>())
}

fn text(value: Option<&Value>, limit: usize) -> Option<String> {
    string(value).map(trim).filter(|s| !s.is_empty()).map(|s| slice(s, limit))
}

fn field_object<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).filter(|v| entries(v).is_some()).unwrap_or(value)
}

fn clean_names<'a>(names: impl IntoIterator<Item = &'a str>) -> Value {
    // /[^\w.:@-]+/g
    let re = pattern(r"[^\w.:@-]+", false);
    Value::Arr(names.into_iter().map(|name| slice(&regex_replace(&re, name, "", true), 40))
        .filter(|name| !name.is_empty()).take(8).map(Value::text).collect())
}

/// Counts the components supplied inline in the marketplace entry.
pub fn summarize_inline(inline: Option<&Value>) -> Value {
    let mut parts = Vec::new();
    for kind in COMPONENT_KEYS {
        let Some(value) = inline.and_then(|v| v.get(kind)) else { continue };
        let mut names = None;
        let count = match (kind, value) {
            ("hooks", Value::Obj(_)) => {
                let events: Vec<_> = props(field_object(value, "hooks")).into_iter()
                    .filter_map(|(key, groups)| Some((key.as_str(), array(Some(groups))?))).collect();
                names = Some(clean_names(events.iter().map(|(key, _)| *key)));
                events.into_iter().flat_map(|(_, groups)| groups)
                    .filter_map(|group| array(group.get("hooks"))).map(<[Value]>::len).sum()
            }
            ("mcpServers", Value::Obj(_)) => {
                let keys: Vec<_> = props(field_object(value, "mcpServers")).into_iter()
                    .filter(|(_, server)| entries(server).is_some()).map(|(key, _)| key.as_str()).collect();
                names = Some(clean_names(keys.iter().copied()));
                keys.len()
            }
            (_, Value::Obj(fields)) => fields.len().min(500),
            (_, Value::Arr(items)) => items.len().min(500),
            (_, Value::Str(s)) if !trim(s).is_empty() => 1,
            _ => 0,
        };
        if count != 0 {
            let mut part = vec![("kind".into(), Value::text(kind)), ("count".into(), Value::number(count as f64))];
            if let Some(names) = names {
                part.push(("names".into(), names));
            }
            parts.push(object(part));
        }
    }
    Value::Arr(parts)
}

fn list(value: &Value) -> Vec<Value> {
    match value {
        Value::Arr(items) => items.clone(),
        Value::Str(_) => vec![value.clone()],
        _ => Vec::new(),
    }
}

fn merge(mut fields: Object, other: Object) -> Object {
    for (key, value) in other {
        set(&mut fields, &key, value);
    }
    fields
}

/// Adds inline components and fills missing manifest information.
pub fn overlay_manifest(man: &Value, inline: Option<&Value>, mut warn: impl FnMut(String)) -> Value {
    let Some(inline) = inline else { return man.clone() };
    let mut out = entries(man).cloned().unwrap_or_default();
    for key in INFO_KEYS {
        if let (None, Some(value)) = (man.get(key), inline.get(key)) {
            set(&mut out, key, value.clone());
        }
    }
    for key in COMPONENT_KEYS {
        let Some(b) = inline.get(key) else { continue };
        let value = match man.get(key) {
            None => b.clone(),
            Some(a) => match (entries(a), entries(b)) {
                (Some(a), Some(b)) => object(merge(a.clone(), b.clone())),
                (None, None) => Value::Arr(list(a).into_iter().chain(list(b)).take(50).collect()),
                _ => {
                    warn(format!("The marketplace entry's {key} were not added: plugin.json already names {key} in another form (a path or a list instead of an object)."));
                    continue;
                }
            }
        };
        set(&mut out, key, value);
    }
    object(out)
}

fn absolute(path: &Path) -> Option<PathBuf> {
    let full = if path.is_absolute() { path.to_owned() } else { std::env::current_dir().ok()?.join(path) };
    let mut out = PathBuf::new();
    for component in full.components() {
        match component {
            Component::ParentDir => { out.pop(); }
            Component::CurDir => {}
            _ => out.push(component.as_os_str()),
        }
    }
    Some(out)
}

/// Resolves a manifest path lexically and rejects paths outside the given folder.
pub fn inside_plugin(root: &str, rel: &str) -> Option<String> {
    // /^([a-zA-Z]:|[\\/])/
    let re = pattern(r"^([a-zA-Z]:|[\\/])", false);
    if rel.is_empty() || rel.contains('\0') || matches(&re, rel) {
        return None;
    }
    let root = absolute(Path::new(root))?;
    let abs = absolute(&root.join(rel))?;
    let root = root.to_str()?;
    let abs = abs.to_str()?;
    (abs == root || abs.strip_prefix(root).is_some_and(|tail| tail.starts_with(MAIN_SEPARATOR)))
        .then(|| abs.to_owned())
}

fn as_number(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Num(n)) => n.to_string().parse().ok(),
        _ => None,
    }
}

/// Parses direct or wrapped hook definitions without running the hooks.
pub fn parse_hooks(json: &Value, plugin: &str, root: &str, mut warn: impl FnMut(String)) -> Value {
    let mut out = Vec::new();
    for (event, groups) in props(field_object(json, "hooks")) {
        let Some(groups) = array(Some(groups)) else { continue };
        let prompt_event = PROMPT_EVENTS.contains(&event.as_str());
        if !prompt_event && !COMMAND_ONLY_EVENTS.contains(&event.as_str()) {
            warn(format!("The {event} hook is not used by KesherAI."));
            continue;
        }
        for group in groups.iter().take(50) {
            for hook in array(group.get("hooks")).unwrap_or_default().iter().take(50) {
                let kind = string(hook.get("type"));
                let asks = matches!(kind, Some("prompt" | "agent"));
                let prompt = (asks && prompt_event).then(|| text(hook.get("prompt"), 8000)).flatten();
                let is_prompt = prompt.is_some();
                let agent = is_prompt && kind == Some("agent");
                if agent {
                    warn(format!("A {event} agent hook asks the local model, which may only list, search and read files in the chat's folder."));
                }
                let command = prompt.or_else(|| (kind == Some("command")).then(|| text(hook.get("command"), 4000)).flatten());
                let Some(command) = command else {
                    if let Some(kind) = kind.filter(|_| asks) {
                        warn(format!("A {event} {kind} hook was skipped (prompt hooks are used on {}).", PROMPT_EVENTS.join(", ")));
                    } else {
                        warn(format!("A {event} hook that is not a command was skipped."));
                    }
                    continue;
                };
                let timeout = as_number(hook.get("timeoutMs"))
                    .or_else(|| as_number(hook.get("timeout")).map(|n| n * 1000.0))
                    .unwrap_or(if is_prompt && !agent { 30_000.0 } else { 60_000.0 });
                let mut fields = vec![
                    ("plugin".into(), Value::text(plugin)), ("root".into(), Value::text(root)),
                    ("event".into(), Value::text(event)),
                ];
                if let Some(matcher) = text(group.get("matcher"), 200) {
                    fields.push(("matcher".into(), Value::text(matcher)));
                }
                fields.push(("command".into(), Value::text(command)));
                if is_prompt {
                    fields.push(("type".into(), Value::text("prompt")));
                }
                if agent {
                    fields.push(("agent".into(), Value::Bool(true)));
                }
                let floor = timeout.floor();
                let rounded = if timeout - floor >= 0.5 { floor + 1.0 } else { floor };
                fields.push(("timeoutMs".into(), Value::number(if rounded == 0.0 { 0.0 } else { rounded })));
                if !is_prompt && string(hook.get("onFailure")) == Some("block") {
                    fields.push(("onFailure".into(), Value::text("block")));
                }
                out.push(object(fields));
            }
        }
    }
    out.truncate(100);
    Value::Arr(out)
}

fn strings(value: Option<&Value>, limit: usize) -> Vec<Value> {
    array(value).unwrap_or_default().iter().filter(|v| string(Some(v)).is_some())
        .take(limit).cloned().collect()
}

fn string_map(value: Option<&Value>) -> Value {
    object(value.into_iter().flat_map(props).filter(|(_, v)| string(Some(v)).is_some())
        .take(100).cloned().collect())
}

/// Parses direct or wrapped MCP definitions without starting or connecting to servers.
pub fn parse_mcp_servers(json: &Value, mut warn: impl FnMut(String)) -> Value {
    let names = pattern(r"^[\w.-]{1,40}$", false);
    let urls = pattern(r"^https?://", "");
    let mut out = Vec::new();
    for (name, raw) in props(field_object(json, "mcpServers")).into_iter().take(30) {
        if !matches(&names, name) || entries(raw).is_none() {
            continue;
        }
        let server = if let Some(command) = text(raw.get("command"), 500) {
            vec![("transport".into(), Value::text("stdio")), ("command".into(), Value::text(command)),
                ("args".into(), Value::Arr(strings(raw.get("args"), 100))), ("env".into(), string_map(raw.get("env")))]
        } else if let Some(url) = text(raw.get("url"), 500).filter(|url| matches(&urls, url)) {
            vec![("transport".into(), Value::text("http")), ("url".into(), Value::text(url)),
                ("headers".into(), string_map(raw.get("headers")))]
        } else {
            warn(format!("The MCP server \"{name}\" has no command or address, so it was skipped."));
            continue;
        };
        if name != "__proto__" {
            out.push((name.clone(), object(server)));
        }
    }
    object(out)
}

fn replace_all(text: &str, needle: &str, replacement: &str) -> String {
    let mut out = String::new();
    let mut end = 0;
    for (start, found) in text.match_indices(needle) {
        out.push_str(&text[end..start]);
        end = start + found.len();
        let mut chars = replacement.chars().peekable();
        while let Some(c) = chars.next() {
            if c != '$' {
                out.push(c);
                continue;
            }
            let substitution = match chars.peek() {
                Some('$') => "$",
                Some('&') => found,
                Some('\x60') => &text[..start],
                Some('\'') => &text[end..],
                _ => { out.push('$'); continue; }
            };
            chars.next();
            out.push_str(substitution);
        }
    }
    out.push_str(&text[end..]);
    out
}

/// Substitutes both spellings of the Claude plugin root placeholder.
pub fn with_plugin_root(text: &str, root: &str) -> String {
    replace_all(&replace_all(text, "${CLAUDE_PLUGIN_ROOT}", root), "$CLAUDE_PLUGIN_ROOT", root)
}
