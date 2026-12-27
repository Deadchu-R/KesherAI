//! K141: the bridge sends a fake editor the same messages and keeps the same files as the TypeScript
//! (tools/identity/fixtures/unreal-bridge.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::{Cell, RefCell};
use std::path::Path;
use std::rc::Rc;

use kesher_games::unreal_bridge::*;
use kesher_games::unreal_tools::Bridge;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

fn word(s: &str) -> Value {
    Value::Str(s.to_string())
}

fn files(dir: &Path, rel: &str, out: &mut Vec<Value>, mask: &dyn Fn(&str) -> String) {
    let mut names: Vec<String> = std::fs::read_dir(dir.join(rel)).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    for name in names {
        let r = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        if dir.join(&r).is_dir() {
            files(dir, &r, out, mask);
        } else {
            out.push(Value::Arr(vec![word(&r), word(&mask(&std::fs::read_to_string(dir.join(&r)).unwrap()))]));
        }
    }
}

const PATH: &str = "/Game/L";

#[test]
fn the_messages_and_files_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-bridge-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    let project = root.join("Game.uproject");
    std::fs::write(&project, "{}").unwrap();
    let dir = root.join("unreal");
    let at = root.to_string_lossy().into_owned();
    let next = Rc::new(Cell::new(0_u32));
    let masked = {
        let (at, next) = (at.clone(), next.clone());
        Rc::new(move |s: &str| {
            let mut s = s.replace(&at, "ROOT").replace("2026-01-30T00:00:00.000Z", "NOW");
            for n in 1..=next.get() {
                s = s.replace(&format!("{n:08x}-0000-4000-8000-000000000000"), "ID");
            }
            s
        })
    };
    let log: Rc<RefCell<Vec<Value>>> = Rc::default();
    let fail: Rc<RefCell<String>> = Rc::default();
    let answer = |command: &str| {
        let json = match command {
            "list" => r#"{"blueprints":[]}"#,
            "level" => r#"{"path":"/Game/L","actors":[]}"#,
            "levels" => r#"{"levels":[]}"#,
            "level_material" => r#"{"actor":"A","component":"M","slot":0,"from":"","to":"/Game/M","saved":false}"#,
            "level_move" => r#"{"moved":1}"#,
            _ => "{}",
        };
        json.to_string()
    };
    let count = next.clone();
    let id = move || {
        count.set(count.get() + 1);
        format!("{:08x}-0000-4000-8000-000000000000", count.get())
    };
    let mut bridge = UnrealBridge::new(dir.clone(), "Unreal Editor", Box::new(id), Box::new(|| ("2026-01-30T00:00:00.000Z".to_string(), 1.0)));
    let socket = |log: Rc<RefCell<Vec<Value>>>, fail: Rc<RefCell<String>>, masked: Rc<dyn Fn(&str) -> String>| -> Socket {
        Box::new(move |message: &str| {
            log.borrow_mut().push(word(&format!("send {}", masked(message))));
            let command = text(&Value::parse(message).unwrap(), "cmd").to_string();
            Ok(if *fail.borrow() == command { r#"{"ok":false,"error":"no such actor"}"#.to_string() } else { format!(r#"{{"ok":true,"result":{}}}"#, answer(&command)) })
        })
    };
    {
        let (log, fail, masked) = (log.clone(), fail.clone(), masked.clone());
        bridge.headless = Some(Box::new(move |file: &Path, commands: &[Value]| {
            let all = Value::Arr(commands.to_vec()).write();
            log.borrow_mut().push(word(&format!("headless {} {}", masked(&file.to_string_lossy()), masked(&all))));
            let one = |c: &Value| {
                let command = text(c, "cmd");
                let json = if *fail.borrow() == command { r#"{"ok":false}"#.to_string() } else { format!(r#"{{"ok":true,"result":{}}}"#, answer(command)) };
                Value::parse(&json).unwrap()
            };
            Ok(commands.iter().map(one).collect())
        }));
    }
    let change = |actor: &str, component: &str, slot: &str| {
        Value::Obj([("actor", actor), ("component", component), ("slot", slot), ("material", "/Game/M")].into_iter().map(|(k, v)| (k.to_string(), word(v))).collect())
    };
    let result = |r: Result<Value, String>| r.unwrap_or_else(|e| Value::Str(format!("error: {e}")));
    let mut first = String::new();
    let mut wrong = Vec::new();
    for (n, (_, case)) in golden::cases("games-unreal-bridge").into_iter().enumerate() {
        let name = text(&case, "name");
        log.borrow_mut().clear();
        fail.borrow_mut().clear();
        let refuse = |command: &str| *fail.borrow_mut() = command.to_string();
        let got = match name {
            "closed" => result(bridge.request("level_material", &[("path", word(PATH))])),
            "hello" => {
                bridge.socket = Some(socket(log.clone(), fail.clone(), masked.clone()));
                let hello = format!(r#"{{"event":"hello","project":"Game","engine":"5.8","bridge":"0.1.33","projectFile":{},"pid":42}}"#, word(&project.to_string_lossy()).write());
                assert_eq!(bridge.on_message(&hello), Event::Connected);
                bridge.save_list().unwrap();
                log.borrow_mut().clear();
                Value::Bool(bridge.is_connected())
            }
            "level" => result(bridge.read_stand_in("level", PATH, None)),
            "levels empty" => result(bridge.read_stand_in("levels", "", None)),
            "kept" | "material forgot" => bridge.kept_stand_in("level", PATH).unwrap_or(Value::Null),
            "kept none" => bridge.kept_stand_in("levels", "").unwrap_or(Value::Null),
            "live fails, kept answers" => {
                refuse("level");
                result(bridge.read_stand_in("level", PATH, None))
            }
            "fails" => {
                refuse("level");
                result(bridge.read_stand_in("level", "/Game/Other", None))
            }
            "material" => result(bridge.material(PATH, &change("A", "", "0"))),
            "material refused" => {
                refuse("level_material");
                result(bridge.material(PATH, &change("B", "", "0")))
            }
            "move" => result(bridge.move_actors(PATH, &[Value::parse(r#"{"id":"a"}"#).unwrap()], None)),
            "disconnect" => {
                bridge.disconnected();
                Value::Bool(bridge.connected())
            }
            "headless level" | "headless kept" => result(bridge.read_stand_in("level", PATH, None)),
            "headless material" => result(bridge.material(PATH, &change("A", "M", "1"))),
            "headless refused" => {
                refuse("level_move");
                result(bridge.move_actors(PATH, &[], None))
            }
            "enqueue graph" => {
                let graphs = dir.join("Game/graphs");
                std::fs::create_dir_all(&graphs).unwrap();
                let saved = format!(r#"{{"graph":{{"graphs":[{{"nodes":[{{"id":"n1","title":"Begin {}"}},{{"id":"n2","class":"K2"}},{{"id":"n3"}}]}}]}},"savedAt":"then"}}"#, "x".repeat(90));
                std::fs::write(graphs.join(file_for("/Game/BP")), saved).unwrap();
                let item = bridge.add(&Value::parse(r#"{"project":"Game","path":"/Game/BP","graph":"EventGraph","ops":[{"op":"add"}]}"#).unwrap()).unwrap();
                first = text(&item, "id").to_string();
                item
            }
            "enqueue material" => result(bridge.add(&Value::parse(r#"{"project":"Game","path":"/Game/L","graph":"","kind":"material","ops":[],"baseAt":"x"}"#).unwrap())),
            "files" => {
                let mut out = Vec::new();
                files(&dir, "", &mut out, &*masked);
                Value::Arr(out)
            }
            "unqueue" => {
                let was = bridge.unqueue(&first).unwrap();
                let none = bridge.unqueue("none").unwrap();
                Value::Arr(vec![Value::Bool(was), Value::Bool(none), Value::number(bridge.queue().len() as f64)])
            }
            other => panic!("unknown step {other}"),
        };
        // The files are masked one by one; masking again changes nothing.
        let got = Value::Arr(vec![word(&masked(&got.write())), Value::Arr(log.borrow().clone())]);
        let want = Value::Arr(vec![case.get("said").unwrap().clone(), case.get("log").unwrap().clone()]);
        if got != want {
            wrong.push(format!("case {n} {name}: rust {:.900}\n  ts {:.900}", got.write(), want.write()));
        }
    }
    std::fs::remove_dir_all(&root).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
