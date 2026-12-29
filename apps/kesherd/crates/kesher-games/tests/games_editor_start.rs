//! GE5.1: opening a made-up Godot project starts a fake editor program with the TypeScript's arguments.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::{Duration, Instant};

use kesher_games::editor_start::start;
use kesher_games::godot::Editor;
use kesher_games::godot_link::GodotLink;

#[test]
fn the_editor_is_started_with_the_project() {
    let root = std::env::temp_dir().join(format!("kesher-editor-start-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let (game, bin) = (root.join("game"), root.join("bin"));
    fs::create_dir_all(&game).unwrap();
    fs::create_dir_all(&bin).unwrap();
    fs::write(game.join("project.godot"), "config_version=5\n").unwrap();
    let program = bin.join("fake-godot");
    let seen = root.join("seen");
    fs::write(&program, format!("#!/bin/sh\npwd > '{0}.tmp'\nprintf '%s\\n' \"$@\" >> '{0}.tmp'\nmv '{0}.tmp' '{0}'\n", seen.display())).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();

    let link = GodotLink::new(Box::new(|| "id".into()), Box::new(|| "now".into()));
    let editors = [Editor { path: program.clone(), csharp: false, version: "4.4".into() }];
    let mut started = Err("not asked".to_string());
    let file = game.join("project.godot").to_string_lossy().into_owned();
    link.open_project(&file, false, &editors, &mut |path, args, folder| started = start(path, args, folder)).unwrap();
    // A script just written can be briefly "busy" when another test's process holds it.
    assert_eq!(started, Ok(()));
    let end = Instant::now() + Duration::from_secs(10);
    while !seen.exists() && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(20));
    }
    let want = format!("{}\n--editor\n--path\n{}\n", fs::canonicalize(&bin).unwrap().display(), game.display());
    assert_eq!(fs::read_to_string(&seen).unwrap(), want);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_program_is_only_started_by_its_full_path() {
    assert!(start(Path::new("sh"), &[], Path::new("/")).is_err());
    assert!(start(Path::new("/no/such/editor"), &[], Path::new("/")).is_err());
}
