//! The Unity Play Mode test workflow and its Console log handling.

use std::path::Path;

use kesher_base::{js, json::Value};

const PICTURE_NAME: &str = "unity-test-run.png";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TestLine {
    pub kind: String,
    pub category: String,
    pub text: String,
}

#[derive(Debug, PartialEq)]
pub struct TestRun {
    pub played: bool,
    pub reason: Option<String>,
    pub compile: Vec<String>,
    pub log: Vec<TestLine>,
    pub picture: Option<Vec<u8>>,
    pub seconds: f64,
}

pub struct CliResult {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// Side effects of a Play Mode run. Implementations supply the clock and cancellation state.
pub trait UnityTestIo {
    fn active_project(&self) -> Option<&str>;
    fn cli_raw(&mut self, args: &[&str], timeout_ms: u64) -> Result<CliResult, String>;
    fn now_ms(&self) -> i64;
    fn aborted(&self) -> bool;
    fn sleep_ms(&mut self, ms: u64);
    fn mkdir_all(&mut self, dir: &Path) -> Result<(), String>;
    /// Remove the named direct child, ignoring a missing entry and never following it.
    fn remove_file(&mut self, dir: &Path, name: &str) -> Result<(), String>;
    fn exists(&mut self, file: &Path) -> bool;
    fn read_file(&mut self, file: &Path) -> Result<Vec<u8>, String>;
}

/// Run the active Unity scene, capture the Game view, and collect the resulting Console entries.
pub fn run_unity_test(
    io: &mut impl UnityTestIo,
    seconds: Option<f64>,
    dir: &Path,
) -> Result<TestRun, String> {
    let project = io.active_project().filter(|p| !p.is_empty()).ok_or(
        "Open a Unity project in KesherAI first (the Unity page): a test runs its scene in Play Mode.",
    )?.to_owned();
    let seconds = js_round(seconds.unwrap_or(6.0)).clamp(1.0, 60.0);
    let before = console_lines(io, &project, "info");
    let _ = command(io, &project, "editor", "set_auto_tick", &[], 60_000);
    let start = command(io, &project, "editor.playmode", "start", &[], 120_000)?;
    if start.code != 0 {
        let errors = console_lines(io, &project, "error");
        let mut compile: Vec<_> = errors.into_iter().map(|line| line.text).collect();
        compile.drain(..compile.len().saturating_sub(20));
        let output = if start.stderr.is_empty() { &start.stdout } else { &start.stderr };
        let lines: Vec<_> = js::trim(output).split('\n').collect();
        let detail = lines[lines.len().saturating_sub(3)..].join(" ");
        return Ok(TestRun {
            played: false,
            reason: Some(format!("Play Mode did not start: {}", js::head(&detail, 400))),
            compile,
            log: Vec::new(),
            picture: None,
            seconds: 0.0,
        });
    }

    let began = io.now_ms();
    let until = began as f64 + seconds * 1000.0;
    while (io.now_ms() as f64) < until && !io.aborted() {
        io.sleep_ms(500);
    }
    let picture = capture(io, &project, dir);
    let _ = command(io, &project, "editor.playmode", "stop", &[], 60_000);
    let picture = picture?;
    let after = console_lines(io, &project, "info");
    Ok(TestRun {
        played: true,
        reason: None,
        compile: Vec::new(),
        log: new_lines(&before, &after),
        picture,
        seconds: js_round((io.now_ms() as f64 - began as f64) / 1000.0),
    })
}

fn js_round(number: f64) -> f64 {
    let floor = number.floor();
    if number - floor >= 0.5 { floor + 1.0 } else { floor }
}

fn command(
    io: &mut impl UnityTestIo,
    project: &str,
    group: &str,
    action: &str,
    options: &[&str],
    timeout_ms: u64,
) -> Result<CliResult, String> {
    let mut args = vec!["command", group, action, "--project-path", project, "--result-only"];
    if !options.is_empty() {
        args.push("--");
        args.extend_from_slice(options);
    }
    io.cli_raw(&args, timeout_ms)
}

fn capture(io: &mut impl UnityTestIo, project: &str, dir: &Path) -> Result<Option<Vec<u8>>, String> {
    io.mkdir_all(dir)?;
    let file = dir.join(PICTURE_NAME);
    io.remove_file(dir, PICTURE_NAME)?;
    let output = file.to_string_lossy();
    let shot = command(io, project, "capture", "screenshot", &["--view", "game", "--output-path", &output], 60_000)?;
    if shot.code != 0 || !io.exists(&file) {
        command(io, project, "capture", "screenshot", &["--output", &output], 60_000)?;
    }
    Ok(io.read_file(&file).ok())
}

fn console_lines(io: &mut impl UnityTestIo, project: &str, level: &str) -> Vec<TestLine> {
    let args = ["logs", "--console", "--level", level, "--tail", "200", "--project-path", project, "--format", "json"];
    match io.cli_raw(&args, 30_000) {
        Ok(result) if result.code == 0 => parse_console(&result.stdout),
        _ => Vec::new(),
    }
}

fn present(value: Option<&Value>) -> Option<&Value> {
    value.filter(|value| !matches!(value, Value::Null))
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Str(text) => text.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(|item| {
            present(Some(item)).map_or_else(String::new, js_string)
        }).collect::<Vec<_>>().join(","),
        Value::Num(_) => {
            let number = value.as_f64().expect("parsed JSON number");
            if number.is_infinite() {
                if number.is_sign_negative() { "-Infinity".into() } else { "Infinity".into() }
            } else {
                Value::number(number + 0.0).write()
            }
        }
        _ => value.write(),
    }
}

fn field(row: &Value, keys: &[&str], fallback: &str) -> String {
    keys.iter().find_map(|key| present(row.get(key))).map_or_else(|| fallback.into(), js_string)
}

/// Parse Console rows from an array, `data.items`, or `items`.
pub fn parse_console(stdout: &str) -> Vec<TestLine> {
    let Some(json) = Value::parse(stdout) else { return Vec::new() };
    let rows = if matches!(json, Value::Arr(_)) {
        Some(&json)
    } else {
        present(json.get("data").and_then(|data| data.get("items")))
            .or_else(|| json.get("items"))
    };
    let Some(Value::Arr(rows)) = rows else { return Vec::new() };
    let error = js::pattern("error|exception|assert", false);
    let warning = js::pattern("warn", false);
    let space = js::pattern(r"\s+", false);
    rows.iter().filter_map(|row| {
        let level = field(row, &["level", "type", "logType"], "log").to_lowercase();
        let kind = if js::found(&error, &level) {
            "error"
        } else if js::found(&warning, &level) {
            "warning"
        } else {
            "log"
        };
        let message = field(row, &["message", "text", "condition"], "");
        // Replace every /\s+/g match, using JS whitespace (including the BOM).
        let message = if js::found(&space, &message) || message.contains('\u{feff}') {
            js::one_space(&message)
        } else {
            message
        };
        let text = js::head(js::trim(&message), 400);
        (!text.is_empty()).then(|| TestLine { kind: kind.into(), category: String::new(), text: text.into() })
    }).collect()
}

/// Find the longest matching tail of `before` anywhere in `after`, then keep up to 120 new rows.
pub fn new_lines(before: &[TestLine], after: &[TestLine]) -> Vec<TestLine> {
    let keys = |lines: &[TestLine]| lines.iter().map(|line| format!("{}|{}", line.kind, line.text)).collect::<Vec<_>>();
    let before_keys = keys(before);
    let after_keys = keys(after);
    for count in (1..=before.len().min(after.len())).rev() {
        let tail = before_keys[before.len() - count..].join("\n");
        if let Some(index) = after_keys.windows(count).position(|window| window.join("\n") == tail) {
            return after[index + count..].iter().take(120).cloned().collect();
        }
    }
    after.iter().take(120).cloned().collect()
}
