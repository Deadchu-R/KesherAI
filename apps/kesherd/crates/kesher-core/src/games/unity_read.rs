//! Unity's read tools (K139): project scripts, VFX graphs, scene hierarchy and editor readiness.
//! The other live reads are in [`super::unity_live`]. Library only.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use super::mesh::maths::round;
use super::mesh::skin::to_number;
use super::unity_edit::{clamp_int, hierarchy_cs, js, length, project_path, text};
use crate::engines::js::head;
use crate::json::Value;

const MAX_TEXT: u64 = 300_000;
const MAX_VFX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_LIST: usize = 100;
const MAX_CONTEXTS: usize = 400;
const MAX_OUT: usize = 8000;

/// How Unity was connected for a readiness check.
#[derive(Clone, Copy, PartialEq, Eq)]
enum EditorConnection {
    Connected,
    OpenEditor,
    Started,
}

impl EditorConnection {
    fn description(self) -> &'static str {
        match self {
            Self::Connected => "the connected editor",
            Self::OpenEditor => "your open Unity Editor",
            Self::Started => "a background editor KesherAI started",
        }
    }
}

/// An editor's readiness reply, with any diagnostics already formatted for display.
#[derive(Debug, PartialEq, Eq)]
pub struct EditorReadiness {
    pub state: String,
    pub diagnostics: Vec<String>,
}

/// Editor operations needed by the fast readiness tool. The caller owns the bridge,
/// warm editor processes and their idle timers.
pub trait ReadinessHost {
    fn allowed(&self, project: &Path) -> bool;
    fn prepare_link(&mut self, project: &Path) -> Result<(), String>;
    fn connected(&self, project: &Path) -> bool;
    fn is_warm(&self, project: &Path) -> bool;
    fn connect_open_editor(&mut self, project: &Path) -> Result<(), String>;
    fn start_warm_editor(&mut self, project: &Path) -> Result<(), String>;
    fn keep_warm(&mut self, project: &Path);
    fn wait_ready(&mut self, project: &Path, timeout_ms: f64) -> EditorReadiness;
}

/// Format the compiler diagnostics from Unity's background Editor log.
/// Duplicate locations and codes are omitted, errors precede warnings.
pub fn warm_log_diagnostics(log: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    for raw in log.lines() {
        let Some((file, line, column, severity, code, message)) = compiler_diagnostic(raw.trim()) else {
            continue;
        };
        if !seen.insert((file, line, column, code)) {
            continue;
        }
        let diagnostic = format!(
            "{}({},{}): {severity} {code}: {}",
            file.replace('\\', "/"),
            js(line.parse().unwrap_or(f64::INFINITY)),
            js(column.parse().unwrap_or(f64::INFINITY)),
            head(message, 400)
        );
        if severity == "error" {
            errors.push(diagnostic);
            if errors.len() == 20 {
                break;
            }
        } else if warnings.len() < 20 {
            warnings.push(diagnostic);
        }
    }
    errors.extend(warnings);
    errors.truncate(20);
    errors
}

type CompilerDiagnostic<'a> = (&'a str, &'a str, &'a str, &'a str, &'a str, &'a str);

fn compiler_diagnostic(line: &str) -> Option<CompilerDiagnostic<'_>> {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let mut start = 0;
    line.match_indices("):").find_map(|(end, _)| {
        let prefix = &line[start..end];
        start = end + 2;
        let (filename_end, location) = prefix.rsplit_once('(')?;
        let file = &line[..end - prefix.len() + filename_end.len()];
        let rest = &line[start..];
        let (row, column) = location.split_once(',')?;
        let (severity, code) = rest.trim_start().split_once(char::is_whitespace)?;
        let (code, message) = code.trim_start().split_once(':')?;
        if file.is_empty() || !digits(row) || !digits(column)
            || !matches!(severity, "error" | "warning")
            || !code.strip_prefix("CS").is_some_and(digits)
            || !rest.starts_with(char::is_whitespace)
            || !message.starts_with(char::is_whitespace)
        {
            return None;
        }
        Some((file, row, column, severity, code, message.trim_start()))
    })
}

/// The read action of `unity_scene`. The caller evaluates the generated C# in the open Editor.
pub fn scene_hierarchy(
    input: &Value,
    eval: impl FnOnce(&str) -> Result<String, String>,
) -> Result<String, String> {
    if input.get("action").and_then(Value::as_str) == Some("save") {
        return Err("Use the Unity write tools to save a scene.".to_string());
    }
    let depth = clamp_int(input.get("depth"), 0.0, 20.0, 4.0);
    let root = text(input.get("root"));
    let filter = text(input.get("filter"));
    let code = hierarchy_cs(depth, head(filter.trim(), 80), head(root.trim(), 300), 300.0);
    eval(&code).map(|out| cut(&out, MAX_OUT))
}

/// Implements the read tool `unity_wait_ready` using the host's editor and bridge operations.
pub fn wait_ready(
    host: &mut impl ReadinessHost,
    active_project: Option<&Path>,
    input: &Value,
) -> Result<String, String> {
    let project = input.get("projectPath").and_then(Value::as_str).map(str::trim)
        .filter(|p| !p.is_empty()).map(Path::new).or(active_project)
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or("No Unity project is chosen: make one with unity_create_project, or ask the user to pick one.")?;
    let absolute = std::path::absolute(project).map_err(|e| e.to_string())?;
    let mut project = PathBuf::new();
    for part in absolute.components() {
        if part == Component::ParentDir {
            project.pop();
        } else {
            project.push(part);
        }
    }
    if !host.allowed(&project) {
        return Err("That folder is not one of your Unity projects (add it first, or make it with unity_create_project).".to_string());
    }
    if !project.join("Assets").exists() {
        return Err("That is not a Unity project folder (no Assets/).".to_string());
    }
    let seconds = match input.get("timeoutSeconds") {
        Some(Value::Num(n)) => n.parse::<f64>().map_or(600.0, |n| n.clamp(5.0, 1800.0)),
        _ => 600.0,
    };
    let timeout_ms = seconds * 1000.0;
    host.prepare_link(&project)?;
    let (connection, mut ready) = if host.connected(&project) {
        host.keep_warm(&project);
        (EditorConnection::Connected, host.wait_ready(&project, timeout_ms))
    } else if project.join("Temp/UnityLockfile").exists() && !host.is_warm(&project) {
        host.connect_open_editor(&project)?;
        let ready = host.wait_ready(&project, timeout_ms.min(60_000.0));
        if ready.state != "ready" && !host.connected(&project) {
            return Err("The project looks open in Unity, but its KesherLink did not connect within a minute. Let Unity finish compiling (KesherLink.cs is in Assets/Editor), or close Unity so KesherAI can start its own.".to_string());
        }
        (EditorConnection::OpenEditor, ready)
    } else {
        if !host.is_warm(&project) {
            host.start_warm_editor(&project)?;
        }
        host.keep_warm(&project);
        (EditorConnection::Started, host.wait_ready(&project, timeout_ms))
    };
    if connection == EditorConnection::Started && ready.state != "ready" && ready.diagnostics.is_empty() {
        let log = project_path(&project, "Logs/kesher-warm.log", &["Logs"])
            .ok()
            .and_then(|(path, _)| fs::read(path).ok());
        if let Some(log) = log {
            ready.diagnostics = warm_log_diagnostics(&String::from_utf8_lossy(&log));
        }
    }
    let who = connection.description();
    let diagnostics = ready.diagnostics.join("\n");
    if ready.state == "ready" {
        let suffix = if diagnostics.is_empty() {
            " No compile errors.".to_string()
        } else {
            format!(" Compile errors:\n{diagnostics}")
        };
        Ok(format!("Unity is ready ({who}).{suffix}"))
    } else {
        let suffix = if diagnostics.is_empty() {
            String::new()
        } else {
            format!("\n{diagnostics}")
        };
        Ok(format!(
            "Unity ({who}) did not become ready within {} s (state: {}).{suffix}",
            js(seconds), ready.state
        ))
    }
}

fn has_extension(name: &str, list: &[&str]) -> bool {
    name.rsplit_once('.').is_some_and(|(_, e)| list.iter().any(|x| e.eq_ignore_ascii_case(x)))
}

fn cut(s: &str, max: usize) -> String {
    let total = length(s);
    if total <= max {
        return s.to_string();
    }
    format!("{}\n… (cut: {} more characters)", head(s, max), total - max)
}

/// The entries of a folder by name, with whether each is a folder or a plain file (links are neither).
fn entries(dir: &Path) -> Vec<(String, fs::FileType)> {
    let Ok(list) = fs::read_dir(dir) else { return Vec::new() };
    let mut list: Vec<_> = list.flatten().filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?))).collect();
    list.sort_by(|a, b| a.0.cmp(&b.0));
    list
}

fn walk_scripts(dir: &Path, rel: &str, depth: usize, out: &mut Vec<String>) {
    if out.len() >= 500 || depth > 12 {
        return;
    }
    for (name, kind) in entries(dir) {
        if out.len() >= 500 {
            return;
        }
        if name.starts_with('.') || name.ends_with('~') {
            continue;
        }
        let (path, rel) = (dir.join(&name), format!("{rel}/{name}"));
        if kind.is_dir() {
            walk_scripts(&path, &rel, depth + 1, out);
        } else if kind.is_file() && has_extension(&name, &["cs", "shader", "hlsl", "cginc", "compute", "uss", "uxml", "tss", "asmdef", "asmref"]) {
            out.push(format!("{rel} ({} bytes)", fs::metadata(&path).map_or(0, |m| m.len())));
        }
    }
}

/// `unity_list_scripts`.
pub fn list_scripts(project: &Path, input: &Value) -> Result<String, String> {
    let folder = match input.get("folder") {
        None | Some(Value::Null) => String::new(),
        folder => text(folder),
    };
    let (abs, rel) = project_path(project, if folder.is_empty() { "Assets" } else { &folder }, &["Assets"])?;
    let mut out = Vec::new();
    walk_scripts(&abs, &rel, 0, &mut out);
    if out.is_empty() {
        return Ok(format!("No code files under {rel} yet."));
    }
    let more = if out.len() >= 500 { "\n… (first 500)" } else { "" };
    Ok(format!("{}{more}", out.join("\n")))
}

/// `unity_read_script`.
pub fn read_script(project: &Path, input: &Value, max_out: usize) -> Result<String, String> {
    let (abs, rel) = project_path(project, &text(input.get("path")), &["Assets", "Packages", "ProjectSettings"])?;
    if has_extension(&rel, &["unity", "prefab", "asset"]) {
        return Ok("Scenes, prefabs and assets are not read as text: use unity_scene (hierarchy) or the Editor's commands.".to_string());
    }
    let Some(meta) = fs::metadata(&abs).ok().filter(fs::Metadata::is_file) else { return Ok(format!("There is no file {rel}.")) };
    if meta.len() > MAX_TEXT {
        return Ok(format!("{rel} is too big to read here ({} bytes).", meta.len()));
    }
    fs::read(&abs).map(|b| cut(&String::from_utf8_lossy(&b), max_out)).map_err(|e| e.to_string())
}

struct Context {
    stage: &'static str,
    kind: String,
    label: String,
    to: usize,
    data: String,
}

fn stage(kind: &str) -> &'static str {
    let t = kind.to_ascii_lowercase();
    [("spawner", "spawn"), ("initialize", "initialize"), ("update", "update"), ("output", "output"), ("event", "event")].iter().find(|(w, _)| t.contains(w)).map_or("other", |(_, s)| s)
}

fn context_type(name: &str) -> bool {
    let word = !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_');
    let lower = name.to_ascii_lowercase();
    let vfx = word && lower.strip_prefix("vfx").is_some_and(|r| ["spawner", "initialize", "update", "output", "event"].iter().any(|w| r.contains(w)));
    vfx || name.ends_with("Output")
}

fn scalar(lines: &[&str], key: &str) -> String {
    let prefix = format!("  {key}:");
    let Some(rest) = lines.iter().find_map(|l| l.strip_prefix(prefix.as_str())) else { return String::new() };
    let rest = rest.trim();
    let rest = rest.strip_prefix(['"', '\'']).unwrap_or(rest);
    rest.strip_suffix(['"', '\'']).unwrap_or(rest).to_string()
}

/// The `-?\d+` after `marker`, when `close` follows it.
fn file_id<'a>(line: &'a str, marker: &str, close: &str) -> Option<&'a str> {
    line.match_indices(marker).find_map(|(at, _)| {
        let rest = &line[at + marker.len()..];
        let sign = usize::from(rest.starts_with('-'));
        let digits = rest[sign..].bytes().take_while(u8::is_ascii_digit).count();
        (digits > 0 && rest[sign + digits..].starts_with(close)).then(|| &rest[..sign + digits])
    })
}

/// How many contexts a flow-slot block points to.
fn slot_targets(lines: &[&str], key: &str) -> usize {
    let prefix = format!("  {key}:");
    let (mut inside, mut n) = (false, 0);
    for l in lines {
        if l.starts_with(&prefix) {
            inside = true;
        } else if inside && l.strip_prefix("  ").and_then(|r| r.chars().next()).is_some_and(|c| !c.is_whitespace() && c != '-') {
            inside = false;
        } else if inside && file_id(l, "context: {fileID: ", "}").is_some_and(|id| id != "0") {
            n += 1;
        }
    }
    n
}

/// A `.vfx` file in words: its systems, spawners and exposed properties.
pub fn describe_vfx(name: &str, yaml: &str) -> String {
    let mut documents: Vec<(&str, Vec<&str>)> = Vec::new();
    let mut open = false;
    for line in yaml.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)) {
        let header = line.strip_prefix("--- !u!").and_then(|r| {
            let digits = r.bytes().take_while(u8::is_ascii_digit).count();
            let rest = r[digits..].strip_prefix(" &").filter(|_| digits > 0)?;
            let sign = usize::from(rest.starts_with('-'));
            let n = rest[sign..].bytes().take_while(u8::is_ascii_digit).count();
            (n > 0).then(|| &rest[..sign + n])
        });
        if let Some(id) = header {
            documents.push((id, Vec::new()));
            open = true;
        } else if let Some((_, lines)) = documents.last_mut().filter(|(_, l)| open && l.len() < 4000) {
            lines.push(line);
        }
    }
    let mut capacity = BTreeMap::new();
    let mut exposed: Vec<String> = Vec::new();
    let mut contexts: Vec<Context> = Vec::new();
    for (id, lines) in &documents {
        let cap = to_number(Some(&Value::Str(scalar(lines, "capacity"))));
        if cap > 0.0 && cap.is_finite() && round(cap) == cap {
            capacity.insert(id.to_string(), cap);
        }
        let exp = scalar(lines, "m_ExposedName");
        if !exp.is_empty() && scalar(lines, "m_Exposed") != "0" && !exposed.contains(&exp) && exposed.len() < MAX_LIST {
            exposed.push(exp);
        }
        let kind = scalar(lines, "m_Name");
        if kind.is_empty() || !context_type(&kind) || contexts.len() >= MAX_CONTEXTS {
            continue;
        }
        let data = file_id(&scalar(lines, "m_Data"), "fileID: ", "").unwrap_or("").to_string();
        let data = if data == "0" { String::new() } else { data };
        let label = head(&scalar(lines, "m_Label"), 80).to_string();
        contexts.push(Context { stage: stage(&kind), label, to: slot_targets(lines, "m_OutputFlowSlot"), data, kind });
    }
    // The systems, in the order their data object was first met.
    let mut systems: Vec<(&str, Vec<&Context>)> = Vec::new();
    for c in contexts.iter().filter(|c| !c.data.is_empty() && c.stage != "spawn") {
        match systems.iter_mut().find(|(d, _)| *d == c.data) {
            Some((_, list)) => list.push(c),
            None => systems.push((&c.data, vec![c])),
        }
    }
    let spawners: Vec<&Context> = contexts.iter().filter(|c| c.stage == "spawn" || c.stage == "event").collect();
    if systems.is_empty() && spawners.is_empty() && exposed.is_empty() {
        return format!("{name}: no VFX Graph contexts found in this file (is it a .vfx made by VFX Graph?).");
    }
    let y = if exposed.len() == 1 { "y" } else { "ies" };
    let mut lines = vec![format!("{name}: {} system(s), {} spawn/event context(s), {} exposed propert{y}.", systems.len(), spawners.len(), exposed.len())];
    let title = |c: &Context| if c.label.is_empty() { c.kind.clone() } else { format!("{} ({})", c.label, c.kind) };
    for s in &spawners {
        let starts = if s.to > 0 { format!(" -> starts {} context(s)", s.to) } else { String::new() };
        lines.push(format!("- {}: {}{starts}", s.stage, title(s)));
    }
    let order = |s: &str| ["initialize", "update", "output", "other"].iter().position(|x| *x == s).map_or(0, |i| i + 1);
    for (i, (data, list)) in systems.iter_mut().enumerate() {
        list.sort_by_key(|c| order(c.stage));
        let cap = capacity.get(*data).map_or(String::new(), |c| format!(", capacity {}", super::unity_edit::js(*c)));
        lines.push(format!("- system {}{cap}: {}", i + 1, list.iter().map(|c| title(c)).collect::<Vec<_>>().join(" -> ")));
    }
    if !exposed.is_empty() {
        lines.push(format!("- exposed: {}", exposed.join(", ")));
    }
    lines.join("\n")
}

fn walk_vfx(dir: &Path, rel: &str, depth: usize, found: &mut Vec<String>) {
    if depth > 8 || found.len() >= MAX_LIST {
        return;
    }
    for (name, kind) in entries(dir) {
        if found.len() >= MAX_LIST {
            return;
        }
        let (path, rel) = (dir.join(&name), format!("{rel}/{name}"));
        if kind.is_dir() {
            walk_vfx(&path, &rel, depth + 1, found);
        } else if kind.is_file() && has_extension(&name, &["vfx"]) {
            found.push(rel);
        }
    }
}

/// `unity_vfx_read`.
pub fn vfx_read(project: &Path, input: &Value) -> Result<String, String> {
    let file = input.get("file").and_then(Value::as_str).unwrap_or("");
    if file.trim().is_empty() {
        let mut all = Vec::new();
        walk_vfx(&project.join("Assets"), "Assets", 0, &mut all);
        all.sort_by_key(|p| p.encode_utf16().collect::<Vec<_>>());
        return Ok(if all.is_empty() { "No .vfx files under Assets/.".to_string() } else { format!("{} VFX Graph file(s):\n{}", all.len(), all.join("\n")) });
    }
    let rel = file.trim().replace('\\', "/");
    let drive = rel.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && rel.as_bytes().get(1) == Some(&b':');
    if !has_extension(&rel, &["vfx"]) {
        return Ok("Give a .vfx file under Assets/ or Packages/.".to_string());
    }
    if drive || rel.starts_with('/') || rel.split('/').any(|p| p == "..") {
        return Ok("Give the path inside the project (Assets/...), not an outside path.".to_string());
    }
    if !rel.starts_with("Assets/") && !rel.starts_with("Packages/") {
        return Ok("Only files under Assets/ or Packages/ are read.".to_string());
    }
    let full = project.join(&rel);
    let Ok(meta) = fs::symlink_metadata(&full) else { return Ok(format!("{file} was not found in the project.")) };
    if !meta.is_file() {
        return Ok("That is not a plain file.".to_string());
    }
    if meta.len() > MAX_VFX_BYTES {
        return Ok(format!("That file is {} MB; only files up to 8 MB are read.", round(meta.len() as f64 / 1_048_576.0)));
    }
    let yaml = fs::read(&full).map_err(|e| e.to_string())?;
    Ok(describe_vfx(file.rsplit(['/', '\\']).next().unwrap_or(file), &String::from_utf8_lossy(&yaml)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestProject(PathBuf);

    impl TestProject {
        fn new() -> Self {
            let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("kesher-readiness-{}-{now}", std::process::id()));
            fs::create_dir(&path).unwrap();
            let project = Self(path);
            for folder in ["Assets", "Logs", "Temp"] {
                fs::create_dir(project.0.join(folder)).unwrap();
            }
            project
        }
    }

    impl Drop for TestProject {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Default)]
    struct Editor {
        connected: bool,
        warm: bool,
        state: &'static str,
        diagnostics: Vec<String>,
        calls: Vec<&'static str>,
        timeout_ms: f64,
    }

    impl ReadinessHost for Editor {
        fn allowed(&self, _: &Path) -> bool {
            true
        }

        fn prepare_link(&mut self, _: &Path) -> Result<(), String> {
            self.calls.push("prepare");
            Ok(())
        }

        fn connected(&self, _: &Path) -> bool {
            self.connected
        }

        fn is_warm(&self, _: &Path) -> bool {
            self.warm
        }

        fn connect_open_editor(&mut self, _: &Path) -> Result<(), String> {
            self.calls.push("attach");
            Ok(())
        }

        fn start_warm_editor(&mut self, _: &Path) -> Result<(), String> {
            self.calls.push("start");
            self.warm = true;
            Ok(())
        }

        fn keep_warm(&mut self, _: &Path) {
            self.calls.push("keep warm");
        }

        fn wait_ready(&mut self, _: &Path, timeout_ms: f64) -> EditorReadiness {
            self.calls.push("wait");
            self.timeout_ms = timeout_ms;
            EditorReadiness { state: self.state.to_string(), diagnostics: self.diagnostics.clone() }
        }
    }

    #[test]
    fn waits_for_the_right_editor_and_reports_compiler_diagnostics() {
        let project = TestProject::new();
        let active = Some(project.0.as_path());
        let input = Value::parse(r#"{"timeoutSeconds":2}"#).unwrap();
        let mut editor = Editor { connected: true, state: "ready", ..Editor::default() };
        assert_eq!(wait_ready(&mut editor, active, &input).unwrap(), "Unity is ready (the connected editor). No compile errors.");
        assert_eq!(editor.timeout_ms, 5000.0);
        assert_eq!(editor.calls, ["prepare", "keep warm", "wait"]);

        fs::write(project.0.join("Temp/UnityLockfile"), "").unwrap();
        editor = Editor { state: "ready", ..Editor::default() };
        assert_eq!(wait_ready(&mut editor, active, &Value::Null).unwrap(), "Unity is ready (your open Unity Editor). No compile errors.");
        assert_eq!(editor.timeout_ms, 60_000.0);
        assert_eq!(editor.calls, ["prepare", "attach", "wait"]);
        editor.state = "timeout";
        assert!(wait_ready(&mut editor, active, &input).unwrap_err().contains("did not connect within a minute"));

        fs::remove_file(project.0.join("Temp/UnityLockfile")).unwrap();
        fs::write(
            project.0.join("Logs/kesher-warm.log"),
            "Log opened\r\nAssets\\World.cs(2,3): warning CS0168: Unused\r\nAssets/Player.cs(01,5): error CS1002: ; expected\r\nAssets/Player.cs(01,5): error CS1002: Repeated\r\n",
        ).unwrap();
        editor.calls.clear();
        let input = Value::parse(r#"{"timeoutSeconds":3000}"#).unwrap();
        assert_eq!(
            wait_ready(&mut editor, active, &input).unwrap(),
            "Unity (a background editor KesherAI started) did not become ready within 1800 s (state: timeout).\nAssets/Player.cs(1,5): error CS1002: ; expected\nAssets/World.cs(2,3): warning CS0168: Unused"
        );
        assert_eq!(editor.timeout_ms, 1_800_000.0);
        assert_eq!(editor.calls, ["prepare", "start", "keep warm", "wait"]);

        editor.calls.clear();
        editor.diagnostics.push("Assets/Player.cs(3,1): error CS1002: ; expected".to_string());
        assert_eq!(
            wait_ready(&mut editor, active, &Value::Null).unwrap(),
            "Unity (a background editor KesherAI started) did not become ready within 600 s (state: timeout).\nAssets/Player.cs(3,1): error CS1002: ; expected"
        );
        assert_eq!(editor.calls, ["prepare", "keep warm", "wait"]);
    }

    #[test]
    fn reads_the_scene_hierarchy_with_the_typescript_options() {
        let input = Value::parse(r##"{"action":"hierarchy","depth":22,"filter":" Hero ","root":" #7 "}"##).unwrap();
        let result = scene_hierarchy(&input, |code| {
            assert_eq!(code, hierarchy_cs(20.0, "Hero", "#7", 300.0));
            Ok("Main\n  Hero #7".to_string())
        }).unwrap();
        assert_eq!(result, "Main\n  Hero #7");
        assert!(scene_hierarchy(&Value::parse(r#"{"action":"save"}"#).unwrap(), |_| {
            panic!("saving must not evaluate C#")
        }).is_err());
    }
}
