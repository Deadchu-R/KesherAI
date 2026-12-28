//! CP2.1: the chat run guard and the attachment outlines give what the TypeScript gives
//! (tools/identity/fixtures/chat-run-guard.ts writes the fixture; made-up data only).

mod golden;

use std::cell::RefCell;

use kesher_core::attach_outline as o;
use kesher_core::chat_run_guard as g;
use kesher_core::json::Value;
use kesher_core::tasks::watch::StopReason;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn flag(v: &Value, key: &str) -> Option<bool> {
    match v.get(key) {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

/// The settings of a script, changed by its `set` steps.
struct Chat(RefCell<Vec<(String, Value)>>);

impl Chat {
    fn get(&self, key: &str) -> Option<Value> {
        self.0.borrow().iter().rev().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    }

    fn number(&self, key: &str) -> Option<f64> {
        self.get(key).and_then(|v| v.as_f64())
    }

    fn set(&self, values: &Value) {
        let Value::Obj(members) = values else { panic!("settings") };
        self.0.borrow_mut().extend(members.iter().cloned());
    }
}

impl g::Chat for Chat {
    fn on(&self) -> bool {
        self.get("on") != Some(Value::Bool(false))
    }
    fn limits(&self) -> (Option<f64>, Option<f64>, Option<f64>) {
        (self.number("max"), self.number("stall"), self.number("requests"))
    }
    fn auto_stop(&self) -> Option<f64> {
        self.number("auto")
    }
    fn hold(&self) -> bool {
        self.get("hold") == Some(Value::Bool(true))
    }
    fn touched(&self) -> f64 {
        self.number("touched").unwrap_or(0.0)
    }
}

fn shown(action: Option<g::Action>) -> Value {
    let one = |key: &str, value: Value| Value::Obj(vec![(key.to_string(), value)]);
    Value::Arr(match action {
        None => Vec::new(),
        Some(g::Action::Advise(reason)) => {
            let name = match reason {
                StopReason::Stall => "stall",
                StopReason::Repeat => "repeat",
                StopReason::Budget => "budget",
                StopReason::Ceiling => "ceiling",
                StopReason::Danger => "stuck",
            };
            vec![one("advise", Value::text(name))]
        }
        Some(g::Action::Stop { note, minutes }) => vec![one("note", Value::Str(note)), Value::text("stop"), one("stuck", Value::number(minutes))],
    })
}

fn watched(script: &Value) -> Value {
    let chat = Chat(RefCell::new(Vec::new()));
    chat.set(script.get("set").expect("set"));
    let mut watch = g::ChatWatch::default();
    let mut now = 1_000_000.0;
    let step = |op: &Value| {
        if let Some(event) = op.get("e") {
            shown(watch.event(event, &chat, now))
        } else if let Some(values) = op.get("set") {
            chat.set(values);
            shown(None)
        } else if let Some(minutes) = number(op, "wait") {
            now += minutes * 60_000.0;
            shown(None)
        } else {
            now += number(op, "tick").expect("a tick") * 60_000.0;
            shown(watch.tick(&chat, now))
        }
    };
    Value::Arr(items(script.get("ops").expect("ops")).iter().map(step).collect())
}

fn outline_of(input: &Value, folder: &std::path::Path) -> Value {
    for entry in items(input.get("tree").expect("tree")) {
        let path = folder.join(items(entry)[0].as_str().expect("a path"));
        match items(entry)[1].as_f64() {
            None => std::fs::create_dir_all(&path).expect("a folder"),
            Some(size) => {
                std::fs::create_dir_all(path.parent().expect("a parent")).expect("a folder");
                std::fs::File::create(&path).and_then(|f| f.set_len(size as u64)).expect("a file");
            }
        }
    }
    let empty = items(input.get("tree").expect("tree")).is_empty();
    let root = if empty { folder.join("missing") } else { folder.to_path_buf() };
    o::folder_outline(&root, number(input, "max").expect("max") as usize, number(input, "depth").expect("depth") as usize).to_value()
}

#[test]
fn a_limit_that_only_advises_leaves_the_stall_stop_on() {
    let chat = Chat(RefCell::new(vec![("auto".to_string(), Value::number(15.0))]));
    let mut watch = g::ChatWatch::default();
    let running = Value::Obj(vec![("type".to_string(), Value::text("status")), ("status".to_string(), Value::text("running"))]);
    assert_eq!(watch.event(&running, &chat, 0.0), None);
    // Past the safety ceiling: told, not stopped.
    assert_eq!(watch.tick(&chat, 121.0 * 60_000.0), Some(g::Action::Advise(StopReason::Ceiling)));
    assert_eq!(watch.tick(&chat, 122.0 * 60_000.0), None);
    assert!(matches!(watch.tick(&chat, 137.0 * 60_000.0), Some(g::Action::Stop { minutes, .. }) if minutes == 15.0));
}

#[test]
fn the_guard_and_the_outlines_match_the_typescript() {
    let folder = std::env::temp_dir().join(format!("kesher-outline-{}", std::process::id()));
    let mut checked = 0;
    for (line, case) in golden::cases("chat-run-guard") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "const" => Value::Arr(vec![Value::number(g::CHAT_GUARD_EVERY_MS as f64), Value::Arr(g::PROGRESS_EVENTS.iter().map(|e| Value::text(*e)).collect())]),
            "on" => Value::Bool(g::chat_guard_on(flag(input, "setting"), flag(input, "unattended") == Some(true), input.get("personaId").and_then(Value::as_str), number(input, "group").expect("group") as usize)),
            "watch" => watched(input),
            "size" => Value::Str(o::size_text(input.as_f64().expect("a size") as u64)),
            "folder" => {
                let _ = std::fs::remove_dir_all(&folder);
                std::fs::create_dir_all(&folder).expect("a folder");
                outline_of(input, &folder)
            }
            "zip" => {
                let hex = input.get("hex").and_then(Value::as_str).expect("hex");
                let data: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex")).collect();
                match o::zip_outline(&data, number(input, "max").expect("max") as usize) {
                    Ok(outline) => outline.to_value(),
                    Err(error) => Value::Obj(vec![("error".to_string(), Value::text(error))]),
                }
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    let _ = std::fs::remove_dir_all(&folder);
    assert!(checked > 150, "{checked}");
}
