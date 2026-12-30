//! A test run of the open Unity project's scene in Play Mode (`packages/core/src/unity-test.ts`): Play for a few
//! seconds, a picture of the Game view, the Console lines Play added, then Stop. The CLI and the clock sit behind
//! [`UnityProgram`] and [`TestHost`], so nothing here starts Unity.

use std::path::Path;

use kesher_base::js;
use kesher_core::json::Value;

use crate::unity_cli::CliRun;

/// How bad a Console line is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineKind {
    /// A plain message.
    Log,
    /// A warning.
    Warning,
    /// An error, exception or failed assert.
    Error,
}

impl LineKind {
    /// The word the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            LineKind::Log => "log",
            LineKind::Warning => "warning",
            LineKind::Error => "error",
        }
    }
}

/// One Console line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TestLine {
    /// Its level.
    pub kind: LineKind,
    /// Always empty for Unity.
    pub category: String,
    /// The text, in one line.
    pub text: String,
}

/// What a test run saw.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TestRun {
    /// False when Play Mode did not start.
    pub played: bool,
    /// Why it did not.
    pub reason: Option<String>,
    /// Compile errors from the Console.
    pub compile: Vec<String>,
    /// The Console lines Play added.
    pub log: Vec<TestLine>,
    /// The Game view as PNG.
    pub picture: Option<Vec<u8>>,
    /// How long it played.
    pub seconds: u64,
}

/// Unity's command line, as far as a test needs it.
pub trait UnityProgram {
    /// The project open in KesherAI.
    fn active_project(&self) -> Option<String>;
    /// Runs `unity` with arguments and a time limit in milliseconds; `Err` when it could not run at all.
    fn cli_raw(&mut self, args: &[String], timeout_ms: u64) -> Result<CliRun, String>;
}

/// The clock and the files a test run touches.
pub trait TestHost {
    /// Milliseconds now.
    fn now_ms(&mut self) -> u64;
    /// Waits.
    fn sleep_ms(&mut self, ms: u64);
    /// True when the user stopped the run.
    fn aborted(&self) -> bool;
    /// Makes a folder and the ones above it.
    fn create_dir(&mut self, dir: &str) -> Result<(), String>;
    /// Removes a file; a missing one is no error.
    fn remove_file(&mut self, file: &str);
    /// True when the file exists.
    fn exists(&self, file: &str) -> bool;
    /// The file's bytes.
    fn read(&mut self, file: &str) -> Option<Vec<u8>>;
}

fn words(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

fn error_text(r: &CliRun) -> String {
    let text = if r.stderr.is_empty() { &r.stdout } else { &r.stderr };
    let lines: Vec<&str> = js::trim(text).split('\n').collect();
    let joined = lines[lines.len().saturating_sub(3)..].join(" ");
    js::head(&joined, 400).to_string()
}

struct Run<'a> {
    unity: &'a mut dyn UnityProgram,
    at: Vec<String>,
}

impl Run<'_> {
    fn cmd(&mut self, args: &[&str], ms: u64) -> Result<CliRun, String> {
        let mut full = words(&["command"]);
        full.extend(words(&args[..args.len().min(2)]));
        full.extend(self.at.iter().cloned());
        full.push("--result-only".to_string());
        if args.len() > 2 {
            full.push("--".to_string());
            full.extend(words(&args[2..]));
        }
        self.unity.cli_raw(&full, ms)
    }

    /// The Console's last 200 entries as test lines.
    fn console_lines(&mut self, level: &str) -> Vec<TestLine> {
        let mut args = words(&["logs", "--console", "--level", level, "--tail", "200"]);
        args.extend(self.at.iter().cloned());
        args.extend(words(&["--format", "json"]));
        match self.unity.cli_raw(&args, 30_000) {
            Ok(r) if r.code == 0 => parse_console(&r.stdout),
            _ => Vec::new(),
        }
    }
}

/// Runs the open project's scene in Play Mode for `seconds` (1 to 60, 6 when `None`) and reports what it saw.
///
/// Stop is always sent once Play started, even after an error. `dir` is where the picture is written.
pub fn run_unity_test(unity: &mut dyn UnityProgram, host: &mut dyn TestHost, seconds: Option<f64>, dir: &str) -> Result<TestRun, String> {
    let Some(project) = unity.active_project() else {
        return Err("Open a Unity project in KesherAI first (the Unity page): a test runs its scene in Play Mode.".to_string());
    };
    let seconds = js_round(seconds.unwrap_or(6.0)).clamp(1.0, 60.0) as u64;
    let mut run = Run { unity, at: vec!["--project-path".to_string(), project] };

    // What the Console already holds, so only what Play adds is reported.
    let before = run.console_lines("info");
    let _ = run.cmd(&["editor", "set_auto_tick"], 60_000);
    let start = run.cmd(&["editor.playmode", "start"], 120_000)?;
    if start.code != 0 {
        let all: Vec<String> = run.console_lines("error").into_iter().map(|l| l.text).collect();
        let compile = all[all.len().saturating_sub(20)..].to_vec();
        return Ok(TestRun { played: false, reason: Some(format!("Play Mode did not start: {}", error_text(&start))), compile, ..TestRun::default() });
    }
    let began = host.now_ms();
    let shot = (|| {
        let until = began + seconds * 1000;
        while host.now_ms() < until && !host.aborted() {
            host.sleep_ms(500);
        }
        host.create_dir(dir)?;
        let file = Path::new(dir).join("unity-test-run.png").to_string_lossy().into_owned();
        host.remove_file(&file);
        let first = run.cmd(&["capture", "screenshot", "--view", "game", "--output-path", &file], 60_000)?;
        if first.code != 0 || !host.exists(&file) {
            run.cmd(&["capture", "screenshot", "--output", &file], 60_000)?;
        }
        Ok::<_, String>(host.read(&file))
    })();
    let _ = run.cmd(&["editor.playmode", "stop"], 60_000);
    let picture = shot?;
    let after = run.console_lines("info");
    let seconds = js_round(host.now_ms().saturating_sub(began) as f64 / 1000.0) as u64;
    Ok(TestRun { played: true, log: new_lines(&before, &after), picture, seconds, ..TestRun::default() })
}

/// `Math.round`.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// What JavaScript's `String(value)` makes of a JSON value.
fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Num(n) => match n.parse::<f64>() {
            Ok(x) => match Value::number(x) {
                Value::Num(t) => t,
                _ => "NaN".to_string(),
            },
            Err(_) => n.clone(),
        },
        Value::Str(s) => s.clone(),
        Value::Arr(a) => a.iter().map(|x| if matches!(x, Value::Null) { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".to_string(),
    }
}

/// An object's member, the last one of a repeated key; `None` for a missing key or `null` (what `??` skips).
fn member<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Obj(m) => m.iter().rev().find(|(k, _)| k == key).map(|(_, x)| x).filter(|x| !matches!(x, Value::Null)),
        _ => None,
    }
}

/// Reads `unity logs --console --format json` (rows under `data.items`, or a bare list).
pub fn parse_console(stdout: &str) -> Vec<TestLine> {
    let Some(j) = Value::parse(stdout) else { return Vec::new() };
    let rows = match &j {
        Value::Arr(_) => Some(&j),
        _ => member(&j, "data").and_then(|d| member(d, "items")).or_else(|| member(&j, "items")),
    };
    let Some(Value::Arr(rows)) = rows else { return Vec::new() };
    let pick = |o: &Value, keys: &[&str]| keys.iter().find_map(|k| member(o, k)).map(js_string);
    rows.iter()
        .filter_map(|o| {
            let level = pick(o, &["level", "type", "logType"]).unwrap_or_else(|| "log".to_string()).to_lowercase();
            let kind = if level.contains("error") || level.contains("exception") || level.contains("assert") {
                LineKind::Error
            } else if level.contains("warn") {
                LineKind::Warning
            } else {
                LineKind::Log
            };
            let text = js::one_space(&pick(o, &["message", "text", "condition"]).unwrap_or_default());
            let text = js::head(js::trim(&text), 400).to_string();
            (!text.is_empty()).then(|| TestLine { kind, category: String::new(), text })
        })
        .collect()
}

/// The lines in `after` that were not already at the end of `before` (the Console keeps old entries; only what Play
/// added counts), at most 120.
pub fn new_lines(before: &[TestLine], after: &[TestLine]) -> Vec<TestLine> {
    let key = |l: &TestLine| format!("{}|{}", l.kind.as_str(), l.text);
    let joined = |s: &[TestLine]| s.iter().map(key).collect::<Vec<_>>().join("\n");
    for k in (1..=before.len().min(after.len())).rev() {
        let tail = joined(&before[before.len() - k..]);
        for i in 0..=after.len() - k {
            if joined(&after[i..i + k]) == tail {
                return after[i + k..].iter().take(120).cloned().collect();
            }
        }
    }
    after.iter().take(120).cloned().collect()
}
