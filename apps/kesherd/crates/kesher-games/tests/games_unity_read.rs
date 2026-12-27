//! K139: Unity's file-reading tools answer as the TypeScript does on a made-up project
//! (tools/identity/fixtures/unity-read.ts writes the fixture).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::path::Path;

use kesher_games::unity_edit::hierarchy_cs;
use kesher_games::unity_read::*;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let cases = golden::cases("games-unity-read");
    let dir = std::env::temp_dir().join(format!("kesher-unity-read-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    for (_, case) in cases.iter().filter(|(_, c)| text(c, "fn") == "files") {
        let Some(Value::Arr(files)) = case.get("files") else { panic!("no files") };
        for file in files {
            let Value::Arr(pair) = file else { panic!("not a pair") };
            let path = dir.join(pair[0].as_str().unwrap());
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, pair[1].as_str().unwrap()).unwrap();
        }
    }
    let mut wrong = Vec::new();
    for (n, (_, case)) in cases.iter().enumerate() {
        let (got, want) = match text(case, "fn") {
            "vfx" => (describe_vfx("Fire.vfx", text(case, "yaml")), text(case, "out")),
            "tool" => {
                let input = case.get("input").unwrap();
                let said = match text(case, "tool") {
                    "unity_list_scripts" => list_scripts(&dir, input),
                    "unity_read_script" => read_script(&dir, input, 8000),
                    "unity_vfx_read" => vfx_read(&dir, input),
                    other => panic!("unknown tool {other}"),
                };
                (said.unwrap_or_else(|e| e), text(case, "said"))
            }
            _ => continue,
        };
        if got != want {
            wrong.push(format!("case {n}: rust {got:.600}\n  ts {want:.600}"));
        }
    }
    std::fs::remove_dir_all(dir).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[derive(Default)]
struct Editor {
    connected: bool,
    warm: bool,
    state: &'static str,
    calls: Vec<String>,
}

impl ReadinessHost for Editor {
    fn allowed(&self, _: &Path) -> bool {
        true
    }
    fn prepare_link(&mut self, _: &Path) -> Result<(), String> {
        self.calls.push("prepare".into());
        Ok(())
    }
    fn connected(&self, _: &Path) -> bool {
        self.connected
    }
    fn is_warm(&self, _: &Path) -> bool {
        self.warm
    }
    fn connect_open_editor(&mut self, _: &Path) -> Result<(), String> {
        self.calls.push("attach".into());
        Ok(())
    }
    fn start_warm_editor(&mut self, _: &Path) -> Result<(), String> {
        self.calls.push("start".into());
        self.warm = true;
        Ok(())
    }
    fn keep_warm(&mut self, _: &Path) {
        self.calls.push("keep".into());
    }
    fn wait_ready(&mut self, _: &Path, timeout_ms: f64) -> EditorReadiness {
        self.calls.push(format!("wait {timeout_ms}"));
        EditorReadiness { state: self.state.to_string(), errors: Vec::new() }
    }
}

#[test]
fn waits_for_the_connected_the_open_or_a_started_editor() {
    let dir = std::env::temp_dir().join(format!("kesher-unity-wait-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    for folder in ["Assets", "Logs", "Temp"] {
        std::fs::create_dir_all(dir.join(folder)).unwrap();
    }
    let active = Some(dir.as_path());
    let short = Value::parse(r#"{"timeoutSeconds":2}"#).unwrap();

    let mut editor = Editor { connected: true, state: "ready", ..Editor::default() };
    assert_eq!(wait_ready(&mut editor, active, &short).unwrap(), "Unity is ready (the connected editor). No compile errors.");
    assert_eq!(editor.calls, ["prepare", "keep", "wait 5000"]);

    std::fs::write(dir.join("Temp/UnityLockfile"), "").unwrap();
    let mut editor = Editor { state: "ready", ..Editor::default() };
    assert_eq!(wait_ready(&mut editor, active, &Value::Null).unwrap(), "Unity is ready (your open Unity Editor). No compile errors.");
    assert_eq!(editor.calls, ["prepare", "attach", "wait 60000"]);
    editor.state = "busy";
    assert!(wait_ready(&mut editor, active, &short).unwrap_err().contains("did not connect within a minute"));

    std::fs::remove_file(dir.join("Temp/UnityLockfile")).unwrap();
    std::fs::write(dir.join("Logs/kesher-warm.log"), "Assets\\A.cs(2,3): warning CS0168: Unused\r\nAssets/B.cs(01,5): error CS1002: ; expected\r\n").unwrap();
    let mut editor = Editor { state: "busy", ..Editor::default() };
    let long = Value::parse(r#"{"timeoutSeconds":3000}"#).unwrap();
    assert_eq!(
        wait_ready(&mut editor, active, &long).unwrap(),
        "Unity (a background editor KesherAI started) did not become ready within 1800 s (state: busy).\nAssets/B.cs(1,5): error CS1002: ; expected\nAssets/A.cs(2,3): warning CS0168: Unused"
    );
    assert_eq!(editor.calls, ["prepare", "start", "keep", "wait 1800000"]);

    assert!(wait_ready(&mut editor, None, &Value::Null).unwrap_err().starts_with("No Unity project is chosen"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn the_hierarchy_runs_the_typescript_options() {
    let input = Value::parse(r##"{"action":"hierarchy","depth":22,"filter":" Hero ","root":" #7 "}"##).unwrap();
    let said = scene_hierarchy(&input, |code| {
        assert_eq!(code, hierarchy_cs(20.0, "Hero", "#7", 300.0));
        Ok("x".repeat(8001))
    })
    .unwrap();
    assert!(said.ends_with("… (cut: 1 more characters)"));
    let save = Value::parse(r#"{"action":"save"}"#).unwrap();
    assert!(scene_hierarchy(&save, |_| panic!("saving must not run C#")).is_err());
}
