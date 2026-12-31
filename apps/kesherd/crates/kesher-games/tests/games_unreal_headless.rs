//! The Unreal play runner and old-plugin project recovery, using only made-up projects.

use std::fs;
use std::path::{Path, PathBuf};

use kesher_base::json::Value;
use kesher_games::godot::Ran;
use kesher_games::projects::GameProject;
use kesher_games::unreal_headless::{can_play_headless, last_project_file, play_headless, play_headless_for, run_play_test};
use kesher_games::unreal_install::Engine;

struct TestDir(PathBuf);

impl TestDir {
    fn new(name: &str) -> Self {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../.kesher-tmp")
            .join(format!("unreal-{name}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        Self(fs::canonicalize(dir).unwrap())
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

#[test]
fn gameplay_runs_match_the_typescript_callback() {
    let root = TestDir::new("golden");
    let project = root.0.join("Fake Game.uproject");
    write(&project, r#"{"EngineAssociation":"5.4"}"#);
    let engine = root.0.join("fake-engine");
    let program = engine.join("Engine/Binaries/Linux/UnrealEditor-Cmd");
    write(&program, "");
    let engines = [Engine { version: "5.4".into(), path: engine.to_string_lossy().into_owned(), source: false }];
    let response = root.0.join("Saved/KesherAI/play-test-response.json");
    let fixture = include_str!("../../kesher-core/tests/fixtures/unreal_headless.jsonl");
    for line in fixture.lines() {
        let input = Value::parse(line).unwrap();
        let name = input.get("name").and_then(Value::as_str).unwrap();
        let installed = input.get("installed") != Some(&Value::Bool(false));
        let open = input.get("open") == Some(&Value::Bool(true));
        let command = input.get("command");
        let mut calls = Vec::new();
        write(&response, r#"{"stale":true}"#);
        let result = run_play_test(&project, input.get("plan").unwrap(), &engines[..usize::from(installed)], "linux", |spawn| {
            calls.push(spawn.program.to_path_buf());
            if spawn.program == Path::new("ps") {
                assert_eq!(spawn.args, ["-eo", "args"]);
                assert_eq!(spawn.limit_ms, 10_000);
                let out = if open { "unrealeditor FAKE GAME.UPROJECT" } else { "UnrealEditor-Cmd Fake Game.uproject" };
                return Ran { out: out.into(), ..Ran::default() };
            }
            let command = command.expect("the TypeScript callback must also start Unreal");
            let Some(Value::Arr(args)) = command.get("args") else { panic!("missing golden arguments") };
            assert_eq!(spawn.args[0], project.to_string_lossy());
            assert_eq!(&spawn.args[1..], args[1..].iter().map(|arg| arg.as_str().unwrap()).collect::<Vec<_>>());
            assert_eq!(spawn.limit_ms.to_string(), command.get("timeoutMs").unwrap().write());
            assert!(!spawn.low_priority);
            assert_eq!(spawn.env.len(), 2);
            for (key, path) in spawn.env {
                let relative = command.get("env").unwrap().get(key).and_then(Value::as_str).unwrap();
                assert_eq!(Path::new(path), root.0.join(relative));
            }
            assert_eq!(fs::read_to_string(&spawn.env[0].1).unwrap(), command.get("request").and_then(Value::as_str).unwrap());
            assert!(!response.exists());
            if let Some(value) = input.get("response") {
                write(&response, &value.write());
            }
            if input.get("empty") == Some(&Value::Bool(true)) {
                write(&response, "");
            }
            Ran {
                code: input.get("code").map_or(0, |v| v.write().parse().unwrap()),
                out: input.get("out").and_then(Value::as_str).unwrap_or_default().into(),
                timed_out: false,
            }
        });
        let expected = input.get("expected").unwrap();
        if let Some(value) = expected.get("value") {
            assert_eq!(result.unwrap().write(), value.write(), "{name}");
        } else {
            assert_eq!(result.unwrap_err(), expected.get("error").and_then(Value::as_str).unwrap(), "{name}");
        }
        let wanted: Vec<_> = installed.then(|| PathBuf::from("ps")).into_iter()
            .chain(command.map(|_| program.clone())).collect();
        assert_eq!(calls, wanted, "{name}");
    }
}

#[test]
fn legacy_last_json_uses_the_first_matching_unreal_project_and_caches_its_file() {
    let root = TestDir::new("legacy");
    let meta = root.0.join("last.json");
    let game = root.0.join("game");
    let file = game.join("דלת.UPROJECT");
    write(&file, "{}");
    write(&game.join("notes.txt"), "");
    write(&meta, r#"{"last":"ÉCHO דלת","projectFile":"old.txt","extra":true}"#);
    let project = |kind, path| GameProject { kind, name: "écho דלת".into(), path, engine: None };
    assert_eq!(last_project_file(&root.0, "Unity", || panic!("Unity must skip discovery")), None);
    assert_eq!(last_project_file(&root.0, "Unreal", || vec![
        project("unreal", root.0.join("missing")),
        project("unreal", game.clone()),
    ]), None);
    assert_eq!(last_project_file(&root.0, "Unreal", || vec![
        project("unity", root.0.join("missing")),
        project("unreal", game),
    ]), Some(file.clone()));
    let saved = Value::Obj(vec![
        ("last".into(), Value::text("ÉCHO דלת")),
        ("projectFile".into(), Value::text(file.to_string_lossy())),
    ]);
    assert_eq!(fs::read_to_string(&meta).unwrap(), saved.write());
    fs::remove_file(&file).unwrap();
    assert_eq!(last_project_file(&root.0, "Unreal", || panic!("already cached")), Some(file));
    for invalid in ["", "{}", r#"{"last":17}"#, r#"{"last":""}"#] {
        write(&meta, invalid);
        assert_eq!(last_project_file(&root.0, "Unreal", || panic!("no project name")), None);
    }
}

#[test]
fn bridge_play_requires_a_runner_and_an_existing_project() {
    let root = TestDir::new("bridge");
    let project = root.0.join("Game.uproject");
    let plan = Value::text("שלום");
    let mut runner = |file: &Path, plan: &Value| {
        assert_eq!(file, project);
        Ok(plan.clone())
    };
    assert!(!can_play_headless(Some(&project), Some(&mut runner)));
    assert_eq!(play_headless_for(&project, &plan, Some(&mut runner)).unwrap_err(), "Gameplay tests cannot run with Unreal closed here.");
    assert_eq!(play_headless("Unreal", None, &plan, Some(&mut runner)).unwrap_err(),
        "The Unreal is closed and KesherAI does not know the project yet: open it once with the KesherAI Bridge plugin.");
    write(&project, "{}");
    assert!(!can_play_headless(Some(&project), None));
    assert!(can_play_headless(Some(&project), Some(&mut runner)));
    assert_eq!(play_headless_for(&project, &plan, None).unwrap_err(), "Gameplay tests cannot run with Unreal closed here.");
    assert_eq!(play_headless_for(&project, &plan, Some(&mut runner)), Ok(plan.clone()));
    assert_eq!(play_headless("Unreal", Some(&project), &plan, Some(&mut runner)), Ok(plan));
}
