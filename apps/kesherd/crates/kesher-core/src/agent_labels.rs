//! Run labels and the built-in and project agent definitions.

use std::collections::{HashMap, HashSet};
use std::io::{self, ErrorKind};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{found, head, js_space, one_space, pattern, trim};
use kesher_base::json::Value;

macro_rules! regex {
    ($source:literal, $ignore_case:literal) => {{
        static RE: OnceLock<RegexMatcher> = OnceLock::new();
        RE.get_or_init(|| pattern($source, $ignore_case))
    }};
}

/// How many run labels are kept after a change.
pub const MAX_LABELS: usize = 1000;
const WRITE_DELAY_MS: f64 = 300.0;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Time, persistence and notifications for run labels. Paths and serialized data come from the library.
pub trait LabelIo {
    fn now(&self) -> f64;
    fn read_text(&mut self, file: &Path) -> io::Result<String>;
    fn write_text(&mut self, file: &Path, text: &str) -> io::Result<()>;
    /// Open the written file for read/write and sync it. Skip failed opens and report sync or close failures.
    fn sync_written_file(&mut self, file: &Path) -> io::Result<()>;
    fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()>;
    fn wait_ms(&mut self, millis: u64);
    fn changed(&mut self, run_id: &str);
    fn warn(&mut self, message: &str);
}

/// Owner-provided names and notes in order of last change.
pub struct AgentLabels {
    file: Option<PathBuf>,
    labels: Vec<(String, Value)>,
    deadline: Option<f64>,
}

impl AgentLabels {
    /// Create an empty store. With no file, changes only live in memory.
    pub fn new(file: Option<PathBuf>) -> Self {
        Self { file: file.filter(|path| !path.as_os_str().is_empty()), labels: Vec::new(), deadline: None }
    }

    /// Merge persisted labels into this store. Unreadable or malformed files are skipped.
    pub fn load(&mut self, io: &mut impl LabelIo) {
        let Some(file) = &self.file else { return };
        let Ok(text) = io.read_text(file) else { return };
        let Some(Value::Obj(members)) = Value::parse(&text) else { return };
        let mut unique = Vec::new();
        for (id, value) in members {
            insert(&mut unique, id, value);
        }
        for (id, value) in property_order(unique) {
            if run_id(&id) {
                let label = clean_label(&value, label_field(&value, "at").and_then(Value::as_f64));
                if has_text(&label) {
                    insert(&mut self.labels, id, label);
                }
            }
        }
    }

    /// Look up a run's current label.
    pub fn get(&self, run_id: &str) -> Option<&Value> {
        self.labels.iter().find(|(key, _)| key == run_id).map(|(_, label)| label)
    }

    /// Set or clear a label, schedule a write and notify the caller of the change.
    pub fn set(&mut self, id: &str, input: &Value, io: &mut impl LabelIo) -> Option<Value> {
        if !run_id(id) {
            return None;
        }
        let now = io.now();
        let label = clean_label(input, Some(now));
        self.labels.retain(|(key, _)| key != id);
        if has_text(&label) {
            self.labels.push((id.to_owned(), label.clone()));
        }
        let excess = self.labels.len().saturating_sub(MAX_LABELS);
        self.labels.drain(..excess);
        if self.file.is_some() && self.deadline.is_none() {
            self.deadline = Some(now + WRITE_DELAY_MS);
        }
        io.changed(id);
        Some(label)
    }

    /// The deadline for the caller's timer, in milliseconds on the supplied clock.
    pub fn write_deadline(&self) -> Option<f64> {
        self.deadline
    }

    /// Service the caller's timer. A burst of edits keeps the first scheduled deadline.
    pub fn write_due(&mut self, io: &mut impl LabelIo) {
        if self.deadline.is_some_and(|at| io.now() >= at) {
            self.flush(io);
        }
    }

    /// Write any pending change now. Each write finishes before a later write can start.
    pub fn flush(&mut self, io: &mut impl LabelIo) {
        if self.deadline.take().is_none() {
            return;
        }
        let Some(file) = &self.file else { return };
        let text = Value::Obj(property_order(self.labels.clone())).write();
        let counter = (NEXT_TEMP.fetch_add(1, Ordering::Relaxed) % MAX_SAFE_INTEGER + 1) % MAX_SAFE_INTEGER;
        let mut tmp = file.as_os_str().to_os_string();
        tmp.push(format!(".{}-{counter}.tmp", std::process::id()));
        let tmp = PathBuf::from(tmp);
        if let Err(error) = io.write_text(&tmp, &text).and_then(|()| replace_file(io, &tmp, file)) {
            io.warn(&format!("[agents] could not save the agent names: {error}"));
        }
    }
}

fn replace_file(io: &mut impl LabelIo, tmp: &Path, file: &Path) -> io::Result<()> {
    io.sync_written_file(tmp)?;
    for attempt in 0..20 {
        match io.rename(tmp, file) {
            Err(error) if matches!(error.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy) => {
                io.wait_ms(25 + attempt * 25);
            }
            result => return result,
        }
    }
    io.rename(tmp, file)
}

fn run_id(id: &str) -> bool {
    found(regex!(r"^[A-Za-z0-9_-]{1,64}$", false), id)
}

fn insert(members: &mut Vec<(String, Value)>, key: String, value: Value) {
    if let Some((_, old)) = members.iter_mut().find(|(name, _)| *name == key) {
        *old = value;
    } else {
        members.push((key, value));
    }
}

fn property_order(mut members: Vec<(String, Value)>) -> Vec<(String, Value)> {
    members.sort_by_key(|(key, _)| {
        key.parse::<u32>().ok().filter(|n| n.to_string() == *key).unwrap_or(u32::MAX)
    });
    members
}

fn label_field<'a>(label: &'a Value, key: &str) -> Option<&'a Value> {
    let Value::Obj(fields) = label else { return None };
    // JSON.parse retains the last value when a persisted field occurs more than once.
    fields.iter().rev().find(|(name, _)| name == key).map(|(_, value)| value)
}

fn clean_label(input: &Value, at: Option<f64>) -> Value {
    let clean = |key| {
        let text = label_field(input, key).and_then(Value::as_str).unwrap_or_default();
        let text = replace_all(regex!(r"\r\n?", false), text, "\n");
        replace_all(
            regex!(r"[\x{0}-\x{8}\x{b}\x{c}\x{e}-\x{1f}\x{7f}\x{200e}\x{200f}\x{202a}-\x{202e}\x{2066}-\x{2069}]", false),
            &text,
            "",
        )
    };
    let name = one_space(&clean("name"));
    let note = replace_all(regex!(r"\n{3,}", false), &clean("note"), "\n\n");
    let mut fields = Vec::new();
    for (key, text, limit) in [("name", name, 80), ("note", note, 500)] {
        let text = trim(head(trim(&text), limit));
        if !text.is_empty() {
            fields.push((key.to_owned(), Value::text(text)));
        }
    }
    if let Some(at) = at.filter(|at| at.is_finite() && *at > 0.0) {
        fields.push(("at".to_owned(), Value::number(at.floor())));
    }
    Value::Obj(fields)
}

fn has_text(label: &Value) -> bool {
    label.get("name").is_some() || label.get("note").is_some()
}

fn replace_all(re: &RegexMatcher, text: &str, replacement: &str) -> String {
    let mut out = String::new();
    let mut end = 0;
    re.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[end..m.start()]);
        out.push_str(replacement);
        end = m.end();
        true
    }).expect("fixed regex search");
    out.push_str(&text[end..]);
    out
}

/// Step caps for the four built-in helper kinds, in wire order.
pub const HELPER_STEPS: [(&str, u8); 4] = [("lookup", 8), ("research", 20), ("build", 30), ("operate", 25)];

const HELPER_TEXT: [(&str, &str); 4] = [
    (
        "Find where something is in the project, read files and quote them, list matches. Read only. Fast and small.",
        "You look things up. Search and read only what the task needs, then report exact paths, line numbers, names and short quotes.",
    ),
    (
        "Read code and the web on one question and summarise it with sources. Read only.",
        "You research one question. Read the code and the web as needed. Report what you found with its sources (paths or links), what it means for the task, and what stays unclear.",
    ),
    (
        "Make one change in its own copy of the project (a git worktree) and run the project's tests there; the change comes back as a diff to review, with the test result. Only in a code chat on a git project.",
        "You build one change. Read what you need, make the change with write_file and edit_file, keep it small and in the style of the code around it, run the project's checks with run_tests, then report what you changed, why, and whether the checks passed.",
    ),
    (
        "Do one task in the user's browser or on the computer: open pages, click, type, control an app. Every action that changes something waits for the user's approval on a card that names it.",
        "You operate the browser and the computer for one task. Look first (read the page or take a screenshot), then act one step at a time; each click, typing or opened page waits for the user's approval. Never type passwords, keys or payment details: ask the assistant to have the user do that. Report what you did, what you saw, and anything left for the user.",
    ),
];

/// An input for which the TypeScript entry point throws a TypeError.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TypeError;

/// The built-in definitions, with optional step overrides (missing or null fields use their defaults).
pub fn builtin_helpers(steps: Option<&Value>) -> Result<Value, TypeError> {
    if steps == Some(&Value::Null) {
        return Err(TypeError);
    }
    let helpers = HELPER_STEPS.into_iter().zip(HELPER_TEXT).map(|((kind, default), (description, instructions))| {
        let mut fields = vec![
            ("name".to_owned(), Value::text(kind)),
            ("kind".to_owned(), Value::text(kind)),
            ("source".to_owned(), Value::text("builtin")),
            ("tier".to_owned(), Value::text("auto")),
        ];
        if kind == "build" {
            fields.push(("write".to_owned(), Value::Bool(true)));
        }
        let steps = steps.and_then(|steps| steps.get(kind)).filter(|n| **n != Value::Null);
        fields.push(("maxTurns".to_owned(), steps.cloned().unwrap_or_else(|| Value::number(f64::from(default)))));
        fields.push(("description".to_owned(), Value::text(description)));
        fields.push(("instructions".to_owned(), Value::text(instructions)));
        Value::Obj(fields)
    }).collect();
    Ok(Value::Arr(helpers))
}

fn js_text(value: &Value) -> String {
    match value {
        Value::Str(text) => text.clone(),
        Value::Obj(_) => "[object Object]".to_owned(),
        Value::Arr(items) => items.iter().map(|item| {
            if *item == Value::Null { String::new() } else { js_text(item) }
        }).collect::<Vec<_>>().join(","),
        _ => value.write(),
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Str(s) => !s.is_empty(),
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

fn unquote(value: &str) -> &str {
    let value = value.strip_prefix(['"', '\'']).unwrap_or(value);
    value.strip_suffix(['"', '\'']).unwrap_or(value)
}

fn list(value: &str) -> impl Iterator<Item = &str> {
    let value = value.strip_prefix('[').unwrap_or(value);
    value.strip_suffix(']').unwrap_or(value).split(',').map(|part| unquote(trim(part))).filter(|part| !part.is_empty())
}

fn cap(value: Option<&str>) -> Option<Value> {
    let value = trim(value?);
    let number = if let Some((radix, digits)) = value.strip_prefix("0x").or_else(|| value.strip_prefix("0X")).map(|s| (16, s))
        .or_else(|| value.strip_prefix("0b").or_else(|| value.strip_prefix("0B")).map(|s| (2, s)))
        .or_else(|| value.strip_prefix("0o").or_else(|| value.strip_prefix("0O")).map(|s| (8, s)))
    {
        digits.chars().try_fold(0.0, |n, c| Some(n * f64::from(radix) + f64::from(c.to_digit(radix)?)))?
    } else {
        if !found(regex!(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$", false), value) {
            return None;
        }
        value.parse::<f64>().ok()?
    };
    (number.is_finite() && number > 0.0).then(|| Value::number(number.round().min(60.0)))
}

fn mapped_tools(tool: &str) -> Option<&'static [&'static str]> {
    Some(match tool {
        "edit" | "multiedit" => &["edit_file"],
        "write" => &["write_file"],
        "read" => &["read_file", "view_image", "read_document"],
        "grep" => &["search", "find_symbol"],
        "glob" => &["list_files", "code_map"],
        "ls" => &["list_files"],
        "websearch" => &["web_search"],
        "webfetch" => &["web_fetch"],
        _ => return None,
    })
}

fn object_prototype(key: &str) -> Option<String> {
    let function = match key {
        "constructor" => "Object",
        "toString" | "toLocaleString" | "valueOf" | "hasOwnProperty" | "isPrototypeOf"
        | "propertyIsEnumerable" | "__defineGetter__" | "__defineSetter__" | "__lookupGetter__"
        | "__lookupSetter__" => key,
        "__proto__" => return Some("[object Object]".to_owned()),
        _ => return None,
    };
    Some(format!("function {function}() {{ [native code] }}"))
}

/// Read frontmatter and instructions, using the filename as a fallback name.
pub fn parse_agent_file(text: &Value, fallback_name: &Value) -> Result<Option<Value>, TypeError> {
    parse_file(&js_text(text), fallback_name.as_str())
}

fn parse_file(text: &str, fallback_name: Option<&str>) -> Result<Option<Value>, TypeError> {
    let re = regex!(r"(?s)^---\r?\n(.*?)\r?\n---\r?\n?(.*)$", false);
    let mut captures = re.new_captures().expect("fixed frontmatter captures");
    if !re.captures(text.as_bytes(), &mut captures).expect("fixed frontmatter search") {
        return Ok(None);
    }
    let captured = |index| {
        let m = captures.get(index).expect("frontmatter capture");
        &text[m.start()..m.end()]
    };
    let mut fields = HashMap::new();
    for line in captured(1).lines() {
        let Some((key, value)) = line.split_once(':') else { continue };
        let key = key.trim_end_matches(js_space);
        let value = value.trim_start_matches(js_space);
        if found(regex!(r"^[A-Za-z_-]+$", false), key) && !value.contains(['\r', '\n', '\u{2028}', '\u{2029}']) {
            fields.insert(key.to_ascii_lowercase(), unquote(trim(value)));
        }
    }
    let field = |key| fields.get(key).copied();
    let name = field("name").filter(|s| !s.is_empty()).or(fallback_name).ok_or(TypeError)?;
    let name = head(trim(name), 60);
    let description = head(field("description").unwrap_or_default(), 500);
    let instructions = head(trim(captured(2)), 20_000);
    if name.is_empty() || description.is_empty() || instructions.is_empty() {
        return Ok(None);
    }

    let mut result = vec![
        ("name".to_owned(), Value::text(name)),
        ("description".to_owned(), Value::text(description)),
        ("instructions".to_owned(), Value::text(instructions)),
    ];
    if let Some(model) = field("model") {
        if model.contains('/') {
            result.push(("model".to_owned(), Value::text(model)));
        } else {
            let tier = match model.to_lowercase().as_str() {
                "haiku" | "small" => Some("small"),
                "opus" | "strong" => Some("strong"),
                "auto" => Some("auto"),
                "__proto__" => {
                    result.push(("tier".to_owned(), Value::Obj(Vec::new())));
                    None
                }
                _ => None,
            };
            if let Some(tier) = tier {
                result.push(("tier".to_owned(), Value::text(tier)));
            }
        }
    }
    if let Some(raw) = field("tools") {
        let mut tools = Vec::new();
        let mut seen = HashSet::new();
        let mut write = false;
        for tool in list(raw) {
            write |= found(regex!(r"^(edit|write|multiedit|edit_file|write_file)$", true), tool);
            let lower = tool.to_lowercase();
            if let Some(mapped) = mapped_tools(&lower) {
                for &name in mapped {
                    if seen.insert((false, name.to_owned())) {
                        tools.push(Value::text(name));
                    }
                }
            } else if object_prototype(&lower).is_some() {
                if seen.insert((true, lower.clone())) {
                    tools.push(if lower == "__proto__" { Value::Obj(Vec::new()) } else { Value::Null });
                }
            } else if seen.insert((false, tool.to_owned())) {
                tools.push(Value::text(tool));
            }
        }
        if !tools.is_empty() {
            result.push(("tools".to_owned(), Value::Arr(tools)));
        }
        if write {
            result.push(("write".to_owned(), Value::Bool(true)));
        }
    }
    if field("background").is_some_and(|s| found(regex!(r"^true$", true), s)) {
        result.push(("background".to_owned(), Value::Bool(true)));
    }
    if let Some(turns) = cap(field("maxturns").or_else(|| field("steps"))) {
        result.push(("maxTurns".to_owned(), turns));
    }
    if let Some(minutes) = cap(field("maxminutes")) {
        result.push(("maxMinutes".to_owned(), minutes));
    }
    result.push(("source".to_owned(), Value::text("project")));
    Ok(Some(Value::Obj(result)))
}

fn claude_tool(key: &str) -> Option<&'static str> {
    Some(match key {
        "read_file" => "Read",
        "search" => "Grep",
        "list_files" => "Glob",
        "web_search" => "WebSearch",
        "web_fetch" => "WebFetch",
        "edit_file" => "Edit",
        "write_file" => "Write",
        _ => return None,
    })
}

/// Write Claude Code frontmatter and the instruction body.
pub fn agent_file_text(agent: &Value) -> Result<String, TypeError> {
    let required = |key| agent.get(key).and_then(Value::as_str).ok_or(TypeError);
    let one = |text| trim(&replace_all(regex!(r"[\r\n]+", false), text, " ")).to_owned();
    let mut lines = vec![
        "---".to_owned(),
        format!("name: {}", one(required("name")?)),
        format!("description: {}", one(required("description")?)),
    ];
    match agent.get("tools") {
        Some(Value::Arr(tools)) if !tools.is_empty() => {
            let mut seen = HashSet::new();
            let mut unique = Vec::new();
            for tool in tools {
                let key = js_text(tool);
                if let Some(mapped) = claude_tool(&key) {
                    if seen.insert((false, Value::text(mapped).write())) {
                        unique.push(mapped.to_owned());
                    }
                } else if let Some(inherited) = object_prototype(&key) {
                    if seen.insert((true, key)) {
                        unique.push(inherited);
                    }
                } else if matches!(tool, Value::Arr(_) | Value::Obj(_)) || seen.insert((false, tool.write())) {
                    unique.push(if *tool == Value::Null { String::new() } else { key });
                }
            }
            lines.push(format!("tools: {}", unique.join(", ")));
        }
        Some(Value::Str(s)) if !s.is_empty() => return Err(TypeError),
        Some(Value::Obj(_)) if agent.get("tools").and_then(|tools| tools.get("length")).is_some_and(truthy) => return Err(TypeError),
        _ => {}
    }
    let model = agent.get("model").filter(|v| **v != Value::Null)
        .or_else(|| agent.get("tier").filter(|v| **v != Value::Null));
    lines.push(format!("model: {}", model.map_or_else(|| "auto".to_owned(), js_text)));
    if agent.get("background").is_some_and(truthy) {
        lines.push("background: true".to_owned());
    }
    for key in ["maxTurns", "maxMinutes"] {
        if let Some(cap) = agent.get(key).filter(|v| truthy(v)) {
            lines.push(format!("{key}: {}", js_text(cap)));
        }
    }
    lines.extend(["---".to_owned(), trim(required("instructions")?).to_owned(), String::new()]);
    Ok(lines.join("\n"))
}

/// Clock and directory reads for project agent discovery.
pub trait ProjectAgentIo {
    fn now(&self) -> f64;
    fn read_dir(&mut self, dir: &Path) -> io::Result<Vec<String>>;
    fn size(&mut self, file: &Path) -> io::Result<u64>;
    fn read_text(&mut self, file: &Path) -> io::Result<String>;
}

/// Project agent discovery and its per-workspace cache.
#[derive(Default)]
pub struct ProjectAgents {
    cache: HashMap<String, (f64, Value)>,
}

impl ProjectAgents {
    /// Read .kesher first, then .claude. The first definition of a name wins.
    pub fn project_agents(&mut self, workspace: Option<&Value>, fresh: bool, io: &mut impl ProjectAgentIo) -> Result<Value, TypeError> {
        let Some(workspace) = workspace.filter(|w| truthy(w)) else {
            return Ok(Value::Arr(Vec::new()));
        };
        let workspace = workspace.as_str().ok_or(TypeError)?;
        if let Some((_, agents)) = self.cache.get(workspace).filter(|(at, _)| !fresh && io.now() - at < 30_000.0) {
            return Ok(agents.clone());
        }
        let mut agents = Vec::new();
        let mut seen = HashSet::new();
        for parent in [".kesher", ".claude"] {
            let dir = normalized_path(&Path::new(workspace).join(parent).join("agents"));
            let Ok(mut names) = io.read_dir(&dir) else { continue };
            names.retain(|name| name.ends_with(".md") && single_name(name));
            names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            for name in names {
                if agents.len() >= 20 {
                    break;
                }
                let file = dir.join(&name);
                let Ok(size) = io.size(&file) else { continue };
                if size > 64 * 1024 {
                    continue;
                }
                let Ok(text) = io.read_text(&file) else { continue };
                let Ok(Some(Value::Obj(mut agent))) = parse_file(&text, name.strip_suffix(".md")) else { continue };
                let agent_name = agent[0].1.as_str().expect("parsed agent name");
                if seen.insert(agent_name.to_lowercase()) {
                    agent.push(("file".to_owned(), Value::text(format!("{parent}/agents/{name}"))));
                    agents.push(Value::Obj(agent));
                }
            }
        }
        let agents = Value::Arr(agents);
        self.cache.insert(workspace.to_owned(), (io.now(), agents.clone()));
        Ok(agents)
    }
}

fn normalized_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir if matches!(normalized.components().next_back(), Some(Component::Normal(_))) => {
                normalized.pop();
            }
            Component::ParentDir if normalized.has_root() => {}
            part => normalized.push(part.as_os_str()),
        }
    }
    normalized
}

fn single_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    matches!(parts.next(), Some(Component::Normal(part)) if part == name) && parts.next().is_none()
}
