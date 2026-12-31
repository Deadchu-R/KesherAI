//! Decisions for testing a Blueprint and connecting Unity AI Assistant.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};
use kesher_core::engines::js::normal;

use crate::bp_ops::{given, js_string, string_or, truthy};

/// First bridge version with the play commands.
pub const TEST_BRIDGE: &str = "0.1.8";

/// Remove engine noise, fold consecutive repeats, and shorten the remaining lines.
pub fn clean_log(lines: &Value, max: f64) -> Result<Vec<Value>, String> {
    let lines = match lines {
        Value::Arr(lines) => lines,
        Value::Str(text) if text.is_empty() => return Ok(Vec::new()),
        Value::Str(_) => return Err("Cannot read properties of undefined (reading 'replace')".into()),
        _ => return Err("lines is not iterable".into()),
    };
    let noise = js::pattern(r"^(LogSlate|LogRenderer|LogD3D|LogRHI|LogShaderCompilers|LogDerivedDataCache|LogStreaming|LogTexture|LogAudio|LogEOS|LogOnline|LogNet|LogHttp|LogPlayLevel|LogUObjectHash|LogAssetRegistry|LogContentBrowser|LogEditorViewport|LogTemp)$", false);
    let housekeeping = js::pattern(r"^(LogHAL|LogWindows|LogInit|LogPakFile|LogConfig|LogShaderLibrary|LogVirtualization)$", false);
    let mut out = Vec::new();
    let mut last = String::new();
    let mut repeat = 0;
    let fold = |count| object([
        ("kind", Value::text("log")),
        ("category", Value::text("")),
        ("text", Value::text(format!("(the line above {count} more times)"))),
    ]);
    for line in lines {
        if *line == Value::Null {
            return Err("Cannot read properties of null (reading 'category')".into());
        }
        let category = property(line, "category");
        let kind = property(line, "kind");
        if matches(&housekeeping, &category) || (string(line, "kind") != "error" && matches(&noise, &category)) {
            continue;
        }
        let key = format!("{kind}|{category}|{}", property(line, "text"));
        if key == last {
            repeat += 1;
            continue;
        }
        if repeat != 0 {
            out.push(fold(repeat));
        }
        repeat = 0;
        last = key;
        let text = line.get("text").and_then(Value::as_str).ok_or_else(|| match line.get("text") {
            None => "Cannot read properties of undefined (reading 'replace')",
            Some(Value::Null) => "Cannot read properties of null (reading 'replace')",
            _ => "l.text.replace is not a function",
        }.to_string())?;
        let mut line = line.clone();
        // JavaScript's global /\s+/ replacement, including its exact whitespace set.
        let cleaned = js::one_space(text);
        set(&mut line, "text", Value::text(js::head(js::trim(&cleaned), 400)));
        out.push(line);
        if out.len() as f64 >= max {
            break;
        }
    }
    if repeat != 0 {
        out.push(fold(repeat));
    }
    Ok(out)
}

fn property(value: &Value, key: &str) -> String {
    value.get(key).map_or_else(|| "undefined".into(), js_string)
}

fn matches(pattern: &RegexMatcher, text: &str) -> bool {
    pattern.is_match(text.as_bytes()).unwrap_or(false)
}

fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn set(value: &mut Value, key: &str, field: Value) {
    if let Value::Obj(fields) = value {
        if let Some((_, old)) = fields.iter_mut().find(|(name, _)| name == key) {
            *old = field;
        } else {
            fields.push((key.into(), field));
        }
    }
}

static EMPTY: Value = Value::Arr(Vec::new());

fn items(value: &Value) -> &[Value] {
    match value {
        Value::Arr(values) => values,
        _ => &[],
    }
}

fn round(n: f64) -> f64 {
    let floor = n.floor();
    if n - floor >= 0.5 { floor + 1.0 } else { floor }
}

fn number(text: &str) -> f64 {
    let text = js::trim(text);
    if text.is_empty() {
        return 0.0;
    }
    for (prefixes, radix) in [(["0x", "0X"], 16), (["0o", "0O"], 8), (["0b", "0B"], 2)] {
        if let Some(digits) = prefixes.iter().find_map(|prefix| text.strip_prefix(prefix)) {
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits.chars().fold(0.0, |n, digit| {
                n * f64::from(radix) + digit.to_digit(radix).map_or(f64::NAN, f64::from)
            });
        }
    }
    match text {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if text.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b)) => {
            text.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

fn numeric_option(value: &Value, key: &str, default: f64) -> f64 {
    given(value, key).map_or(default, |value| match value {
        Value::Bool(b) => f64::from(u8::from(*b)),
        _ => number(&js_string(value)),
    })
}

fn newer(have: &str) -> bool {
    let mut have = have.split('.').map(number).chain(std::iter::repeat(0.0));
    for need in TEST_BRIDGE.split('.').map(number) {
        let version = have.next().unwrap_or_default();
        if version != need {
            return version > need;
        }
    }
    true
}

/// Editor requests, wait and cancellation, and access to the bridge's screenshot.
pub trait TestBridge {
    fn connected(&self) -> bool;
    fn status(&mut self) -> Result<Value, String>;
    fn request(&mut self, command: &str, args: Value, timeout_ms: u64) -> Result<Value, String>;
    fn now_ms(&self) -> f64;
    fn aborted(&self) -> bool;
    fn sleep_ms(&mut self, ms: u64);
    fn read_picture(&mut self, path: &str) -> Result<Vec<u8>, String>;
}

/// The report and optional PNG bytes from a play session.
pub struct TestRun {
    pub report: Value,
    pub picture: Option<Vec<u8>>,
}

/// Compile and play in the editor, then request the final log and picture.
pub fn run_blueprint_test(bridge: &mut impl TestBridge, path: &str, opts: &Value) -> Result<TestRun, String> {
    if !bridge.connected() {
        return Err("Open the project in Unreal first: a test runs the game in the editor.".into());
    }
    let status = bridge.status()?;
    if let Some(have) = status.get("editor").and_then(|editor| given(editor, "bridge")) {
        if truthy(Some(have)) {
            let have = have.as_str().ok_or("have.split is not a function")?;
            if !newer(have) {
                return Err(format!("Testing needs the KesherAI Bridge plugin {TEST_BRIDGE} (installed {have}). Press \"Update automatically\" at the top of the Unreal page."));
            }
        }
    }
    let seconds = round(numeric_option(opts, "seconds", 6.0)).clamp(1.0, 60.0);
    let start = bridge.request("play", object([
        ("path", Value::text(path)),
        ("place", Value::Bool(opts.get("place") != Some(&Value::Bool(false)))),
    ]), 120_000)?;
    let compile = given(&start, "compile").unwrap_or(&EMPTY).clone();
    if !truthy(start.get("started")) {
        let report = object([
            ("played", Value::Bool(false)),
            ("reason", given(&start, "reason").cloned().unwrap_or_else(|| Value::text("It did not start."))),
            ("compile", compile),
            ("log", EMPTY.clone()),
            ("seconds", Value::number(0.0)),
        ]);
        return Ok(TestRun { report, picture: None });
    }
    let until = bridge.now_ms() + seconds * 1000.0 + 1500.0;
    while bridge.now_ms() < until && !bridge.aborted() {
        bridge.sleep_ms(500);
    }
    let stop = bridge.request("play_stop", object([]), 60_000)?;
    let picture_path = string(&stop, "picture");
    let screenshot = js::pattern(r"(?-u:[\\/]Saved[\\/]KesherAI[\\/]test-run\.png$)", true);
    let picture = matches(&screenshot, picture_path).then(|| bridge.read_picture(picture_path).ok()).flatten();
    let mut report = object([]);
    if let Some(played) = stop.get("played") {
        set(&mut report, "played", played.clone());
    }
    if !truthy(stop.get("played")) {
        set(&mut report, "reason", Value::text("The game did not start in the editor (is a dialog open in Unreal?)."));
    }
    set(&mut report, "compile", compile);
    set(&mut report, "log", Value::Arr(clean_log(given(&stop, "log").unwrap_or(&EMPTY), 120.0)?));
    if let Some(placed) = stop.get("placed").filter(|placed| truthy(Some(placed))) {
        set(&mut report, "placed", placed.clone());
    }
    set(&mut report, "seconds", Value::number(round(numeric_option(&stop, "seconds", seconds))));
    Ok(TestRun { report, picture })
}

/// Describe the run for a chat tool or judge, using the chosen engine's vocabulary.
pub fn describe_run(run: &Value, path: &str, engine: &str) -> Result<String, String> {
    let unity = engine == "unity";
    let name = match (path.rsplit('.').next().unwrap_or_default(), path) {
        ("", "") => if unity { "the scene" } else { "the level" },
        ("", _) => path,
        (name, _) => name,
    };
    if *run == Value::Null {
        return Err("Cannot read properties of null (reading 'played')".into());
    }
    if !truthy(run.get("played")) {
        let messages = compile_messages(run)?;
        return Ok(format!("{name} was not run: {}{messages}", string_or(run, "reason", "")));
    }
    let mut log = Vec::new();
    for line in array_property(run, "log", "map", "run.log")? {
        if *line == Value::Null {
            return Err("Cannot read properties of null (reading 'kind')".into());
        }
        let kind = property(line, "kind");
        let category = if truthy(line.get("category")) { format!("{}: ", property(line, "category")) } else { String::new() };
        let kind = if kind == "log" { String::new() } else { format!("[{kind}] ") };
        log.push(format!("{kind}{category}{}", property(line, "text")));
    }
    let log = log.join("\n");
    let editor = if unity { "Unity Editor (Play Mode)" } else { "Unreal Editor" };
    let print = if unity { "Debug.Log" } else { "Print String" };
    let placement = if truthy(run.get("placed")) {
        format!(", with {name} placed in front of the player ({})", property(run, "placed"))
    } else {
        String::new()
    };
    let messages = compile_messages(run)?;
    let messages = if messages.is_empty() { "\nCompiled with no messages." } else { &messages };
    let log = if log.is_empty() {
        format!("The game wrote nothing (no {print}, no warnings or errors).")
    } else {
        format!("What the game wrote ({print}, warnings, errors):\n{log}")
    };
    Ok(format!("Played the game in the {editor} for {} s{placement}.{messages}\n{log}", property(run, "seconds")))
}

fn compile_messages(run: &Value) -> Result<String, String> {
    let lines = match run.get("compile") {
        Some(Value::Arr(lines)) => lines,
        Some(Value::Null) => return Err("Cannot read properties of null (reading 'length')".into()),
        None => return Err("Cannot read properties of undefined (reading 'length')".into()),
        Some(Value::Str(text)) if !text.is_empty() => return Err("run.compile.join is not a function".into()),
        Some(other) if truthy(other.get("length")) => return Err("run.compile.join is not a function".into()),
        _ => return Ok(String::new()),
    };
    if lines.is_empty() {
        return Ok(String::new());
    }
    let lines = lines.iter().map(|item| if *item == Value::Null { String::new() } else { js_string(item) });
    Ok(format!("\nCompile messages:\n{}", lines.collect::<Vec<_>>().join("\n")))
}

/// File operations for a single Unity project. Paths are relative to that project.
pub trait UnityProject {
    fn exists(&self, path: &Path) -> bool;
    fn read_text(&mut self, path: &Path) -> Result<String, String>;
    fn mkdir_all(&mut self, path: &Path) -> Result<(), String>;
    fn write_text(&mut self, path: &Path, text: &str) -> Result<(), String>;
}

/// Merge a loopback MCP entry into Unity's per-user settings.
pub fn connect_unity_assistant(fs: &mut impl UnityProject, project: &Path, url: &str, key: &str) -> Result<PathBuf, String> {
    if !fs.exists(Path::new("Assets")) {
        return Err("That is not a Unity project folder.".into());
    }
    // JavaScript's \d is ASCII.
    let loopback = js::pattern(r"^http://127\.0\.0\.1:(?-u:\d)+/mcp$", false);
    if !matches(&loopback, url) {
        return Err("Only KesherAI on this computer.".into());
    }
    let dir = Path::new("UserSettings");
    let file = dir.join("mcp.json");
    let raw = fs.read_text(&file).unwrap_or_default();
    let mut cfg = if raw.is_empty() {
        object([])
    } else {
        let parsed = Value::parse(&raw).ok_or("UserSettings/mcp.json is not valid JSON: fix or remove it, then try again.")?;
        merge_duplicate_keys(parsed)
    };
    match &cfg {
        Value::Null => return Err("Cannot set properties of null (setting 'enabled')".into()),
        Value::Str(_) | Value::Num(_) | Value::Bool(_) => {
            let kind = match cfg { Value::Str(_) => "string", Value::Num(_) => "number", _ => "boolean" };
            return Err(format!("Cannot create property 'enabled' on {kind} '{}'", js_string(&cfg)));
        }
        _ => {}
    }
    set(&mut cfg, "enabled", Value::Bool(true));
    if given(&cfg, "path").is_none() {
        set(&mut cfg, "path", Value::text(""));
    }
    let mut servers = Value::Obj(match cfg.get("mcpServers") {
        Some(Value::Obj(members)) => members.clone(),
        Some(Value::Arr(values)) => values.iter().cloned().enumerate().map(|(i, value)| (i.to_string(), value)).collect(),
        Some(Value::Str(text)) => text.chars().enumerate().map(|(i, ch)| (i.to_string(), Value::text(ch))).collect(),
        _ => Vec::new(),
    });
    set(&mut servers, "kesherai", object([
        ("type", Value::text("http")),
        ("url", Value::text(url)),
        ("headers", object([("Authorization", Value::text(format!("Bearer {key}")))])),
    ]));
    set(&mut cfg, "mcpServers", servers);
    let mut text = String::new();
    super::unreal_checks::pretty(&normal(&cfg), 0, &mut text);
    // Its indentation uses tabs. JSON string contents have already been escaped.
    let text = text.replace('\t', "  ") + "\n";
    fs.mkdir_all(dir)?;
    fs.write_text(&file, &text)?;
    let joined = project.join(file);
    let mut path = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir if path.file_name().is_some_and(|name| name != "..") => { path.pop(); }
            Component::ParentDir if path.has_root() => {}
            other => path.push(other),
        }
    }
    Ok(path)
}

// JSON.parse keeps an object's last value for a repeated key, at the first key's position.
fn merge_duplicate_keys(value: Value) -> Value {
    match value {
        Value::Obj(fields) => {
            let mut unique = object([]);
            for (key, field) in fields {
                set(&mut unique, &key, merge_duplicate_keys(field));
            }
            unique
        }
        Value::Arr(items) => Value::Arr(items.into_iter().map(merge_duplicate_keys).collect()),
        other => other,
    }
}

/// Execute a model turn using the caller's cancellation signal and the given deadline.
pub trait RunJudge {
    fn turn(&mut self, model: &str, request: Value, timeout_ms: u64) -> Result<String, String>;
}

/// The graph and options supplied to the model judge.
pub struct Judgment<'a> {
    pub model: &'a str,
    pub graph: &'a Value,
    pub path: &'a str,
    pub run: &'a TestRun,
    pub goal: &'a str,
    pub lang: &'a str,
    pub engine: &'a str,
}

/// Ask a model to judge the run from its graph, log, and optional screenshot.
pub fn judge_run(judge: &mut impl RunJudge, input: Judgment<'_>) -> Result<String, String> {
    let mut sections = Vec::new();
    for graph in array_property(input.graph, "graphs", "map", "graph.graphs")? {
        sections.push(format!("## {}\n{}", property(graph, "name"), graph_code(graph)?));
    }
    let code = sections.join("\n");
    let name = property(input.graph, "name");
    let opening = if input.engine == "unity" {
        format!("You test Unity games. The Visual Scripting graph {name} is below as code (one line per node, in the order the flow wires run).")
    } else {
        format!("You test Unreal Blueprints. The Blueprint {name} is below as code (one line per node, in the order the exec wires run).")
    };
    let goal = if input.goal.is_empty() { String::new() } else { format!("\nWhat the user expects: {}", input.goal) };
    let picture = if input.run.picture.is_some() { "\nThe picture is the game view at the end of the run." } else { "" };
    let language = if input.lang == "he" { "Hebrew" } else { "English" };
    let content = [
        &opening,
        js::head(&code, 6000),
        "",
        &describe_run(&input.run.report, input.path, input.engine)?,
        &goal,
        picture,
        "",
        &format!("Answer in {language}, short:"),
        "1. One line: works / does not work / cannot tell, and why.",
        "2. What happened, from the log (and picture).",
        "3. Problems found (Accessed None or NullReferenceException, errors, a Print that never came, an event that never ran) and the likely fix in the graph.",
        "Do not invent what is not in the log or the picture. BeginPlay (Unity: Start/On Start) runs at the start; Tick (Unity: Update) runs every frame; overlap and input events run only when something triggers them, so their silence is not a failure.",
    ].join("\n");
    let mut message = object([("role", Value::text("user")), ("content", Value::text(content))]);
    if let Some(png) = &input.run.picture {
        set(&mut message, "images", Value::Arr(vec![object([
            ("mimeType", Value::text("image/png")),
            ("data", Value::text(base64(png))),
        ])]));
    }
    let request = object([("messages", Value::Arr(vec![message])), ("tools", EMPTY.clone())]);
    judge.turn(input.model, request, 180_000).map(|text| js::trim(&text).to_string())
}

fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let digit = |n: u8| char::from(DIGITS[usize::from(n)]);
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let a = chunk[0];
        let b = chunk.get(1).copied().unwrap_or_default();
        let c = chunk.get(2).copied().unwrap_or_default();
        text.push(digit(a >> 2));
        text.push(digit((a & 3) << 4 | b >> 4));
        text.push(if chunk.len() > 1 { digit((b & 15) << 2 | c >> 6) } else { '=' });
        text.push(if chunk.len() > 2 { digit(c & 63) } else { '=' });
    }
    text
}

fn array_property<'a>(value: &'a Value, key: &str, method: &str, name: &str) -> Result<&'a [Value], String> {
    match value.get(key) {
        Some(Value::Arr(values)) => Ok(values),
        Some(Value::Null) => Err(format!("Cannot read properties of null (reading '{method}')")),
        None => Err(format!("Cannot read properties of undefined (reading '{method}')")),
        _ => Err(format!("{name}.{method} is not a function")),
    }
}

// The shared Blueprint code view used by the judge. Follow exec wires and
// render pure nodes inline on the data inputs they feed.
struct CodeView<'a> {
    nodes: HashMap<&'a str, &'a Value>,
    source: HashMap<&'a str, (&'a Value, &'a Value)>,
    delegate_type: RegexMatcher,
    delegate_name: RegexMatcher,
    quoted: RegexMatcher,
    empty_default: RegexMatcher,
    done: HashSet<&'a str>,
    lines: Vec<String>,
}

fn pins(node: &Value) -> &[Value] {
    items(node.get("pins").unwrap_or(&EMPTY))
}

fn links(pin: &Value) -> &[Value] {
    items(pin.get("links").unwrap_or(&EMPTY))
}

fn exec(pin: &Value) -> bool {
    string(pin, "type") == "exec"
}

fn exec_in(node: &Value) -> bool {
    pins(node).iter().any(|pin| string(pin, "dir") == "in" && exec(pin))
}

fn exec_out(pin: &Value) -> bool {
    string(pin, "dir") == "out" && exec(pin)
}

fn first_line(text: &str) -> &str {
    text.split('\n').next().unwrap_or_default()
}

fn identifier(node: &Value) -> String {
    let name = first_line(string(node, "title"));
    // /^Event\s+/ and /[^\w]+/g, with JavaScript whitespace and ASCII word characters.
    let name = name.strip_prefix("Event").filter(|rest| rest.starts_with(js::js_space))
        .map_or(name, |rest| rest.trim_start_matches(js::js_space));
    let name: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
    if name.is_empty() { "Node".into() } else { name }
}

fn label(pin: &Value) -> String {
    // The code view removes all whitespace, /\s+/g.
    let text = string_or(pin, "label", string(pin, "name"));
    text.chars().filter(|c| !js::js_space(*c)).collect()
}

fn comment(node: &Value) -> String {
    let text = string(node, "comment");
    if text.is_empty() { String::new() } else { format!("  // {}", first_line(text)) }
}

fn next_node(pin: &Value) -> Option<&str> {
    let link = links(pin).first()?.as_str()?;
    // JS slice(0, -1) also defines the behavior of a link missing its colon.
    Some(link.rsplit_once(':').map_or_else(
        || js::head(link, js::len(link).saturating_sub(1)),
        |(node, _)| node,
    ))
}

impl<'a> CodeView<'a> {
    fn delegate(&self, pin: &Value) -> bool {
        matches(&self.delegate_type, string(pin, "type")) || matches(&self.delegate_name, string(pin, "name"))
    }

    fn outputs(&self, node: &Value, linked: bool) -> String {
        pins(node).iter().filter(|pin| {
            string(pin, "dir") == "out" && !exec(pin) && !self.delegate(pin) && (!linked || !links(pin).is_empty())
        }).map(label).collect::<Vec<_>>().join(", ")
    }

    fn expression(&self, node: &Value, pin: &Value, depth: usize) -> String {
        let label = label(pin);
        if pins(node).iter().any(exec) || depth > 6 {
            return if exec_in(node) { format!("{}.{label}", identifier(node)) } else { label };
        }
        let call = format!("{}({})", identifier(node), self.arguments(node, depth + 1));
        let outputs = pins(node).iter().filter(|p| string(p, "dir") == "out" && !exec(p)).count();
        if outputs > 1 { format!("{call}.{label}") } else { call }
    }

    fn arguments(&self, node: &Value, depth: usize) -> String {
        pins(node).iter().filter(|pin| string(pin, "dir") == "in" && !exec(pin) && !self.delegate(pin))
            .filter_map(|pin| {
                let key = format!("{}:{}", string(node, "id"), string(pin, "name"));
                let value = if let Some((source, output)) = self.source.get(key.as_str()) {
                    self.expression(source, output, depth)
                } else {
                    let default = string(pin, "default");
                    if default.is_empty() || matches(&self.empty_default, default) {
                        return None;
                    }
                    if matches(&self.quoted, string(pin, "type")) { Value::text(default).write() } else { default.to_string() }
                };
                Some(format!("{}={value}", label(pin)))
            }).collect::<Vec<_>>().join(", ")
    }

    fn line(&mut self, depth: usize, text: &str) {
        self.lines.push(format!("{}{text}", "    ".repeat(depth)));
    }

    fn walk(&mut self, id: &str, depth: usize) {
        let mut current = id;
        for _ in 0..500 {
            let Some(&node) = self.nodes.get(current).filter(|_| !current.is_empty()) else { return };
            let name = identifier(node);
            if !self.done.insert(string(node, "id")) {
                self.line(depth, &format!("→ {name}"));
                return;
            }
            let results = self.outputs(node, true);
            let assignment = if results.is_empty() { String::new() } else { format!("{results} = ") };
            self.line(depth, &format!("{assignment}{name}({}){}", self.arguments(node, 0), comment(node)));
            let outs: Vec<_> = pins(node).iter().filter(|pin| exec_out(pin)).collect();
            if let [pin] = outs.as_slice() {
                let Some(next) = next_node(pin) else { return };
                current = next;
                continue;
            }
            for pin in outs {
                if let Some(next) = next_node(pin).filter(|next| !next.is_empty()) {
                    self.line(depth + 1, &format!("{}:", label(pin)));
                    self.walk(next, depth + 2);
                }
            }
            return;
        }
    }
}

fn graph_code(graph: &Value) -> Result<String, String> {
    let nodes = array_property(graph, "nodes", "map", "nodes")?;
    let mut view = CodeView {
        nodes: nodes.iter().map(|node| (string(node, "id"), node)).collect(),
        source: HashMap::new(),
        delegate_type: js::pattern(r"^delegate", true),
        delegate_name: js::pattern(r"OutputDelegate", false),
        quoted: js::pattern(r"^(string|text|name)", true),
        empty_default: js::pattern(r"^(None|false|0(\.0+)?)$", false),
        done: HashSet::new(),
        lines: Vec::new(),
    };
    for node in nodes {
        for pin in array_property(node, "pins", "some", "n.pins")? {
            if string(pin, "dir") == "out" {
                for link in links(pin).iter().filter_map(Value::as_str) {
                    view.source.insert(link, (node, pin));
                }
            }
        }
    }
    let mut ordered: Vec<_> = nodes.iter().collect();
    ordered.sort_by(|a, b| {
        let difference = numeric_option(a, "y", f64::NAN) - numeric_option(b, "y", f64::NAN);
        let difference = if difference == 0.0 || difference.is_nan() {
            numeric_option(a, "x", f64::NAN) - numeric_option(b, "x", f64::NAN)
        } else {
            difference
        };
        difference.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    for entry in ordered.iter().copied().filter(|node| !exec_in(node) && pins(node).iter().any(exec_out)) {
        view.done.insert(string(entry, "id"));
        view.line(0, &format!("on {}({}):{}", identifier(entry), view.outputs(entry, false), comment(entry)));
        if let Some(next) = pins(entry).iter().find(|pin| exec_out(pin) && !links(pin).is_empty()).and_then(next_node) {
            view.walk(next, 1);
        } else {
            view.line(1, "pass");
        }
        view.lines.push(String::new());
    }
    let mut loose = false;
    for node in ordered {
        let id = string(node, "id");
        if exec_in(node) && !view.done.contains(id) {
            if !loose {
                view.line(0, "// not connected to an event:");
                loose = true;
            }
            view.walk(id, 1);
        }
    }
    if view.lines.last().is_some_and(String::is_empty) {
        view.lines.pop();
    }
    Ok(view.lines.join("\n"))
}
