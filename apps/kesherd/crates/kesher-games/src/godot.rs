//! Godot (packages/core/src/godot-cli.ts, godot-fast.ts, godot-project-check.ts, godot-classdb.ts, godot-bridge.ts and
//! godot-tools.ts): headless runs and the errors read from them, broken `res://` links, the ClassDB cache, the editor
//! link's messages and the editor tools. Godot is run through [`Exec`] and the editor is asked through a closure; the
//! WebSocket, the addon's files and the screenshot tools stay with the app. Change it together with the TypeScript.

use std::fs;
use std::path::{Path, PathBuf};

use super::unreal_checks::pretty;
use kesher_core::engines::js::{entries, head, normal};
use kesher_core::json::Value;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// A file or folder name's characters as `\w` sees them.
fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// The last `max` UTF-16 units.
fn tail(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices().rev() {
        units += c.len_utf16();
        if units > max {
            return &s[at + c.len_utf8()..];
        }
    }
    s
}

/// What a finished Godot process left.
#[derive(Debug, Clone, Default)]
pub struct Ran {
    /// The exit code (1 when it ended without one).
    pub code: i32,
    /// Standard output and error.
    pub out: String,
    /// Stopped for taking too long.
    pub timed_out: bool,
}

/// Runs a program: its path, arguments and time limit in milliseconds.
pub type Exec<'a> = dyn FnMut(&str, &[String], u64) -> Ran + 'a;

fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

/// The arguments that check a script's source with the addon's `eval_script.gd`.
pub fn validate_script_args(project: &str, source: &str) -> Vec<String> {
    strings(&["--headless", "--path", project, "-s", "res://addons/kesher_bridge/eval_script.gd", "--", source])
}

/// The arguments that load and walk a scene with the addon's `apply_batch.gd`.
pub fn validate_scene_args(project: &str, scene: &str) -> Vec<String> {
    let path = if scene.starts_with("res://") { scene.to_string() } else { format!("res://{}", scene.replace('\\', "/")) };
    strings(&["--headless", "--path", project, "--script", "res://addons/kesher_bridge/apply_batch.gd", "--", "validate", &path])
}

/// Whether a validation run passed: exit 0 and a `VALID` marker.
pub fn validation_passed(code: i32, stdout: &str) -> bool {
    code == 0 && stdout.trim().contains("VALID")
}

/// Whether the project has the addon's headless scripts.
pub fn has_bridge_addon(project: &Path) -> bool {
    let dir = project.join("addons").join("kesher_bridge");
    dir.join("eval_script.gd").exists() && dir.join("apply_batch.gd").exists()
}

/// One error read from Godot's output.
#[derive(Debug, Clone, PartialEq)]
pub struct Diagnostic {
    /// `res://…`, or "".
    pub file: String,
    /// 1-based, 0 when unknown.
    pub line: f64,
    /// The text.
    pub message: String,
    /// `parse`, `script`, `error` or `assert`.
    pub kind: &'static str,
}

impl Diagnostic {
    /// As the TypeScript's object.
    pub fn to_value(&self) -> Value {
        object(vec![("file", Value::text(&self.file)), ("line", Value::number(self.line)), ("message", Value::text(&self.message)), ("kind", Value::text(self.kind))])
    }
}

fn diagnostic(file: &str, line: f64, message: &str, kind: &'static str) -> Diagnostic {
    Diagnostic { file: file.to_string(), line, message: message.trim().to_string(), kind }
}

fn strip_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    s.get(..prefix.len()).filter(|p| p.eq_ignore_ascii_case(prefix)).map(|_| &s[prefix.len()..])
}

/// `res://path:12` at the start: the path, the line and what follows.
fn location(s: &str) -> Option<(&str, f64, &str)> {
    strip_ci(s, "res://")?;
    s.match_indices(':').skip(1).find_map(|(at, _)| {
        let path = &s[..at];
        if path.len() <= 6 || path.contains(char::is_whitespace) {
            return None;
        }
        let rest = &s[at + 1..];
        let len = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        (len > 0).then(|| (path, rest[..len].parse().unwrap_or(0.0), &rest[len..]))
    })
}

/// `message at res://file:line`.
fn message_at(s: &str) -> Option<(&str, &str, f64, &str)> {
    s.char_indices().find_map(|(at, _)| {
        let rest = s[at..].strip_prefix(char::is_whitespace)?.trim_start();
        let (file, line, after) = location(strip_ci(rest, "at")?.strip_prefix(char::is_whitespace)?.trim_start())?;
        let message = s[..at].trim();
        (!message.is_empty()).then_some((message, file, line, after))
    })
}

/// The errors of one line that is not Godot's own `ERROR:` form: GUT and GdUnit4.
fn test_failure(l: &str) -> Option<Diagnostic> {
    let marker = l.strip_prefix('[').and_then(|r| r.split_once(']')).filter(|(tag, _)| !tag.is_empty() && tag.chars().all(|c| c.is_ascii_alphabetic()));
    let gut = marker.map_or(l, |(_, rest)| rest.trim_start());
    if let Some((message, file, line, _)) = strip_ci(gut, "FAILED:").and_then(|r| message_at(r.trim_start())) {
        return Some(diagnostic(file, line, message, "assert"));
    }
    if let Some(rest) = strip_ci(l, "[ERROR]").or_else(|| strip_ci(l, "[FAIL]")) {
        if let Some((place, message)) = rest.trim_start().strip_prefix('(').and_then(|r| r.split_once(')')) {
            let message = message.trim_start();
            if !place.is_empty() && !message.is_empty() {
                let at = location(place).filter(|(_, _, after)| after.is_empty());
                return Some(diagnostic(at.map_or("", |a| a.0), at.map_or(0.0, |a| a.1), message, "assert"));
            }
        }
    }
    let (message, file, line, after) = message_at(strip_ci(l, "GdUnit4AssertError:")?.trim_start())?;
    after.is_empty().then(|| diagnostic(file, line, message, "assert"))
}

/// The `(res://file:line)` of an `at:` line.
fn at_line(l: &str) -> Option<(&str, f64)> {
    let rest = l.strip_prefix("at:")?.strip_prefix(char::is_whitespace)?;
    rest.match_indices("(res://").find_map(|(at, _)| {
        let inside = &rest[at + 1..];
        let colon = inside[6..].find([':', ')'])? + 6;
        let number = inside[colon..].strip_prefix(':')?;
        let len = number.find(|c: char| !c.is_ascii_digit()).unwrap_or(number.len());
        (colon > 6 && len > 0 && number[len..].starts_with(')')).then(|| (&inside[..colon], number[..len].parse().unwrap_or(0.0)))
    })
}

/// Reads Godot's script, parse and test errors, each once.
pub fn parse_godot_errors(text: &str) -> Vec<Diagnostic> {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out: Vec<Diagnostic> = Vec::new();
    for (i, raw) in lines.iter().enumerate() {
        let l = raw.trim();
        let checked = location(l).filter(|(file, ..)| file.starts_with("res://")).and_then(|(file, line, after)| {
            let rest = after.trim_start().strip_prefix('-').filter(|_| after.starts_with(char::is_whitespace))?;
            let rest = rest.strip_prefix(char::is_whitespace)?.trim_start();
            let (kind, message) = rest.strip_prefix("Parse Error:").map(|m| ("parse", m)).or_else(|| rest.strip_prefix("Error:").map(|m| ("script", m)))?;
            (!message.is_empty()).then(|| diagnostic(file, line, message, kind))
        });
        let own = || {
            let (script, rest) = l.strip_prefix("SCRIPT ERROR:").map(|r| (true, r)).or_else(|| l.strip_prefix("ERROR:").map(|r| (false, r)))?;
            let rest = rest.trim_start();
            let marked = rest.strip_prefix("Parse Error:").or_else(|| rest.strip_prefix("Compile Error:")).filter(|m| !m.is_empty());
            let message = marked.unwrap_or(rest);
            let at = lines.get(i + 1).and_then(|next| at_line(next.trim()));
            let kind = if marked.is_some() { "parse" } else if script { "script" } else { "error" };
            (!message.is_empty()).then(|| diagnostic(at.map_or("", |a| a.0), at.map_or(0.0, |a| a.1), message, kind))
        };
        if let Some(d) = checked.or_else(own).or_else(|| test_failure(l)) {
            if !out.iter().any(|o| o.file == d.file && o.line == d.line && o.message == d.message) {
                out.push(d);
            }
        }
    }
    out
}

/// What a headless run reports.
#[derive(Debug, Clone, PartialEq)]
pub struct GodotRun {
    /// Exit 0 and no error printed.
    pub ok: bool,
    /// The exit code.
    pub code: i32,
    /// Stopped for taking too long.
    pub timed_out: bool,
    /// The errors.
    pub errors: Vec<Diagnostic>,
    /// The end of the output.
    pub output: String,
}

impl GodotRun {
    /// Reads a finished process.
    pub fn of(ran: &Ran) -> GodotRun {
        let errors = parse_godot_errors(&ran.out);
        GodotRun { ok: ran.code == 0 && !ran.timed_out && errors.is_empty(), code: ran.code, timed_out: ran.timed_out, errors, output: tail(&ran.out, 6000).to_string() }
    }

    /// As the TypeScript's object.
    pub fn to_value(&self) -> Value {
        object(vec![
            ("ok", Value::Bool(self.ok)),
            ("code", Value::number(f64::from(self.code))),
            ("timedOut", Value::Bool(self.timed_out)),
            ("errors", Value::Arr(self.errors.iter().map(Diagnostic::to_value).collect())),
            ("output", Value::text(&self.output)),
        ])
    }
}

/// The text for the agent: the errors, else the output's end.
pub fn format_godot_run(run: &GodotRun) -> String {
    let end = tail(&run.output, 1500);
    if run.timed_out {
        return format!("Godot did not finish in time (stopped).\n{end}");
    }
    if !run.errors.is_empty() {
        let lines: Vec<String> = run
            .errors
            .iter()
            .take(30)
            .map(|e| {
                let line = if e.line == 0.0 { String::new() } else { format!(":{}", Value::number(e.line).write()) };
                let place = if e.file.is_empty() { String::new() } else { format!("{}{line}: ", e.file) };
                format!("{place}{}", e.message)
            })
            .collect();
        return lines.join("\n");
    }
    if run.ok {
        format!("OK\n{end}")
    } else {
        format!("Exit {}\n{end}", run.code)
    }
}

/// The text of a minimal Godot 4 `project.godot`.
pub fn project_godot_text(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !"\"\\\r\n\t".contains(*c)).collect();
    let safe = head(clean.trim(), 60);
    let safe = if safe.is_empty() { "KesherGame" } else { safe };
    format!("; Engine configuration file.\nconfig_version=5\n\n[application]\n\nconfig/name=\"{safe}\"\nconfig/features=PackedStringArray(\"4.3\")\n")
}

const GITIGNORE: &str = ".godot/\n*.translation\n.import/\nexport.cfg\nexport_presets.cfg\n*.tmp\n";

fn headless(exe: &str, args: &[&str], timeout: u64, exec: &mut Exec<'_>) -> GodotRun {
    let mut all = vec!["--headless".to_string()];
    all.extend(strings(args));
    GodotRun::of(&exec(exe, &all, timeout))
}

/// Makes a Godot project and imports it. An existing project is never overwritten.
pub fn create_godot_project(exe: &str, dir: &Path, name: &str, exec: &mut Exec<'_>) -> Result<GodotRun, String> {
    if !dir.is_absolute() {
        return Err("The project folder must be an absolute path.".to_string());
    }
    if dir.join("project.godot").exists() {
        return Err("That folder already has a project.godot.".to_string());
    }
    let error = |e: std::io::Error| e.to_string();
    fs::create_dir_all(dir).map_err(error)?;
    fs::write(dir.join("project.godot"), project_godot_text(name)).map_err(error)?;
    if !dir.join(".gitignore").exists() {
        fs::write(dir.join(".gitignore"), GITIGNORE).map_err(error)?;
    }
    Ok(headless(exe, &["--path", &dir.to_string_lossy(), "--import"], 120_000, exec))
}

/// A `res://` path to a file with this ending, inside the project.
fn inside_project(path: &str, ending: &str) -> bool {
    let body = path.strip_prefix("res://").and_then(|p| p.strip_suffix(ending));
    body.is_some_and(|b| !b.is_empty() && b.chars().all(|c| word(c) || "./ -".contains(c))) && !path.split('/').any(|p| p == "..")
}

fn run_res(exe: &str, dir: &Path, script: &str, check_only: bool, timeout: u64, exec: &mut Exec<'_>) -> Result<GodotRun, String> {
    if !inside_project(script, ".gd") {
        return Err("The script must be a res://….gd path inside the project.".to_string());
    }
    if !dir.join("project.godot").exists() {
        return Err("That folder has no project.godot.".to_string());
    }
    let dir = dir.to_string_lossy();
    let mut args = vec!["--path", &dir];
    if check_only {
        args.push("--check-only");
    }
    args.extend(["-s", script]);
    Ok(headless(exe, &args, timeout, exec))
}

/// Runs a GDScript headless, or only checks its syntax.
pub fn run_godot_script(exe: &str, dir: &Path, script: &str, check_only: bool, exec: &mut Exec<'_>) -> Result<GodotRun, String> {
    run_res(exe, dir, script, check_only, 60_000, exec)
}

/// Runs a GUT or GdUnit4 runner headless.
pub fn run_godot_tests(exe: &str, dir: &Path, script: &str, exec: &mut Exec<'_>) -> Result<GodotRun, String> {
    run_res(exe, dir, script, false, 120_000, exec)
}

/// Draws a scene once with Movie Maker mode: the picture it wrote (if any) and the run.
pub fn capture_godot_frame(exe: &str, dir: &Path, scene: &str, out: &str, exec: &mut Exec<'_>) -> Result<(Option<PathBuf>, GodotRun), String> {
    if !inside_project(scene, ".tscn") {
        return Err("The scene must be a res://….tscn path inside the project.".to_string());
    }
    let base = out.strip_suffix(".png").filter(|_| Path::new(out).is_absolute()).ok_or("The picture must be an absolute .png path.")?;
    if !dir.join("project.godot").exists() {
        return Err("That folder has no project.godot.".to_string());
    }
    let args = strings(&["--path", &dir.to_string_lossy(), "--write-movie", out, "--fixed-fps", "30", "--quit-after", "2", scene]);
    let run = GodotRun::of(&exec(exe, &args, 60_000));
    let frame = [1, 0].iter().map(|n| PathBuf::from(format!("{base}{n:08}.png"))).find(|f| f.exists());
    Ok((frame, run))
}

const MAX_FILES: usize = 2000;
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_REPORT: usize = 40;

/// `"res://..."` at the start of `s`, up to the closing quote on the same line.
fn quoted_res(s: &str) -> Option<&str> {
    let inside = s.strip_prefix('"')?;
    let end = inside.find(['"', '\n'])?;
    (inside[end..].starts_with('"') && end > 6 && inside.starts_with("res://")).then(|| &inside[..end])
}

fn add_once(out: &mut Vec<String>, value: &str) {
    if !out.iter().any(|o| o == value) {
        out.push(value.to_string());
    }
}

/// The `res://` paths a `.tscn` or `.tres` file loads.
pub fn ext_resource_paths(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.split(['\n', '\r']) {
        let Some(rest) = line.strip_prefix("[ext_resource").filter(|r| !r.starts_with(word)) else { continue };
        let attributes = &rest[..rest.find(']').unwrap_or(rest.len())];
        // The last `path=` before the bracket, as the greedy match takes it.
        let found = attributes.rmatch_indices("path=").filter(|(at, _)| !rest[..*at].ends_with(word)).find_map(|(at, _)| quoted_res(&rest[at + 5..]));
        if let Some(path) = found {
            add_once(&mut out, path);
        }
    }
    out
}

/// The `res://` paths `project.godot` depends on: the main scene and the autoloads.
pub fn project_paths(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lines: Vec<&str> = text.split('\n').collect();
    if let Some(main) = lines.iter().find_map(|l| quoted_res(l.strip_prefix("run/main_scene=")?)) {
        add_once(&mut out, main);
    }
    let Some(start) = lines.iter().position(|l| l.trim_end() == "[autoload]") else { return out };
    for line in lines[start + 1..].iter().take_while(|l| !l.starts_with('[')) {
        let Some((key, value)) = line.split_once('=') else { continue };
        if key.is_empty() || !key.chars().all(|c| word(c) || c == '.' || c == '-') {
            continue;
        }
        let Some(inside) = value.strip_prefix('"') else { continue };
        let inside = inside.strip_prefix('*').unwrap_or(inside);
        if let Some(path) = quoted_res(&format!("\"{inside}")) {
            add_once(&mut out, path);
        }
    }
    out
}

fn res_file(root: &Path, res: &str) -> Option<PathBuf> {
    let parts = res.get("res://".len()..)?;
    let mut full = root.to_path_buf();
    for part in parts.split('/') {
        match part {
            ".." => return None,
            "" | "." => {}
            part => full.push(part),
        }
    }
    full.starts_with(root).then_some(full)
}

/// What a project check found.
#[derive(Debug, Default, PartialEq)]
pub struct Check {
    /// Scene and resource files read.
    pub scanned: usize,
    /// Too big to read.
    pub skipped: usize,
    /// `(from, to)`: the links that lead nowhere.
    pub broken: Vec<(String, String)>,
    /// More than the most files.
    pub truncated: bool,
}

fn walk(dir: &Path, depth: u32, files: &mut Vec<PathBuf>, truncated: &mut bool) {
    if depth > 12 {
        return;
    }
    let mut found: Vec<fs::DirEntry> = fs::read_dir(dir).map(|d| d.filter_map(Result::ok).collect()).unwrap_or_default();
    found.sort_by_key(fs::DirEntry::file_name);
    for entry in found {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(kind) = entry.file_type() else { continue };
        let low = name.to_ascii_lowercase();
        if kind.is_dir() {
            if !(name == "addons" || name.starts_with('.')) {
                walk(&entry.path(), depth + 1, files, truncated);
            }
        } else if kind.is_file() && (low.ends_with(".tscn") || low.ends_with(".tres")) {
            if files.len() >= MAX_FILES {
                *truncated = true;
                return;
            }
            files.push(entry.path());
        }
    }
}

/// Finds the broken `res://` links of a project.
pub fn check_godot_project(root: &Path) -> Result<Check, String> {
    let error = |e: std::io::Error| e.to_string();
    let project = root.join("project.godot");
    if fs::metadata(&project).map_err(error)?.len() > MAX_FILE_BYTES {
        return Err("project.godot is too large to read.".to_string());
    }
    let read = |path: &Path| fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(error);
    let mut check = Check::default();
    let test = |check: &mut Check, from: &str, to: &str| {
        let link = (from.to_string(), to.to_string());
        if !check.broken.contains(&link) && !res_file(root, to).is_some_and(|f| f.exists()) {
            check.broken.push(link);
        }
    };
    for path in project_paths(&read(&project)?) {
        test(&mut check, "project.godot", &path);
    }
    let mut files = Vec::new();
    walk(root, 0, &mut files, &mut check.truncated);
    files.sort();
    for file in files {
        if fs::metadata(&file).map_err(error)?.len() > MAX_FILE_BYTES {
            check.skipped += 1;
            continue;
        }
        check.scanned += 1;
        let from = file.strip_prefix(root).unwrap_or(&file).to_string_lossy().replace('\\', "/");
        for to in ext_resource_paths(&read(&file)?) {
            test(&mut check, &from, &to);
        }
    }
    Ok(check)
}

/// The check in words.
pub fn describe_godot_check(c: &Check) -> String {
    let skipped = if c.skipped > 0 { format!(", {} too big to read", c.skipped) } else { String::new() };
    let stopped = if c.truncated { format!(", stopped at {MAX_FILES} files") } else { String::new() };
    let text = format!("Checked {} scene/resource file(s){skipped}{stopped}.", c.scanned);
    if c.broken.is_empty() {
        return format!("{text} No broken res:// links.");
    }
    let mut lines = vec![format!("{text} {} broken link(s):", c.broken.len())];
    lines.extend(c.broken.iter().take(MAX_REPORT).map(|(from, to)| format!("- {from} -> {to}")));
    if c.broken.len() > MAX_REPORT {
        lines.push(format!("…and {} more", c.broken.len() - MAX_REPORT));
    }
    lines.join("\n")
}

/// The pruned ClassDB cache from a raw dump: the instantiable classes and their parents. `generated_at` is an ISO time.
pub fn prune_class_db(raw: &Value, godot_version: Option<&str>, generated_at: &str) -> Value {
    let instantiable = |c: &Value| c.get("instantiable") == Some(&Value::Bool(true));
    let mut keep: Vec<&str> = Vec::new();
    for (name, class) in entries(raw) {
        if !kesher_core::engines::js::truthy(class.get("instantiable").unwrap_or(&Value::Null)) {
            continue;
        }
        let mut current = name;
        while !current.is_empty() && !keep.contains(&current) {
            keep.push(current);
            current = raw.get(current).map_or("", |c| text_of(c, "inherits"));
        }
    }
    let pick = |v: &Value, keys: &[&str]| Value::Obj(keys.iter().filter_map(|k| v.get(k).map(|x| (k.to_string(), normal(x)))).collect());
    let first = |v: Option<&Value>, max: usize, f: &dyn Fn(&Value) -> Value| Value::Arr(list(v).iter().take(max).map(f).collect());
    let mut classes = Vec::new();
    for name in keep {
        let Some(c) = raw.get(name) else { continue };
        let methods = list(c.get("methods"))
            .iter()
            .filter(|m| !text_of(m, "name").starts_with('_'))
            .take(64)
            .map(|m| {
                let args = first(m.get("args"), usize::MAX, &|a| pick(a, &["name", "type"]));
                let returns = m.get("returns").filter(|r| **r != Value::Null).map_or(Value::text(""), normal);
                let mut members = vec![("args", args), ("returns", returns)];
                if let Some(name) = m.get("name") {
                    members.insert(0, ("name", normal(name)));
                }
                object(members)
            })
            .collect();
        let entry = object(vec![
            ("name", Value::text(name)),
            ("inherits", Value::text(text_of(c, "inherits"))),
            ("instantiable", Value::Bool(instantiable(c))),
            ("properties", first(c.get("properties"), 64, &|p| pick(p, &["name", "type"]))),
            ("methods", Value::Arr(methods)),
            ("signals", first(c.get("signals"), 32, &normal)),
        ]);
        classes.push((name.to_string(), entry));
    }
    let mut out = vec![("version", Value::number(1.0)), ("generatedAt", Value::text(generated_at))];
    out.extend(godot_version.map(|v| ("godotVersion", Value::text(v))));
    out.push(("classes", normal(&Value::Obj(classes))));
    object(out)
}

/// The cache of a file when it is there and of our version.
pub fn load_class_db_cache(path: &Path) -> Option<Value> {
    let parsed = Value::parse(&fs::read_to_string(path).ok()?)?;
    let version = parsed.get("version").and_then(Value::as_f64) == Some(1.0);
    let classes = matches!(parsed.get("classes"), Some(Value::Obj(_) | Value::Arr(_) | Value::Null));
    (version && classes).then_some(parsed)
}

/// Writes the cache as `JSON.stringify(cache, null, 2)` does.
pub fn save_class_db_cache(path: &Path, cache: &Value) -> Result<(), String> {
    let mut text = String::new();
    pretty(cache, 0, &mut text);
    // Tabs only come from the indent: a tab inside a string is written as `\t`.
    fs::write(path, text.replace('\t', "  ")).map_err(|e| e.to_string())
}

/// Adds a plugin to `project.godot`'s `[editor_plugins]` enabled list.
pub fn enable_plugin(text: &str, entry: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let section = lines.iter().position(|l| l.strip_prefix("[editor_plugins]").is_some_and(|r| r.trim().is_empty()));
    let Some(section) = section else { return format!("{}\n\n[editor_plugins]\n\nenabled=PackedStringArray({entry})\n", text.trim_end()) };
    let enabled = lines.iter().enumerate().find_map(|(i, l)| {
        let body = l.strip_suffix('\r').unwrap_or(l);
        let kept = body.trim_end_matches([' ', '\t']);
        Some((i, kept.strip_prefix("enabled=PackedStringArray(")?.strip_suffix(')')?.trim(), &l[body.len()..]))
    });
    let mut out: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
    match enabled {
        Some((i, inner, end)) => {
            let before = if inner.is_empty() { String::new() } else { format!("{inner}, ") };
            out[i] = format!("enabled=PackedStringArray({before}{entry}){end}");
        }
        None => {
            // `\s*$` also takes the blank lines after the header.
            let mut next = section + 1;
            while next + 1 < out.len() && out[next].trim().is_empty() {
                next += 1;
            }
            out.splice(section..next, [format!("[editor_plugins]\n\nenabled=PackedStringArray({entry})")]);
        }
    }
    out.join("\n")
}

const ENTRY: &str = "\"res://addons/kesher_bridge/plugin.cfg\"";

/// Adds the addon's files to a project and turns it on.
pub fn connect_project(project: &Path, addon: &[(&str, &str)]) -> Result<(), String> {
    let file = project.join("project.godot");
    if !file.exists() {
        return Err("That folder has no project.godot.".to_string());
    }
    let error = |e: std::io::Error| e.to_string();
    let dir = project.join("addons").join("kesher_bridge");
    fs::create_dir_all(&dir).map_err(error)?;
    for (name, text) in addon {
        fs::write(dir.join(name), text).map_err(error)?;
    }
    let text = fs::read_to_string(&file).map_err(error)?;
    if !text.contains(ENTRY) {
        fs::write(&file, enable_plugin(&text, ENTRY)).map_err(error)?;
    }
    Ok(())
}

/// What one message of the editor says.
#[derive(Debug, PartialEq)]
pub enum Incoming {
    /// It connected: `{ project, engine, bridge, projectFile?, pid?, csharp?, connectedAt }`.
    Hello(Value),
    /// The answer to a request.
    Answer {
        /// The request's id.
        id: String,
        /// The result, or the error's text.
        result: Result<Value, String>,
    },
}

/// Reads a message of the editor; `now` is an ISO time.
pub fn editor_message(text: &str, now: &str) -> Option<Incoming> {
    let msg = Value::parse(text)?;
    if msg.get("event").and_then(Value::as_str) == Some("hello") {
        let field = |key: &str, or: &str, max: usize| {
            let v = msg.get(key).filter(|v| **v != Value::Null);
            head(&v.map_or(or.to_string(), |v| v.as_str().map_or_else(|| normal(v).write(), str::to_string)), max).to_string()
        };
        let mut editor = vec![("project", Value::text(field("project", "Project", 120))), ("engine", Value::text(field("engine", "", 60))), ("bridge", Value::text(field("bridge", "", 20)))];
        let file = text_of(&msg, "projectFile");
        if file.to_ascii_lowercase().ends_with("project.godot") && Path::new(file).exists() {
            editor.push(("projectFile", Value::text(file)));
        }
        if let Some(pid) = msg.get("pid").and_then(Value::as_f64).filter(|p| p.fract() == 0.0 && *p > 0.0) {
            editor.push(("pid", Value::number(pid)));
        }
        if msg.get("csharp") == Some(&Value::Bool(true)) {
            editor.push(("csharp", Value::Bool(true)));
        }
        editor.push(("connectedAt", Value::text(now)));
        return Some(Incoming::Hello(object(editor)));
    }
    let id = msg.get("id").and_then(Value::as_str).filter(|id| !id.is_empty())?.to_string();
    let result = if msg.get("ok").is_some_and(kesher_core::engines::js::truthy) {
        Ok(msg.get("result").cloned().unwrap_or(Value::Null))
    } else {
        Err(msg.get("error").and_then(Value::as_str).unwrap_or("The Godot editor could not do that.").to_string())
    };
    Some(Incoming::Answer { id, result })
}

/// The command sent to the editor.
pub fn editor_command(id: &str, cmd: &str, args: &Value) -> String {
    let mut members = vec![("id".to_string(), Value::text(id)), ("cmd".to_string(), Value::text(cmd))];
    for (key, value) in entries(args) {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(slot) => slot.1 = value.clone(),
            None => members.push((key.to_string(), value.clone())),
        }
    }
    normal(&Value::Obj(members)).write()
}

/// A Godot editor found on this computer.
#[derive(Debug, Clone, PartialEq)]
pub struct Editor {
    /// Its program.
    pub path: PathBuf,
    /// The .NET build.
    pub csharp: bool,
    /// Its version.
    pub version: String,
}

/// An editor file's `(csharp, version)`: `Godot_v4.3-stable_mono_win64.exe` and the like.
pub fn editor_file(name: &str) -> Option<(bool, String)> {
    let low = name.to_ascii_lowercase();
    let rest = low.strip_prefix("godot_v")?;
    let rest = rest.strip_suffix(".exe").unwrap_or(rest);
    let rest = rest.strip_suffix("_win64").or_else(|| rest.strip_suffix("_linux.x86_64"))?;
    let (rest, mono) = rest.strip_suffix("_mono").map_or((rest, false), |r| (r, true));
    let (version, channel) = rest.split_once('-')?;
    let ok = !version.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.') && !channel.is_empty() && channel.chars().all(|c| c.is_ascii_alphabetic());
    ok.then(|| (mono, version.to_string()))
}

fn look(dir: &Path, depth: u32, out: &mut Vec<Editor>) {
    if depth > 3 || out.len() > 20 {
        return;
    }
    let mut found: Vec<fs::DirEntry> = fs::read_dir(dir).map(|d| d.filter_map(Result::ok).collect()).unwrap_or_default();
    found.sort_by_key(fs::DirEntry::file_name);
    for entry in found {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(kind) = entry.file_type() else { continue };
        let low = name.to_ascii_lowercase();
        if kind.is_dir() && ["godot", "mono", "standard"].iter().any(|w| low.contains(w)) {
            look(&entry.path(), depth + 1, out);
        } else if kind.is_file() {
            if let Some((csharp, version)) = editor_file(&name) {
                out.push(Editor { path: entry.path(), csharp, version });
            }
        }
    }
}

/// The Godot editors under the folders, newest first (by the numbers of the version).
pub fn find_godot(roots: &[PathBuf]) -> Vec<Editor> {
    let mut out = Vec::new();
    for root in roots {
        look(root, 0, &mut out);
    }
    let key = |v: &str| v.split('.').map(|p| p.parse().unwrap_or(0)).collect::<Vec<u64>>();
    out.sort_by_key(|e| std::cmp::Reverse(key(&e.version)));
    out
}

/// A class's answer as short lines for the model.
pub fn class_info_text(r: &Value) -> String {
    let joined = |v: Option<&Value>, sep: &str| list(v).iter().map(|x| x.as_str().map_or_else(|| x.write(), str::to_string)).collect::<Vec<_>>().join(sep);
    let typed = |v: &Value| format!("{}: {}", text_of(v, "name"), text_of(v, "type"));
    let parents = if list(r.get("inherits")).is_empty() { String::new() } else { format!(" < {}", joined(r.get("inherits"), " < ")) };
    let mut lines = vec![format!("{}{parents}", text_of(r, "class"))];
    let properties: Vec<String> = list(r.get("properties")).iter().map(typed).collect();
    if !properties.is_empty() {
        lines.push(format!("Properties: {}", properties.join(", ")));
    }
    let methods: Vec<String> = list(r.get("methods"))
        .iter()
        .map(|m| {
            let args: Vec<String> = list(m.get("args")).iter().map(typed).collect();
            let returns = text_of(m, "returns");
            let returns = if returns.is_empty() || returns == "Nil" { String::new() } else { format!(" -> {returns}") };
            format!("{}({}){returns}", text_of(m, "name"), args.join(", "))
        })
        .collect();
    if !methods.is_empty() {
        lines.push(format!("Methods:\n{}", methods.join("\n")));
    }
    if !list(r.get("signals")).is_empty() {
        lines.push(format!("Signals: {}", joined(r.get("signals"), ", ")));
    }
    if lines.len() == 1 {
        lines.push("No members match.".to_string());
    }
    lines.join("\n")
}

/// A long answer cut, with how much was left out.
pub fn cut(s: &str) -> String {
    let units = s.encode_utf16().count();
    if units <= 9000 {
        s.to_string()
    } else {
        format!("{}\n…({} more characters)", head(s, 9000), units - 9000)
    }
}

/// The ops `godot_edit` sends to the bridge.
pub const EDIT_OPS: [&str; 7] = ["add", "set", "remove", "attach_script", "set_cells", "new_resource", "bake_navmesh"];

/// Asks the editor: the command and its arguments.
pub type Request<'a> = dyn FnMut(&str, &Value) -> Result<Value, String> + 'a;

/// Sends each op, one line of the answer per op.
pub fn apply_ops(ops: &[Value], request: &mut Request<'_>) -> String {
    let lines: Vec<String> = ops
        .iter()
        .map(|o| {
            let op = text_of(o, "op");
            if !EDIT_OPS.contains(&op) {
                return format!("✗ {op}: unknown op");
            }
            let args = Value::Obj(entries(o).into_iter().filter(|(k, _)| *k != "op").map(|(k, v)| (k.to_string(), v.clone())).collect());
            match request(op, &args) {
                Ok(r) => format!("✓ {op} {}", normal(&r).write()),
                Err(e) => format!("✗ {op}: {e}"),
            }
        })
        .collect();
    cut(&if lines.is_empty() { "No ops.".to_string() } else { lines.join("\n") })
}

/// The `add` and `set` ops of a node plan under `parent`; the error names the first bad node or class name.
pub fn synthesize_ops(nodes: &[Value], parent: &str) -> Result<(Vec<Value>, Vec<String>), String> {
    let name_ok = |s: &str, dash: bool| {
        s.len() <= 64 && s.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && s.chars().all(|c| word(c) || (dash && c == '-'))
    };
    fn walk(n: &Value, at: &str, parent: &str, name_ok: &dyn Fn(&str, bool) -> bool, ops: &mut Vec<Value>, classes: &mut Vec<String>) -> Result<(), String> {
        let (name, kind) = (text_of(n, "name"), text_of(n, "type"));
        if !name_ok(name, true) {
            return Err(format!("{at}: invalid node name \"{name}\" (letters/digits/_/- only, no leading dot or slash)."));
        }
        if !name_ok(kind, false) {
            return Err(format!("{at}: invalid class name \"{kind}\"."));
        }
        add_once(classes, kind);
        let path = if parent.is_empty() { name.to_string() } else { format!("{parent}/{name}") };
        ops.push(object(vec![("op", Value::text("add")), ("parent", Value::text(parent)), ("type", Value::text(kind)), ("name", Value::text(name))]));
        if let Some(properties) = n.get("properties") {
            for (property, value) in entries(properties) {
                ops.push(object(vec![("op", Value::text("set")), ("path", Value::text(&path)), ("property", Value::text(property)), ("value", value.clone())]));
            }
        }
        for child in list(n.get("children")) {
            walk(child, &format!("{at}/{name}"), &path, name_ok, ops, classes)?;
        }
        Ok(())
    }
    let (mut ops, mut classes) = (Vec::new(), Vec::new());
    for (i, node) in nodes.iter().enumerate() {
        walk(node, &format!("$[{i}]"), parent, &name_ok, &mut ops, &mut classes)?;
    }
    Ok((ops, classes))
}

/// The tools that only ask the editor (tree, get, class info, edit, scene, file, run, stop, log): the answer's text,
/// or `Err` for an answer marked as an error. `None` for another tool.
pub fn editor_tool(name: &str, input: &Value, request: &mut Request<'_>) -> Option<Result<String, String>> {
    let string = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let given = |keys: &[&str]| Value::Obj(keys.iter().filter_map(|k| input.get(k).map(|v| (k.to_string(), v.clone()))).collect());
    let empty = Value::Obj(Vec::new());
    let json = |r: Value| normal(&r).write();
    Some(match name {
        "godot_tree" => {
            let depth = input.get("depth").and_then(Value::as_f64).filter(|d| *d != 0.0).unwrap_or(6.0);
            request("tree", &object(vec![("depth", Value::number(depth))])).map(|r| cut(&json(r)))
        }
        "godot_get" => request("get", &object(vec![("path", Value::text(string("path")))])).map(|r| cut(&json(r))),
        "godot_class_info" => {
            let class = string("class").trim().to_string();
            if !(class.len() <= 64 && class.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && class.chars().all(word)) {
                return Some(Err("A Godot class name, e.g. CharacterBody3D.".to_string()));
            }
            let args = object(vec![("class", Value::text(class)), ("filter", Value::text(head(&string("filter"), 60))), ("inherited", Value::Bool(input.get("inherited") == Some(&Value::Bool(true))))]);
            request("class_info", &args).map(|r| cut(&class_info_text(&r))).map_err(|e| {
                if e.contains("Unknown command") {
                    "The project's KesherAI addon is older than this tool: run godot_connect on the project again to update it, then retry.".to_string()
                } else {
                    e
                }
            })
        }
        "godot_edit" => {
            let ops = list(input.get("ops"));
            Ok(apply_ops(&ops[..ops.len().min(50)], request))
        }
        "godot_scene" => {
            let action = string("action");
            let answer = match action.as_str() {
                "new" => {
                    let mut args = given(&["scene"]);
                    if let Value::Obj(members) = &mut args {
                        let root = input.get("root").filter(|r| **r != Value::Null).cloned().unwrap_or_else(|| Value::text("Node2D"));
                        members.push(("root".to_string(), root));
                    }
                    request("new_scene", &args)
                }
                "open" => request("open", &given(&["scene"])),
                _ => request("save", &empty),
            };
            answer.map(|r| format!("{action}: {}", json(r)))
        }
        "godot_file" => match string("action").as_str() {
            "list" => request("files", &empty).map(|r| cut(&list(r.get("files")).iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n"))),
            "read" => request("read", &given(&["file"])).map(|r| cut(text_of(&r, "text"))),
            _ => {
                let mut args = given(&["file"]);
                if let Value::Obj(members) = &mut args {
                    members.push(("text".to_string(), Value::text(string("text"))));
                }
                request("write", &args).map(|_| format!("Wrote {}.", string("file")))
            }
        },
        "godot_run" => {
            let mut args = Vec::new();
            if input.get("current").is_some_and(kesher_core::engines::js::truthy) {
                args.push(("current", Value::Bool(true)));
            }
            if let Some(scene) = input.get("scene").filter(|s| kesher_core::engines::js::truthy(s)) {
                args.push(("scene", scene.clone()));
            }
            request("run", &object(args)).map(|_| "Running. Read godot_log after a few seconds, then godot_stop.".to_string())
        }
        "godot_stop" => request("stop", &empty).map(|r| format!("Stopped: {}", json(r))),
        "godot_log" => request("log", &empty).map(|r| {
            let text = text_of(&r, "text");
            cut(if text.is_empty() { "(empty)" } else { text })
        }),
        _ => return None,
    })
}
