//! Gameplay tests with the Unreal editor closed, and project recovery for older Bridge plugins.

use std::fs;
use std::path::{Path, PathBuf};

use kesher_base::json::Value;
use kesher_core::guard;

use super::engine_find;
use super::engine_run::unreal_command;
use super::godot::Ran;
use super::headless::{self, Spawn};
use super::projects::GameProject;
use super::unreal_install::{editor_exe, read_project, Engine};
use super::unreal_tools::engine_for;

/// A gameplay runner installed by the bridge. A mutable borrow keeps calls to it sequential.
pub type Play<'a> = dyn FnMut(&Path, &Value) -> Result<Value, String> + 'a;

/// Whether the bridge has a runner and its last project still exists.
pub fn can_play_headless(runner: Option<&Play<'_>>, file: Option<&Path>) -> bool {
    runner.is_some() && file.is_some_and(Path::exists)
}

/// Runs the saved plan on an explicit project, as used by night builds.
pub fn play_headless_for(runner: Option<&mut Play<'_>>, file: &Path, plan: &Value) -> Result<Value, String> {
    let runner = runner.filter(|_| file.exists()).ok_or("Gameplay tests cannot run with Unreal closed here.")?;
    runner(file, plan)
}

/// Runs a plan on the bridge's last project, after its metadata has been loaded.
pub fn play_headless(runner: Option<&mut Play<'_>>, file: Option<&Path>, editor: &str, plan: &Value) -> Result<Value, String> {
    match (runner, file.filter(|f| f.exists())) {
        (Some(run), Some(file)) => run(file, plan),
        _ => Err(format!("The {editor} is closed and KesherAI does not know the project yet: open it once with the KesherAI Bridge plugin.")),
    }
}

/// Runs the gameplay test with the engines installed here and the shared headless launcher.
pub fn run_play_test_here(file: &Path, plan: &Value, cancelled: &dyn Fn() -> bool) -> Result<Value, String> {
    let platform = engine_find::platform();
    run_play_test(file, plan, &engine_find::unreal_here(), platform, |file| {
        let (program, args, limit_ms): (&str, &[&str], u64) = if platform == "win32" {
            ("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command",
                "Get-CimInstance Win32_Process -Filter \"Name='UnrealEditor.exe' OR Name='UE4Editor.exe'\" | ForEach-Object { $_.CommandLine }"], 15_000)
        } else {
            ("ps", &["-eo", "args"], 10_000)
        };
        let args: Vec<_> = args.iter().map(|arg| (*arg).to_owned()).collect();
        let ran = headless::run(&Spawn { program: Path::new(program), args: &args, env: &[], limit_ms, low_priority: false }, cancelled);
        editor_open_on(file, &ran.out)
    }, |spawn| headless::run(spawn, cancelled))
}

/// Applies the TypeScript editor-open check to the process command lines.
pub fn editor_open_on(file: &Path, processes: &str) -> bool {
    let name = file.to_string_lossy();
    let name = name.rsplit(['/', '\\']).next().unwrap_or_default().to_lowercase();
    processes.lines().any(|line| {
        let line = line.to_lowercase();
        line.contains(&name) && line.match_indices("unrealeditor").any(|(start, word)| !line[start + word.len()..].starts_with("-cmd"))
    })
}

/// Runs the plugin's automation test with the specified engine catalog, editor-open check and process runner.
/// The caller can pass the shared headless process runner or supply the result of its own engine run.
pub fn run_play_test(
    file: &Path,
    plan: &Value,
    engines: &[Engine],
    platform: &str,
    editor_open: impl FnOnce(&Path) -> bool,
    run: impl FnOnce(&Spawn<'_>) -> Ran,
) -> Result<Value, String> {
    let project = read_project(file)?;
    let engine = engine_for(engines, &project.engine)
        .ok_or_else(|| format!("Unreal {} is not installed on this computer.", project.engine))?;
    if editor_open(&project.file) {
        return Err("Unreal is open on this project but the KesherAI Bridge plugin is not connected.".into());
    }

    let saved = project.dir.join("Saved");
    let folder = saved.join("KesherAI");
    let request = folder.join("play-test-request.json");
    let response = folder.join("play-test-response.json");
    for path in [&saved, &folder, &request] {
        if (path.exists() || path.is_symlink()) && !guard::derived(&project.dir, path) {
            return Err("The Unreal play test path leads outside the project.".into());
        }
    }
    io(fs::create_dir_all(&folder))?;
    match fs::remove_file(&response) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        result => io(result)?,
    }
    io(fs::write(&request, plan.write()))?;

    let ran = if let Some(command) = unreal_command(engines, &project.file, true, platform) {
        run(&Spawn {
            program: &command.program,
            args: &command.args,
            env: &command.env,
            limit_ms: command.limit_ms,
            low_priority: command.low_priority,
        })
    } else if !editor_exe(Path::new(&engine.path), true, platform).is_file() {
        Ran { code: -1, out: String::new(), timed_out: false }
    } else {
        return Err("The Unreal play test path leads outside the project.".into());
    };

    if guard::derived(&project.dir, &response) {
        let text = fs::read(&response).unwrap_or_default();
        if !text.is_empty() {
            return Value::parse(&String::from_utf8_lossy(&text)).ok_or_else(|| "The Unreal play test response is not valid JSON.".into());
        }
    }
    Err(play_error(&ran))
}

fn io<T>(result: std::io::Result<T>) -> Result<T, String> {
    result.map_err(|error| error.to_string())
}

fn play_error(ran: &Ran) -> String {
    let lower = ran.out.to_ascii_lowercase();
    if lower.contains("no automation tests matched") || lower.contains("kesherai.playtest") {
        return "The KesherAI Bridge plugin in this project cannot run gameplay tests with Unreal closed yet: update it to 0.1.25 or newer from the Unreal page.".into();
    }
    let mut errors: Vec<_> = ran.out.rsplit('\n').enumerate()
        .map(|(i, line)| if i == 0 { line } else { line.strip_suffix('\r').unwrap_or(line) })
        .filter(|line| line.to_ascii_lowercase().contains("error")).take(5).collect();
    if errors.is_empty() {
        return format!("The headless Unreal editor stopped (exit {}).", ran.code);
    }
    errors.reverse();
    errors.join("\n")
}

fn is_uproject(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".uproject")
}

/// Finds the first Unreal project with the saved name and takes its first .uproject directory entry.
pub fn find_uproject(name: &str, projects: &[GameProject]) -> Option<PathBuf> {
    let name = name.to_lowercase();
    let project = projects.iter().find(|p| p.kind == "unreal" && p.name.to_lowercase() == name)?;
    // Node's readdir returns names in alphabetical order, including directories.
    fs::read_dir(&project.path).ok()?.filter_map(Result::ok)
        .filter(|e| is_uproject(&e.file_name().to_string_lossy()))
        .min_by_key(|e| e.file_name())
        .map(|e| e.path())
}

/// Reads the saved project file. For legacy Unreal metadata, discovers and saves the missing path.
pub fn recover_last_project_file(last_json: &Path, editor: &str, projects: impl FnOnce() -> Vec<GameProject>) -> Option<PathBuf> {
    let meta = Value::parse(&fs::read_to_string(last_json).ok()?)?;
    if let Some(file) = meta.get("projectFile").and_then(Value::as_str).filter(|f| is_uproject(f)) {
        return Some(PathBuf::from(file));
    }
    let name = meta.get("last").and_then(Value::as_str).filter(|last| !last.is_empty())?;
    if !editor.to_ascii_lowercase().contains("unreal") {
        return None;
    }
    let file = find_uproject(name, &projects())?;
    let value = Value::Obj(vec![
        ("last".into(), Value::text(name)),
        ("projectFile".into(), Value::text(file.to_string_lossy().as_ref())),
    ]);
    let _ = fs::write(last_json, value.write());
    Some(file)
}
