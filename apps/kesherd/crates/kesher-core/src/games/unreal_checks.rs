//! Unreal checks with the editor closed (packages/core/src/unreal-project-check.ts, unreal-build-errors.ts,
//! unreal-niagara-check.ts, unreal-lint.ts, unreal-profile.ts and unreal-assets.ts): missing modules and maps, the
//! UE4.27 preflight and its patch, UnrealBuildTool diagnostics, C++ mistakes seen before a compile, Niagara plans,
//! the phone budget of a level and the asset header cache. The Niagara write tools need the editor bridge and are not
//! here; the `.uasset` header reader is handed in. Change it together with the TypeScript.

use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::agent_rules::{found, js_space, pattern};
use crate::engines::js::{head, normal};
use crate::json::Value;

fn is(source: &str, any_case: bool, text: &str) -> bool {
    found(&pattern(source, any_case), text)
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn ws(s: &str) -> &str {
    s.trim_start_matches(js_space)
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// The word at the start and what follows.
fn take_word(s: &str) -> (&str, &str) {
    s.split_at(s.find(|c: char| !word(c)).unwrap_or(s.len()))
}

fn digits(s: &str) -> Option<(&str, &str)> {
    let at = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    (at > 0).then(|| s.split_at(at))
}

fn strip_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    s.get(..prefix.len()).filter(|p| p.eq_ignore_ascii_case(prefix)).map(|_| &s[prefix.len()..])
}

/// Where each line of `s` starts.
fn line_starts(s: &str) -> impl Iterator<Item = usize> + '_ {
    std::iter::once(0).chain(s.match_indices(LINE_BREAKS).map(|(i, sep)| i + sep.len()))
}

const LINE_BREAKS: [char; 4] = ['\n', '\r', '\u{2028}', '\u{2029}'];

fn line_indent(s: &str) -> &str {
    s.trim_start_matches(|c| js_space(c) && !LINE_BREAKS.contains(&c))
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn num(n: f64) -> Value {
    Value::number(n)
}

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_REPORT: usize = 40;
const MAP_KEYS: [&str; 5] = ["EditorStartupMap", "GameDefaultMap", "ServerDefaultMap", "TransitionMap", "LocalMapOptions"];

/// The module names of a `.uproject` text (empty when it is not valid JSON).
pub fn uproject_modules(text: &str) -> Vec<String> {
    let parsed = Value::parse(text);
    let Some(Value::Arr(modules)) = parsed.as_ref().and_then(|v| v.get("Modules")) else { return Vec::new() };
    modules.iter().filter_map(|m| m.get("Name").and_then(Value::as_str)).filter(|n| !n.is_empty() && n.chars().all(word)).map(str::to_string).collect()
}

/// The `/Game/...` map paths an ini text names.
pub fn ini_map_paths(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |p: &str| {
        if !out.iter().any(|o| o == p) {
            out.push(p.to_string());
        }
    };
    let mut done = 0;
    for start in line_starts(text) {
        if start < done {
            continue;
        }
        let s = ws(&text[start..]);
        let (key, rest) = take_word(s.strip_prefix(['+', '-']).unwrap_or(s));
        let Some(rest) = ws(rest).strip_prefix('=').map(ws) else { continue };
        let line = &rest[..rest.find(LINE_BREAKS).unwrap_or(rest.len())];
        let value = trim(line);
        if key.is_empty() || value.is_empty() {
            continue;
        }
        done = text.len() - rest.len() + line.len();
        if MAP_KEYS.contains(&key) {
            if let Some(tail) = value.strip_prefix("/Game/") {
                let len = tail.find(|c: char| js_space(c) || ",\"()".contains(c)).unwrap_or(tail.len());
                if len > 0 {
                    add(&value[..6 + len]);
                }
            }
        } else if key == "MapsToCook" {
            let mut from = value;
            while let Some(at) = from.find("FilePath=\"/Game/") {
                from = &from[at + 10..];
                let Some(end) = from.find('"') else { break };
                if end > 6 {
                    add(&from[..end]);
                    from = &from[end + 1..];
                }
            }
        }
    }
    out
}

/// The `.umap` file of a `/Game/...` path inside `content`, or `None` when it would leave it.
pub fn map_file(content: &Path, path: &str) -> Option<PathBuf> {
    let inside = path.get("/Game/".len()..)?.split('.').next().unwrap_or("");
    let mut full = content.to_path_buf();
    for part in inside.split('/') {
        if part.is_empty() || !Path::new(part).components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)) {
            return None;
        }
        if part != "." {
            full.push(part);
        }
    }
    let mut name = full.into_os_string();
    name.push(".umap");
    Some(PathBuf::from(name))
}

fn read_small(path: &Path) -> String {
    match fs::metadata(path) {
        Ok(m) if m.len() <= MAX_FILE_BYTES => fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default(),
        _ => String::new(),
    }
}

/// The `.uproject` file name in a folder.
pub fn uproject_in(root: &Path) -> Option<String> {
    let mut names: Vec<String> = fs::read_dir(root).ok()?.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect();
    names.sort();
    names.into_iter().find(|n| n.to_ascii_lowercase().ends_with(".uproject"))
}

/// Checks a project folder: `{ modules, maps, faults: [{ kind, from, what }] }`.
pub fn check_unreal_project(root: &Path) -> Value {
    let (mut modules, mut maps, mut faults) = (0, 0, Vec::new());
    let fault = |kind: &str, from: &str, what: &str| object(vec![("kind", Value::text(kind)), ("from", Value::text(from)), ("what", Value::text(what))]);
    if let Some(uproject) = uproject_in(root) {
        for name in uproject_modules(&read_small(&root.join(&uproject))) {
            modules += 1;
            if !root.join("Source").join(&name).join(format!("{name}.Build.cs")).exists() {
                faults.push(fault("module", &uproject, &name));
            }
        }
        let content = root.join("Content");
        let mut seen: Vec<String> = Vec::new();
        for ini in ["Config/DefaultEngine.ini", "Config/DefaultGame.ini"] {
            for path in ini_map_paths(&read_small(&root.join(ini))) {
                if seen.contains(&path) {
                    continue;
                }
                maps += 1;
                if !map_file(&content, &path).is_some_and(|f| f.exists()) {
                    faults.push(fault("map", ini, &path));
                }
                seen.push(path);
            }
        }
    }
    object(vec![("modules", num(f64::from(modules))), ("maps", num(f64::from(maps))), ("faults", Value::Arr(faults))])
}

/// The check in words.
pub fn describe_unreal_check(check: &Value) -> String {
    let n = |k: &str| check.get(k).map(Value::write).unwrap_or_default();
    let text = format!("Checked {} module(s) and {} map setting(s).", n("modules"), n("maps"));
    let faults = match check.get("faults") {
        Some(Value::Arr(f)) if !f.is_empty() => f,
        _ => return format!("{text} Nothing missing."),
    };
    let mut lines = vec![format!("{text} {} fault(s):", faults.len())];
    for f in faults.iter().take(MAX_REPORT) {
        let part = |k: &str| f.get(k).and_then(Value::as_str).unwrap_or("");
        let why = if part("kind") == "module" { "module without Source/<name>/<name>.Build.cs" } else { "map without a .umap in Content" };
        lines.push(format!("- {}: {why}: {}", part("from"), part("what")));
    }
    if faults.len() > MAX_REPORT {
        lines.push(format!("…and {} more", faults.len() - MAX_REPORT));
    }
    lines.join("\n")
}

const REMOTE_SECTION: &str = "[/Script/PythonScript.PythonScriptPluginSettings]";
const REMOTE_KEY: &str = "bEnableRemoteExecution";
const PLUGINS: [&str; 2] = ["PythonScriptPlugin", "EditorScriptingUtilities"];

fn ini_has_remote_exec(text: &str) -> bool {
    let mut inside = false;
    for line in text.split('\n') {
        let line = trim(line);
        if ini_section(line) {
            inside = line == REMOTE_SECTION;
        } else if inside {
            let Some((key, value)) = line.split_once('=') else { continue };
            let (key, value) = (key.trim_end_matches(js_space), ws(value));
            if key == REMOTE_KEY && !value.is_empty() && !value.contains(LINE_BREAKS) {
                return value.eq_ignore_ascii_case("true") || value == "1";
            }
        }
    }
    false
}

fn ini_section(line: &str) -> bool {
    line.starts_with('[') && line.ends_with(']') && !line.contains(LINE_BREAKS)
}

/// The UE4.27 preflight: `{ pythonPlugin, editorUtils, remoteExec, ok }`.
pub fn check_ue4_preflight(root: &Path) -> Value {
    let project = uproject_in(root).map(|f| read_small(&root.join(f))).unwrap_or_default();
    let parsed = Value::parse(project.strip_prefix('\u{feff}').unwrap_or(&project));
    let plugins = match parsed.as_ref().and_then(|v| v.get("Plugins")) {
        Some(Value::Arr(list)) => list.as_slice(),
        _ => &[],
    };
    let [python, utils] = PLUGINS.map(|name| plugins.iter().any(|p| p.get("Name").and_then(Value::as_str) == Some(name) && p.get("Enabled") == Some(&Value::Bool(true))));
    let remote = ini_has_remote_exec(&read_small(&root.join("Config").join("DefaultEngine.ini")));
    object(vec![("pythonPlugin", Value::Bool(python)), ("editorUtils", Value::Bool(utils)), ("remoteExec", Value::Bool(remote)), ("ok", Value::Bool(python && utils && remote))])
}

/// A preflight result in words.
pub fn describe_ue4_preflight(result: &Value) -> String {
    let on = |k: &str| result.get(k) == Some(&Value::Bool(true));
    if on("ok") {
        return "UE4.27 preflight passed: PythonScriptPlugin and EditorScriptingUtilities are enabled, and bEnableRemoteExecution=True is set.".to_string();
    }
    let mut missing = Vec::new();
    if !on("pythonPlugin") {
        missing.push("- PythonScriptPlugin not enabled in .uproject".to_string());
    }
    if !on("editorUtils") {
        missing.push("- EditorScriptingUtilities not enabled in .uproject".to_string());
    }
    if !on("remoteExec") {
        missing.push(format!("- {REMOTE_KEY}=True missing under {REMOTE_SECTION} in DefaultEngine.ini"));
    }
    format!("UE4.27 preflight failed:\n{}", missing.join("\n"))
}

/// Sets `key=value` in an ini section, adding the section or the key when missing.
pub fn set_ini_key(text: &str, section: &str, key: &str, value: &str) -> String {
    let mut lines: Vec<String> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l).to_string()).collect();
    // `split(/\r?\n/)` keeps a lone `\r` at the very end.
    if text.ends_with('\r') {
        if let Some(last) = lines.last_mut() {
            last.push('\r');
        }
    }
    let Some(start) = lines.iter().position(|l| trim(l) == section) else {
        return format!("{}\n\n{section}\n{key}={value}\n", text.trim_end_matches(js_space));
    };
    let end = lines.iter().skip(start + 1).position(|l| ini_section(trim(l))).map_or(lines.len(), |i| i + start + 1);
    let line = format!("{key}={value}");
    match (start + 1..end).find(|&i| trim(lines[i].split('=').next().unwrap_or("")) == key) {
        Some(at) => lines[at] = line,
        None => lines.insert(start + 1, line),
    }
    lines.join("\n")
}

/// `JSON.stringify(value, null, "\t")`.
pub(super) fn pretty(value: &Value, depth: usize, out: &mut String) {
    let (open, close, items): (char, char, Vec<(Option<&str>, &Value)>) = match value {
        Value::Arr(a) => ('[', ']', a.iter().map(|v| (None, v)).collect()),
        Value::Obj(m) => ('{', '}', m.iter().map(|(k, v)| (Some(k.as_str()), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    let empty = items.is_empty();
    for (i, (key, item)) in items.into_iter().enumerate() {
        out.push_str(if i == 0 { "\n" } else { ",\n" });
        out.push_str(&"\t".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key).write());
            out.push_str(": ");
        }
        pretty(item, depth + 1, out);
    }
    if !empty {
        out.push('\n');
        out.push_str(&"\t".repeat(depth));
    }
    out.push(close);
}

/// The `.uproject` text with the two plugins enabled, keeping its BOM and line ends; `None` when nothing changes.
pub fn patched_uproject(raw: &str) -> Result<Option<String>, String> {
    let bom = raw.starts_with('\u{feff}');
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let Some(parsed) = Value::parse(text) else { return Err("The .uproject is not valid JSON.".to_string()) };
    let mut parsed = normal(&parsed);
    match &mut parsed {
        Value::Obj(members) => {
            if !enable_project_plugins(members) {
                return Ok(None);
            }
        }
        // JSON.stringify drops the Plugins property assigned to a JavaScript array.
        Value::Arr(_) => {}
        _ => return Err("The .uproject is not a JSON object.".to_string()),
    }
    let mut out = String::new();
    pretty(&parsed, 0, &mut out);
    out.push('\n');
    if text.contains("\r\n") {
        out = out.replace('\n', "\r\n");
    }
    Ok(Some(format!("{}{out}", if bom { "\u{feff}" } else { "" })))
}

fn enable_project_plugins(members: &mut Vec<(String, Value)>) -> bool {
    let mut plugins = match members.iter().find(|(k, _)| k == "Plugins") {
        Some((_, Value::Arr(list))) => list.clone(),
        _ => Vec::new(),
    };
    let mut changed = false;
    for name in PLUGINS {
        match plugins.iter_mut().find(|p| p.get("Name").and_then(Value::as_str) == Some(name)) {
            None => plugins.push(object(vec![("Name", Value::text(name)), ("Enabled", Value::Bool(true))])),
            Some(p) if p.get("Enabled") == Some(&Value::Bool(true)) => continue,
            Some(Value::Obj(p)) => match p.iter_mut().find(|(k, _)| k == "Enabled") {
                Some(slot) => slot.1 = Value::Bool(true),
                None => p.push(("Enabled".to_string(), Value::Bool(true))),
            },
            Some(_) => continue,
        }
        changed = true;
    }
    if !changed {
        return false;
    }
    match members.iter_mut().find(|(k, _)| k == "Plugins") {
        Some(slot) => slot.1 = Value::Arr(plugins),
        None => members.push(("Plugins".to_string(), Value::Arr(plugins))),
    }
    true
}

/// Writes what the preflight misses, with a `.kesher-backup` of each file's first original. `""` when there is no
/// project; else what changed, in words.
pub fn patch_ue4_preflight(root: &Path) -> Result<String, String> {
    let Some(name) = uproject_in(root) else { return Ok(String::new()) };
    let error = |e: std::io::Error| e.to_string();
    let backup = |path: &Path, raw: &str| {
        let mut to = path.as_os_str().to_owned();
        to.push(".kesher-backup");
        if Path::new(&to).exists() {
            Ok(())
        } else {
            fs::write(to, raw).map_err(error)
        }
    };
    let project = root.join(&name);
    let raw = fs::read_to_string(&project).map_err(error)?;
    if let Some(patched) = patched_uproject(&raw)? {
        backup(&project, &raw)?;
        fs::write(&project, patched).map_err(error)?;
    }
    let ini = root.join("Config").join("DefaultEngine.ini");
    let raw = fs::read_to_string(&ini).unwrap_or_default();
    if !ini_has_remote_exec(&raw) {
        if !raw.is_empty() {
            backup(&ini, &raw)?;
        }
        fs::write(&ini, set_ini_key(&raw, REMOTE_SECTION, REMOTE_KEY, "True")).map_err(error)?;
    }
    let result = check_ue4_preflight(root);
    if result.get("ok") == Some(&Value::Bool(true)) {
        return Ok(format!("UE4.27 preflight patched in {name} and Config/DefaultEngine.ini (backups beside each)."));
    }
    Ok(describe_ue4_preflight(&result))
}

/// One compiler, linker or header-tool problem.
#[derive(Debug, Clone, PartialEq)]
pub struct Diagnostic {
    /// A warning, else an error.
    pub warning: bool,
    /// The path as printed.
    pub file: String,
    /// 1-based, 0 when the tool gave none.
    pub line: f64,
    /// The column, 0 when none.
    pub column: f64,
    /// C2065, LNK2019 or "".
    pub code: String,
    /// The text.
    pub message: String,
}

impl Diagnostic {
    /// As the TypeScript's object.
    pub fn to_value(&self) -> Value {
        object(vec![
            ("severity", Value::text(if self.warning { "warning" } else { "error" })),
            ("file", Value::text(&self.file)),
            ("line", num(self.line)),
            ("column", num(self.column)),
            ("code", Value::text(&self.code)),
            ("message", Value::text(&self.message)),
        ])
    }
}

/// `fatal error`, `error` or `warning` at the start: whether it is a warning, and what follows.
fn severity(s: &str) -> Option<(bool, &str)> {
    strip_ci(s, "fatal error").or_else(|| strip_ci(s, "error")).map(|r| (false, r)).or_else(|| strip_ci(s, "warning").map(|r| (true, r)))
}

/// Past the `12>` MSBuild puts before a line.
fn past_project_number(line: &str) -> &str {
    let s = ws(line);
    digits(s).and_then(|(_, r)| r.strip_prefix('>')).unwrap_or(s)
}

fn link_tail(s: &str) -> Option<Diagnostic> {
    let rest = strip_ci(s, "fatal error").or_else(|| strip_ci(s, "error"))?;
    if !rest.starts_with(js_space) {
        return None;
    }
    let code_at = ws(rest);
    let (number, rest) = digits(strip_ci(code_at, "LNK")?)?;
    let message = ws(rest).strip_prefix(':')?;
    (!message.is_empty()).then(|| Diagnostic { warning: false, file: String::new(), line: 0.0, column: 0.0, code: format!("LNK{number}"), message: trim(message).to_string() })
}

fn link(line: &str) -> Option<Diagnostic> {
    let s = past_project_number(line);
    for (at, _) in s.match_indices(':') {
        let file = s[..at].trim_end_matches(js_space);
        if at == 0 {
            continue;
        }
        if let Some(mut d) = link_tail(ws(&s[at + 1..])) {
            let file = trim(file);
            if !file.eq_ignore_ascii_case("LINK") {
                d.file = file.to_string();
            }
            return Some(d);
        }
    }
    link_tail(s)
}

fn msvc(line: &str) -> Option<Diagnostic> {
    let s = past_project_number(line);
    s.match_indices('(').filter(|(at, _)| *at > 0).find_map(|(at, _)| {
        let (row, rest) = digits(&s[at + 1..])?;
        let (column, rest) = match rest.strip_prefix(',') {
            Some(r) => digits(r).map(|(c, r)| (Some(c), r))?,
            None => (None, rest),
        };
        let rest = ws(ws(rest.strip_prefix(')')?).strip_prefix(':')?);
        let (warning, rest) = severity(rest)?;
        let rest = ws(rest);
        let letters = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
        let with_code = digits(&rest[letters..]).filter(|_| letters > 0).and_then(|(n, after)| ws(after).strip_prefix(':').map(|m| (&rest[..letters + n.len()], m)));
        let (code, message) = match with_code {
            Some(found) => found,
            None => ("", rest.strip_prefix(':')?),
        };
        (!message.is_empty()).then(|| Diagnostic {
            warning,
            file: trim(&s[..at]).to_string(),
            line: row.parse().unwrap_or(0.0),
            column: column.and_then(|c| c.parse().ok()).unwrap_or(0.0),
            code: code.to_ascii_uppercase(),
            message: trim(message).to_string(),
        })
    })
}

/// `message [-Wflag]` without the flag.
fn without_flag(message: &str) -> &str {
    let Some(open) = message.rfind("[-") else { return message };
    let Some(flag) = message[open + 2..].strip_prefix(['W', 'w']) else { return message };
    let ok = flag.strip_suffix(']').is_some_and(|f| !f.is_empty() && f.chars().all(|c| word(c) || c == '-'));
    let short = message[..open].trim_end_matches(js_space);
    if ok && !short.is_empty() {
        short
    } else {
        message
    }
}

fn clang(line: &str) -> Option<Diagnostic> {
    let s = ws(line);
    let drive = s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && s.as_bytes().get(1) == Some(&b':');
    let separator = |start: usize| s[start..].find(':').filter(|&at| at > 0).and_then(|at| clang_at(s, start + at));
    drive.then(|| separator(2)).flatten().or_else(|| separator(0))
}

fn clang_at(s: &str, colon: usize) -> Option<Diagnostic> {
    let (row, rest) = digits(&s[colon + 1..])?;
    let (column, rest) = match rest.strip_prefix(':').and_then(digits) {
        Some((c, r)) => (Some(c), r),
        None => (None, rest),
    };
    let (warning, rest) = severity(ws(rest.strip_prefix(':')?))?;
    let message = rest.strip_prefix(':')?;
    (!message.is_empty()).then(|| Diagnostic {
        warning,
        file: trim(&s[..colon]).to_string(),
        line: row.parse().unwrap_or(0.0),
        column: column.and_then(|c| c.parse().ok()).unwrap_or(0.0),
        code: String::new(),
        message: trim(without_flag(ws(message))).to_string(),
    })
}

/// The diagnostics of an UnrealBuildTool log: errors first, then warnings, each once, at most `max`.
pub fn parse_ubt_diagnostics(log: &str, max: usize) -> Vec<Diagnostic> {
    let mut all: Vec<Diagnostic> = Vec::new();
    for raw in log.split('\n') {
        let line = head(raw.strip_suffix('\r').unwrap_or(raw), 2000);
        if let Some(d) = link(line).or_else(|| msvc(line)).or_else(|| clang(line)) {
            if !all.contains(&d) {
                all.push(d);
            }
        }
    }
    all.sort_by_key(|d| d.warning);
    all.truncate(max);
    all
}

/// A path from Source/, Plugins/ or Config/ on.
pub fn relative_to_project(file: &str) -> String {
    let path = file.replace('\\', "/");
    let at = ["/Source/", "/Plugins/", "/Config/"].iter().filter_map(|m| path.find(m)).min();
    at.map_or(path.clone(), |i| path[i + 1..].to_string())
}

/// One line per diagnostic.
pub fn format_ubt_diagnostics(list: &[Diagnostic]) -> Vec<String> {
    list.iter()
        .map(|d| {
            let file = if d.file.is_empty() { "link".to_string() } else { relative_to_project(&d.file) };
            let column = if d.column == 0.0 { String::new() } else { format!(",{}", num(d.column).write()) };
            let at = if d.line == 0.0 { String::new() } else { format!("({}{column})", num(d.line).write()) };
            let code = if d.code.is_empty() { String::new() } else { format!(" {}", d.code) };
            head(&format!("{}{file}{at}{code}: {}", if d.warning { "warning " } else { "" }, d.message), 400).to_string()
        })
        .collect()
}

/// The compiler's errors, each once, from Source/ on: the first `max` lines and how many there are.
pub fn short_errors(log: &str, max: usize) -> (Vec<String>, usize) {
    let mut seen: Vec<String> = Vec::new();
    let mut lines = Vec::new();
    for l in log.split('\n') {
        let l = l.strip_suffix('\r').unwrap_or(l);
        if !is(r"(?-u:\b)error(?-u:\b)|fatal", true, l) || ["Result", "Total execution time", "Trace file"].iter().any(|p| strip_ci(ws(l), p).is_some()) {
            continue;
        }
        let t = trim(l);
        let folder = t.match_indices(['\\', '/']).find_map(|(at, _)| {
            ["Source", "Plugins"].iter().find_map(|name| t[at + 1..].strip_prefix(name)?.strip_prefix(['\\', '/']).map(|rest| format!("{name}/{rest}")))
        });
        let short = folder.unwrap_or_else(|| t.to_string());
        let spot = short.match_indices('(').find_map(|(at, _)| {
            let (_, rest) = digits(&short[at + 1..])?;
            let rest = rest.strip_prefix(',').and_then(digits).map_or(rest, |(_, r)| r);
            rest.strip_prefix(')').map(|r| (at, short.len() - r.len()))
        });
        let key = spot.map_or(short.clone(), |(a, b)| format!("{}{}", &short[..a], &short[b..]));
        if !seen.contains(&key) {
            seen.push(key);
            lines.push(head(&short, 400).to_string());
        }
    }
    let total = lines.len();
    lines.truncate(max);
    (lines, total)
}

const MODULE_OF: [(&str, &str); 6] = [
    (r#"#include\s+"(Blueprint/UserWidget|Components/(TextBlock|Button|Image|ProgressBar|CanvasPanel[0-9A-Za-z_]*|VerticalBox|HorizontalBox|Border|Overlay))\.h""#, "UMG"),
    (r#"#include\s+"(EnhancedInputComponent|EnhancedInputSubsystems|InputMappingContext|InputAction)\.h""#, "EnhancedInput"),
    (r#"#include\s+"(NiagaraFunctionLibrary|NiagaraComponent|NiagaraSystem)\.h""#, "Niagara"),
    (r#"#include\s+"(NavigationSystem|AIController|Navigation/PathFollowingComponent)\.h""#, "AIModule"),
    (r#"#include\s+"(Kismet/GameplayStatics)\.h""#, "Engine"),
    (r#"#include\s+"(Slate[0-9A-Za-z_]*|Widgets/[0-9A-Za-z_]+)\.h""#, "Slate"),
];
const ACTORS: [&str; 11] = ["AActor", "APawn", "ACharacter", "AGameModeBase", "AGameMode", "APlayerController", "AHUD", "AGameStateBase", "APlayerState", "AInfo", "ALevelScriptActor"];
const OBJECTS: [&str; 11] = [
    "UObject", "UActorComponent", "USceneComponent", "UPrimitiveComponent", "UStaticMeshComponent", "UUserWidget", "UGameInstance", "UDataAsset",
    "UPrimaryDataAsset", "UBlueprintFunctionLibrary", "UGameInstanceSubsystem",
];
const ENGINE_GLOBALS: [&str; 7] = ["Error", "MakeError", "MakeValue", "Swap", "Exchange", "Align", "Lex"];

/// What follows each `macro (` that starts a line.
fn macro_uses<'a>(content: &'a str, name: &'a str) -> impl Iterator<Item = &'a str> + 'a {
    line_starts(content).filter_map(move |start| {
        let rest = line_indent(&content[start..]).strip_prefix(name)?;
        ws(rest).strip_prefix('(')
    })
}

/// After `UCLASS(...)`: the class keyword, the optional `X_API` and the name with what follows it.
fn declared<'a>(args: &'a str, keyword: &str, followed: impl Fn(&str) -> bool) -> Option<(&'a str, &'a str)> {
    let rest = ws(&args[args.find(')')? + 1..]).strip_prefix(keyword)?;
    if !rest.starts_with(js_space) {
        return None;
    }
    let (first, after) = take_word(ws(rest));
    if first.ends_with("_API") && first.len() > 4 && after.starts_with(js_space) {
        let (name, tail) = take_word(ws(after));
        if !name.is_empty() && followed(tail) {
            return Some((name, tail));
        }
    }
    (!first.is_empty() && followed(after)).then_some((first, after))
}

/// The base class in `: public X` that fixes the prefix.
fn based_on<'a>(bases: &'a str, list: &[&str], extra: &str) -> Option<&'a str> {
    bases.match_indices(':').find_map(|(at, _)| {
        let rest = ws(&bases[at + 1..]).strip_prefix("public")?;
        let (name, _) = take_word(ws(rest));
        (rest.starts_with(js_space) && (list.contains(&name) || name == extra)).then_some(name)
    })
}

/// The problems of one C++ file, one line each. `build_cs` is the module's `.Build.cs`, when known.
pub fn lint_unreal_source(rel: &str, content: &str, build_cs: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    let path = rel.replace('\\', "/");
    let file = path.rsplit('/').next().unwrap_or(&path);
    let (stem, ext) = file.rsplit_once('.').map_or((file, String::new()), |(s, e)| (s, e.to_ascii_lowercase()));
    let base = if matches!(ext.as_str(), "h" | "hpp" | "cpp") { stem } else { file };
    let header = matches!(ext.as_str(), "h" | "hpp");
    let reflected = ["UCLASS", "USTRUCT", "UENUM", "UINTERFACE"].iter().any(|m| macro_uses(content, m).next().is_some());
    if header && reflected {
        let includes: Vec<&str> = line_starts(content)
            .filter_map(|start| {
                let rest = line_indent(&content[start..]).strip_prefix("#include")?;
                let rest = ws(rest).strip_prefix(['"', '<']).filter(|_| rest.starts_with(js_space))?;
                let end = rest.find(['"', '>'])?;
                (end > 0).then(|| &rest[..end])
            })
            .collect();
        match includes.iter().find(|i| i.to_ascii_lowercase().ends_with(".generated.h")) {
            None => out.push(format!("{file}: a header with UCLASS/USTRUCT/UENUM needs #include \"{base}.generated.h\" as its last #include.")),
            Some(generated) => {
                if generated.to_lowercase() != format!("{base}.generated.h").to_lowercase() {
                    out.push(format!("{file}: it includes \"{generated}\", but the file is {file}: it must be \"{base}.generated.h\"."));
                }
                if includes.last() != Some(generated) {
                    out.push(format!("{file}: \"{generated}\" must be the LAST #include (after \"{}\").", includes.last().unwrap_or(&"")));
                }
            }
        }
        let types: usize = ["UCLASS", "USTRUCT", "UINTERFACE"].iter().map(|m| macro_uses(content, m).count()).sum();
        let bodies: usize = ["BODY", "UCLASS_BODY", "USTRUCT_BODY", "IINTERFACE_BODY"]
            .iter()
            .map(|kind| {
                let name = format!("GENERATED_{kind}");
                content.match_indices(&name).filter(|(at, _)| !content[..*at].ends_with(word) && ws(&content[at + name.len()..]).starts_with('(')).count()
            })
            .sum();
        if bodies < types {
            out.push(format!("{file}: each UCLASS/USTRUCT needs GENERATED_BODY() as the first line inside it ({types} types, {bodies} GENERATED_BODY)."));
        }
    }
    if header {
        for args in macro_uses(content, "UCLASS") {
            let Some((name, tail)) = declared(args, "class", |t| ws(t).starts_with(':')) else { continue };
            let bases = ws(tail).split('{').next().unwrap_or("");
            for (list, extra, prefix) in [(&ACTORS, "", "A"), (&OBJECTS, "UWorldSubsystem", "U")] {
                if let Some(parent) = based_on(bases, list, extra).filter(|_| !name.starts_with(prefix)) {
                    let plain = name.strip_prefix(['A', 'U', 'F']).unwrap_or(name);
                    out.push(format!("{file}: {name} derives from {parent}, so Unreal needs its name to start with \"{prefix}\" (e.g. {prefix}{plain})."));
                }
            }
        }
        for args in macro_uses(content, "USTRUCT") {
            if let Some((name, _)) = declared(args, "struct", |_| true).filter(|(n, _)| !n.starts_with('F')) {
                out.push(format!("{file}: the USTRUCT {name} must start with \"F\" (e.g. F{name})."));
            }
        }
    }
    for name in ENGINE_GLOBALS {
        let defines = format!(r"(?m)^\s*(static\s+)?[0-9A-Za-z_:<>,\s*&]+\s+{name}\s*\([^;]*\)\s*\{{");
        if is(&defines, false, content) && !is(&format!(r"::{name}\s*\("), false, content) {
            out.push(format!("{file}: a function named {name}() clashes with Unreal's own {name} (ambiguous symbol): give it another name."));
        }
    }
    if let Some(build) = build_cs {
        for (source, module) in MODULE_OF {
            if is(source, false, content) && !build.contains(&format!("\"{module}\"")) {
                out.push(format!("{file}: it uses the {module} module, which the .Build.cs does not list: add \"{module}\" to PublicDependencyModuleNames, or the link fails."));
            }
        }
    }
    out
}

const PARAM_TYPES: [&str; 8] = ["float", "int", "bool", "vector", "color", "static_mesh", "texture", "object"];

fn asset_path(s: &str) -> bool {
    let Some(rest) = ["/Game/", "/Niagara/", "/Engine/"].iter().find_map(|p| s.strip_prefix(p)) else { return false };
    (1..=300).contains(&rest.len()) && rest.chars().all(|c| word(c) || "/ .-".contains(c)) && !rest.split('/').any(|p| p == "..")
}

/// `String(x ?? "")`.
fn js_string(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
        Some(Value::Arr(a)) => a.iter().map(|x| js_string(Some(x))).collect::<Vec<_>>().join(","),
        Some(other) => normal(other).write(),
    }
}

/// Checks one Niagara user parameter `{ name, type, value }`.
pub fn check_niagara_param(raw: &Value) -> Result<Value, String> {
    if !matches!(raw, Value::Obj(_) | Value::Arr(_)) {
        return Err("A parameter is {name, type, value}.".to_string());
    }
    let name = raw.get("name").and_then(Value::as_str).map_or("", |n| n.strip_prefix("User.").unwrap_or(n));
    if !(name.len() <= 64 && name.starts_with(|c: char| c.is_ascii_alphabetic()) && name.chars().all(word)) {
        return Err(format!("Parameter name \"{}\": use letters, digits and _, starting with a letter (up to 64).", js_string(raw.get("name"))));
    }
    let Some(kind) = raw.get("type").and_then(Value::as_str).filter(|t| PARAM_TYPES.contains(t)) else {
        return Err(format!("Parameter {name}: type must be one of {}.", PARAM_TYPES.join(", ")));
    };
    let v = raw.get("value");
    let finite = |v: &Value| v.as_f64().filter(|n| n.is_finite());
    let numbers = |len: usize| match v {
        Some(Value::Arr(a)) if a.len() == len => a.iter().map(finite).collect::<Option<Vec<f64>>>(),
        _ => None,
    };
    let value = match kind {
        "float" => v.and_then(finite).map(num).ok_or(format!("Parameter {name}: value must be a finite number."))?,
        "int" => v.and_then(finite).filter(|n| n.fract() == 0.0).map(num).ok_or(format!("Parameter {name}: value must be a whole number."))?,
        "bool" => v.filter(|v| matches!(v, Value::Bool(_))).cloned().ok_or(format!("Parameter {name}: value must be true or false."))?,
        "vector" => {
            numbers(3).ok_or(format!("Parameter {name}: a vector is [x, y, z]."))?;
            normal(v.unwrap_or(&Value::Null))
        }
        "color" => {
            let c = numbers(4).ok_or(format!("Parameter {name}: a color is [r, g, b, a] in linear 0-1."))?;
            if c.iter().any(|x| *x < 0.0) {
                return Err(format!("Parameter {name}: color channels cannot be negative."));
            }
            if c.iter().all(|x| *x == 0.0) {
                return Err(format!("Parameter {name}: an all-zero color (clear black) draws nothing; give a visible color."));
            }
            normal(v.unwrap_or(&Value::Null))
        }
        _ => {
            let path = v.and_then(Value::as_str).map(trim).filter(|p| asset_path(p));
            Value::text(path.ok_or(format!("Parameter {name}: value must be an asset path like /Game/Folder/Asset (no \"..\")."))?)
        }
    };
    Ok(object(vec![("name", Value::text(name)), ("type", Value::text(kind)), ("value", value)]))
}

/// Checks a list of parameters: each valid, no name twice, at most 64.
pub fn check_niagara_params(raw: &Value) -> Result<Vec<Value>, String> {
    let list = match raw {
        Value::Arr(a) if !a.is_empty() => a,
        _ => return Err("Give at least one parameter.".to_string()),
    };
    if list.len() > 64 {
        return Err("At most 64 parameters per call.".to_string());
    }
    let mut out: Vec<Value> = Vec::new();
    let name = |v: &Value| v.get("name").and_then(Value::as_str).unwrap_or("").to_string();
    for raw in list {
        let param = check_niagara_param(raw)?;
        if out.iter().any(|p| name(p).eq_ignore_ascii_case(&name(&param))) {
            return Err(format!("Parameter {} is given twice.", name(&param)));
        }
        out.push(param);
    }
    Ok(out)
}

/// Checks scalability settings; unknown keys are refused.
pub fn check_niagara_scalability(raw: &Value) -> Result<Value, String> {
    if !matches!(raw, Value::Obj(_) | Value::Arr(_)) {
        return Err("Scalability is an object, e.g. {cullDistance, maxParticles}.".to_string());
    }
    const KEYS: [&str; 4] = ["cullDistance", "maxParticles", "significance", "gpu"];
    let unknown = match raw {
        Value::Obj(_) => crate::engines::js::entries(raw).into_iter().map(|(k, _)| k.to_string()).find(|k| !KEYS.contains(&k.as_str())),
        Value::Arr(a) => (!a.is_empty()).then(|| "0".to_string()),
        _ => None,
    };
    if let Some(key) = unknown {
        return Err(format!("Unknown scalability setting \"{key}\"."));
    }
    let mut out = Vec::new();
    if let Some(v) = raw.get("cullDistance") {
        let n = v.as_f64().filter(|n| *n > 0.0 && *n <= 1_000_000.0).ok_or("cullDistance: a positive number of cm (up to 1,000,000).")?;
        out.push(("cullDistance", num(n)));
    }
    if let Some(v) = raw.get("maxParticles") {
        let n = v.as_f64().filter(|n| n.fract() == 0.0 && *n >= 1.0 && *n <= 100_000.0).ok_or("maxParticles: a whole number from 1 to 100000.")?;
        out.push(("maxParticles", num(n)));
    }
    if let Some(v) = raw.get("significance") {
        let s = v.as_str().filter(|s| ["low", "medium", "high"].contains(s)).ok_or("significance: low, medium or high.")?;
        out.push(("significance", Value::text(s)));
    }
    if let Some(v) = raw.get("gpu") {
        out.push(("gpu", v.clone()));
        if !matches!(v, Value::Bool(_)) {
            return Err("gpu: true or false.".to_string());
        }
    }
    Ok(object(out))
}

/// A target phone's class.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
pub enum Tier {
    /// Budget.
    Low,
    /// Mid.
    Mid,
    /// Flagship.
    High,
}

impl Tier {
    /// `low`, `mid` or `high`.
    pub fn name(self) -> &'static str {
        ["low", "mid", "high"][self as usize]
    }
}

/// What the checks read of a chosen phone.
#[derive(Debug, Clone)]
pub struct Phone {
    /// Its name.
    pub name: String,
    /// Its class.
    pub tier: Tier,
    /// Its screen's refresh rate.
    pub hz: f64,
}

pub(super) fn weakest(phones: &[Phone]) -> Tier {
    phones.iter().map(|p| p.tier).fold(None, |a: Option<Tier>, t| Some(a.map_or(t, |a| if t < a { t } else { a }))).unwrap_or(Tier::Mid)
}

/// Advice lines for checked scalability settings against one tier.
pub fn niagara_advice(s: &Value, tier: Tier) -> Vec<String> {
    let (max, cull, gpu) = [(500.0, 3000.0, false), (2000.0, 6000.0, true), (8000.0, 12000.0, true)][tier as usize];
    let t = tier.name();
    let mut out = Vec::new();
    match s.get("maxParticles").and_then(Value::as_f64) {
        None => out.push(format!("No maxParticles: set a cap (up to {max} for a {t}-tier phone).")),
        Some(n) if n > max => out.push(format!("OVER maxParticles {}: a {t}-tier phone should stay at {max} or less.", num(n).write())),
        _ => {}
    }
    match s.get("cullDistance").and_then(Value::as_f64) {
        None => out.push(format!("No cullDistance: set one (up to {cull} cm) so far-away effects stop.")),
        Some(n) if n > cull => out.push(format!("OVER cullDistance {} cm: a {t}-tier phone should cull by {cull} cm.", num(n).write())),
        _ => {}
    }
    if s.get("gpu") == Some(&Value::Bool(true)) && !gpu {
        out.push("gpu: a budget phone is better on CPU simulation (GPU simulation needs compute shaders and Vulkan).".to_string());
    }
    if tier == Tier::Low && s.get("significance").and_then(Value::as_str) == Some("high") {
        out.push("significance high: on a low-tier phone let the system be dropped first (low or medium).".to_string());
    }
    out
}

/// The `unreal_niagara_check` tool's answer for its input.
pub fn niagara_check(input: &Value, phones: &[Phone]) -> String {
    let mut lines = Vec::new();
    let mut bad = false;
    if let Some(params) = input.get("params") {
        match check_niagara_params(params) {
            Ok(list) => {
                let text = |p: &Value, k: &str| p.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                let names: Vec<String> = list.iter().map(|p| format!("User.{} ({})", text(p, "name"), text(p, "type"))).collect();
                lines.push(format!("{} parameter(s) valid: {}.", list.len(), names.join(", ")));
            }
            Err(e) => {
                bad = true;
                lines.push(format!("Parameters: {e}"));
            }
        }
    }
    if let Some(settings) = input.get("scalability") {
        match check_niagara_scalability(settings) {
            Err(e) => {
                bad = true;
                lines.push(format!("Scalability: {e}"));
            }
            Ok(s) => {
                let tier = weakest(phones);
                let advice = niagara_advice(&s, tier);
                let who = if phones.is_empty() {
                    "a mid-tier phone (no target phones are chosen in Settings > For developers > Target phones)".to_string()
                } else {
                    format!("the weakest chosen phone ({} tier)", tier.name())
                };
                lines.push(if advice.is_empty() { format!("Scalability is within the guideline for {who}.") } else { format!("Against {who}:") });
                lines.extend(advice);
            }
        }
    }
    if lines.is_empty() {
        return "Give params and/or scalability to check.".to_string();
    }
    lines.push(if bad { "Fix what is flagged, then check again." } else { "A guideline, not a measurement: the real cost comes from a build run on the phone." }.to_string());
    lines.join("\n")
}

/// The frame rate to aim for on the weakest chosen phone.
pub fn target_fps(phones: &[Phone]) -> f64 {
    let cap: f64 = [30.0, 60.0, 120.0][weakest(phones) as usize];
    let low = cap.min(phones.iter().map(|p| p.hz).fold(f64::INFINITY, f64::min));
    if low >= 60.0 {
        low
    } else {
        low.max(30.0)
    }
}

const BUDGET_KEYS: [&str; 7] = ["localLights", "meshActors", "drawCalls", "skeletal", "particles", "postProcess", "materials"];
const BUDGET_LABELS: [&str; 7] = ["Local lights (point, spot, rect)", "Mesh actors", "Draw calls (mesh slots)", "Skeletal meshes", "Particle systems", "Post-process volumes", "Different materials"];
const BUDGETS: [[usize; 7]; 3] = [[0, 150, 200, 8, 3, 0, 40], [2, 400, 500, 20, 8, 1, 100], [6, 1000, 1200, 50, 20, 2, 250]];
const FIXES: [&str; 7] = [
    "bake the lights (Static mobility) or keep one dynamic light with simple shadows",
    "merge static meshes (Merge Actors) or use instanced meshes for repeats",
    "fewer material slots per mesh; share one material across meshes; instancing",
    "swap far characters for static poses or lower the update rate (Animation Budget Allocator)",
    "cap the spawn rate and lifetime, or play them only near the player",
    "fold the volumes into one and drop bloom, depth of field and motion blur",
    "use material instances of a few parent materials (fewer shader permutations)",
];

/// Counts what a level's actors ask of a phone against the weakest phone's budget.
pub fn profile_level(actors: &[Value], phones: &[Phone], materials: &[String]) -> Value {
    let tier = weakest(phones);
    let mut distinct: Vec<String> = Vec::new();
    let add = |m: &str, distinct: &mut Vec<String>| {
        if !distinct.iter().any(|d| d == m) {
            distinct.push(m.to_string());
        }
    };
    materials.iter().for_each(|m| add(m, &mut distinct));
    let [mut lights, mut meshes, mut draws, mut skeletal, mut particles, mut post] = [0usize; 6];
    let mut slots_known = false;
    for a in actors {
        let class = a.get("class").and_then(Value::as_str).unwrap_or("");
        let light = class.strip_suffix("Actor").unwrap_or(class);
        if ["PointLight", "SpotLight", "RectLight"].contains(&light) {
            lights += 1;
        } else if ["Niagara", "NiagaraActor", "NiagaraFluidSimulation", "Emitter", "EmitterActor", "ParticleEventManager"].contains(&class) {
            particles += 1;
        } else if class == "PostProcessVolume" {
            post += 1;
        }
        if class == "Character" || (class.ends_with("Pawn") && class.chars().all(word)) || class.starts_with("SkeletalMesh") {
            skeletal += 1;
        }
        let mesh_actor = [
            "StaticMeshActor", "SkeletalMeshActor", "InstancedStaticMeshActor", "HierarchicalInstancedStaticMeshActor", "InteractiveFoliageActor", "FoliageActor",
            "Landscape", "LandscapeProxy",
        ];
        if mesh_actor.contains(&class) || a.get("mesh").and_then(Value::as_str).is_some_and(|m| !m.is_empty()) {
            meshes += 1;
            let mut slots = 0;
            if let Some(Value::Arr(components)) = a.get("slots") {
                for c in components {
                    let Some(Value::Arr(list)) = c.get("materials") else { continue };
                    slots += list.len();
                    for m in list.iter().filter_map(|m| m.get("material").and_then(Value::as_str)).filter(|m| !m.is_empty()) {
                        add(m, &mut distinct);
                    }
                }
            }
            slots_known |= slots > 0;
            draws += slots.max(1);
        }
    }
    let used = [lights, meshes, draws, skeletal, particles, post, distinct.len()];
    let rows = (0..7)
        .map(|i| {
            let limit = BUDGETS[tier as usize][i];
            object(vec![
                ("key", Value::text(BUDGET_KEYS[i])),
                ("label", Value::text(BUDGET_LABELS[i])),
                ("used", num(used[i] as f64)),
                ("limit", num(limit as f64)),
                ("over", Value::Bool(used[i] > limit)),
            ])
        })
        .collect();
    let (name, screen, cvars) = [
        ("Android_Low", 70.0, ["r.MobileContentScaleFactor=0.7", "r.Shadow.MaxResolution=512", "r.Mobile.AntiAliasing=0"]),
        ("Android_Mid", 80.0, ["r.MobileContentScaleFactor=0.8", "r.Shadow.MaxResolution=1024", "r.Mobile.AntiAliasing=1"]),
        ("Android_High", 100.0, ["r.MobileContentScaleFactor=1.0", "r.Shadow.MaxResolution=2048", "r.Mobile.AntiAliasing=3"]),
    ][tier as usize];
    let fps = target_fps(phones);
    let mut all = vec![Value::text(format!("t.MaxFPS={}", num(fps).write()))];
    all.extend(cvars.into_iter().map(Value::text));
    object(vec![
        ("tier", Value::text(tier.name())),
        ("fps", num(fps)),
        ("phones", Value::Arr(phones.iter().map(|p| Value::text(&p.name)).collect())),
        ("rows", Value::Arr(rows)),
        ("coarse", Value::Bool(!slots_known)),
        ("deviceProfile", object(vec![("name", Value::text(name)), ("screenPercentage", num(screen)), ("cvars", Value::Arr(all))])),
    ])
}

/// The report of [`profile_level`].
pub fn profile_text(level: &str, profile: &Value) -> String {
    let text = |v: &Value, k: &str| v.get(k).map(|x| x.as_str().map_or_else(|| x.write(), str::to_string)).unwrap_or_default();
    let list = |v: Option<&Value>| match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    };
    let names = |a: Vec<Value>| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ");
    let rows = list(profile.get("rows"));
    let over: Vec<&Value> = rows.iter().filter(|r| r.get("over") == Some(&Value::Bool(true))).collect();
    let mut lines = vec![format!("{level} against {} (weakest: {}, aim {} fps):", names(list(profile.get("phones"))), text(profile, "tier"), text(profile, "fps"))];
    lines.extend(rows.iter().map(|r| {
        let mark = if r.get("over") == Some(&Value::Bool(true)) { "OVER" } else { "ok  " };
        format!("{mark} {}: {} / {}", text(r, "label"), text(r, "used"), text(r, "limit"))
    }));
    lines.push(if over.is_empty() { "Within the guideline for this tier.".to_string() } else { format!("Over budget ({}):", over.len()) });
    for r in over {
        let fix = BUDGET_KEYS.iter().position(|k| *k == text(r, "key")).map_or("", |i| FIXES[i]);
        lines.push(format!("- {}: {fix}", text(r, "label")));
    }
    let device = profile.get("deviceProfile").cloned().unwrap_or(Value::Null);
    lines.push(format!(
        "Suggested device profile {} (Config/DefaultDeviceProfiles.ini), screen ~{}%: {}.",
        text(&device, "name"),
        text(&device, "screenPercentage"),
        names(list(device.get("cvars")))
    ));
    if profile.get("coarse") == Some(&Value::Bool(true)) {
        lines.push("Counted from the saved file or without material slots (draw calls = one per mesh actor): open Unreal or use full: true for exact slots.".to_string());
    }
    lines.push("This is a guideline count, not a measurement: confirm on a phone (Unreal Insights, stat unit) before trusting the fps.".to_string());
    lines.join("\n")
}

/// What the index keeps of one Unreal package.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AssetInfo {
    /// Its class.
    pub class_name: Option<String>,
    /// Its kind.
    pub kind: Option<String>,
    /// Its parent class.
    pub parent: Option<String>,
    /// `/Game` packages it imports.
    pub uses: Vec<String>,
    /// `/Game` packages it references softly.
    pub soft: Vec<String>,
    /// Only in OneDrive: not read.
    pub cloud_only: bool,
}

/// A file's time (ms), size and whether it is only in OneDrive.
#[derive(Debug, Clone, Copy)]
pub struct Stamp {
    /// Last change.
    pub mtime: f64,
    /// Bytes.
    pub size: u64,
    /// Not downloaded.
    pub cloud_only: bool,
}

/// The header cache, by file.
#[derive(Debug, Default)]
pub struct AssetCache {
    files: HashMap<PathBuf, (f64, u64, u64, AssetInfo)>,
}

const CLOUD_RECHECK_MS: u64 = 10 * 60_000;

impl AssetCache {
    /// Empties it.
    pub fn clear(&mut self) {
        self.files.clear();
    }

    /// A package's info: cached while its time and size are the same, else from `read` (`None` when the header turns
    /// out to be only in the cloud). `read` is not called for a placeholder.
    pub fn info(&mut self, path: &Path, stamp: Stamp, now_ms: u64, read: &mut dyn FnMut(&Path) -> Option<AssetInfo>) -> AssetInfo {
        if let Some((mtime, size, at, info)) = self.files.get(path) {
            let fresh = if info.cloud_only { stamp.cloud_only || now_ms.saturating_sub(*at) < CLOUD_RECHECK_MS } else { !stamp.cloud_only };
            if *mtime == stamp.mtime && *size == stamp.size && fresh {
                return info.clone();
            }
        }
        let header = (!stamp.cloud_only).then(|| read(path)).flatten();
        let mut info = header.unwrap_or(AssetInfo { cloud_only: true, ..AssetInfo::default() });
        info.uses.retain(|p| p.starts_with("/Game/"));
        info.soft.retain(|p| p.starts_with("/Game/"));
        if !info.cloud_only && self.files.len() >= 200_000 {
            self.files.clear();
        }
        self.files.insert(path.to_path_buf(), (stamp.mtime, stamp.size, now_ms, info.clone()));
        info
    }

    /// The project's packages that use `package`, from the headers read so far: `(path, soft)` (at most 200), and
    /// whether all of them were known.
    pub fn users_of(&self, root: &Path, paths: &[String], package: &str) -> (Vec<(String, bool)>, bool) {
        let mut users = Vec::new();
        let mut complete = true;
        for path in paths {
            let lower = path.to_ascii_lowercase();
            if !(lower.ends_with(".uasset") || lower.ends_with(".umap")) || package_name_of(path).as_deref() == Some(package) {
                continue;
            }
            match self.files.get(&root.join(path)) {
                Some((_, _, _, info)) if !info.cloud_only => {
                    if info.uses.iter().any(|p| p == package) {
                        users.push((path.clone(), false));
                    } else if info.soft.iter().any(|p| p == package) {
                        users.push((path.clone(), true));
                    }
                }
                _ => {
                    complete = false;
                    continue;
                }
            }
            if users.len() >= 200 {
                break;
            }
        }
        (users, complete)
    }
}

/// `Content/Props/SM_Rock.uasset` → `/Game/Props/SM_Rock`.
pub fn package_name_of(rel: &str) -> Option<String> {
    let path = rel.replace('\\', "/");
    let inside = strip_ci(&path, "Content/")?;
    let (stem, ext) = inside.rsplit_once('.')?;
    (!stem.is_empty() && !stem.contains(LINE_BREAKS) && (ext.eq_ignore_ascii_case("uasset") || ext.eq_ignore_ascii_case("umap")))
        .then(|| format!("/Game/{stem}"))
}
