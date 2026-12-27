//! Unreal's status, compile, Python, open, package and plugin tools (K143), as packages/core's unreal-tools.ts runs
//! them: change them together. `tests/games_unreal_build.rs` replays what the TypeScript writes. The programs are run
//! by the caller ([`Programs`]): it starts them without a shell (on Windows a `.bat` through `cmd.exe`, refusing what
//! cmd cannot pass), keeps a long build alive across restarts and writes their output to the log it is given. The
//! check of known engine problems (it downloads a list) is the caller's too. Library only, no endpoint.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use grep_regex::RegexMatcher;

use super::unreal_checks::{format_ubt_diagnostics, parse_ubt_diagnostics, short_errors};
use super::unreal_install::{compile_errors, describe_plugins, editor_exe, install_built_plugin, keep_editor_plugins_out_of_game, list_plugins, read_plugin, read_project, Engine, Project};
use super::unreal_tools::{cut, engine_for, imports_unreal};
use super::unity_edit::text;
use kesher_core::agent_rules::{found, pattern};
use kesher_core::json::Value;
use kesher_core::net::loopback::{Limits, Loopback};

/// One program to run.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub file: PathBuf,
    pub args: Vec<String>,
    /// Added to the environment.
    pub env: Vec<(String, String)>,
    pub timeout: Duration,
    /// Gets everything the program writes.
    pub log: Option<PathBuf>,
    /// A long build: one with the same key that is still running is joined.
    pub key: Option<String>,
}

/// What a program answered.
#[derive(Debug, Clone, Default)]
pub struct Run {
    pub code: i32,
    /// Both outputs.
    pub out: String,
    /// What to say first (the build was joined, is still running, was stopped).
    pub note: String,
}

/// The caller's program runner.
pub trait Programs {
    fn run(&mut self, call: &Call) -> Run;
    /// Starts a program and lets it go.
    fn open(&mut self, file: &Path, args: &[String]) -> Result<(), String>;
}

/// What the tools need of this computer.
pub struct Setup<'a> {
    /// The chosen `.uproject` (or its folder).
    pub project: Option<&'a Path>,
    pub engines: &'a [Engine],
    pub logs: &'a Path,
    pub home: &'a Path,
    /// `win32`, `linux` or `darwin`.
    pub platform: &'a str,
    pub env: &'a dyn Fn(&str) -> Option<String>,
    /// The port of the editor's MCP server (8000).
    pub mcp_port: u16,
    /// Fixes of known engine problems made in the project before a build: (project folder, engine folder, platform).
    pub preflight: &'a dyn Fn(&Path, &str, &str) -> Vec<String>,
    /// The time in a backup folder's name (`2026-01-02T03-04-05`).
    pub stamp: &'a str,
}

/// A tool's answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub output: String,
    pub is_error: bool,
}

fn answer(output: String) -> Result<Answer, String> {
    Ok(Answer { output, is_error: false })
}

fn failure(output: String) -> Result<Answer, String> {
    Ok(Answer { output, is_error: true })
}

macro_rules! is {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, true)), $text)
    }};
}

fn need(s: &Setup) -> Result<Project, String> {
    let chosen = s.project.ok_or("No Unreal project is chosen. Use unreal_create_project for a new one or unreal_use_project with the folder of an existing one.")?;
    read_project(chosen)
}

fn engine<'a>(s: &Setup<'a>, want: &str) -> Result<&'a Engine, String> {
    engine_for(s.engines, want).ok_or_else(|| {
        if s.engines.is_empty() {
            "No Unreal Engine is installed on this computer (Epic Games Launcher → Unreal Engine → Library).".to_string()
        } else {
            format!("Unreal {want} is not installed here (installed: {}).", s.engines.iter().map(|e| e.version.as_str()).collect::<Vec<_>>().join(", "))
        }
    })
}

fn module_name(file: &Path) -> String {
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    name.len().checked_sub(".uproject".len()).and_then(|at| name.get(..at).filter(|_| name[at..].eq_ignore_ascii_case(".uproject"))).map_or_else(|| name.clone(), str::to_string)
}

fn shown(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn batch(engine: &Engine, name: &str) -> PathBuf {
    Path::new(&engine.path).join("Engine").join("Build").join("BatchFiles").join(name)
}

/// The log file, started with the command it is for.
fn start_log(s: &Setup, name: &str, first: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(s.logs).map_err(|e| e.to_string())?;
    let log = s.logs.join(name);
    fs::write(&log, format!("{first}\n")).map_err(|e| e.to_string())?;
    Ok(log)
}

fn entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
    names.sort();
    names
}

/// The Visual Studio with the C++ tools, by `vswhere`.
fn visual_studio(s: &Setup, programs: &mut dyn Programs) -> Option<String> {
    if s.platform != "win32" {
        return None;
    }
    let root = (s.env)("ProgramFiles(x86)").unwrap_or_else(|| "C:\\Program Files (x86)".into());
    let file = Path::new(&root).join("Microsoft Visual Studio").join("Installer").join("vswhere.exe");
    if !file.exists() {
        return None;
    }
    let args = ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "displayName"].map(String::from).into();
    let run = programs.run(&Call { file, args, env: Vec::new(), timeout: Duration::from_secs(10), log: None, key: None });
    Some(run.out.trim().to_string()).filter(|o| !o.is_empty())
}

/// The newest Windows SDK Unreal can build with.
fn windows_sdk(s: &Setup) -> Option<String> {
    if s.platform != "win32" {
        return None;
    }
    ["ProgramFiles(x86)", "ProgramFiles"].iter().filter_map(|k| (s.env)(k)).find_map(|root| {
        let include = Path::new(&root).join("Windows Kits").join("10").join("Include");
        let numbers = |v: &str| v.split('.').map(|n| n.parse::<u64>().ok()).collect::<Option<Vec<_>>>().filter(|n| n.len() == 4 && n[0] == 10 && n[1] == 0);
        entries(&include).into_iter().filter(|v| numbers(v).is_some() && include.join(v).join("um").join("windows.h").exists()).max_by_key(|v| numbers(v))
    })
}

/// The Android SDK, NDK and JDK, and whose they are.
#[derive(Debug, Default)]
struct Android {
    sdk: Option<PathBuf>,
    ndk: Option<PathBuf>,
    jdk: Option<PathBuf>,
    from: String,
}

/// The user's own tools, else the ones Unity installed with its Android module.
fn android_tools(s: &Setup) -> Android {
    let var = |k: &str| (s.env)(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let under = |k: &str, parts: &[&str]| var(k).map(|p| parts.iter().fold(p, |p, part| p.join(part)));
    let mut a = Android {
        sdk: [var("ANDROID_HOME"), var("ANDROID_SDK_ROOT"), under("LOCALAPPDATA", &["Android", "Sdk"])].into_iter().flatten().find(|p| p.join("platform-tools").exists()),
        ndk: [var("NDKROOT"), var("NDK_ROOT"), var("ANDROID_NDK_HOME")].into_iter().flatten().find(|p| p.exists()),
        jdk: [var("JAVA_HOME"), under("ProgramFiles", &["Android", "Android Studio", "jbr"])].into_iter().flatten().find(|p| p.join("bin").exists()),
        from: "your Android tools".into(),
    };
    if a.ndk.is_none() {
        if let Some(sdk) = &a.sdk {
            a.ndk = entries(&sdk.join("ndk")).pop().map(|v| sdk.join("ndk").join(v));
        }
    }
    let hub = var("ProgramFiles").unwrap_or_else(|| PathBuf::from("C:\\Program Files")).join("Unity").join("Hub").join("Editor");
    for version in entries(&hub).into_iter().rev() {
        let player = hub.join(&version).join("Editor").join("Data").join("PlaybackEngines").join("AndroidPlayer");
        if !player.exists() {
            continue;
        }
        if a.sdk.is_none() && player.join("SDK").exists() {
            a.sdk = Some(player.join("SDK"));
            a.from = format!("Unity {version}'s Android module");
        }
        if a.ndk.is_none() && player.join("NDK").exists() {
            a.ndk = Some(player.join("NDK"));
        }
        if a.jdk.is_none() && player.join("OpenJDK").exists() {
            a.jdk = Some(player.join("OpenJDK"));
        }
    }
    a
}

fn or_missing(path: &Option<PathBuf>) -> String {
    path.as_deref().map_or_else(|| "missing".to_string(), shown)
}

/// Whether the editor's MCP server answers on this computer.
fn mcp_up(port: u16) -> bool {
    let body = br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    let limits = Limits { timeout: Duration::from_secs(2), ..Limits::default() };
    let headers = [("content-type", "application/json"), ("accept", "application/json, text/event-stream")];
    Loopback::parse(&format!("http://127.0.0.1:{port}")).ok().and_then(|s| s.request("POST", "/mcp", &headers, body, limits).ok()).is_some_and(|r| r.status < 500)
}

fn status(s: &Setup, programs: &mut dyn Programs) -> Result<Answer, String> {
    let vs = visual_studio(s, programs);
    let a = android_tools(s);
    let engines = if s.engines.is_empty() {
        "No Unreal Engine installed here.".to_string()
    } else {
        let list = s.engines.iter().map(|e| {
            let engine = Path::new(&e.path).join("Engine");
            let android = engine.join("Binaries").join("Android").exists() || engine.join("Platforms").join("Android").exists();
            let note = if android { ", Android ok" } else { ", NO Android support installed — Epic Launcher → engine ▾ → Options → Android" };
            format!("{} ({}{note})", e.version, e.path)
        });
        format!("Engines: {}", list.collect::<Vec<_>>().join("; "))
    };
    let project = s.project.map_or_else(|| "none chosen — call unreal_use_project with the project's folder (the other Unreal tools come after that)".to_string(), shown);
    let sdk = windows_sdk(s).unwrap_or_else(|| "NOT found — Unreal cannot build for Windows without it. The user installs it: Visual Studio Installer → Modify → 'Game development with C++' and a Windows 11 SDK. Do not install it yourself.".into());
    answer(
        [
            engines,
            format!("Project: {project}"),
            format!("C++ compiler: {}", vs.unwrap_or_else(|| "Visual Studio with 'Desktop development with C++' NOT found (needed to compile C++ projects)".into())),
            format!("Windows SDK: {sdk}"),
            format!("Android: SDK {}, NDK {}, JDK {} (from {})", or_missing(&a.sdk), or_missing(&a.ndk), or_missing(&a.jdk), a.from),
            format!("Editor MCP server (Unreal 5.8): {}", if mcp_up(s.mcp_port) { "answers on 127.0.0.1:8000" } else { "not running (open the project in the editor)" }),
        ]
        .join("\n"),
    )
}

/// The last `n` lines, split at line feeds.
fn tail(out: &str, n: usize) -> String {
    let lines: Vec<&str> = out.split('\n').collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

fn compile(s: &Setup, programs: &mut dyn Programs) -> Result<Answer, String> {
    let p = need(s)?;
    let e = engine(s, &p.engine)?;
    let name = module_name(&p.file);
    let log = start_log(s, "unreal-build.log", &format!("> Build.bat {name}Editor Win64 Development"))?;
    let mut args = vec![format!("{name}Editor"), "Win64".into(), "Development".into(), format!("-Project={}", shown(&p.file))];
    args.extend(["-WaitMutex", "-NoHotReload", "-FromMsBuild"].map(String::from));
    let r = programs.run(&Call { file: batch(e, "Build.bat"), args, env: Vec::new(), timeout: Duration::from_secs(3600), log: Some(log.clone()), key: Some(format!("unreal-compile:{}", shown(&p.file))) });
    if r.code == 0 {
        let warnings: Vec<&str> = r.out.split('\n').filter(|l| is!(l, "warning")).collect();
        return answer(format!("{}Compiled with no errors.\n{}", r.note, cut(&warnings.join("\n"))));
    }
    let mut found = parse_ubt_diagnostics(&r.out, 50);
    found.retain(|d| !d.warning);
    let diagnostics = format_ubt_diagnostics(&found);
    let (errors, total) = if diagnostics.is_empty() { short_errors(&r.out, 30) } else { (diagnostics.clone(), diagnostics.len()) };
    let why = if is!(&r.out, "SDK validation failed|Sdk: not found") {
        "The Windows SDK is missing (not a problem in the code). STOP and ask the user to install it: Visual Studio Installer → Modify → 'Game development with C++' and a Windows 11 SDK. Do not install it yourself.\n"
    } else if is!(&r.out, "Live ?Coding") {
        "The editor is open with Live Coding: close the editor (or compile there with Ctrl+Alt+F11), then compile again.\n"
    } else if !errors.iter().any(|l| is!(l, r"\.(h|cpp)\([0-9]+")) && is!(&r.out, "(Visual Studio|MSVC|compiler|toolchain){D}{0,60}(not found|not installed|missing|could not be found)") {
        "Visual Studio's C++ tools were not found. STOP and ask the user to install Visual Studio with 'Game development with C++'. Do not install it yourself.\n"
    } else if !errors.is_empty() {
        "These are errors in the code: fix the files.\n"
    } else {
        ""
    };
    let some = if total > errors.len() { format!(" (the first {} of {total} different ones)", errors.len()) } else { String::new() };
    let shown_errors = if errors.is_empty() { tail(&r.out, 40) } else { errors.join("\n") };
    answer(format!("{}Compile FAILED (exit {}). {why}Errors{some} (fix them, write the files again, compile again; full log {}):\n{}", r.note, r.code, shown(&log), cut(&shown_errors)))
}

/// A log line without Unreal's `[time][frame]`.
fn unstamped(line: &str) -> &str {
    let rest = || {
        let (_, after) = line.strip_prefix('[')?.split_once(']')?;
        let (frame, after) = after.strip_prefix('[')?.split_once(']')?;
        let frame = frame.trim_start();
        (!frame.is_empty() && frame.bytes().all(|b| b.is_ascii_digit())).then_some(after)
    };
    rest().unwrap_or(line)
}

fn python(s: &Setup, programs: &mut dyn Programs, input: &Value) -> Result<Answer, String> {
    let p = need(s)?;
    let e = engine(s, &p.engine)?;
    let dir = p.dir.join("Saved").join("KesherAI");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let script = dir.join("run.py");
    let code = text(input.get("code"));
    let body = if imports_unreal(&code) { code } else { format!("import unreal\n{code}") };
    fs::write(&script, body).map_err(|e| e.to_string())?;
    let mut args = vec![shown(&p.file), "-run=pythonscript".into(), format!("-script={}", shown(&script).replace('\\', "/"))];
    args.extend(["-unattended", "-nop4", "-nosplash", "-stdout", "-FullStdOutLogOutput"].map(String::from));
    let r = programs.run(&Call { file: editor_exe(Path::new(&e.path), true, s.platform), args, env: Vec::new(), timeout: Duration::from_secs(900), log: None, key: None });
    let lines: Vec<&str> = r.out.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let from = lines.iter().position(|l| is!(l, "Running Python script")).unwrap_or(0);
    let mut said: Vec<&str> = Vec::new();
    for line in lines[from..].iter().filter(|l| is!(l, "LogPython|Error|Traceback") && !is!(l, "registering <class|Running start-up script|^{S}*LogInit: Display: LogPython")) {
        let line = unstamped(line).trim();
        if !said.contains(&line) {
            said.push(line);
        }
    }
    let failed = r.code != 0 || is!(&r.out, r"Python script executed with errors|Could not load Python file|Traceback \(most recent call last\)");
    let head = if failed {
        let exit = if r.code != 0 { format!(" (exit {})", r.code) } else { String::new() };
        format!("The script FAILED{exit}: fix it and run again.")
    } else {
        "Ran.".to_string()
    };
    let shown_lines = if said.is_empty() { lines[lines.len().saturating_sub(40)..].join("\n") } else { said.join("\n") };
    Ok(Answer { output: format!("{head}\n{}", cut(&shown_lines)), is_error: failed })
}

fn open_editor(s: &Setup, programs: &mut dyn Programs) -> Result<Answer, String> {
    let p = need(s)?;
    let e = engine(s, &p.engine)?;
    programs.open(&editor_exe(Path::new(&e.path), false, s.platform), &[shown(&p.file)])?;
    answer(format!("Opening {} in Unreal {}. It takes a minute or more the first time (shaders).", shown(&p.file), e.version))
}

/// The built files under `dir`, four folders deep.
fn built(dir: &Path, depth: usize, extension: &str, out: &mut Vec<PathBuf>) {
    for name in entries(dir) {
        let path = dir.join(&name);
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if meta.is_dir() && depth < 4 {
            built(&path, depth + 1, extension, out);
        } else if meta.is_file() && name.to_ascii_lowercase().ends_with(extension) {
            out.push(path);
        }
    }
}

fn package(s: &Setup, programs: &mut dyn Programs, input: &Value) -> Result<Answer, String> {
    let p = need(s)?;
    let e = engine(s, &p.engine)?;
    let android = input.get("target").and_then(Value::as_str) == Some("android");
    let out = p.dir.join("Builds");
    fs::create_dir_all(s.logs).map_err(|e| e.to_string())?;
    let fixed = keep_editor_plugins_out_of_game(&p.dir).unwrap_or_default();
    let fixes = (s.preflight)(&p.dir, &e.path, if android { "android" } else { "windows" }).join("\n");
    let mut env = Vec::new();
    if android {
        let a = android_tools(s);
        let (Some(sdk), Some(ndk), Some(jdk)) = (&a.sdk, &a.ndk, &a.jdk) else {
            return answer(format!("Android tools are missing: SDK {}, NDK {}, JDK {}. Install Android Studio, or Unity's Android module, then try again.", or_missing(&a.sdk), or_missing(&a.ndk), or_missing(&a.jdk)));
        };
        for (names, path) in [(["ANDROID_HOME", "ANDROID_SDK_ROOT"].as_slice(), sdk), (&["NDKROOT", "NDK_ROOT"], ndk), (&["JAVA_HOME"], jdk)] {
            env.extend(names.iter().map(|n| (n.to_string(), shown(path))));
        }
    }
    let mut args = vec!["BuildCookRun".to_string(), format!("-project={}", shown(&p.file)), "-noP4".into(), format!("-platform={}", if android { "Android" } else { "Win64" })];
    if android {
        args.push("-cookflavor=ASTC".into());
    }
    args.extend(["-clientconfig=Development", "-build", "-cook", "-stage", "-pak", "-iostore", "-package", "-archive"].map(String::from));
    args.push(format!("-archivedirectory={}", shown(&out)));
    args.extend(["-unattended", "-utf8output"].map(String::from));
    let log = start_log(s, "unreal-package.log", &format!("> RunUAT {}", args.join(" ")))?;
    let key = format!("unreal-package:{}:{}", shown(&p.file), if android { "android" } else { "windows" });
    let r = programs.run(&Call { file: batch(e, "RunUAT.bat"), args, env, timeout: Duration::from_secs(3 * 3600), log: Some(log.clone()), key: Some(key) });
    let mut made = Vec::new();
    built(&out, 0, if android { ".apk" } else { ".exe" }, &mut made);
    if r.code != 0 || made.is_empty() {
        if is!(&r.out, "SDK license file not found|agree to (the )?license") {
            let sdk = android_tools(s).sdk.as_deref().map_or_else(|| "the SDK".to_string(), shown);
            return answer(format!("{}Packaging stopped: the Android SDK license is not accepted (no licenses file in {sdk}). Accepting a license is the user's decision: STOP and tell the user to accept it, either with the SDK's cmdline-tools\\…\\bin\\sdkmanager.bat --licenses (as administrator when the SDK is under Program Files) or in Unreal: Project Settings → Platforms → Android → Accept SDK License. Then package again. Never accept it yourself.", r.note));
        }
        let lines: Vec<&str> = r.out.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).filter(|l| is!(l, "{B}error{B}|failed|exception")).collect();
        let shown_errors = if lines.is_empty() { tail(&r.out, 60) } else { lines[lines.len().saturating_sub(40)..].join("\n") };
        return answer(format!("{}Packaging did NOT finish (exit {}). Full log: {}\n{}", r.note, r.code, shown(&log), cut(&shown_errors)));
    }
    let sizes: Vec<String> = made.iter().map(|f| format!("{} ({} MB)", shown(f), (fs::metadata(f).map_or(0, |m| m.len()) as f64 / 1_048_576.0).round())).collect();
    let line = |t: &str| if t.is_empty() { String::new() } else { format!("{t}\n") };
    let phone = if android { " To test it on the user's phone (USB debugging on), use android_run_on_phone with the .apk." } else { "" };
    answer(format!("{}{}{}Packaged: {}.{phone}", line(&fixed), line(&fixes), r.note, sizes.join(", ")))
}

fn plugins(s: &Setup, input: &Value) -> Result<Answer, String> {
    let p = s.project.and_then(|p| read_project(p).ok());
    let want = match input.get("engine") {
        None | Some(Value::Null) => p.as_ref().map_or_else(String::new, |p| p.engine.clone()),
        value => text(value),
    };
    let e = engine(s, &want).ok();
    let list = list_plugins(p.as_ref().map(|p| p.dir.as_path()), p.as_ref().map(|p| p.file.as_path()), e.map(|e| Path::new(&e.path)), p.is_some());
    let project = p.as_ref().map_or_else(|| "No project chosen".to_string(), |p| format!("Project {} (Unreal {})", shown(&p.file), p.engine));
    let engine_line = e.map_or_else(String::new, |e| format!("; engine {} at {}", e.version, e.path));
    let version = p.as_ref().map(|p| p.engine.as_str()).or_else(|| e.map(|e| e.version.as_str()));
    answer(format!("{project}{engine_line}.\n\n{}", describe_plugins(&list, version)))
}

fn port_plugin(s: &Setup, programs: &mut dyn Programs, input: &Value) -> Result<Answer, String> {
    let target = engine(s, &text(input.get("engine")))?;
    let p = s.project.and_then(|p| read_project(p).ok());
    let name = text(input.get("plugin")).trim().to_string();
    let base = Path::new(&name).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let own = Path::new(&name).join(format!("{base}.uplugin"));
    let mut found = if own.exists() { read_plugin(&own, "project") } else { None };
    if found.is_none() {
        for e in s.engines {
            let list = list_plugins(p.as_ref().map(|p| p.dir.as_path()), None, Some(Path::new(&e.path)), false);
            let same = |source: bool| list.iter().find(|x| x.name.to_lowercase() == name.to_lowercase() && (!source || x.has_source)).cloned();
            found = same(true).or(found).or_else(|| same(false));
            if found.as_ref().is_some_and(|f| f.has_source) {
                break;
            }
        }
    }
    let Some(found) = found else {
        return failure(format!("No plugin named {name} was found in the project or the engines' Fab/Marketplace folders. Call unreal_plugins to see the names."));
    };
    let version = &target.version;
    if !found.has_source {
        return answer(format!("{n} has no source (only built files), so it cannot be rebuilt for Unreal {version}. Tell the user to install its Unreal {version} build from Fab (Epic Games Launcher → Library → Fab Library → the plugin → Install to Engine {version}).", n = found.name));
    }
    let into_engine = input.get("install_to").and_then(Value::as_str) == Some("engine");
    if !into_engine && p.is_none() {
        return failure("No Unreal project is chosen: use unreal_use_project first, or install_to engine.".into());
    }
    let out = s.home.join(".kesher").join("unreal").join("_ported").join(format!("{}-{version}", found.name));
    if out.exists() {
        fs::remove_dir_all(&out).map_err(|e| e.to_string())?;
    }
    fs::create_dir_all(out.parent().unwrap_or(&out)).map_err(|e| e.to_string())?;
    let log = start_log(s, "unreal-port-plugin.log", &format!("> BuildPlugin {} for {version}", found.path))?;
    let source = Path::new(&found.path).join(format!("{}.uplugin", found.name));
    let args = vec!["BuildPlugin".to_string(), format!("-Plugin={}", shown(&source)), format!("-Package={}", shown(&out)), "-TargetPlatforms=Win64".into(), "-Rocket".into()];
    let r = programs.run(&Call { file: batch(target, "RunUAT.bat"), args, env: Vec::new(), timeout: Duration::from_secs(3600), log: Some(log.clone()), key: Some(format!("unreal-port:{}:{version}", found.path)) });
    if r.code != 0 || !out.join("Binaries").exists() {
        let errors = compile_errors(&r.out, 12);
        let why = if errors.is_empty() {
            cut(&tail(&r.out, 40))
        } else {
            format!("Compiler errors:\n{}\nThe source is {}: fix it there (unreal_write_source works only inside the project, so for a plugin outside it tell the user what to change), then run again.", errors.join("\n"), found.path)
        };
        return failure(format!("{}{} did not build for Unreal {version} (exit {}). Full log: {}\n{why}", r.note, found.name, r.code, shown(&log)));
    }
    let dest = match &p {
        Some(p) if !into_engine => p.dir.join("Plugins").join(&found.name),
        _ => Path::new(&target.path).join("Engine").join("Plugins").join("Marketplace").join(&found.name),
    };
    let backup = install_built_plugin(&out, &dest, !into_engine, s.stamp)?;
    let kept = backup.map_or_else(String::new, |b| format!(" The old one is kept in {}.", shown(&b)));
    answer(format!("{}{} was rebuilt for Unreal {version} and installed in {}.{kept} Open the project with Unreal {version} to use it.", r.note, found.name, shown(&dest)))
}

/// Runs one of this module's tools; `Err` is what the TypeScript throws.
pub fn build_tool(s: &Setup, programs: &mut dyn Programs, tool: &str, input: &Value) -> Result<Answer, String> {
    match tool {
        "unreal_status" => status(s, programs),
        "unreal_compile" => compile(s, programs),
        "unreal_python" => python(s, programs, input),
        "unreal_open_editor" => open_editor(s, programs),
        "unreal_package" => package(s, programs, input),
        "unreal_plugins" => plugins(s, input),
        "unreal_port_plugin" => port_plugin(s, programs, input),
        other => Err(format!("unknown tool {other}")),
    }
}
