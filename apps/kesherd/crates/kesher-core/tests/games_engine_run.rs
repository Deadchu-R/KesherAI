//! The headless engine runs, on made-up projects and editors.

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::games::engine_run::{godot_command, parse, unreal_command, Job};
use kesher_core::games::godot::Editor;
use kesher_core::games::unreal_install::Engine;
use kesher_core::json::Value;

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-engine-run-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    fs::canonicalize(dir).unwrap()
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn request(kind: &str, members: &[(&str, &str)]) -> Result<Job, &'static str> {
    parse(kind, &Value::Obj(members.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect()))
}

#[test]
fn a_godot_request_names_a_script_inside_a_project() {
    let root = temp("godot");
    let project = root.join("game");
    write(&project.join("project.godot"), "");
    write(&project.join("tools/a.gd"), "");
    write(&root.join("out.gd"), "");
    let dir = project.to_str().unwrap();
    let job = request("godot-script", &[("project", dir), ("script", "res://tools/a.gd")]).unwrap();
    assert_eq!(job, Job::Godot { project: project.clone(), script: "res://tools/a.gd".into(), check_only: false });
    for script in ["", "res://../out.gd", "res://tools/no.gd", "tools/a.gd", "res://project.godot", "res:///etc/x.gd"] {
        assert!(request("godot-script", &[("project", dir), ("script", script)]).is_err(), "{script}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("out.gd"), project.join("link.gd")).unwrap();
        assert!(request("godot-script", &[("project", dir), ("script", "res://link.gd")]).is_err());
    }
    assert!(request("godot-script", &[("project", root.to_str().unwrap()), ("script", "res://out.gd")]).is_err());
    assert!(request("godot-script", &[("project", "game"), ("script", "res://tools/a.gd")]).is_err());

    let editor = |name: &str, csharp| Editor { path: root.join(name), csharp, version: "4.3".into() };
    let command = godot_command(&[editor("mono", true), editor("plain", false)], &project, "res://tools/a.gd", true).unwrap();
    assert_eq!(command.program, root.join("plain"));
    assert_eq!(command.args, ["--headless", "--path", dir, "--check-only", "-s", "res://tools/a.gd"]);
    assert!(godot_command(&[editor("mono", true)], &project, "res://tools/a.gd", false).is_none());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn an_unreal_command_is_built_from_the_project_alone() {
    let root = temp("unreal");
    let (engine, project) = (root.join("UE_5.4"), root.join("game/G.uproject"));
    write(&engine.join("Engine/Binaries/Linux/UnrealEditor-Cmd"), "");
    write(&project, r#"{"EngineAssociation":"5.4"}"#);
    let file = project.to_str().unwrap();
    assert_eq!(request("unreal-headless", &[("project", file), ("mode", "play")]), Ok(Job::Unreal { project: project.clone(), play: true }));
    for bad in [[("project", file), ("mode", "shell")], [("project", root.to_str().unwrap()), ("mode", "play")]] {
        assert!(request("unreal-headless", &bad).is_err());
    }
    let engines = [Engine { version: "5.4".into(), path: engine.to_string_lossy().into_owned(), source: false }];
    // No request file: nothing is started.
    assert!(unreal_command(&engines, &project, false, "linux").is_none());
    let saved = root.join("game/Saved/KesherAI");
    write(&saved.join("bridge-request.json"), "{}");
    let command = unreal_command(&engines, &project, false, "linux").unwrap();
    assert_eq!(command.args, [file, "-run=KesherBridge", "-unattended", "-nop4", "-nosplash", "-NullRHI", "-stdout"]);
    assert_eq!(command.env[0], ("KESHER_BRIDGE_REQUEST", saved.join("bridge-request.json").to_string_lossy().into_owned()));
    assert!(command.low_priority && command.program.starts_with(&engine));
    assert!(unreal_command(&[], &project, false, "linux").is_none());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("elsewhere"), saved.join("bridge-response.json")).unwrap();
        assert!(unreal_command(&engines, &project, false, "linux").is_none());
    }
    let _ = fs::remove_dir_all(root);
}
