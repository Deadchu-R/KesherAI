//! `claude-plugin.ts` (R186): reads a Claude Code plugin's folder into what KesherAI offers from it. Nothing is run and
//! nothing calls it yet. `tests/claude_plugin.rs` compares with the TypeScript.
//!
//! Stricter than the TypeScript: a file whose real place (after links) is outside the plugin's folder is not read.

use std::path::{Component, Path, PathBuf, MAIN_SEPARATOR};

use kesher_base::js;
use kesher_base::json::Value;

use crate::agent_labels::parse_agent_file;
use crate::mcpb::{parse_user_config, user_config_value};
use crate::plugin_deps::{normalize_name, parse_dependencies};
use crate::plugins::hooks::{HOOK_EVENTS, PROMPT_HOOK_EVENTS};
use crate::skill_store::{collation, parse_skill_markdown};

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
    (value.write().encode_utf16().count() <= MAX_INLINE).then_some(value)
}

const MAX_FILE: u64 = 256 * 1024;
const MAX_SKILL_BYTES: u64 = 64 * 1024;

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

/// `.slice(0, limit)` in UTF-16 units.
fn slice(text: &str, limit: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(limit).collect::<Vec<_>>())
}

fn text(value: Option<&Value>, limit: usize) -> Option<String> {
    string(value).map(js::trim).filter(|s| !s.is_empty()).map(|s| slice(s, limit))
}

fn field_object<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).filter(|v| entries(v).is_some()).unwrap_or(value)
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn clean_names<'a>(names: impl IntoIterator<Item = &'a str>) -> Value {
    let keep = |name: &str| slice(&name.chars().filter(|c| word(*c) || matches!(c, '.' | ':' | '@' | '-')).collect::<String>(), 40);
    Value::Arr(names.into_iter().map(keep).filter(|name| !name.is_empty()).take(8).map(Value::Str).collect())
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
            (_, Value::Str(s)) if !js::trim(s).is_empty() => 1,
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
    let b = rel.as_bytes();
    let rooted = matches!(b.first(), Some(b'/' | b'\\')) || (b.len() > 1 && b[0].is_ascii_alphabetic() && b[1] == b':');
    if rel.is_empty() || rel.contains('\0') || rooted {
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
        let prompt_event = PROMPT_HOOK_EVENTS.contains(&event.as_str());
        if !HOOK_EVENTS.contains(&event.as_str()) {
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
                        warn(format!("A {event} {kind} hook was skipped (prompt hooks are used on {}).", PROMPT_HOOK_EVENTS.join(", ")));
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
    let named = |name: &str| (1..=40).contains(&name.len()) && name.chars().all(|c| word(c) || matches!(c, '.' | '-'));
    let mut out = Vec::new();
    for (name, raw) in props(field_object(json, "mcpServers")).into_iter().take(30) {
        if !named(name) || entries(raw).is_none() {
            continue;
        }
        let server = if let Some(command) = text(raw.get("command"), 500) {
            vec![("transport".into(), Value::text("stdio")), ("command".into(), Value::text(command)),
                ("args".into(), Value::Arr(strings(raw.get("args"), 100))), ("env".into(), string_map(raw.get("env")))]
        } else if let Some(url) = text(raw.get("url"), 500).filter(|url| url.starts_with("http://") || url.starts_with("https://")) {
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

/// The real place of `path` is the plugin's folder or inside it.
fn really_inside(root: &Path, path: &Path) -> bool {
    matches!((root.canonicalize(), path.canonicalize()), (Ok(root), Ok(path)) if path.starts_with(&root))
}

fn warn(warnings: &mut Vec<String>, line: String) {
    if warnings.len() < 40 {
        warnings.push(line);
    }
}

fn read_text(root: &Path, abs: &Path, warnings: &mut Vec<String>, rel: &str) -> Option<String> {
    let st = std::fs::symlink_metadata(abs).ok()?;
    if !st.is_file() || !really_inside(root, abs) {
        warn(warnings, format!("{rel} is not a regular file, so it was skipped."));
        return None;
    }
    if st.len() > MAX_FILE {
        warn(warnings, format!("{rel} is bigger than 256 KB, so it was skipped."));
        return None;
    }
    std::fs::read(abs).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
}

fn paths_of(v: Option<&Value>, fallback: &str) -> Vec<String> {
    match v {
        None => vec![fallback.to_string()],
        Some(Value::Str(s)) => vec![s.clone()],
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).take(50).map(str::to_string).collect(),
        Some(_) => Vec::new(),
    }
}

/// A folder's entries in byte order (Node's `readdir`): the name and whether it is a file or a folder (no links).
fn entries_of(dir: &Path) -> Vec<(String, bool, bool)> {
    let Ok(read) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<_> = read
        .flatten()
        .filter_map(|e| {
            let kind = e.file_type().ok()?;
            Some((e.file_name().to_string_lossy().into_owned(), kind.is_file(), kind.is_dir()))
        })
        .collect();
    out.sort();
    out
}

fn stem(name: &str) -> String {
    name.strip_suffix(".md").filter(|s| !s.is_empty()).unwrap_or(name).to_string()
}

struct Markdown {
    name: String,
    abs: PathBuf,
    rel: String,
}

fn markdown_in(root: &str, rel: &str, warnings: &mut Vec<String>) -> Vec<Markdown> {
    let Some(abs) = inside_plugin(root, rel).map(PathBuf::from) else {
        warn(warnings, format!("The path {} leaves the plugin folder, so it was skipped.", slice(rel, 80)));
        return Vec::new();
    };
    let Ok(st) = std::fs::symlink_metadata(&abs) else { return Vec::new() };
    let mut out = Vec::new();
    if st.is_file() {
        let name = abs.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if name.ends_with(".md") {
            out.push(Markdown { name: stem(&name), abs, rel: rel.to_string() });
        }
    } else if st.is_dir() {
        let mut entries = entries_of(&abs);
        entries.sort_by_cached_key(|(name, ..)| collation(name));
        for (name, file, dir) in entries {
            if file && name.ends_with(".md") {
                out.push(Markdown { name: stem(&name), abs: abs.join(&name), rel: format!("{rel}/{name}") });
            } else if dir {
                for (inner, _, _) in entries_of(&abs.join(&name)).into_iter().filter(|(n, file, _)| *file && n.ends_with(".md")) {
                    out.push(Markdown { name: format!("{name}:{}", stem(&inner)), abs: abs.join(&name).join(&inner), rel: format!("{rel}/{name}/{inner}") });
                }
            }
        }
    }
    out.truncate(200);
    out
}

/// `discoverSkills` of packages/skills: the first skill of each name, by name.
fn discover_skills(root: &Path, folders: &[String]) -> Vec<Value> {
    let mut found: Vec<(String, Value)> = Vec::new();
    for folder in folders {
        for (entry, _, is_dir) in entries_of(Path::new(folder)) {
            let dir = Path::new(folder).join(&entry);
            let file = dir.join("SKILL.md");
            let readable = is_dir && std::fs::metadata(&file).is_ok_and(|m| m.is_file() && m.len() <= MAX_SKILL_BYTES) && really_inside(root, &file);
            let Some(bytes) = readable.then(|| std::fs::read(&file).ok()).flatten() else { continue };
            // Only the head is read (`HEAD_BYTES`).
            let (matter, _) = parse_skill_markdown(&String::from_utf8_lossy(&bytes[..bytes.len().min(8 * 1024)]));
            let mut meta: Object = Vec::new();
            for (key, value) in &matter {
                if key != "name" && key != "description" && key != "__proto__" {
                    set(&mut meta, key, Value::text(value.as_str()));
                }
            }
            let last = |key: &str| matter.iter().rev().find(|m| m.0 == key).map(|m| m.1.as_str()).unwrap_or("");
            let name = Some(last("name")).filter(|n| !n.is_empty()).unwrap_or(&entry).to_string();
            let description = last("description");
            if description.is_empty() || found.iter().any(|(n, _)| *n == name) {
                continue;
            }
            let skill = vec![("name".into(), Value::text(name.as_str())), ("description".into(), Value::Str(slice(description, 1024))), ("dir".into(), Value::Str(dir.to_string_lossy().into_owned())), ("meta".into(), object(meta))];
            found.push((name, Value::Obj(skill)));
        }
    }
    found.sort_by_cached_key(|(name, _)| collation(name));
    found.into_iter().map(|(_, skill)| skill).collect()
}

fn add_command(commands: &mut Vec<Value>, plugin: &str, name: &str, body: &str, desc: Option<&str>) {
    let (matter, md) = parse_skill_markdown(body);
    let last = |key: &str| matter.iter().rev().find(|m| m.0 == key).map(|m| m.1.as_str());
    let first = md.split('\n').find(|l| !js::trim(l).is_empty()).map(|l| {
        let bare = l.trim_start_matches('#');
        if bare.len() == l.len() { l } else { bare.trim_start_matches(char::is_whitespace) }
    });
    let title = slice(last("description").or(desc).or(first).unwrap_or(name), 120);
    let text = js::trim(&md);
    if text.is_empty() || commands.len() >= 200 {
        return;
    }
    let mut out = vec![("command".into(), Value::Str(format!("{plugin}:{name}").to_lowercase())), ("title".into(), Value::Str(title)), ("text".into(), Value::Str(slice(text, 20_000)))];
    if let Some(hint) = last("argument-hint").filter(|h| !h.is_empty()) {
        out.push(("hint".into(), Value::Str(slice(hint, 100))));
    }
    commands.push(Value::Obj(out));
}

/// The text of each JSON file a manifest key names (or the standard one).
fn json_files(root: &str, named: Option<&Value>, fallback: &str, what: &str, warnings: &mut Vec<String>) -> Vec<Value> {
    let mut out = Vec::new();
    for rel in paths_of(named, fallback) {
        let Some(text) = inside_plugin(root, &rel).and_then(|abs| read_text(Path::new(root), Path::new(&abs), warnings, &rel)) else { continue };
        match Value::parse(&text) {
            Some(json) => out.push(json),
            None => warn(warnings, format!("{rel} is not valid JSON, so its {what} were skipped.")),
        }
    }
    out
}

/// `loadPlugin`: the `LoadedPlugin` of the folder `root`, as JSON.
pub fn load_plugin(root: &str, fallback_name: Option<&str>, inline: Option<&Value>) -> Value {
    let base = Path::new(root);
    let mut warnings = Vec::new();
    let mut man = Value::Obj(Vec::new());
    let manifest = base.join(".claude-plugin").join("plugin.json");
    if let Some(text) = read_text(base, &manifest, &mut warnings, ".claude-plugin/plugin.json") {
        match Value::parse(&text) {
            Some(json @ Value::Obj(_)) => man = json,
            Some(_) => {}
            None => warn(&mut warnings, "plugin.json is not valid JSON, so the standard folders were used.".into()),
        }
    }
    let own = man.clone();
    let man = overlay_manifest(&man, inline, |w| warn(&mut warnings, w));
    let get = |key: &str| man.get(key);
    let is_object = |key: &str| get(key).and_then(entries).is_some();
    let also_default = |key: &str| own.get(key).is_none() && is_object(key);
    // Where to look for files: not where the manifest holds the entries themselves.
    let named = |key: &str| get(key).filter(|_| !is_object(key));
    let folder = fallback_name.map(str::to_string).unwrap_or_else(|| base.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
    let name = normalize_name(&text(get("name"), 60).unwrap_or(folder));
    let name = Some(name.trim_matches('-')).filter(|n| !n.is_empty()).unwrap_or("plugin").to_string();
    let author = text(get("author"), 100).or_else(|| text(get("author").and_then(|a| a.get("name")), 100));

    let mut skill_roots = Vec::new();
    for rel in paths_of(get("skills"), "skills") {
        match inside_plugin(root, &rel) {
            Some(abs) => skill_roots.push(abs),
            None => warn(&mut warnings, format!("The path {} leaves the plugin folder, so it was skipped.", slice(&rel, 80))),
        }
    }
    let skills = discover_skills(base, &skill_roots);

    let mut commands = Vec::new();
    if let Some(named_commands) = get("commands").filter(|_| is_object("commands")) {
        for (command, v) in props(named_commands).into_iter().take(100) {
            let inline_text = text(v.get("content"), 20_000);
            let source = text(v.get("source"), 500);
            let abs = source.as_deref().and_then(|s| inside_plugin(root, s));
            let body = inline_text.or_else(|| abs.and_then(|abs| read_text(base, Path::new(&abs), &mut warnings, source.as_deref().unwrap_or(""))));
            match body.filter(|b| !b.is_empty()) {
                Some(body) => add_command(&mut commands, &name, command, &body, text(v.get("description"), 120).as_deref()),
                None => warn(&mut warnings, format!("The command {} has no readable text, so it was skipped.", slice(command, 40))),
            }
        }
    }
    if !is_object("commands") || also_default("commands") {
        for rel in paths_of(named("commands"), "commands") {
            for f in markdown_in(root, &rel, &mut warnings) {
                if let Some(body) = read_text(base, &f.abs, &mut warnings, &f.rel).filter(|b| !b.is_empty()) {
                    add_command(&mut commands, &name, &f.name, &body, None);
                }
            }
        }
    }

    let mut agents = Vec::new();
    for rel in paths_of(get("agents"), "agents") {
        for f in markdown_in(root, &rel, &mut warnings) {
            let Some(body) = read_text(base, &f.abs, &mut warnings, &f.rel).filter(|b| !b.is_empty()) else { continue };
            match parse_agent_file(&Value::text(body.as_str()), &Value::text(f.name.as_str())) {
                Ok(Some(Value::Obj(mut agent))) if agents.len() < 50 => {
                    for (key, value) in &mut agent {
                        if key == "name" {
                            *value = Value::Str(slice(&format!("{name}:{}", value.as_str().unwrap_or("")), 60));
                        }
                    }
                    agents.push(Value::Obj(agent));
                }
                _ => warn(&mut warnings, format!("{} is not a valid agent file (it needs name, description and instructions).", f.rel)),
            }
        }
    }

    let list = |v: Value| match v {
        Value::Arr(items) => items,
        _ => Vec::new(),
    };
    let mut hooks = Vec::new();
    if let Some(inline_hooks) = get("hooks").filter(|_| is_object("hooks")) {
        hooks = list(parse_hooks(inline_hooks, &name, root, |w| warn(&mut warnings, w)));
    }
    if !is_object("hooks") || also_default("hooks") {
        for json in json_files(root, named("hooks"), "hooks/hooks.json", "hooks", &mut warnings) {
            hooks.extend(list(parse_hooks(&json, &name, root, |w| warn(&mut warnings, w))));
        }
    }

    let fields = |v: Value| match v {
        Value::Obj(fields) => fields,
        _ => Vec::new(),
    };
    let mut servers: Object = Vec::new();
    if let Some(inline_servers) = get("mcpServers").filter(|_| is_object("mcpServers")) {
        servers = fields(parse_mcp_servers(inline_servers, |w| warn(&mut warnings, w)));
    }
    if !is_object("mcpServers") || also_default("mcpServers") {
        for json in json_files(root, named("mcpServers"), ".mcp.json", "MCP servers", &mut warnings) {
            servers = merge(servers, fields(parse_mcp_servers(&json, |w| warn(&mut warnings, w))));
        }
    }
    let mut user_config = Value::Obj(Vec::new());
    if let Some(raw) = get("userConfig") {
        match parse_user_config(Some(raw)) {
            Ok(list) => user_config = user_config_value(&list),
            Err(e) => warn(&mut warnings, format!("The plugin's settings (userConfig) were skipped: {}", e.message)),
        }
    }
    for (key, path, what) in [("outputStyles", "output-styles", "Output styles"), ("lspServers", ".lsp.json", "Language servers (LSP)")] {
        if get(key).is_some() || std::fs::symlink_metadata(base.join(path)).is_ok() {
            warn(&mut warnings, format!("{what} ({path}) are not used by KesherAI."));
        }
    }
    let dependencies = get("dependencies").map(parse_dependencies).unwrap_or_default().into_iter().map(|d| {
        let mut out = vec![("name".into(), Value::Str(d.name)), ("range".into(), Value::Str(d.range))];
        out.extend(d.market.map(|m| ("market".into(), Value::Str(m))));
        Value::Obj(out)
    });

    let mut out: Object = vec![("name".into(), Value::Str(name.clone()))];
    let mut put = |key: &str, value: Option<String>| out.extend(value.map(|v| (key.to_string(), Value::Str(v))));
    put("version", text(get("version"), 50));
    put("description", text(get("description"), 500));
    put("author", author);
    put("homepage", text(get("homepage"), 200));
    out.extend([
        ("skillRoots".into(), Value::Arr(skill_roots.into_iter().map(Value::Str).collect())),
        ("skills".into(), Value::Arr(skills)),
        ("commands".into(), Value::Arr(commands)),
        ("agents".into(), Value::Arr(agents)),
        ("hooks".into(), Value::Arr(hooks)),
        ("mcpServers".into(), object(servers)),
        ("userConfig".into(), user_config),
        ("dependencies".into(), Value::Arr(dependencies.collect())),
        ("warnings".into(), Value::Arr(warnings.into_iter().map(Value::Str).collect())),
    ]);
    Value::Obj(out)
}
