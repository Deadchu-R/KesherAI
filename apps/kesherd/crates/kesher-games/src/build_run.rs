//! A game build of `POST /v1/runs` (K68): Unity's CLI `build` (the web build and the night build) and Godot's web
//! export, with the arguments of web-builds.ts and night-build-runners.ts: change them together. The request names the
//! project, the target and where the build goes (checked by `guard` before); kesherd finds the program and builds the
//! whole command line. Who may start a build, when (the night queue and its idle check) and what is made of the result
//! stay the app's.
//!
//! As the engine runs ([`super::engine_run`]): `{"started": false}` when nothing was started, so the app may build
//! itself; with `true` it must not. A project's target that is already building is refused (409).

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use super::engine_find;
use super::engine_run::{answer, Command};
use super::headless::{self, Spawn};
use super::web_builds::{godot_web_export_args, godot_web_preset, unity_web_build_args};
use kesher_core::guard;
use kesher_core::json::Value;

/// The most of a build's output that is answered, in bytes: what the night build keeps in its log.
const ANSWERED: usize = 2 * 1024 * 1024;
/// The time limits of the app's own runs.
const UNITY_LIMIT_MS: u64 = 3_700_000;
const GODOT_LIMIT_MS: u64 = 1_800_000;

/// What to build.
#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    project: PathBuf,
    /// Unity's build target (`WebGL`, `StandaloneWindows64`, `Android`); `None` for Godot's web export.
    unity: Option<&'static str>,
    out: PathBuf,
}

/// The project and target being built now.
static BUILDING: Mutex<Vec<(PathBuf, Option<&str>)>> = Mutex::new(Vec::new());

/// The one turn to build a project's target, given back when dropped.
#[derive(Debug)]
pub struct Turn((PathBuf, Option<&'static str>));

impl Drop for Turn {
    fn drop(&mut self) {
        BUILDING.lock().unwrap_or_else(PoisonError::into_inner).retain(|k| *k != self.0);
    }
}

/// `None` while this project's target is already building.
pub fn claim(job: &Job) -> Option<Turn> {
    let key = (fs::canonicalize(&job.project).unwrap_or_else(|_| job.project.clone()), job.unity);
    let mut building = BUILDING.lock().unwrap_or_else(PoisonError::into_inner);
    if building.contains(&key) {
        return None;
    }
    building.push(key.clone());
    Some(Turn(key))
}

fn full(body: &Value, key: &str) -> Option<PathBuf> {
    let path = PathBuf::from(body.get(key)?.as_str()?);
    (path.is_absolute() && !path.components().any(|c| c == Component::ParentDir)).then_some(path)
}

/// A night build's file: `<name>.<extension>`, the name as the app cleans it.
fn built_file(out: &Path, extension: &str) -> bool {
    let name = out.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(extension)?.strip_suffix('.'));
    name.is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || "_ -".contains(c)))
}

/// Reads a `game-build` request.
pub fn parse(body: &Value) -> Result<Job, &'static str> {
    let project = full(body, "project").ok_or("project is a full path")?;
    let out = full(body, "out").ok_or("out is a full path")?;
    let target = body.get("target").and_then(Value::as_str);
    let unity = match body.get("engine").and_then(Value::as_str) {
        Some("godot") => None,
        Some("unity") => Some(match target {
            Some("WebGL") => "WebGL",
            Some("StandaloneWindows64") => "StandaloneWindows64",
            Some("Android") => "Android",
            _ => return Err("target is WebGL, StandaloneWindows64 or Android"),
        }),
        _ => return Err("engine is unity or godot"),
    };
    let marker = if unity.is_some() { "ProjectSettings" } else { "project.godot" };
    if !guard::derived(&project, &project.join(marker)) {
        return Err("that folder is not a project of this engine");
    }
    let out_fits = match unity {
        Some("StandaloneWindows64") => built_file(&out, "exe"),
        Some("Android") => built_file(&out, "apk"),
        // A web build goes into the project's own Builds/Web.
        _ => out == project.join("Builds").join("Web"),
    };
    if !out_fits {
        return Err("out is not where this build goes");
    }
    Ok(Job { project, unity, out })
}

/// The `PATH` the app gives Unity's CLI: the places its installer uses before (Windows: after) this process's own.
fn unity_path(windows: bool, var: &dyn Fn(&str) -> Option<String>) -> String {
    let base = var("PATH").unwrap_or_default();
    if !windows {
        let home = PathBuf::from(var("HOME").unwrap_or_default());
        let own = [".local", ".unity"].map(|d| home.join(d).join("bin").to_string_lossy().into_owned());
        return format!("{}:{}:{base}", own[0], own[1]);
    }
    let own = [var("UNITY_CLI_HOME").map(|d| format!("{d}\\bin")), var("LOCALAPPDATA").map(|d| format!("{d}\\Unity\\bin"))];
    std::iter::once(base).chain(own.into_iter().flatten()).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(";")
}

/// The first `unity` program on that `PATH`; relative entries are skipped, so a project cannot supply one.
fn unity_program(path: &str, windows: bool) -> Option<PathBuf> {
    let (split, name) = if windows { (';', "unity.exe") } else { (':', "unity") };
    path.split(split).map(Path::new).filter(|d| d.is_absolute()).map(|d| d.join(name)).find(|p| p.is_file())
}

/// Whether the deepest part of the web folder that exists is still inside the project (no link leads out).
fn stays_inside(project: &Path, out: &Path) -> bool {
    out.ancestors().find(|a| fs::symlink_metadata(a).is_ok()).is_some_and(|there| guard::derived(project, there))
}

fn command(job: &Job, app: &Path) -> Option<Command> {
    let (project, out) = (job.project.to_string_lossy(), job.out.to_string_lossy());
    let web = matches!(job.unity, None | Some("WebGL"));
    if web && !stays_inside(&job.project, &job.out) {
        return None;
    }
    let Some(target) = job.unity else {
        let preset = godot_web_preset(&fs::read_to_string(job.project.join("export_presets.cfg")).ok()?)?;
        let program = engine_find::godot(app).first()?.path.clone();
        fs::create_dir_all(&job.out).ok()?;
        return Some(Command { program, args: godot_web_export_args(&project, &out, &preset), env: Vec::new(), limit_ms: GODOT_LIMIT_MS, low_priority: false });
    };
    let windows = cfg!(windows);
    let path = unity_path(windows, &|name| std::env::var(name).ok());
    let program = unity_program(&path, windows)?;
    let mut build = unity_web_build_args(&project, &out);
    build[3] = target.to_string();
    let mut args = vec!["--no-banner".to_string(), "--non-interactive".to_string()];
    args.extend(build);
    let env = vec![("PATH", path), ("UNITY_NO_AGENT_HINTS", "1".to_string()), ("UNITY_NO_UPDATE_CHECK", "1".to_string())];
    Some(Command { program, args, env, limit_ms: UNITY_LIMIT_MS, low_priority: false })
}

/// Runs a build to its end. `app` is the app's data folder.
pub fn run(job: &Job, app: &Path, cancelled: &dyn Fn() -> bool) -> Value {
    let ran = command(job, app).filter(|_| !cancelled()).map(|c| {
        headless::run(&Spawn { program: &c.program, args: &c.args, env: &c.env, limit_ms: c.limit_ms, low_priority: c.low_priority }, cancelled)
    });
    answer(ran, ANSWERED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_build_names_its_project_target_and_place() {
        let dir = std::env::temp_dir().join(format!("kesher-build-run-{}", std::process::id()));
        fs::create_dir_all(dir.join("ProjectSettings")).unwrap();
        let body = |engine: &str, target: &str, out: &Path| {
            Value::Obj(vec![
                ("engine".into(), Value::text(engine)),
                ("target".into(), Value::text(target)),
                ("project".into(), Value::text(dir.to_string_lossy())),
                ("out".into(), Value::text(out.to_string_lossy())),
            ])
        };
        let web = dir.join("Builds").join("Web");
        let job = parse(&body("unity", "WebGL", &web)).unwrap();
        assert!(parse(&body("unity", "StandaloneWindows64", &dir.join("My game.exe"))).is_ok());
        for (engine, target, out) in [("unreal", "WebGL", web.clone()), ("unity", "iOS", web.clone()), ("unity", "WebGL", dir.join("Assets")), ("unity", "Android", dir.join("x.exe")), ("unity", "Android", dir.join("..").join("x.apk")), ("godot", "", web)] {
            assert!(parse(&body(engine, target, &out)).is_err(), "{engine} {target} {out:?}");
        }
        let turn = claim(&job).unwrap();
        assert!(claim(&job).is_none(), "one build of a target at a time");
        drop(turn);
        assert!(claim(&job).is_some());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn unity_is_looked_for_where_the_app_looks() {
        let var = |name: &str| [("HOME", "/h"), ("PATH", "/usr/bin"), ("LOCALAPPDATA", "C:\\l")].iter().find(|v| v.0 == name).map(|v| v.1.to_string());
        if !cfg!(windows) {
            assert_eq!(unity_path(false, &var), "/h/.local/bin:/h/.unity/bin:/usr/bin");
        }
        assert_eq!(unity_path(true, &var), "/usr/bin;C:\\l\\Unity\\bin");
        assert_eq!(unity_program("bin:.", false), None);
    }
}
