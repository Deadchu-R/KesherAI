//! Gameplay tests with Unreal closed and project recovery for older bridges.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use kesher_base::json::Value;
use kesher_core::engines::js::normal;
use kesher_core::guard;

use super::engine_run::unreal_command;
use super::godot::Ran;
use super::headless::Spawn;
use super::projects::GameProject;
use super::unreal_install::{read_project, Engine};
use super::unreal_tools::engine_for;

const PLAY_UNAVAILABLE: &str = "Gameplay tests cannot run with Unreal closed here.";
const EDITOR_OPEN: &str = "Unreal is open on this project but the KesherAI Bridge plugin is not connected.";
const UPDATE_PLUGIN: &str = "The KesherAI Bridge plugin in this project cannot run gameplay tests with Unreal closed yet: update it to 0.1.25 or newer from the Unreal page.";
static PLAY_RUN: Mutex<()> = Mutex::new(());

fn is_uproject(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".uproject")
}

/// Reads the last project's file, finding and saving it by name for an older Unreal plugin.
/// Discovery is only needed when the saved metadata lacks a project file.
pub fn last_project_file(dir: &Path, editor: &str, discover: impl FnOnce() -> Vec<GameProject>) -> Option<PathBuf> {
    let path = dir.join("last.json");
    let meta = Value::parse(&String::from_utf8_lossy(&fs::read(&path).ok()?))?;
    if let Some(file) = meta.get("projectFile").and_then(Value::as_str).filter(|file| is_uproject(file)) {
        return Some(PathBuf::from(file));
    }
    let name = meta.get("last").and_then(Value::as_str).filter(|name| !name.is_empty())?;
    if !editor.to_ascii_lowercase().contains("unreal") {
        return None;
    }
    let lower = name.to_lowercase();
    let project = discover().into_iter().find(|p| p.kind == "unreal" && p.name.to_lowercase() == lower)?;
    let file = fs::read_dir(project.path).ok()?.filter_map(Result::ok)
        .filter(|entry| is_uproject(&entry.file_name().to_string_lossy()))
        .min_by_key(fs::DirEntry::file_name)?.path();
    let updated = Value::Obj(vec![
        ("last".into(), Value::text(name)),
        ("projectFile".into(), Value::text(file.to_string_lossy())),
    ]);
    let _ = fs::write(path, updated.write());
    Some(file)
}

/// The bridge's configured runner for an already checked plan.
pub type Play<'a> = dyn FnMut(&Path, &Value) -> Result<Value, String> + 'a;

/// Whether play is configured and the bridge's last project still exists.
pub fn can_play_headless(file: Option<&Path>, runner: Option<&mut Play<'_>>) -> bool {
    runner.is_some() && file.is_some_and(Path::exists)
}

/// Plays in the last project, once the caller has resolved its saved metadata.
pub fn play_headless(editor: &str, file: Option<&Path>, plan: &Value, runner: Option<&mut Play<'_>>) -> Result<Value, String> {
    let (Some(file), Some(run)) = (file.filter(|file| file.exists()), runner) else {
        return Err(format!("The {editor} is closed and KesherAI does not know the project yet: open it once with the KesherAI Bridge plugin."));
    };
    run(file, plan)
}

/// Plays in an explicitly chosen project, as used by night-build smoke tests.
pub fn play_headless_for(file: &Path, plan: &Value, runner: Option<&mut Play<'_>>) -> Result<Value, String> {
    let Some(run) = runner.filter(|_| file.exists()) else { return Err(PLAY_UNAVAILABLE.into()) };
    run(file, plan)
}

fn editor_open_on(file: &Path, platform: &str, run: &mut dyn FnMut(&Spawn<'_>) -> Ran) -> bool {
    let Some(name) = file.file_name() else { return false };
    let name = name.to_string_lossy().to_lowercase();
    let (program, args, limit_ms): (_, &[&str], _) = if platform == "win32" {
        ("powershell.exe", &[
            "-NoProfile", "-NonInteractive", "-Command",
            "Get-CimInstance Win32_Process -Filter \"Name='UnrealEditor.exe' OR Name='UE4Editor.exe'\" | ForEach-Object { $_.CommandLine }",
        ], 15_000)
    } else {
        ("ps", &["-eo", "args"], 10_000)
    };
    let args: Vec<_> = args.iter().map(|arg| arg.to_string()).collect();
    let result = run(&Spawn { program: Path::new(program), args: &args, env: &[], limit_ms, low_priority: false });
    result.out.lines().any(|line| {
        let line = line.to_lowercase();
        line.contains(&name) && line.match_indices("unrealeditor")
            .any(|(i, editor)| !line[i + editor.len()..].starts_with("-cmd"))
    })
}

fn stopped(ran: &Ran) -> String {
    let lower = ran.out.to_ascii_lowercase();
    if lower.contains("no automation tests matched") || lower.contains("kesherai.playtest") {
        return UPDATE_PLUGIN.into();
    }
    let lines: Vec<_> = ran.out.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line))
        .filter(|line| line.to_ascii_lowercase().contains("error")).collect();
    if lines.is_empty() {
        format!("The headless Unreal editor stopped (exit {}).", ran.code)
    } else {
        lines[lines.len().saturating_sub(5)..].join("\n")
    }
}

/// Writes the checked plan, runs Unreal automation and reads the plugin's response.
/// The caller supplies discovered engines and a process runner such as `headless::run`.
pub fn run_play_test(
    file: &Path,
    plan: &Value,
    engines: &[Engine],
    platform: &str,
    mut run: impl FnMut(&Spawn<'_>) -> Ran,
) -> Result<Value, String> {
    // The editor and plugin reuse the same request and response paths.
    let _serial = PLAY_RUN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let project = read_project(file)?;
    if engine_for(engines, &project.engine).is_none() {
        return Err(format!("Unreal {} is not installed on this computer.", project.engine));
    }
    if editor_open_on(&project.file, platform, &mut run) {
        return Err(EDITOR_OPEN.into());
    }
    let saved = project.dir.join("Saved");
    let folder = saved.join("KesherAI");
    let request = folder.join("play-test-request.json");
    let response = folder.join("play-test-response.json");
    // Check the parents before mkdir or write can follow a link out of the project.
    for dir in [&saved, &folder] {
        if fs::symlink_metadata(dir).is_ok() && !guard::derived(&project.dir, dir) {
            return Err(PLAY_UNAVAILABLE.into());
        }
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    if request.is_symlink() {
        return Err(PLAY_UNAVAILABLE.into());
    }
    match fs::remove_file(&response) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    fs::write(request, normal(plan).write()).map_err(|e| e.to_string())?;
    let command = unreal_command(engines, &project.file, true, platform).ok_or(PLAY_UNAVAILABLE)?;
    let ran = run(&Spawn {
        program: &command.program,
        args: &command.args,
        env: &command.env,
        limit_ms: command.limit_ms,
        low_priority: command.low_priority,
    });
    let text = if !response.is_symlink() && guard::derived(&project.dir, &response) {
        fs::read(response).unwrap_or_default()
    } else {
        Vec::new()
    };
    if text.is_empty() {
        return Err(stopped(&ran));
    }
    Value::parse(&String::from_utf8_lossy(&text)).map(|value| normal(&value))
        .ok_or_else(|| "The gameplay test response is not valid JSON.".into())
}
