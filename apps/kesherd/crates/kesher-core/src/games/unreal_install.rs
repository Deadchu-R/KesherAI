//! Finding Unreal engines and plugins, and putting plugins into projects (packages/core/src/unreal-install.ts and
//! unreal-plugins.ts). The `reg` and `RunUAT` programs are run by the caller: their arguments are built and their
//! output read here. The install and batch jobs' timing (heavy gate, editor close and reopen) stays with the app.
//! Change it together with the TypeScript.

use std::fs;
use std::path::{Path, PathBuf};

use super::unreal_checks::{pretty, set_ini_key};
use crate::agent_rules::{found, pattern};
use crate::engines::js::normal;
use crate::json::Value;

fn is(source: &str, any_case: bool, text: &str) -> bool {
    found(&pattern(source, any_case), text)
}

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

/// An installed engine.
#[derive(Debug, Clone, PartialEq)]
pub struct Engine {
    /// `5.4`, or a source build's id.
    pub version: String,
    /// The folder that holds `Engine/`.
    pub path: String,
    /// Built from source.
    pub source: bool,
}

impl Engine {
    fn launcher(version: &str, path: &str) -> Engine {
        Engine { version: version.to_string(), path: path.to_string(), source: false }
    }

    /// As the TypeScript's object.
    pub fn to_value(&self) -> Value {
        let kind = if self.source { "source" } else { "launcher" };
        object(vec![("version", Value::text(&self.version)), ("path", Value::text(&self.path)), ("kind", Value::text(kind))])
    }
}

/// `x.y` of two runs of digits.
fn dotted(s: &str) -> bool {
    s.split_once('.').is_some_and(|(a, b)| [a, b].iter().all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit())))
}

/// `UE_x.y` (any case when `any_case`): the version.
fn ue_name(name: &str, any_case: bool) -> Option<&str> {
    let prefix = name.get(..3)?;
    let ok = if any_case { prefix.eq_ignore_ascii_case("UE_") } else { prefix == "UE_" };
    name.get(3..).filter(|v| ok && dotted(v))
}

/// `localeCompare` with `numeric`: runs of digits by their value.
fn natural(a: &str, b: &str) -> std::cmp::Ordering {
    let key = |s: &str| {
        let mut out: Vec<(u64, String)> = Vec::new();
        let mut rest = s;
        while !rest.is_empty() {
            let number = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
            let (digits, tail) = rest.split_at(number);
            let words = tail.find(|c: char| c.is_ascii_digit()).unwrap_or(tail.len());
            out.push((digits.parse().unwrap_or(0), tail[..words].to_lowercase()));
            rest = &tail[words..];
        }
        out
    };
    key(a).cmp(&key(b))
}

fn newest_first(engines: &mut [Engine]) {
    engines.sort_by(|a, b| natural(&b.version, &a.version));
}

/// The engines of `LauncherInstalled.dat`, newest first.
pub fn launcher_engines(text: &str) -> Vec<Engine> {
    let parsed = Value::parse(text);
    let mut out: Vec<Engine> = list(parsed.as_ref().and_then(|j| j.get("InstallationList")))
        .iter()
        .filter_map(|e| {
            let version = ue_name(text_of(e, "AppName"), false)?;
            let path = text_of(e, "InstallLocation");
            (!path.is_empty()).then(|| Engine::launcher(version, path))
        })
        .collect();
    newest_first(&mut out);
    out
}

/// The engines of the launcher's `.item` manifests.
pub fn manifest_engines<S: AsRef<str>>(texts: &[S]) -> Vec<Engine> {
    texts
        .iter()
        .filter_map(|text| {
            let j = Value::parse(text.as_ref())?;
            let version = ue_name(text_of(&j, "AppName"), false)?;
            let path = text_of(&j, "InstallLocation");
            (!path.is_empty()).then(|| Engine::launcher(version, path))
        })
        .collect()
}

/// The `reg` arguments that list the registered and the source-built engines.
pub const REGISTERED_QUERY: [&str; 5] = ["query", r"HKLM\SOFTWARE\EpicGames\Unreal Engine", "/s", "/v", "InstalledDirectory"];
/// See [`REGISTERED_QUERY`].
pub const SOURCE_QUERY: [&str; 2] = ["query", r"HKCU\Software\Epic Games\Unreal Engine\Builds"];

/// `name REG_SZ value` on an indented line.
fn reg_value(line: &str) -> Option<(&str, &str)> {
    let body = line.strip_prefix(js_whitespace)?.trim_start_matches(js_whitespace);
    let (name, rest) = body.split_once(js_whitespace)?;
    let value = rest.trim_start_matches(js_whitespace).strip_prefix("REG_SZ")?.strip_prefix(js_whitespace)?;
    let path = value.trim_start_matches(js_whitespace);
    let line_end = ['\r', '\n', '\u{2028}', '\u{2029}'];
    // The registry regex needs at least one character after the separator, even for an empty path.
    if value.is_empty() || path.contains(line_end) || (path.is_empty() && value.ends_with(line_end)) {
        return None;
    }
    Some((name, path.trim_end_matches(js_whitespace)))
}

fn js_whitespace(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{0085}')
}

/// The engines in the answer of [`REGISTERED_QUERY`].
pub fn registered_engines(out: &str) -> Vec<Engine> {
    let mut version = String::new();
    let mut engines = Vec::new();
    for line in out.lines() {
        if let Some(at) = line.to_ascii_lowercase().rfind(r"\unreal engine\") {
            let tail = line[at + 15..].trim_end_matches(js_whitespace);
            if dotted(tail) {
                version = tail.to_string();
            }
        }
        if let Some(("InstalledDirectory", path)) = reg_value(line) {
            if !version.is_empty() {
                engines.push(Engine::launcher(&version, path));
            }
        }
    }
    engines
}

/// The engines in the answer of [`SOURCE_QUERY`].
pub fn source_engines(out: &str) -> Vec<Engine> {
    out.lines().filter_map(reg_value).map(|(version, path)| Engine { version: version.to_string(), path: path.to_string(), source: true }).collect()
}

/// The install folders the launcher's logs name (`DestinationPath='E:\...\UE_5.8'`), the last of each.
pub fn logged_engines(text: &str) -> Vec<Engine> {
    let mut out: Vec<(String, Engine)> = Vec::new();
    for line in text.split(['\n', '\r']) {
        let found = line.match_indices("DestinationPath").find_map(|(at, _)| {
            let rest = line[at + 15..].strip_prefix(['=', ':'])?.trim_start();
            let rest = rest.strip_prefix('\'').unwrap_or(rest).trim_end();
            let path = rest.strip_suffix('\'').unwrap_or(rest);
            let drive = path.as_bytes();
            if drive.len() < 3 || !drive[0].is_ascii_alphabetic() || &drive[1..3] != b":\\" || path.contains('\'') {
                return None;
            }
            // The first `UE_x.y` after the drive.
            path.match_indices("UE_").find_map(|(i, _)| {
                let after = &path[i + 3..];
                let major = after.find(|c: char| !c.is_ascii_digit()).unwrap_or(after.len());
                let minor = after[major..].strip_prefix('.')?;
                let minor_len = minor.find(|c: char| !c.is_ascii_digit()).unwrap_or(minor.len());
                (major > 0 && minor_len > 0).then(|| Engine::launcher(&after[..major + 1 + minor_len], path.trim()))
            })
        });
        if let Some(engine) = found {
            let key = engine.path.to_lowercase();
            match out.iter_mut().find(|(k, _)| *k == key) {
                Some(slot) => slot.1 = engine,
                None => out.push((key, engine)),
            }
        }
    }
    out.into_iter().map(|(_, e)| e).collect()
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir).map(|d| d.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect()).unwrap_or_default();
    names.sort();
    names
}

/// The folders engines are usually in: Program Files, every drive, the home folder, and the user's own.
pub fn engine_parents(program_files: &str, home: &str, extra: &[String]) -> Vec<String> {
    let mut parents = vec![format!("{program_files}\\Epic Games")];
    parents.extend(extra.iter().cloned());
    for drive in "CDEFGH".chars() {
        for sub in ["Epic Games", "EpicGames", "Program Files\\Epic Games", "UnrealEngine", "Unreal Engine", "Epic"] {
            parents.push(format!("{drive}:\\{sub}"));
        }
    }
    for sub in ["UnrealEngine", "Unreal Engine", "Epic Games", "source\\repos"] {
        parents.push(format!("{home}\\{sub}"));
    }
    let mut seen: Vec<String> = Vec::new();
    for p in parents {
        if !seen.contains(&p) {
            seen.push(p);
        }
    }
    seen
}

/// The engine folders inside (or equal to) each parent.
pub fn folder_engines<S: AsRef<str>>(parents: &[S]) -> Vec<Engine> {
    let mut out = Vec::new();
    for parent in parents.iter().map(AsRef::as_ref) {
        let tail = parent.to_ascii_uppercase().rfind("UE_").and_then(|at| ue_name(&parent[at..], true));
        if let Some(version) = tail {
            out.push(Engine::launcher(version, parent));
        }
        for name in names_in(Path::new(parent)) {
            let Some(version) = ue_name(&name, true) else { continue };
            // The launcher sometimes nests it: UE_5.6\UE_5.6.
            let nested = Path::new(parent).join(&name).join(&name);
            let path = if nested.join("Engine").exists() { nested } else { Path::new(parent).join(&name) };
            out.push(Engine::launcher(version, &path.to_string_lossy()));
        }
    }
    out
}

/// Of everything found, the engines that have `RunUAT.bat`, each folder once, newest first.
pub fn usable_engines(found: Vec<Engine>) -> Vec<Engine> {
    let mut seen: Vec<String> = Vec::new();
    let mut out: Vec<Engine> = found
        .into_iter()
        .filter(|e| Path::new(&e.path).join("Engine/Build/BatchFiles/RunUAT.bat").exists())
        .filter(|e| {
            let key = std::path::absolute(&e.path).map_or(e.path.clone(), |p| p.to_string_lossy().into_owned()).to_lowercase();
            let key = key.trim_end_matches(['/', '\\']).to_string();
            let new = !seen.contains(&key);
            seen.push(key);
            new
        })
        .collect();
    newest_first(&mut out);
    out
}

fn read_text(path: &Path) -> Result<String, String> {
    fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|e| format!("{}: {e}", path.display()))
}

fn without_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

/// A project: its `.uproject`, its folder and the engine it asks for.
#[derive(Debug, Clone, PartialEq)]
pub struct Project {
    /// The `.uproject` file.
    pub file: PathBuf,
    /// Its folder.
    pub dir: PathBuf,
    /// `EngineAssociation`.
    pub engine: String,
}

/// Finds the project file in a folder (or takes the `.uproject` given).
pub fn read_project(folder: &Path) -> Result<Project, String> {
    let is_project = |name: &str| name.to_lowercase().ends_with(".uproject");
    let file = if is_project(&folder.to_string_lossy()) {
        Some(folder.to_path_buf())
    } else {
        names_in(folder).into_iter().find(|n| is_project(n)).map(|n| folder.join(n))
    };
    let file = file.filter(|f| f.exists()).ok_or("No Unreal project (.uproject) in that folder.")?;
    let text = read_text(&file)?;
    let j = Value::parse(without_bom(&text)).ok_or("The .uproject is not valid JSON.")?;
    if j == Value::Null {
        return Err("The .uproject contains null.".into());
    }
    let engine = j.get("EngineAssociation").map_or(String::new(), |e| match e {
        Value::Null => String::new(),
        e => e.as_str().map_or_else(|| normal(e).write(), str::to_string),
    });
    let dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
    Ok(Project { file, dir, engine })
}

/// The editor program of an engine: the UE5 name when neither exists.
pub fn editor_exe(engine: &Path, cmd: bool, platform: &str) -> PathBuf {
    let windows = platform == "win32";
    let dir = engine.join("Engine").join("Binaries").join(match platform {
        "win32" => "Win64",
        "darwin" => "Mac",
        _ => "Linux",
    });
    let names = if cmd { ["UnrealEditor-Cmd", "UE4Editor-Cmd"] } else { ["UnrealEditor", "UE4Editor"] };
    let files = names.map(|n| dir.join(if windows { format!("{n}.exe") } else { n.to_string() }));
    files.iter().find(|f| f.exists()).unwrap_or(&files[0]).clone()
}

/// The `cmd.exe` arguments (verbatim) that build a plugin with an engine's own tool.
pub fn build_plugin_args(engine: &str, source: &str, built: &str) -> [String; 4] {
    let uat = Path::new(engine).join("Engine").join("Build").join("BatchFiles").join("RunUAT.bat");
    let plugin = Path::new(source).join("KesherAIBridge.uplugin");
    let line = format!("\"\"{}\" BuildPlugin -Plugin=\"{}\" -Package=\"{built}\" -TargetPlatforms=Win64\"", uat.display(), plugin.display());
    ["/d".into(), "/s".into(), "/c".into(), line]
}

/// `[^\w.-]` replaced by `_`.
fn file_safe(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() || "_.-".contains(c) { c.to_string() } else { "_".repeat(c.len_utf16()) }).collect()
}

/// The folder a plugin build for one engine is kept in.
pub fn build_root(dir: &Path, engine: &str, plugin_version: Option<&str>, copy_tag: Option<&str>) -> PathBuf {
    let ai = copy_tag.map_or(String::new(), |t| format!("-ai-{}", file_safe(t)));
    dir.join(format!("{}-{}{ai}", file_safe(engine), plugin_version.unwrap_or("0")))
}

/// Clears the folder a build will write to; a locked one gives way to a sibling `-b2`, `-b3`, … `remove` fails for a
/// locked folder and `wait` sleeps between tries.
pub fn prepare_build_folder(
    root: &str,
    tries: u32,
    remove: &mut dyn FnMut(&str) -> bool,
    exists: &dyn Fn(&str) -> bool,
    wait: &mut dyn FnMut(),
) -> Result<String, String> {
    let mut clear = |path: &str| {
        (0..tries).any(|i| {
            let gone = remove(path);
            if !gone && i + 1 < tries {
                wait();
            }
            gone
        })
    };
    if clear(root) {
        return Ok(root.to_string());
    }
    for n in 2..=9 {
        let sibling = format!("{root}-b{n}");
        if !exists(&sibling) || clear(&sibling) {
            return Ok(sibling);
        }
    }
    Err(format!("The build folder is locked by another process ({root}). Close Unreal and any running build tools, then try again."))
}

/// The compiler's own error lines of a build log, each once, from `Source/` on, at most `max`.
pub fn compile_errors(log: &str, max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in log.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if !is(r"(?-u:\b)error [A-Z]+[0-9]+:|: fatal error|\): error|error: ", false, line) {
            continue;
        }
        let t = line.trim();
        let at = [r"\Source\", "/Source/", r"\Source/", r"/Source\"].iter().filter_map(|m| t.rfind(m).map(|i| (i, m.len()))).max();
        let short = at.map_or(t.to_string(), |(i, len)| format!("Source{}{}", &t[i + len - 1..i + len], &t[i + len..]));
        if !out.contains(&short) {
            out.push(short);
        }
    }
    out.truncate(max);
    out
}

/// Whether the log says Visual Studio's C++ tools are missing.
pub fn needs_visual_studio(log: &str) -> bool {
    is(r"(visual studio|msvc|toolchain|compiler)[^\n]{0,80}(not (be )?found|not installed|unable to find)|unable to find[^\n]{0,60}(toolchain|compiler|visual studio)", true, log)
}

/// What a failed build says.
pub fn build_failure(engine: &str, code: i32, log: &str) -> String {
    let errors = compile_errors(log, 8);
    if !errors.is_empty() {
        format!("The plugin did not compile for Unreal {engine}:\n{}", errors.join("\n"))
    } else if needs_visual_studio(log) {
        "Building needs Visual Studio's C++ tools (free): install Visual Studio 2022 Community with “Game development with C++”, then try again.".to_string()
    } else {
        format!("Unreal's build tool stopped (code {code}). The last lines are in the log below.")
    }
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.is_dir() {
        return fs::copy(from, to).map(|_| ());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        copy_tree(&entry.path(), &to.join(entry.file_name()))?;
    }
    Ok(())
}

/// Replaces the Bridge plugin of a project with a built one: the built files only, no source.
pub fn copy_bridge(built: &Path, project: &Path) -> Result<PathBuf, String> {
    let dest = project.join("Plugins").join("KesherAIBridge");
    if dest.exists() {
        fs::remove_dir_all(&dest).map_err(|e| format!("The old plugin's files are still in use ({e}). Close Unreal and press Update again."))?;
    }
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    for part in ["KesherAIBridge.uplugin", "Binaries", "Resources", "README.md"] {
        if built.join(part).exists() {
            copy_tree(&built.join(part), &dest.join(part)).map_err(|e| e.to_string())?;
        }
    }
    Ok(dest)
}

/// Puts a built plugin in place of the old one, renaming the old folder to a backup named with `stamp`
/// (`YYYY-MM-DDTHH-MM-SS`). Returns the backup, if there was an old one.
pub fn install_built_plugin(built: &Path, dest: &Path, keep_source: bool, stamp: &str) -> Result<Option<PathBuf>, String> {
    let error = |e: std::io::Error| e.to_string();
    let mut backup = None;
    if dest.exists() {
        let mut name = dest.as_os_str().to_owned();
        name.push(format!(".kesher-backup-{stamp}"));
        fs::rename(dest, &name).map_err(error)?;
        backup = Some(PathBuf::from(name));
    }
    fs::create_dir_all(dest).map_err(error)?;
    for part in names_in(built) {
        let skip = part.eq_ignore_ascii_case("Intermediate") || part.eq_ignore_ascii_case("HostProject") || (!keep_source && part.eq_ignore_ascii_case("Source"));
        if !skip {
            copy_tree(&built.join(&part), &dest.join(&part)).map_err(error)?;
        }
    }
    Ok(backup)
}

const EDITOR_ONLY: [&str; 4] = ["ModelContextProtocol", "AllToolsets", "PythonScriptPlugin", "EditorScriptingUtilities"];

fn set(object: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = object {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(slot) => slot.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

fn editor_target() -> Value {
    Value::Arr(vec![Value::text("Editor")])
}

/// Marks the enabled editor-only plugins as such; true when something changed.
pub fn mark_editor_only(plugins: &mut [Value]) -> bool {
    let mut changed = false;
    for p in plugins {
        let named = EDITOR_ONLY.contains(&text_of(p, "Name"));
        if named && p.get("Enabled") == Some(&Value::Bool(true)) && p.get("TargetAllowList") != Some(&editor_target()) {
            set(p, "TargetAllowList", editor_target());
            changed = true;
        }
    }
    changed
}

/// A `.uproject` as read, with its plugins taken out to change.
struct Uproject {
    raw: String,
    json: Value,
    plugins: Vec<Value>,
    listed: bool,
}

fn open_uproject(file: &Path) -> Result<Uproject, String> {
    let raw = read_text(file)?;
    let json = normal(&Value::parse(without_bom(&raw)).ok_or("The .uproject is not valid JSON.")?);
    let listed = matches!(json.get("Plugins"), Some(Value::Arr(_)));
    let plugins = list(json.get("Plugins")).to_vec();
    Ok(Uproject { raw, json, plugins, listed })
}

fn backup_once(file: &Path, content: &str) -> Result<(), String> {
    let mut to = file.as_os_str().to_owned();
    to.push(".kesher-backup");
    if Path::new(&to).exists() {
        return Ok(());
    }
    fs::write(to, content).map_err(|e| e.to_string())
}

fn written(json: &Value) -> String {
    let mut out = String::new();
    pretty(json, 0, &mut out);
    out.push('\n');
    out
}

fn base_name(path: &Path) -> String {
    path.file_name().map_or(String::new(), |n| n.to_string_lossy().into_owned())
}

/// Keeps the editor-only plugins out of the game; "" when nothing had to change.
pub fn keep_editor_plugins_out_of_game(folder: &Path) -> Result<String, String> {
    let file = read_project(folder)?.file;
    let mut project = open_uproject(&file)?;
    if !project.listed || !mark_editor_only(&mut project.plugins) {
        return Ok(String::new());
    }
    backup_once(&file, without_bom(&project.raw))?;
    let names: Vec<&str> = project.plugins.iter().filter(|p| list(p.get("TargetAllowList")).first().and_then(Value::as_str) == Some("Editor")).map(|p| text_of(p, "Name")).collect();
    let names = names.join(", ");
    set(&mut project.json, "Plugins", Value::Arr(project.plugins.clone()));
    fs::write(&file, written(&project.json)).map_err(|e| e.to_string())?;
    let shown = file.display();
    Ok(format!("Editor-only plugins ({names}) are now kept out of the game build (TargetAllowList Editor in {shown}; the old file is {shown}.kesher-backup)."))
}

/// Turns the KesherAI Bridge on in the `.uproject`; "" when it already was.
pub fn enable_bridge_in_project(folder: &Path, engine: Option<&str>) -> Result<String, String> {
    let found = read_project(folder)?;
    let mut project = open_uproject(&found.file)?;
    if !matches!(project.json, Value::Obj(_) | Value::Arr(_)) {
        return Err("The .uproject cannot store a Plugins list.".into());
    }
    match project.plugins.iter_mut().find(|p| text_of(p, "Name") == "KesherAIBridge") {
        Some(p) if p.get("Enabled") == Some(&Value::Bool(true)) => return Ok(String::new()),
        Some(p) => set(p, "Enabled", Value::Bool(true)),
        None => {
            let version = engine.filter(|e| e.starts_with(|c: char| c.is_ascii_digit())).unwrap_or(&found.engine);
            let target = if version.starts_with("4.") { "WhitelistTargets" } else { "TargetAllowList" };
            project.plugins.push(object(vec![("Name", Value::text("KesherAIBridge")), ("Enabled", Value::Bool(true)), (target, editor_target())]));
        }
    }
    set(&mut project.json, "Plugins", Value::Arr(project.plugins.clone()));
    backup_once(&found.file, &project.raw)?;
    let text = without_bom(&project.raw);
    let mut out = written(&project.json);
    if text.contains("\r\n") {
        out = out.replace('\n', "\r\n");
    }
    let bom = if text.len() < project.raw.len() { "\u{feff}" } else { "" };
    fs::write(&found.file, format!("{bom}{out}")).map_err(|e| e.to_string())?;
    let name = base_name(&found.file);
    Ok(format!("KesherAI Bridge is now on in {name} (the old file is {name}.kesher-backup)."))
}

const MCP_SECTION: &str = "[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]";

/// The editor settings with "start the MCP server" on; `None` when it already is.
pub fn mcp_ini(current: &str) -> Option<String> {
    if is(r"bAutoStartServer\s*=\s*True", true, current) {
        return None;
    }
    if !current.contains(MCP_SECTION) {
        let trimmed = current.trim_end();
        let gap = if current.is_empty() { "" } else { "\n\n" };
        return Some(format!("{trimmed}{gap}{MCP_SECTION}\nbAutoStartServer=True\n"));
    }
    // Every `bAutoStartServer=False` line goes, then the key is set under the section.
    let kept: Vec<&str> = current
        .split('\n')
        .enumerate()
        .filter(|(i, line)| {
            let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
            *i == 0 || !compact.eq_ignore_ascii_case("bAutoStartServer=False")
        })
        .map(|(_, l)| l)
        .collect();
    Some(set_ini_key(&kept.join("\n"), MCP_SECTION, "bAutoStartServer", "True"))
}

/// Turns on Unreal's own MCP server in a project and says what changed.
pub fn enable_unreal_mcp(folder: &Path, platform: &str) -> Result<String, String> {
    let found = read_project(folder)?;
    let mut project = open_uproject(&found.file)?;
    let mut changed = false;
    for name in ["ModelContextProtocol", "AllToolsets"] {
        match project.plugins.iter_mut().find(|p| text_of(p, "Name") == name) {
            None => {
                project.plugins.push(object(vec![("Name", Value::text(name)), ("Enabled", Value::Bool(true)), ("TargetAllowList", editor_target())]));
                changed = true;
            }
            Some(p) if p.get("Enabled") != Some(&Value::Bool(true)) => {
                set(p, "Enabled", Value::Bool(true));
                changed = true;
            }
            Some(_) => {}
        }
    }
    changed |= mark_editor_only(&mut project.plugins);
    if changed {
        backup_once(&found.file, without_bom(&project.raw))?;
        set(&mut project.json, "Plugins", Value::Arr(project.plugins.clone()));
        fs::write(&found.file, written(&project.json)).map_err(|e| e.to_string())?;
    }
    let editor = match platform {
        "win32" => "WindowsEditor",
        "darwin" => "MacEditor",
        _ => "LinuxEditor",
    };
    let dir = found.dir.join("Saved").join("Config").join(editor);
    let ini = dir.join("EditorPerProjectUserSettings.ini");
    if let Some(new) = mcp_ini(&fs::read_to_string(&ini).unwrap_or_default()) {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(&ini, new).map_err(|e| e.to_string())?;
    }
    let engine = &found.engine;
    let old = engine.starts_with("4.") || (0..8).any(|m| *engine == format!("5.{m}") || engine.starts_with(&format!("5.{m}.")));
    let first = if changed { "Turned on the Unreal MCP and All Toolsets plugins" } else { "The plugins were already on" };
    let then = if old {
        format!("This project is on Unreal {engine}: Unreal's MCP server needs 5.8 or newer, so use the KesherAI Bridge plugin instead (Install into a project).")
    } else {
        "Open (or restart) the project in Unreal; KesherAI connects to it by itself.".to_string()
    };
    Ok(format!("{first}, and the server now starts with the editor. {then}"))
}

/// The first `x.y` of a version text.
pub fn major_minor(version: &str) -> Option<(u64, u64)> {
    let bytes = version.as_bytes();
    let run = |from: usize| from + bytes[from..].iter().take_while(|b| b.is_ascii_digit()).count();
    version.match_indices('.').find_map(|(dot, _)| {
        let start = version[..dot].rfind(|c: char| !c.is_ascii_digit()).map_or(0, |i| i + version[i..].chars().next().map_or(1, char::len_utf8));
        let end = run(dot + 1);
        (start < dot && end > dot + 1).then(|| (version[start..dot].parse().unwrap_or(u64::MAX), version[dot + 1..end].parse().unwrap_or(u64::MAX)))
    })
}

/// Whether the Bridge plugin builds on an engine (5.1+; a source build's id is tried), and whether it has the
/// engine's own MCP server (5.8+).
pub fn unreal_support(version: &str) -> (bool, bool) {
    major_minor(version).map_or((true, false), |v| (v >= (5, 1), v >= (5, 8)))
}

/// A plugin version's release and the engine an AI-converted copy was made for.
pub fn split_plugin_version(version: &str) -> (String, Option<String>) {
    let s = version.trim_start_matches(js_whitespace);
    let s = s.strip_prefix(['v', 'V']).unwrap_or(s);
    let mut end = 0;
    for part in s.split('.') {
        let digits = part.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            break;
        }
        end += digits + usize::from(end > 0);
        if digits < part.len() {
            break;
        }
    }
    let converted = s[end..].get(..3).filter(|p| p.eq_ignore_ascii_case("-ue")).and_then(|_| {
        let version = &s[end + 3..];
        let (major, rest) = version.split_once('.')?;
        let minor = rest.split(|c: char| !c.is_ascii_digit()).next()?;
        let prefix = &version[..major.len() + 1 + minor.len()];
        dotted(prefix).then(|| prefix.to_string())
    });
    (s[..end].to_string(), converted)
}

/// Whether `have`'s release is `need`'s or newer.
pub fn plugin_at_least(have: &str, need: &str) -> bool {
    let parts = |v: &str| split_plugin_version(v).0.split('.').map(|p| p.parse().unwrap_or(0)).collect::<Vec<u64>>();
    let (mut a, mut b) = (parts(have), parts(need));
    let len = a.len().max(b.len());
    a.resize(len, 0);
    b.resize(len, 0);
    !split_plugin_version(have).0.is_empty() && a >= b
}

/// The first state of a project in "Install in all projects": `skipped`, `unsupported` or `queued`.
pub fn batch_state_of(engine: &str, plugin: Option<&str>, latest: &str) -> &'static str {
    let converted = plugin.is_some_and(|p| split_plugin_version(p).1.is_some() && plugin_at_least(p, latest));
    if plugin == Some(latest) || converted {
        "skipped"
    } else if !unreal_support(engine).0 {
        "unsupported"
    } else {
        "queued"
    }
}

/// One plugin found.
#[derive(Debug, Clone, PartialEq)]
pub struct Plugin {
    /// Its file's name.
    pub name: String,
    /// `project`, `marketplace` or `engine`.
    pub place: &'static str,
    /// Its folder ("" for the engine's own).
    pub path: String,
    /// `VersionName`.
    pub version: Option<String>,
    /// The engine it says it was built for.
    pub engine_version: Option<String>,
    /// `FriendlyName`.
    pub friendly_name: Option<String>,
    /// It has `Source/`.
    pub has_source: bool,
    /// It has Windows binaries.
    pub has_binaries: bool,
    /// Listed in the `.uproject`.
    pub enabled: Option<bool>,
}

fn find_uplugins(dir: &Path, depth: u32, out: &mut Vec<PathBuf>) {
    let names = names_in(dir);
    if let Some(own) = names.iter().find(|n| n.to_lowercase().ends_with(".uplugin") && dir.join(n).is_file()) {
        out.push(dir.join(own));
        return;
    }
    if depth == 0 {
        return;
    }
    let skip = ["binaries", "intermediate", "saved", "source", "content", "resources", ".git"];
    for name in names {
        let path = dir.join(&name);
        // Not through links, as `Dirent.isDirectory` says.
        let folder = fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir());
        if folder && !skip.contains(&name.to_lowercase().as_str()) {
            find_uplugins(&path, depth - 1, out);
        }
    }
}

/// Reads one `.uplugin`.
pub fn read_plugin(file: &Path, place: &'static str) -> Option<Plugin> {
    let text = read_text(file).ok()?;
    let j = Value::parse(without_bom(&text)).filter(|j| *j != Value::Null)?;
    let text = |key: &str| {
        let v = j.get(key)?;
        crate::engines::js::truthy(v).then(|| v.as_str().map_or_else(|| normal(v).write(), str::to_string))
    };
    let dir = file.parent()?;
    let name = base_name(file);
    let name = name.get(..name.len().checked_sub(8)?).unwrap_or(&name).to_string();
    Some(Plugin {
        name,
        place,
        path: dir.to_string_lossy().into_owned(),
        version: text("VersionName"),
        engine_version: text("EngineVersion"),
        friendly_name: text("FriendlyName"),
        has_source: dir.join("Source").exists(),
        has_binaries: dir.join("Binaries").join("Win64").exists(),
        enabled: None,
    })
}

/// The project's plugins and the engine's Fab/Marketplace ones.
pub fn list_plugins(project_dir: Option<&Path>, uproject: Option<&Path>, engine: Option<&Path>, include_engine: bool) -> Vec<Plugin> {
    let mut enabled: Vec<(String, bool)> = Vec::new();
    let parsed = uproject.and_then(|f| read_text(f).ok()).and_then(|t| Value::parse(without_bom(&t)));
    for p in list(parsed.as_ref().and_then(|j| j.get("Plugins"))) {
        let name = text_of(p, "Name");
        if name.is_empty() {
            continue;
        }
        let on = p.get("Enabled") != Some(&Value::Bool(false));
        match enabled.iter_mut().find(|(n, _)| n == name) {
            Some(slot) => slot.1 = on,
            None => enabled.push((name.to_string(), on)),
        }
    }
    let mut roots: Vec<(PathBuf, &'static str)> = project_dir.map(|d| (d.join("Plugins"), "project")).into_iter().collect();
    if let Some(engine) = engine {
        roots.extend(["Marketplace", "Fab"].map(|sub| (engine.join("Engine").join("Plugins").join(sub), "marketplace")));
    }
    let mut out = Vec::new();
    for (root, place) in roots {
        let mut files = Vec::new();
        find_uplugins(&root, 4, &mut files);
        for file in files {
            if let Some(mut p) = read_plugin(&file, place) {
                p.enabled = enabled.iter().find(|(n, _)| *n == p.name).map(|(_, on)| *on);
                out.push(p);
            }
        }
    }
    if engine.is_some() && include_engine {
        for (name, on) in &enabled {
            if !out.iter().any(|p: &Plugin| p.name == *name) {
                let engine_own = Plugin {
                    name: name.clone(),
                    place: "engine",
                    path: String::new(),
                    version: None,
                    engine_version: None,
                    friendly_name: None,
                    has_source: false,
                    has_binaries: true,
                    enabled: Some(*on),
                };
                out.push(engine_own);
            }
        }
    }
    out
}

/// One line per plugin, grouped by where it is.
pub fn describe_plugins(plugins: &[Plugin], engine: Option<&str>) -> String {
    if plugins.is_empty() {
        return "No plugins found.".to_string();
    }
    let line = |p: &Plugin| {
        let mut bits: Vec<String> = Vec::new();
        bits.extend(p.version.as_ref().map(|v| format!("v{v}")));
        if let Some(built) = &p.engine_version {
            let other = engine.filter(|e| !e.is_empty() && !built.starts_with(&e.split('.').take(2).collect::<Vec<_>>().join(".")));
            bits.push(format!("built for UE {built}{}", other.map_or(String::new(), |e| format!(" ⚠ not {e}"))));
        }
        bits.extend(p.enabled.map(|on| format!("{} in the project", if on { "on" } else { "off" })));
        bits.push(
            if p.place == "engine" {
                "comes with the engine"
            } else if p.has_source {
                "has source (can be rebuilt for another engine)"
            } else if p.has_binaries {
                "built only (no source)"
            } else {
                "no build and no source"
            }
            .to_string(),
        );
        let path = if p.path.is_empty() { String::new() } else { format!("\n  {}", p.path) };
        format!("- {} ({}) — {}{path}", p.friendly_name.as_deref().unwrap_or(&p.name), p.name, bits.join(", "))
    };
    let groups = [("project", "In the project's Plugins folder"), ("marketplace", "In the engine's Fab/Marketplace folder"), ("engine", "Epic's own, turned on in the .uproject")];
    let parts: Vec<String> = groups
        .iter()
        .filter_map(|(place, title)| {
            let lines: Vec<String> = plugins.iter().filter(|p| p.place == *place).map(line).collect();
            (!lines.is_empty()).then(|| format!("{title}:\n{}", lines.join("\n")))
        })
        .collect();
    parts.join("\n\n")
}
