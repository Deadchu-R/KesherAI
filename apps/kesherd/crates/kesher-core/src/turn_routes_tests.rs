//! The parts of `turn_routes.rs` that no request reaches yet: a session's last write, and the compactor's seat.

use std::fs;
use std::path::{Path, PathBuf};

use super::*;
use crate::agent::approvals::Push;
use crate::protocol;

struct Data(PathBuf);

impl Host for Data {
    fn data_dir(&self) -> Option<&Path> {
        Some(&self.0)
    }
}

/// An app data folder and a project it allows, with one chat.
struct Scratch {
    root: PathBuf,
    data: Data,
}

impl Scratch {
    fn new(name: &str) -> Scratch {
        let root = std::env::temp_dir().join(format!("kesherd-turn-routes-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for folder in ["app/library/conversations", "project"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        let root = fs::canonicalize(root).unwrap();
        let roots = Value::Obj(vec![("roots".into(), Value::Arr(vec![Value::text(root.join("project").to_string_lossy())]))]);
        fs::write(root.join("app/kesherd-roots.json"), roots.write()).unwrap();
        fs::write(root.join("app/library/conversations/c1.json"), r#"{"id":"c1","title":"צ'אט","messages":[],"events":[],"updatedAt":"2027-01-01T00:00:00.000Z"}"#).unwrap();
        let data = Data(root.join("app"));
        Scratch { root, data }
    }

    fn own(&self, owner: &str) {
        let head = head("/api/turns/owner", Vec::new());
        let request = Request { head: &head, params: Vec::new(), body: format!("{{\"owner\":\"{owner}\"}}").into_bytes() };
        assert_eq!((super::super::chat_engine::ROUTES[1].handle)(&request, &self.data).status, 200);
    }

    fn chat(&self) -> Value {
        Value::parse(&FileChatStore::new(&self.data.0.join("library")).text("c1").unwrap().unwrap()).unwrap()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn head(path: &str, headers: Vec<(String, String)>) -> protocol::Request {
    protocol::Request { method: "POST".into(), path: path.into(), query: String::new(), headers }
}

fn encoded(path: &Path) -> String {
    path.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

fn kinds(chat: &Value) -> Vec<String> {
    let Some(Value::Arr(events)) = chat.get("events") else { panic!("no events") };
    events.iter().map(|e| e.get("type").and_then(Value::as_str).unwrap_or_default().to_string()).collect()
}

#[test]
fn the_last_write_is_undone_only_while_kesherd_holds_the_turns() {
    let s = Scratch::new("undo");
    let file = s.root.join("project/a.txt");
    fs::write(&file, "after").unwrap();
    let outside = s.root.join("outside.txt");
    fs::write(&outside, "kept").unwrap();
    let head = head("/api/conversations/c1/undo", vec![("x-kesher-folder".into(), encoded(&s.root.join("project")))]);
    let request = Request { head: &head, params: vec![("id", "c1".to_string())], body: Vec::new() };

    remember(&s.data.0, "c1", file.clone(), Some("before".to_string()));
    assert!(undo(&request, &s.data).is_none(), "the app has the turns");
    assert_eq!(fs::read_to_string(&file).unwrap(), "after");

    s.own("kesherd");
    let answer = undo(&request, &s.data).unwrap();
    assert_eq!((answer.status, answer.body.as_str()), (200, r#"{"ok":true,"path":"a.txt"}"#));
    assert_eq!(fs::read_to_string(&file).unwrap(), "before");
    assert_eq!(kinds(&s.chat()), ["undo"]);
    assert!(s.chat().write().contains("(The user undid your last change to a.txt.)"));
    assert!(undo(&request, &s.data).is_none(), "nothing recorded: the app answers");

    // A write outside what the app allows is never put back.
    remember(&s.data.0, "c1", outside.clone(), Some("changed".to_string()));
    assert!(undo(&request, &s.data).is_none());
    assert_eq!(fs::read_to_string(&outside).unwrap(), "kept");

    s.own("app");
    assert!(undo(&request, &s.data).is_none());
}

/// Stands for the model host: adds one event and saves.
struct Fake;

impl Compactor for Fake {
    fn compact(&self, _: &Path, chat: &mut dyn OpenChat) -> Response {
        chat.push(Push { kind: "compacted", members: vec![("summary".to_string(), Value::text("בקצרה"))], persist: true });
        match chat.save() {
            Ok(()) => Response::ok(&Value::Obj(Vec::new())),
            Err(e) => Response::error(409, &e),
        }
    }
}

#[test]
fn compact_needs_the_turns_and_a_model() {
    let s = Scratch::new("compact");
    let head = head("/api/conversations/c1/compact", Vec::new());
    let request = Request { head: &head, params: vec![("id", "c1".to_string())], body: Vec::new() };
    assert!(compact(&request, &s.data, Some(&Fake)).is_none(), "the app has the turns");
    s.own("kesherd");
    assert!(compact(&request, &s.data, None).is_none(), "no model host");
    assert!(kinds(&s.chat()).is_empty());
    assert_eq!(compact(&request, &s.data, Some(&Fake)).unwrap().status, 200);
    assert_eq!(kinds(&s.chat()), ["compacted"]);
    s.own("app");
    assert!(compact(&request, &s.data, Some(&Fake)).is_none());
}
