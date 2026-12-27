//! K141: the Blueprint page's side of the bridge answers as the TypeScript with a fake editor
//! (tools/identity/fixtures/unreal-pages.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::Cell;
use std::rc::Rc;

use kesher_games::unreal_bridge::UnrealBridge;
use kesher_core::json::Value;

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(all)) => all.clone(),
        _ => Vec::new(),
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-pages-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    let project = root.join("Game.uproject");
    std::fs::write(&project, "{}").unwrap();
    let next = Rc::new(Cell::new(0_u32));
    let count = next.clone();
    let id = move || {
        count.set(count.get() + 1);
        format!("{:08x}-0000-4000-8000-000000000000", count.get())
    };
    let mut bridge = UnrealBridge::new(root.join("unreal"), "Unreal Editor", Box::new(id), Box::new(|| ("2026-01-30T00:00:00.000Z".to_string(), 1_769_731_200_000.0)));
    let refuse = Rc::new(Cell::new(false));
    let mut wrong = Vec::new();
    for (_, case) in golden::cases("games-unreal-pages") {
        let name = case.get("name").and_then(Value::as_str).unwrap();
        let mut bad = vec![("x", "/Game", "Actor"), ("1ab", "/Game", "Actor"), ("BP_A", "/Other", "Actor"), ("BP_A", "/Game/a b", "Actor"), ("BP_A", "/Game", "A B")].into_iter();
        let got = match name {
            "list unknown" | "list live" | "list closed" | "list pending" => bridge.list(),
            "graph unknown" => bridge.graph("/Game/X.X"),
            "close closed" => bridge.close_editor(true, &mut |_| false, &mut |_| {}),
            "hello" => {
                let refuse = refuse.clone();
                bridge.socket = Some(Box::new(move |message: &str| {
                    let command = Value::parse(message).unwrap().get("cmd").and_then(Value::as_str).unwrap().to_string();
                    let result = match command.as_str() {
                        "list" => r#"{"blueprints":[{"path":"/Game/b_two.b_two","name":"b_two","parent":"Actor"},{"path":"/Game/BP_One.BP_One","name":"BP_One"},{"path":"/Game/Apple.Apple","name":"Apple","parent":"Pawn"}]}"#,
                        "graph" => r#"{"path":"/Game/BP_One.BP_One","name":"BP_One","graphs":[]}"#,
                        _ => "{}",
                    };
                    Ok(if refuse.get() && command == "close_editor" { r#"{"ok":false,"error":"Unknown command"}"#.to_string() } else { format!(r#"{{"ok":true,"result":{result}}}"#) })
                }));
                let file = Value::text(&*project.to_string_lossy()).write();
                bridge.on_message(&format!(r#"{{"event":"hello","project":"Game","engine":"5.8","bridge":"0.1.33","projectFile":{file}}}"#));
                bridge.save_list().unwrap();
                Ok(Value::Bool(bridge.is_connected()))
            }
            "graph live" | "graph saved" => bridge.graph("/Game/BP_One.BP_One"),
            "create live" => bridge.create_blueprint("BP_New", "Game/Things/", "Actor"),
            "create bad" => {
                // The fixture's order: each refusal has its own words.
                let want = case.get("said").and_then(Value::as_str).unwrap().to_string();
                let said = bad.find_map(|(n, f, p)| bridge.create_blueprint(n, f, p).err().filter(|e| want.contains(e.as_str())));
                Err(said.unwrap_or_default())
            }
            "close unknown" => {
                refuse.set(true);
                bridge.close_editor(false, &mut |_| false, &mut |_| {})
            }
            "disconnect" => {
                bridge.disconnected();
                Ok(Value::Bool(bridge.is_connected()))
            }
            "create closed" => bridge.create_blueprint("BP_Later", "\\Game\\Later", "UserWidget"),
            "create again" => bridge.create_blueprint("BP_Later", "/Game/Later", "UserWidget"),
            "graph made" => bridge.graph("/Game/Later/BP_Later.BP_Later"),
            "graph gone" => {
                std::fs::write(root.join("unreal/queue.json"), "[]").unwrap();
                bridge.graph("/Game/Later/BP_Later.BP_Later")
            }
            "saved only" => Ok(bridge.saved_graph("/Game/BP_One.BP_One").unwrap_or(Value::Null)),
            "saved none" => Ok(bridge.saved_graph("/Game/None.None").unwrap_or(Value::Null)),
            "graph none" => bridge.graph("/Game/None.None"),
            "edit unsaved" => bridge.enqueue_edit("/Game/None.None", "EventGraph", &[]),
            "edit" => bridge.enqueue_edit("/Game/Later/BP_Later.BP_Later", "EventGraph", &list(case.get("ops"))),
            "undo" | "undo again" => bridge.undo_queued("/Game/Later/BP_Later.BP_Later", false).map(Value::Bool),
            "redo" | "redo again" => bridge.undo_queued("/Game/Later/BP_Later.BP_Later", true).map(Value::Bool),
            "graph edited" | "graph undone" => bridge.graph("/Game/Later/BP_Later.BP_Later"),
            other => panic!("unknown step {other}"),
        };
        let got = got.unwrap_or_else(|e| Value::Str(format!("error: {e}"))).write();
        let mut got = got.replace("2026-01-30T00:00:00.000Z", "NOW");
        for n in 1..=next.get() {
            got = got.replace(&format!("{n:08x}-0000-4000-8000-000000000000"), "ID");
        }
        // A temporary node id is made from the same source.
        for n in 1..=next.get() {
            got = got.replace(&format!("new-{n:08x}"), "new-ID");
        }
        let want = case.get("said").and_then(Value::as_str).unwrap();
        if got != want {
            wrong.push(format!("{name}: rust {got:.900}\n  ts {want:.900}"));
        }
    }
    std::fs::remove_dir_all(&root).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
