//! Finding the game engines installed on this computer, as the app does (godot-bridge.ts `findGodot`,
//! unreal-install.ts `findEngines`, unity-hub.ts `findUnityEditors`): change them together. Read-only, and every place
//! looked in comes from this process's environment and the app's data folder, never from a request.

use std::fs;
use std::path::{Path, PathBuf};

use super::godot::{find_godot, Editor as Godot};
use super::unity_hub::{self, Places};
use super::unreal_install::{
    engine_parents, folder_engines, launcher_engines, logged_engines, manifest_engines, registered_engines, source_engines,
    usable_engines, Engine, REGISTERED_QUERY, SOURCE_QUERY,
};

/// Node's name of this system.
pub fn platform() -> &'static str {
    match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        _ => "linux",
    }
}

fn var(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// The home folder, as Node's `homedir` names it.
pub fn home() -> Option<PathBuf> {
    var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).filter(|h| !h.is_empty()).map(PathBuf::from)
}

/// Where Godot is looked for: KesherAI's own copy first, then the usual places.
pub fn godot_roots(app: &Path, home: &Path) -> Vec<PathBuf> {
    let mut roots = vec![app.join("engines").join("godot"), home.join("AppData").join("Local").join("Programs"), home.join("Downloads")];
    roots.extend(["C:\\Program Files\\Godot", "/usr/local/bin", "/Applications"].map(PathBuf::from));
    // A Windows path means nothing elsewhere, and must not be read from this process's working folder.
    roots.retain(|r| r.is_absolute());
    roots
}

/// The Godot editors installed, newest first.
pub fn godot(app: &Path) -> Vec<Godot> {
    home().map(|home| find_godot(&godot_roots(app, &home))).unwrap_or_default()
}

/// The Unity editors Unity Hub installed, or the user located, newest first.
pub fn unity() -> Vec<unity_hub::Editor> {
    let Some(home) = home() else { return Vec::new() };
    let places = Places { platform: platform(), home, app_data: var("APPDATA"), config_home: var("XDG_CONFIG_HOME"), program_files: var("ProgramFiles") };
    unity_hub::find_editors(&places)
}

/// The folders Unreal's engines are read from.
#[derive(Debug, Clone)]
pub struct UnrealPlaces {
    /// `ProgramData`: the launcher's own lists.
    pub program_data: String,
    /// `LOCALAPPDATA`: the launcher's logs.
    pub local_app_data: PathBuf,
    /// `ProgramFiles`.
    pub program_files: String,
    /// The home folder.
    pub home: String,
    /// The drives scanned for engine folders.
    pub drives: Vec<char>,
}

impl UnrealPlaces {
    /// This computer's, from the environment.
    pub fn here() -> Option<UnrealPlaces> {
        let home = home()?;
        Some(UnrealPlaces {
            program_data: var("ProgramData").unwrap_or_else(|| "C:\\ProgramData".into()),
            local_app_data: var("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData").join("Local")),
            program_files: var("ProgramFiles").unwrap_or_else(|| "C:\\Program Files".into()),
            home: home.to_string_lossy().into_owned(),
            drives: "CDEFGH".chars().collect(),
        })
    }
}

fn text(path: &Path) -> String {
    fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
}

/// The files of `dir` that `keep` picks, by name.
fn files(dir: &Path, keep: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    let mut names: Vec<String> = fs::read_dir(dir).map(|d| d.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect()).unwrap_or_default();
    names.retain(|n| keep(n));
    names.sort();
    names.iter().map(|n| dir.join(n)).collect()
}

fn launcher_log(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    low.starts_with("epicgameslauncher") && low.ends_with(".log")
}

/// Every Unreal engine found, newest first, each folder once. `reg` answers a `reg query` with its output (empty when
/// it cannot); `extra` are the folders the user pointed to.
pub fn unreal(places: &UnrealPlaces, extra: &[String], reg: &mut dyn FnMut(&[&str]) -> String) -> Vec<Engine> {
    let epic = Path::new(&places.program_data).join("Epic");
    let mut found = launcher_engines(&text(&epic.join("UnrealEngineLauncher").join("LauncherInstalled.dat")));
    let manifests = files(&epic.join("EpicGamesLauncher").join("Data").join("Manifests"), |n| n.ends_with(".item"));
    found.extend(manifest_engines(&manifests.iter().map(|f| text(f)).collect::<Vec<_>>()));
    let logs = files(&places.local_app_data.join("EpicGamesLauncher").join("Saved").join("Logs"), launcher_log);
    found.extend(logged_engines(&logs.iter().map(|f| text(f)).collect::<Vec<_>>().join("\n")));
    found.extend(registered_engines(&reg(&REGISTERED_QUERY)));
    found.extend(folder_engines(&engine_parents(&places.program_files, &places.home, &places.drives, extra)));
    found.extend(source_engines(&reg(&SOURCE_QUERY)));
    usable_engines(found)
}

/// Windows' own `reg.exe`, by its full path.
fn reg_query(args: &[&str]) -> String {
    let root = var("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let program = Path::new(&root).join("System32").join("reg.exe");
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let run = super::headless::Spawn { program: &program, args: &args, env: &[], limit_ms: 15_000, low_priority: false };
    super::headless::run(&run, &|| false).out
}

/// The engines on this computer. As the app, only Windows is looked at.
pub fn unreal_here() -> Vec<Engine> {
    match UnrealPlaces::here() {
        Some(places) if cfg!(windows) => unreal(&places, &[], &mut reg_query),
        _ => Vec::new(),
    }
}
