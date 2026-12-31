//! One Unity Editor Undo group and a compile-fix budget per chat turn.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{found, pattern, trim};
use kesher_base::json::Value;

const TITLE_MAX: usize = 48;

/// Tools that change the scene or assets in the open Editor.
pub const UNITY_EDIT_TOOLS: &[&str] = &[
    "unity_create_gameobject",
    "unity_add_component",
    "unity_command",
    "unity_script_eval",
    "unity_modify_scene",
    "unity_import_sprite",
    "unity_create_pbr_material",
];

/// Automatic compile fixes allowed per script per turn.
pub const MAX_COMPILE_FIXES: usize = 2;

fn replace_all(text: &str, re: &RegexMatcher, replacement: &str) -> String {
    let mut result = String::new();
    let mut end = 0;
    re.find_iter(text.as_bytes(), |m| {
        result.push_str(&text[end..m.start()]);
        result.push_str(replacement);
        end = m.end();
        true
    })
    .expect("matching in memory");
    result.push_str(&text[end..]);
    result
}

fn one_line(text: &str) -> String {
    static SPACE: OnceLock<RegexMatcher> = OnceLock::new();
    // Unlike Unicode White_Space, JavaScript \s includes BOM and excludes NEL.
    let space = SPACE.get_or_init(|| pattern(r"[{S}&&[^\x{0085}]]+", false));
    trim(&replace_all(text, space, " ")).to_owned()
}

/// A short Undo menu title, measured in JavaScript UTF-16 code units.
pub fn turn_title(request: &str) -> String {
    let line = one_line(request);
    if line.is_empty() {
        return "KesherAI: chat turn".into();
    }
    let units: Vec<_> = line.encode_utf16().collect();
    if units.len() <= TITLE_MAX {
        return format!("KesherAI: {line}");
    }
    let cut = &units[..TITLE_MAX];
    let end = cut
        .iter()
        .rposition(|&unit| unit == u16::from(b' '))
        .filter(|&index| index > 20)
        .unwrap_or(TITLE_MAX);
    format!("KesherAI: {}…", trim(&String::from_utf16_lossy(&cut[..end])))
}

/// C# that opens an Undo group and returns its index.
pub fn open_group(title: &str) -> String {
    // Unity's csString drops the C0 controls before quoting the literal.
    static CONTROL: OnceLock<RegexMatcher> = OnceLock::new();
    let title = Value::text(replace_all(
        title,
        CONTROL.get_or_init(|| pattern(r"[\x00-\x1f]", false)),
        "",
    )).write();
    format!(
        "UnityEditor.Undo.IncrementCurrentGroup();\nUnityEditor.Undo.SetCurrentGroupName({title});\nreturn UnityEditor.Undo.GetCurrentGroup();"
    )
}

/// C# that folds the Undo steps into the group, with a guard for a reset counter.
pub fn collapse_group(group: f64) -> String {
    let group = number_text(group);
    format!(
        "if (UnityEditor.Undo.GetCurrentGroup() < {group}) return \"skipped\";\nUnityEditor.Undo.CollapseUndoOperations({group});\nreturn \"collapsed\";"
    )
}

/// The Unity service operations used by the Undo group tracker.
pub trait UnityTurnCli: Send + Sync {
    /// The project the chat is editing, if one is open.
    fn active_project(&self) -> Option<String>;

    /// Run the command once the Editor is ready. Return stdout on success.
    fn cli_raw_ready(&self, args: &[&str], timeout_ms: u64) -> Option<String>;
}

/// Owns the tracker alongside its Unity service so all chats share it.
pub struct UnityTurnService<C> {
    cli: Arc<C>,
    turns: OnceLock<UnityTurns<C>>,
}

impl<C: UnityTurnCli> UnityTurnService<C> {
    /// Wrap the CLI service once, for use by each of its chats.
    pub fn new(cli: C) -> Self {
        Self { cli: Arc::new(cli), turns: OnceLock::new() }
    }
}

/// Return the shared turn tracker for this Unity service.
pub fn unity_turns<C: UnityTurnCli>(service: &UnityTurnService<C>) -> &UnityTurns<C> {
    service.turns.get_or_init(|| UnityTurns::new(Arc::clone(&service.cli)))
}

type Failures = Arc<Mutex<HashMap<String, usize>>>;

#[derive(Default)]
struct ChatTurn {
    active: bool,
    title: String,
    group: Option<(f64, String)>,
    opening: Option<Arc<Opening>>,
    failures: Failures,
}

#[derive(Default)]
struct Opening {
    done: Mutex<bool>,
    ready: Condvar,
}

impl Opening {
    fn wait(&self) {
        drop(self.ready.wait_while(self.done.lock().unwrap(), |done| !*done).unwrap());
    }

    fn finish(&self) {
        *self.done.lock().unwrap() = true;
        self.ready.notify_all();
    }
}

/// Tracks Undo groups and compile failures for the chats using a Unity CLI.
pub struct UnityTurns<C> {
    cli: Arc<C>,
    chats: Mutex<HashMap<String, ChatTurn>>,
}

impl<C: UnityTurnCli> UnityTurns<C> {
    /// Create a standalone tracker for a CLI.
    pub fn new(cli: Arc<C>) -> Self {
        Self { cli, chats: Mutex::new(HashMap::new()) }
    }

    fn eval(&self, project: &str, code: &str) -> Option<String> {
        static QUOTES: OnceLock<RegexMatcher> = OnceLock::new();
        let args = ["command", "script", "eval", "--project-path", project,
            "--result-only", "--timeout", "30", "--", code];
        let stdout = self.cli.cli_raw_ready(&args, 45_000)?;
        Some(replace_all(trim(&stdout), QUOTES.get_or_init(|| pattern(r#"^"|"$"#, false)), ""))
    }

    /// Begin the chat's turn. Repeated notifications while active are ignored.
    pub fn begin(&self, id: &str, request: &str) {
        let mut chats = self.chats.lock().unwrap();
        let chat = chats.entry(id.to_owned()).or_default();
        if chat.active {
            return;
        }
        chat.active = true;
        chat.title = turn_title(request);
        chat.group = None;
        chat.opening = None;
        chat.failures.lock().unwrap().clear();
    }

    /// End the chat's turn, folding its recorded steps into a single Undo group.
    pub fn end(&self, id: &str) -> bool {
        let opening = {
            let mut chats = self.chats.lock().unwrap();
            let Some(chat) = chats.get_mut(id).filter(|chat| chat.active) else {
                return false;
            };
            chat.active = false;
            chat.opening.clone()
        };
        if let Some(opening) = opening {
            opening.wait();
        }
        let group = self.chats.lock().unwrap().get_mut(id).and_then(|chat| chat.group.take());
        group.is_some_and(|(group, project)| {
            self.eval(&project, &collapse_group(group)).as_deref() == Some("collapsed")
        })
    }

    /// Return the handle used by a chat's Unity tools.
    pub fn handle<'a>(&'a self, id: &'a str) -> UnityTurnHandle<'a, C> {
        UnityTurnHandle { turns: self, id }
    }
}

fn number_text(number: f64) -> String {
    match number {
        0.0 => "0".into(),
        f64::INFINITY => "Infinity".into(),
        f64::NEG_INFINITY => "-Infinity".into(),
        n if n.is_nan() => "NaN".into(),
        n if n.abs() >= 1e21 => {
            let text = format!("{n:e}");
            text.replace('e', "e+")
        }
        n if n.abs() < 1e-6 => format!("{n:e}"),
        n => n.to_string(),
    }
}

fn parse_number(text: &str) -> f64 {
    let text = trim(text);
    match text {
        "" => return 0.0,
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if let Some(prefix) = text.get(..2) {
        let radix = match prefix {
            "0x" | "0X" => 16,
            "0o" | "0O" => 8,
            "0b" | "0B" => 2,
            _ => 0,
        };
        if radix != 0 && text.len() > 2 {
            return text[2..].chars().fold(0.0, |value, digit| {
                value * f64::from(radix) + digit.to_digit(radix).map_or(f64::NAN, f64::from)
            });
        }
    }
    if text.bytes().any(|b| !matches!(b, b'0'..=b'9' | b'.' | b'+' | b'-' | b'e' | b'E')) {
        return f64::NAN;
    }
    text.parse().unwrap_or(f64::NAN)
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(value) => value.to_string(),
        Value::Num(_) => number_text(value.as_f64().unwrap_or(f64::NAN)),
        Value::Str(value) => value.clone(),
        Value::Arr(values) => values.iter().map(|value| {
            if matches!(value, Value::Null) { String::new() } else { js_string(value) }
        }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
    }
}

fn field<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|key| value.get(key).filter(|v| !matches!(v, Value::Null)))
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Value::Str(text) => !text.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

fn add_error(found: &mut Vec<String>, file: &str, line: Option<&Value>, code: &str, message: &str) {
    static BACKSLASH: OnceLock<RegexMatcher> = OnceLock::new();
    let msg = one_line(message);
    if msg.is_empty() {
        return;
    }
    let units: Vec<_> = msg.encode_utf16().take(300).collect();
    let msg = String::from_utf16_lossy(&units);
    let mut text = String::new();
    if !file.is_empty() {
        text = replace_all(file, BACKSLASH.get_or_init(|| pattern(r"\\", false)), "/");
        if let Some(line) = line.filter(|v| truthy(v)) {
            let number = match line {
                Value::Bool(true) => 1.0,
                _ => parse_number(&js_string(line)),
            };
            text.push(':');
            text.push_str(&number_text(number));
        }
        text.push_str(": ");
    }
    if !code.is_empty() && !msg.contains(code) {
        text.push_str(code);
        text.push_str(": ");
    }
    text.push_str(&msg);
    if !found.contains(&text) {
        found.push(text);
    }
}

fn visit(value: &Value, depth: usize, errors: &mut Vec<String>) {
    if depth > 4 || !matches!(value, Value::Obj(_)) {
        return;
    }
    static ENVELOPE: OnceLock<(RegexMatcher, RegexMatcher)> = OnceLock::new();
    let (id_pattern, compile_pattern) = ENVELOPE.get_or_init(|| {
        (pattern(r"^[A-Z_]+$", false), pattern(r"compil", true))
    });
    for key in ["errors", "diagnostics"] {
        let Some(Value::Arr(diagnostics)) = value.get(key) else {
            continue;
        };
        for diagnostic in diagnostics {
            if !matches!(diagnostic, Value::Obj(_)) {
                continue;
            }
            if key == "errors"
                && ["file", "path", "filePath", "line"].iter().all(|k| diagnostic.get(k).is_none())
                && diagnostic.get("code").is_some_and(|v| found(id_pattern, &js_string(v)))
                && diagnostic.get("message").is_some_and(|v| found(compile_pattern, &js_string(v)))
            {
                continue;
            }
            if field(diagnostic, &["severity", "type"])
                .is_some_and(|value| js_string(value).to_lowercase().starts_with("warn"))
            {
                continue;
            }
            let file = field(diagnostic, &["file", "path", "filePath", "sourceFile"]);
            let code = field(diagnostic, &["code", "id"]);
            let message = field(diagnostic, &["message", "text"]).map(js_string).unwrap_or_default();
            add_error(
                errors,
                file.and_then(Value::as_str).unwrap_or_default(),
                field(diagnostic, &["line", "lineNumber"]),
                code.and_then(Value::as_str).unwrap_or_default(),
                &message,
            );
        }
    }
    if let Some(data) = value.get("data") {
        visit(data, depth + 1, errors);
    }
}

/// Read compact, deduplicated Unity compiler diagnostics from JSON or console output.
pub fn compile_errors(stdout: &str, stderr: &str) -> Vec<String> {
    static NEWLINE: OnceLock<RegexMatcher> = OnceLock::new();
    static CONSOLE: OnceLock<RegexMatcher> = OnceLock::new();
    const MAX_ERRORS: usize = 10;
    let mut errors = Vec::new();
    let mut parse = |line: &str| {
        if let Some(value) = Value::parse(line) {
            visit(&value, 0, &mut errors);
        }
        errors.is_empty()
    };
    if parse(trim(stdout)) {
        let mut start = 0;
        let mut keep_going = true;
        NEWLINE.get_or_init(|| pattern(r"\r?\n", false))
            .find_iter(stdout.as_bytes(), |m| {
                keep_going = parse(&stdout[start..m.start()]);
                start = m.end();
                keep_going
            }).expect("matching in memory");
        if keep_going {
            parse(&stdout[start..]);
        }
    }
    if errors.is_empty() {
        // JavaScript's \w and \d match ASCII only, even in Unicode text.
        let regex = CONSOLE.get_or_init(|| pattern(
            r"((?-u:[\w./\\ -]+\.\w+))\((?-u:(\d+),\d+)\): error (?-u:(\w+)): ([^\r\n]+)",
            false,
        ));
        let output = format!("{stdout}\n{stderr}");
        let mut captures = regex.new_captures().expect("capture locations");
        regex.captures_iter(output.as_bytes(), &mut captures, |c| {
            let capture = |index| {
                let m = c.get(index).expect("a required capture");
                &output[m.start()..m.end()]
            };
            add_error(&mut errors, trim(capture(1)), Some(&Value::text(capture(2))), capture(3), capture(4));
            true
        }).expect("matching in memory");
    }
    let extra = errors.len().saturating_sub(MAX_ERRORS);
    if extra > 0 {
        errors.truncate(MAX_ERRORS);
        errors.push(format!("… and {extra} more"));
    }
    errors
}

/// The Unity tools' access to a chat's turn state.
pub struct UnityTurnHandle<'a, C> {
    turns: &'a UnityTurns<C>,
    id: &'a str,
}

impl<C: UnityTurnCli> UnityTurnHandle<'_, C> {
    /// Open the first Undo group for this project, sharing an in-flight open.
    pub fn before_edit(&self) {
        let project = self.turns.cli.active_project().filter(|project| !project.is_empty());
        let mut chats = self.turns.chats.lock().unwrap();
        let chat = chats.entry(self.id.to_owned()).or_default();
        let Some(project) = project.filter(|project| {
            chat.active && !chat.group.as_ref().is_some_and(|(_, current)| current == project)
        }) else {
            return;
        };
        if let Some(opening) = chat.opening.clone() {
            drop(chats);
            opening.wait();
            return;
        }
        let opening = Arc::new(Opening::default());
        chat.opening = Some(Arc::clone(&opening));
        let title = chat.title.clone();
        drop(chats);

        let group = self.turns.eval(&project, &open_group(&title)).map(|value| parse_number(&value));
        let mut chats = self.turns.chats.lock().unwrap();
        let chat = chats.get_mut(self.id).expect("chat was created above");
        if let Some(group) = group.filter(|n| chat.active && n.is_finite() && *n >= 0.0 && n.fract() == 0.0) {
            chat.group = Some((group, project));
        }
        chat.opening = None;
        opening.finish();
    }

    /// Share the per-script failure counts. A new turn clears the same map.
    pub fn compile_failures(&self) -> Arc<Mutex<HashMap<String, usize>>> {
        Arc::clone(&self.turns.chats.lock().unwrap().entry(self.id.to_owned()).or_default().failures)
    }
}
