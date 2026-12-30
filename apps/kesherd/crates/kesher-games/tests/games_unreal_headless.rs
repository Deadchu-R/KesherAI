//! Headless gameplay parity with TypeScript, using only made-up projects and a fake process.

use std::fs;
use std::path::{Path, PathBuf};

use kesher_base::json::Value;
use kesher_games::godot::Ran;
use kesher_games::projects::GameProject;
use kesher_games::unreal_headless::{
    can_play_headless, editor_open_on, find_uproject, play_headless, play_headless_for,
    recover_last_project_file, run_play_test,
};
use kesher_games::unreal_install::Engine;

fn scratch(name: &str) -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(4).unwrap()
        .join(".kesher-tmp").join(format!("unreal-headless-{name}-{}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    root
}

fn one_field(name: &str, value: Value) -> String {
    Value::Obj(vec![(name.into(), value)]).write()
}

#[test]
fn same_automation_protocol_as_typescript() {
    let root = scratch("play");
    let file = root.join("משחק עם רווח.uproject");
    fs::write(&file, r#"{"EngineAssociation":"5.4"}"#).unwrap();
    let folder = root.join("Saved").join("KesherAI");
    fs::create_dir_all(&folder).unwrap();
    let request = folder.join("play-test-request.json");
    let response = folder.join("play-test-response.json");
    let program = root.join("Engine").join("Binaries").join("Linux").join("UnrealEditor-Cmd");
    fs::create_dir_all(program.parent().unwrap()).unwrap();
    fs::write(&program, "").unwrap();
    let engines = [Engine { version: "5.4".into(), path: root.to_string_lossy().into_owned(), source: false }];

    let golden = include_str!("../../kesher-core/tests/fixtures/games-unreal-headless.jsonl");
    for line in golden.lines() {
        let case = Value::parse(line).unwrap();
        let input = case.get("input").unwrap();
        let enabled = |key| input.get(key) == Some(&Value::Bool(true));
        let catalog = if enabled("noEngine") { &[][..] } else { &engines[..] };
        fs::write(&response, r#"{"stale":true}"#).unwrap();
        let mut called = false;
        let result = run_play_test(&file, case.get("plan").unwrap(), catalog, "linux", |opened| {
            assert_eq!(opened, file);
            enabled("open")
        }, |spawn| {
            called = true;
            let expected = case.get("call").unwrap();
            assert_eq!(spawn.program, program);
            assert_eq!(Path::new(&spawn.args[0]), file);
            let args = std::iter::once(Value::text(file.file_name().unwrap().to_str().unwrap()))
                .chain(spawn.args[1..].iter().map(Value::text))
                .collect();
            assert_eq!(expected.get("args"), Some(&Value::Arr(args)));
            assert_eq!(spawn.env, [
                ("KESHER_PLAYTEST_REQUEST", request.to_string_lossy().into_owned()),
                ("KESHER_PLAYTEST_RESPONSE", response.to_string_lossy().into_owned()),
            ]);
            assert_eq!(expected.get("request").and_then(Value::as_str), request.file_name().unwrap().to_str());
            assert_eq!(expected.get("response").and_then(Value::as_str), response.file_name().unwrap().to_str());
            assert_eq!(expected.get("timeoutMs"), Some(&Value::number(spawn.limit_ms as f64)));
            assert_eq!(expected.get("lowPriority"), Some(&Value::Bool(spawn.low_priority)));
            assert_eq!(expected.get("plan").and_then(Value::as_str), Some(fs::read_to_string(&request).unwrap().as_str()));
            assert!(!response.exists());
            if let Some(reply) = input.get("reply") {
                fs::write(&response, reply.write()).unwrap();
            }
            Ran {
                code: input.get("code").and_then(Value::as_f64).unwrap() as i32,
                out: input.get("out").and_then(Value::as_str).unwrap_or("").into(),
                timed_out: false,
            }
        });
        assert_eq!(called, case.get("call").is_some());
        let result = match result {
            Ok(reply) => one_field("reply", reply),
            Err(error) => one_field("error", Value::text(&error)),
        };
        assert_eq!(result, case.get("result").unwrap().write());
    }
    fs::remove_dir_all(root).unwrap();
}

fn game(kind: &'static str, name: &str, path: &Path) -> GameProject {
    GameProject { kind, name: name.to_owned(), path: path.to_owned(), engine: None }
}

#[test]
fn old_metadata_uses_the_first_unreal_name_match_and_caches_its_path() {
    let root = scratch("legacy");
    let file = root.join("דלת.UPROJECT");
    let meta = root.join("last.json");
    fs::write(&file, "not parsed during discovery").unwrap();
    let projects = [
        game("unity", "BEIT בית", &root.join("ignored")),
        game("unreal", "other", &root.join("other")),
        game("unreal", "Beit בית", &root),
        game("unreal", "Beit בית", &root.join("duplicate")),
    ];

    assert_eq!(find_uproject("bEIT בית", &projects), Some(file.clone()));
    assert_eq!(find_uproject("other", &projects), None);
    assert_eq!(find_uproject("missing", &projects), None);
    fs::write(&meta, r#"{"last":"bEIT בית","projectFile":"other.txt"}"#).unwrap();
    assert_eq!(recover_last_project_file(&meta, "Unity", || panic!("Unity does not discover Unreal projects")), None);
    assert_eq!(recover_last_project_file(&meta, "Unreal", || projects.to_vec()), Some(file.clone()));
    let expected = Value::Obj(vec![
        ("last".into(), Value::text("bEIT בית")),
        ("projectFile".into(), Value::text(file.to_str().unwrap())),
    ]);
    assert_eq!(fs::read_to_string(&meta).unwrap(), expected.write());
    fs::remove_file(&file).unwrap();
    assert_eq!(recover_last_project_file(&meta, "Unreal", || panic!("stored paths are kept")), Some(file));
    fs::write(&meta, r#"{"last":""}"#).unwrap();
    assert_eq!(recover_last_project_file(&meta, "Unreal", || panic!("empty project name")), None);
    fs::write(&meta, "{").unwrap();
    assert_eq!(recover_last_project_file(&meta, "Unreal", Vec::new), None);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn bridge_checks_runner_and_project_and_can_retry_after_an_error() {
    let root = scratch("bridge");
    let file = root.join("Game.uproject");
    fs::write(&file, "{}").unwrap();
    let plan = Value::Null;
    let mut attempts = 0;
    let mut run = |path: &Path, given: &Value| {
        assert_eq!(path, file);
        assert_eq!(given, &plan);
        attempts += 1;
        if attempts == 1 { Err("failed".into()) } else { Ok(Value::Bool(true)) }
    };
    assert!(!can_play_headless(None, Some(&file)));
    assert!(!can_play_headless(Some(&run), None));
    assert!(can_play_headless(Some(&run), Some(&file)));
    assert_eq!(play_headless_for(None, &file, &plan).unwrap_err(), "Gameplay tests cannot run with Unreal closed here.");
    assert_eq!(play_headless(None, Some(&file), "Unreal", &plan).unwrap_err(), "The Unreal is closed and KesherAI does not know the project yet: open it once with the KesherAI Bridge plugin.");
    assert_eq!(play_headless_for(Some(&mut run), &file, &plan).unwrap_err(), "failed");
    assert_eq!(play_headless(Some(&mut run), Some(&file), "Unreal", &plan), Ok(Value::Bool(true)));
    fs::remove_file(&file).unwrap();
    assert!(!can_play_headless(Some(&run), Some(&file)));
    assert_eq!(play_headless_for(Some(&mut run), &file, &plan).unwrap_err(), "Gameplay tests cannot run with Unreal closed here.");
    assert_eq!(attempts, 2);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn detects_the_open_editor_from_fake_command_lines() {
    let file = Path::new(r"Projects\משחק Game.uproject");
    assert!(editor_open_on(file, "other process\r\nUnrealEditor.exe \"משחק GAME.uproject\""));
    assert!(!editor_open_on(file, "UnrealEditor-Cmd.exe \"משחק Game.uproject\""));
    assert!(!editor_open_on(file, "UnrealEditor.exe Other.uproject\nother process \"משחק Game.uproject\""));
    // The TypeScript process filter lists UE4Editor.exe, but the match itself looks for UnrealEditor.
    assert!(!editor_open_on(file, "UE4Editor.exe \"משחק Game.uproject\""));
}
