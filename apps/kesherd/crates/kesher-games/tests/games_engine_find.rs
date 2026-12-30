//! Finding engines in made-up install trees.

use std::fs;
use std::path::{Path, PathBuf};

use kesher_games::engine_find::{godot_roots, unreal, UnrealPlaces};
use kesher_games::godot::find_godot;
#[cfg(unix)]
use kesher_games::headless::{run, Spawn};

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-engine-find-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// An engine folder with `RunUAT.bat`, as `findEngines` asks for.
fn engine(dir: &Path) -> String {
    write(&dir.join("Engine/Build/BatchFiles/RunUAT.bat"), "");
    dir.to_string_lossy().into_owned()
}

#[test]
fn unreal_engines_come_from_every_list_once_and_newest_first() {
    let root = temp("unreal");
    let (launched, manifest, listed, built) = (engine(&root.join("a")), engine(&root.join("b")), engine(&root.join("own").join("UE_5.3").join("UE_5.3")), engine(&root.join("src")));
    let quoted = |s: &str| s.replace('\\', "\\\\");
    let data = root.join("ProgramData");
    write(&data.join("Epic/UnrealEngineLauncher/LauncherInstalled.dat"), &format!(r#"{{"InstallationList":[{{"AppName":"UE_5.4","InstallLocation":"{}"}},{{"AppName":"UE_5.0","InstallLocation":"{}"}}]}}"#, quoted(&launched), quoted(&root.join("gone").to_string_lossy())));
    write(&data.join("Epic/EpicGamesLauncher/Data/Manifests/x.item"), &format!(r#"{{"AppName":"UE_5.6","InstallLocation":"{}"}}"#, quoted(&manifest)));
    write(&data.join("Epic/EpicGamesLauncher/Data/Manifests/y.txt"), &format!(r#"{{"AppName":"UE_9.9","InstallLocation":"{}"}}"#, quoted(&built)));
    let places = UnrealPlaces { program_data: data.to_string_lossy().into_owned(), local_app_data: root.join("Local"), program_files: root.join("pf").to_string_lossy().into_owned(), home: root.join("home").to_string_lossy().into_owned() };
    // The launcher's folder is named twice (again in the user's own folders): listed once.
    let extra = [root.join("own").to_string_lossy().into_owned()];
    let reg = |args: &[&str]| if args[1].starts_with("HKCU") { format!("    {{ABC}}    REG_SZ    {built}\r\n") } else { String::new() };
    // Only the made-up trees: the search also looks on the drives, where this computer may have real engines.
    let got: Vec<(String, String, bool)> = unreal(&places, &extra, &mut { reg }).into_iter().filter(|e| Path::new(&e.path).starts_with(&root)).map(|e| (e.version, e.path, e.source)).collect();
    let want = |v: &str, p: &str, s: bool| (v.to_string(), p.to_string(), s);
    assert_eq!(got, vec![want("5.6", &manifest, false), want("5.4", &launched, false), want("5.3", &listed, false), want("{ABC}", &built, true)]);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn godot_is_found_in_the_apps_folder_and_the_home_folder() {
    let root = temp("godot");
    let (app, home) = (root.join("app"), root.join("home"));
    write(&app.join("engines/godot/Godot_v4.3-stable_linux.x86_64"), "");
    write(&home.join("Downloads/Godot_v4.4-stable_mono/Godot_v4.4-stable_mono_win64.exe"), "");
    write(&home.join("Downloads/other/Godot_v9.0-stable_win64.exe"), "");
    let roots = godot_roots(&app, &home);
    assert!(roots.iter().all(|r| r.is_absolute()), "{roots:?}");
    // Only the made-up folders, not what this computer has.
    let found: Vec<(String, bool)> = find_godot(&roots[..3]).into_iter().map(|e| (e.version, e.csharp)).collect();
    assert_eq!(found, vec![("4.4".to_string(), true), ("4.3".to_string(), false)]);
    let _ = fs::remove_dir_all(root);
}

#[cfg(unix)]
#[test]
fn a_run_keeps_no_token_and_stops_in_time() {
    let sh = |script: &str, limit_ms: u64| {
        let args = vec!["-c".to_string(), script.to_string()];
        run(&Spawn { program: Path::new("/bin/sh"), args: &args, env: &[("KESHER_X", "y".to_string())], limit_ms, low_priority: true }, &|| false)
    };
    std::env::set_var("KESHERD_TOKEN", "secret-token");
    let ran = sh("echo \"[$KESHERD_TOKEN]$KESHER_X\"; echo bad >&2; exit 3", 30_000);
    assert_eq!((ran.code, ran.out.as_str(), ran.timed_out), (3, "[]y\n\nbad", false));
    // A program left behind holds the pipe: the run still ends.
    let started = std::time::Instant::now();
    assert_eq!(sh("sleep 20 & echo done", 30_000).out, "done");
    let slow = sh("exec sleep 20", 100);
    assert!(slow.timed_out && slow.code == 1);
    assert!(started.elapsed().as_secs() < 15);
    assert!(run(&Spawn { program: Path::new("/no/such"), args: &[], env: &[], limit_ms: 1000, low_priority: false }, &|| false).code == 1);
}
