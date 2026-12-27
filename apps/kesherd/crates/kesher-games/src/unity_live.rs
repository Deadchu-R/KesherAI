//! Unity's tools that ask the open Editor (K139), as unity-tools.ts runs them: recompile, console, finding and running
//! commands, script eval and performance, over [`super::unity_cli`]. Status and the screenshot too ([`capture`]); not here yet:
//! unity-fast.ts. Library only, no endpoint.

use super::mesh::maths::round;
use super::mesh::skin::to_number;
use super::unity_cli::{failure, read_result, CliRun, UnityCli};
use super::unity_edit::{js, length, text};
use kesher_core::chat_search::is_letter;
use kesher_core::engines::js::{entries, head, normal};
use std::fs;
use std::path::Path;

use kesher_core::json::Value;

const MAX_ERRORS: usize = 10;
const PERFORMANCE: &str = include_str!("unity_cs/performance.cs");
const NO_PIPELINE: &str = "\nThe project does NOT have Unity's Pipeline package, so no Editor commands work yet: tell the user to press 🕹 → Install now in the message box (or Create → Unity → Add to a project).";
const NO_PROJECT: &str = "No Unity project is chosen yet. Tell the user to press + → Project in the message box and pick the Unity project folder (or Create → Unity → Add a project), or make a new one there (New project).";

fn cut(s: &str) -> String {
    let total = length(s);
    if total <= 8000 {
        return s.to_string();
    }
    format!("{}\n… (cut: {} more characters)", head(s, 8000), total - 8000)
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_string()).collect()
}

fn present<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get(key).filter(|x| **x != Value::Null)
}

fn either<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| present(v, k))
}

fn add(found: &mut Vec<String>, file: Option<&str>, line: Option<&Value>, code: Option<&str>, message: &str) {
    let message = message.split_whitespace().collect::<Vec<_>>().join(" ");
    let message = head(&message, 300);
    if message.is_empty() {
        return;
    }
    let at = file.filter(|f| !f.is_empty()).map_or(String::new(), |f| {
        let n = to_number(line);
        let line = if n == 0.0 || n.is_nan() { String::new() } else { format!(":{}", js(n)) };
        format!("{}{line}: ", f.replace('\\', "/"))
    });
    let id = code.filter(|c| !c.is_empty() && !message.contains(c)).map_or(String::new(), |c| format!("{c}: "));
    let line = format!("{at}{id}{message}");
    if !found.contains(&line) {
        found.push(line);
    }
}

fn visit(v: &Value, depth: u32, found: &mut Vec<String>) {
    if !matches!(v, Value::Obj(_)) || depth > 4 {
        return;
    }
    for key in ["errors", "diagnostics"] {
        let Some(Value::Arr(list)) = v.get(key) else { continue };
        for d in list.iter().filter(|d| matches!(d, Value::Obj(_))) {
            let code = text(d.get("code"));
            // Not the CLI's own "the compile failed" envelope error.
            let nowhere = !["file", "path", "filePath", "line"].iter().any(|k| d.get(k).is_some());
            let envelope = !code.is_empty() && code.bytes().all(|b| b.is_ascii_uppercase() || b == b'_') && text(d.get("message")).to_lowercase().contains("compil");
            if key == "errors" && nowhere && envelope {
                continue;
            }
            if either(d, &["severity", "type"]).map_or_else(|| "error".to_string(), |s| text(Some(s))).to_lowercase().starts_with("warn") {
                continue;
            }
            let file = either(d, &["file", "path", "filePath", "sourceFile"]).and_then(Value::as_str);
            let message = text(either(d, &["message", "text"]));
            add(found, file, either(d, &["line", "lineNumber"]), either(d, &["code", "id"]).and_then(Value::as_str), &message);
        }
    }
    if let Some(data) = v.get("data") {
        visit(data, depth + 1, found);
    }
}

/// `file(line,column): error CODE: message` in one line of plain output.
fn plain_error(line: &str, found: &mut Vec<String>) {
    let allowed = |c: char| c.is_ascii_alphanumeric() || "_./\\ -".contains(c);
    let mut from = 0;
    while let Some(at) = line[from..].find("): error ").map(|i| i + from) {
        from = at + 1;
        let Some((before, position)) = line[..at].rsplit_once('(') else { continue };
        let Some((row, column)) = position.split_once(',') else { continue };
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        let start = before.char_indices().rev().take_while(|(_, c)| allowed(*c)).last().map_or(before.len(), |(i, _)| i);
        let file = &before[start..];
        let named = file.rsplit_once('.').is_some_and(|(stem, ext)| !stem.is_empty() && !ext.is_empty() && ext.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
        let Some((code, message)) = line[at + "): error ".len()..].split_once(": ") else { continue };
        if named && digits(row) && digits(column) && !code.is_empty() && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !message.is_empty() {
            add(found, Some(file.trim()), Some(&Value::Str(row.to_string())), Some(code), message);
            from = line.len();
        }
    }
}

/// The compile errors in the CLI's output, as short lines.
pub fn compile_errors(stdout: &str, stderr: &str) -> Vec<String> {
    let mut found = Vec::new();
    let lines = stdout.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l));
    for line in std::iter::once(stdout.trim()).chain(lines) {
        if let Some(v) = Value::parse(line) {
            visit(&v, 0, &mut found);
        }
        if !found.is_empty() {
            break;
        }
    }
    if found.is_empty() {
        for line in stdout.split(['\n', '\r']).chain(stderr.split(['\n', '\r'])) {
            plain_error(line, &mut found);
        }
    }
    if found.len() > MAX_ERRORS {
        let more = found.len() - MAX_ERRORS;
        found.truncate(MAX_ERRORS);
        found.push(format!("… and {more} more"));
    }
    found
}

/// Plain words for `unity recompile --format json`.
pub fn compile_report(run: &CliRun) -> String {
    let all = format!("{}\n{}", run.stdout, run.stderr);
    let all = all.trim();
    let lower = all.to_lowercase();
    if run.code == 0 {
        let warnings = if lower.contains("warning") { format!("\n{}", cut(all)) } else { String::new() };
        return format!("Compiled with no errors.{warnings}");
    }
    let closed = ["editor_not_running", "no running editor", "no open editor", "could not connect", "not connected"].iter().any(|w| lower.contains(w));
    if run.code == 7 || closed {
        return "No open Unity Editor answered, so the code was NOT compiled yet. Ask the user to open the project in Unity (or check unity_status: Safe Mode lists compile errors), then run unity_recompile.".to_string();
    }
    let errors = compile_errors(&run.stdout, &run.stderr);
    format!("Compile errors:\n{}", if errors.is_empty() { cut(all) } else { errors.join("\n") })
}

/// C# in the open Editor; its returned text comes back.
fn eval(unity: &mut UnityCli<'_>, project: &str, code: &str) -> Result<String, String> {
    let args = words(&["command", "script", "eval", "--project-path", project, "--result-only", "--timeout", "60", "--", code]);
    let run = unity.raw_ready(&args, 90_000)?;
    if run.code != 0 {
        return Ok(format!("Unity did not run it: {} (is the Editor open and ready? unity_status)", failure(&run)));
    }
    let v = read_result(&run.stdout)?;
    if let Value::Obj(_) = v {
        let diagnostics = present(&v, "diagnostics");
        let listed = matches!(diagnostics, Some(Value::Arr(d)) if !d.is_empty());
        if v.get("success") == Some(&Value::Bool(false)) || listed {
            let what = diagnostics.or_else(|| present(&v, "output")).unwrap_or(&v);
            return Ok(format!("C# failed in Unity: {}", normal(what).write()));
        }
        if let Some(result) = v.get("result") {
            return Ok(match result {
                Value::Str(s) => s.clone(),
                Value::Null => "\"Done.\"".to_string(),
                other => normal(other).write(),
            });
        }
    }
    Ok(match v {
        Value::Str(s) => s,
        Value::Null => "\"Done.\"".to_string(),
        other => normal(&other).write(),
    })
}

fn command_word(s: &str, extra: &str, first_letter: bool) -> bool {
    (1..=61).contains(&s.len())
        && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
        && (!first_letter || s.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_'))
}

/// Whether the project's manifest names Unity's Pipeline package.
fn has_pipeline(project: &Path) -> bool {
    let manifest = fs::read_to_string(project.join("Packages").join("manifest.json")).ok().and_then(|t| Value::parse(&t));
    manifest.is_some_and(|m| m.get("dependencies").is_some_and(|d| d.get("com.unity.pipeline").is_some()))
}

/// A picture of the open Editor's Game or Scene view, written to `file` (its folder must exist) and returned. `now`
/// (milliseconds) names the Scene view's passing file under the project's `Temp`.
pub fn capture(unity: &mut UnityCli<'_>, project: &str, view: &str, file: &Path, now: u64) -> Result<Vec<u8>, String> {
    let name = file.to_string_lossy().into_owned();
    let mut args = words(&["command", "capture", "screenshot", "--project-path", project, "--result-only", "--", "--view", view, "--output-path", &name]);
    let run = unity.raw_ready(&args, 60_000)?;
    if run.code != 0 || !file.exists() {
        let rel = format!("Temp/kesher-scene-{now}.png");
        if view == "game" {
            args = words(&["command", "capture", "screenshot", "--project-path", project, "--result-only", "--", "--output", &name]);
        } else {
            args = words(&["command", "capture", "scene_view", "--project-path", project, "--result-only", "--", "--save_path", &rel]);
        }
        let again = unity.raw(&args, 60_000)?;
        if again.code != 0 {
            return Err(failure(&again));
        }
        if view != "game" {
            let data = fs::read(Path::new(project).join(&rel)).map_err(|e| e.to_string())?;
            fs::write(file, data).map_err(|e| e.to_string())?;
        }
    }
    fs::read(file).map_err(|e| e.to_string())
}

/// Runs one of the live tools on the project of `unity`.
pub fn live_tool(unity: &mut UnityCli<'_>, tool: &str, input: &Value) -> Result<String, String> {
    let project = unity.project.clone().filter(|p| !p.is_empty());
    let need = || project.clone().ok_or_else(|| NO_PROJECT.to_string());
    let at: Vec<String> = project.as_ref().map_or_else(Vec::new, |p| words(&["--project-path", p]));
    match tool {
        "unity_status" => {
            let missing = project.as_ref().filter(|p| !has_pipeline(Path::new(p))).map_or("", |_| NO_PIPELINE);
            let mut args = words(&["status"]);
            args.extend(at);
            args.push("--json".to_string());
            let run = unity.raw(&args, 20_000);
            let said = match run {
                Ok(run) if run.code == 0 => run.stdout,
                Ok(run) => failure(&run),
                Err(e) => e,
            };
            Ok(cut(&format!("Project: {}{missing}\n{said}", unity.project.as_deref().unwrap_or("(none chosen)"))))
        }
        "unity_recompile" => {
            let p = need()?;
            let run = unity.raw(&words(&["recompile", "--project-path", &p, "--format", "json"]), 240_000)?;
            Ok(compile_report(&run))
        }
        "unity_console" => {
            let p = need()?;
            let level = text(input.get("level"));
            let level = if ["error", "warn", "info"].contains(&level.as_str()) { level } else { "info".to_string() };
            let asked = round(present(input, "count").map_or(30.0, |v| to_number(Some(v))));
            let n = js(if asked == 0.0 || asked.is_nan() { 30.0 } else { asked }.clamp(1.0, 200.0));
            let run = unity.raw(&words(&["logs", "--console", "--level", &level, "--tail", &n, "--project-path", &p, "--format", "json"]), 30_000)?;
            if run.code != 0 {
                return Ok(format!("Could not read the Console: {}", failure(&run)));
            }
            let out = run.stdout.trim();
            Ok(cut(if out.is_empty() { "The Console is empty." } else { out }))
        }
        "unity_find_commands" => {
            let q: String = text(input.get("query")).chars().map(|c| if is_letter(c) || c.is_numeric() || " _.-".contains(c) { c } else { ' ' }).collect();
            let q = head(q.trim(), 80);
            if q.is_empty() {
                return Ok("Give a word to search for.".to_string());
            }
            let mut args = words(&["command", "--query", q]);
            args.extend(at);
            args.extend(words(&["--format", "json"]));
            let run = unity.raw(&args, 30_000)?;
            if run.code == 0 {
                return Ok(cut(&run.stdout));
            }
            let run = unity.raw(&words(&["commands", "--grep", q, "--format", "json"]), 30_000)?;
            if run.code != 0 {
                return Err(failure(&run));
            }
            Ok(cut(&run.stdout))
        }
        "unity_command" => {
            need()?;
            let command = text(input.get("command")).trim().to_string();
            let parts: Vec<&str> = command.split(' ').collect();
            if parts.len() > 4 || !parts.iter().all(|w| w.len() <= 60 && command_word(w, "_.-", false)) {
                return Ok("That is not a command name: use the group and name from unity_find_commands (letters, numbers, _ . -).".to_string());
            }
            let mut flags = Vec::new();
            for (key, value) in present(input, "args").map(entries).unwrap_or_default() {
                if !command_word(key, "_-", true) {
                    return Ok(format!("\"{key}\" is not a parameter name."));
                }
                flags.push(format!("--{key}"));
                flags.push(value.as_str().map_or_else(|| normal(value).write(), str::to_string));
            }
            let asked = present(input, "timeoutSeconds").map_or(60.0, |v| to_number(Some(v)));
            let secs = if asked == 0.0 || asked.is_nan() { 60.0 } else { asked }.clamp(5.0, 600.0);
            let mut args = words(&["command"]);
            args.extend(words(&parts));
            args.extend(at);
            args.extend(words(&["--result-only", "--timeout", &js(secs)]));
            if !flags.is_empty() {
                args.push("--".to_string());
                args.extend(flags);
            }
            let out = unity.ready(&args, ((secs + 10.0) * 1000.0) as u64)?;
            Ok(cut(if out.is_empty() { "Done." } else { &out }))
        }
        "unity_script_eval" => {
            need()?;
            let code = text(input.get("code"));
            if code.trim().is_empty() || length(&code) > 20_000 {
                return Ok("Give C# code (under 20,000 characters).".to_string());
            }
            let mut args = words(&["command", "script", "eval"]);
            args.extend(at);
            args.extend(words(&["--result-only", "--", &code]));
            let out = unity.ready(&args, 90_000)?;
            Ok(cut(if out.is_empty() { "Done." } else { &out }))
        }
        "unity_performance" => {
            let p = need()?;
            Ok(cut(&eval(unity, &p, PERFORMANCE)?))
        }
        other => Err(format!("unknown tool {other}")),
    }
}
