//! CP3.1 against the app: plays `tests/fixtures/chat-summaries.jsonl` (tools/identity/fixtures/chat-summaries.ts),
//! the requests of the recording, and compares each answer's text. The recording names ids `<id-N>` in the order they
//! were made and writes clocks as `<time>`; here ids are made as `id-N` and clocks are cleaned the same way.

use std::fs;
use std::path::PathBuf;

use super::super::library_chats::{cleanup_plan, shown, update_chat, ListQuery, Refusal};
use super::super::library_projects::{create_project, list_projects, patch_project, Denied};
use super::*;
use crate::store::api::{ChatRecord, ChatStore, FakeChatStore};
use crate::store::library::{with, Alone, Answer, Library, Owner, NOT_SAVED};

const FIXTURE: &str = include_str!("../tests/fixtures/chat-summaries.jsonl");

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-chat-summaries-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("example-project")).unwrap();
    dir
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or_else(|| panic!("no {key}"))
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    get(value, key).as_str().unwrap_or_else(|| panic!("{key} is not text"))
}

fn items(value: &Value) -> &[Value] {
    match value {
        Value::Arr(all) => all,
        _ => panic!("not a list"),
    }
}

/// A part of the recording, its `<data>` and `<id-N>` made real.
fn part(name: &str, data: &std::path::Path) -> Value {
    let line = FIXTURE.lines().find(|l| l.starts_with(&format!("{{\"part\":\"{name}\""))).expect("the part");
    let data = data.to_str().unwrap().replace('\\', "/");
    Value::parse(&line.replace("<data>", &data).replace("<id-", "id-")).map(|v| unbracket(&v)).expect("json")
}

/// `id-1>` (the rest of `<id-1>`) as `id-1`.
fn unbracket(value: &Value) -> Value {
    match value {
        Value::Str(s) => Value::Str(match s.split_once("id-") {
            Some(_) => (1..=20).fold(s.clone(), |s, n| s.replace(&format!("id-{n}>"), &format!("id-{n}"))),
            None => s.clone(),
        }),
        Value::Arr(all) => Value::Arr(all.iter().map(unbracket).collect()),
        Value::Obj(m) => Value::Obj(m.iter().map(|(k, v)| (k.clone(), unbracket(v))).collect()),
        other => other.clone(),
    }
}

/// Clock members as the recording writes them.
fn clean(value: &Value) -> Value {
    match value {
        Value::Arr(all) => Value::Arr(all.iter().map(clean).collect()),
        Value::Obj(m) => Value::Obj(m.iter().map(|(k, v)| (k.clone(), if k == "createdAt" || k == "updatedAt" { Value::text("<time>") } else { clean(v) })).collect()),
        other => other.clone(),
    }
}

/// A clock that only goes forward.
#[derive(Default)]
struct Clock(u32);

impl Clock {
    fn now(&mut self) -> String {
        self.0 += 1;
        format!("2026-01-01T00:{:02}:{:02}.000Z", self.0 / 60, self.0 % 60)
    }
}

fn error(message: &str) -> Value {
    Value::Obj(vec![("error".to_string(), Value::text(message))])
}

fn ok() -> Value {
    Value::Obj(vec![("ok".to_string(), Value::Bool(true))])
}

struct World {
    data: PathBuf,
    library: Library<Alone>,
    clock: Clock,
    ids: u32,
}

impl World {
    fn new(name: &str) -> World {
        let data = folder(name);
        let library = Library::open(&data.join("library"), Alone).unwrap();
        World { data, library, clock: Clock::default(), ids: 0 }
    }

    fn restart(&mut self) {
        self.library = Library::open(&self.data.join("library"), Alone).unwrap();
    }

    fn id(&mut self) -> String {
        self.ids += 1;
        format!("id-{}", self.ids)
    }

    fn create(&mut self, body: &Value) -> Result<Value, Denied> {
        let (id, now) = (self.id(), self.clock.now());
        let made = new_chat(&mut self.library, &id, body, &now, &Defaults { model: Some("scripted/m"), auto: false, gate: false });
        if made.is_err() {
            self.ids -= 1;
        }
        made
    }

    fn chat(&mut self, more: &[(&str, Value)]) -> String {
        let mut body = vec![("kind".to_string(), Value::text("chat")), ("modelId".to_string(), Value::text("scripted/m")), ("auto".to_string(), Value::Bool(false))];
        body.extend(more.iter().map(|(k, v)| (k.to_string(), v.clone())));
        text(&self.create(&Value::Obj(body)).unwrap(), "id").to_string()
    }

    /// The answer's status and body, as the app's routes give them.
    fn call(&mut self, method: &str, url: &str, body: Option<&Value>) -> (u16, Value) {
        let (path, query) = url.split_once('?').unwrap_or((url, ""));
        let query: std::collections::BTreeMap<&str, &str> = query.split('&').filter_map(|p| p.split_once('=')).collect();
        let segments: Vec<&str> = path.trim_start_matches("/api/").split('/').collect();
        let empty = Value::Obj(Vec::new());
        let body = body.unwrap_or(&empty);
        let denied = |d: Denied| match d {
            Denied::Answer(status, message) => (status, error(&message)),
            Denied::Leave(why) => panic!("left to the app: {why}"),
        };
        let refused = |r: Refusal| match r {
            Refusal::Bad(message) => (400, error(message)),
            Refusal::Leave(why) => panic!("left to the app: {why}"),
        };
        let done = |r: Result<Value, Denied>| r.map_or_else(denied, |v| (200, v));
        match (method, segments.as_slice()) {
            ("GET", ["projects"]) => done(list_projects(&self.library).map(Value::Arr)),
            ("POST", ["projects"]) => {
                let (id, now) = (self.id(), self.clock.now());
                let made = create_project(&mut self.library, &id, body, &now);
                if made.is_err() {
                    self.ids -= 1;
                }
                done(made)
            }
            ("PATCH", ["projects", id]) => {
                let now = self.clock.now();
                done(patch_project(&mut self.library, id, body, &now))
            }
            ("DELETE", ["projects", id]) => {
                let now = self.clock.now();
                self.library.delete_project(id, &now).unwrap();
                (200, ok())
            }
            ("POST", ["conversations"]) => done(self.create(body)),
            ("GET", ["conversations"]) => {
                let mut all = self.library.chats();
                if let Some(p) = query.get("projectId") {
                    all.retain(|c| if *p == "none" { c.get("projectId") == Some(&Value::Null) } else { c.get("projectId").and_then(Value::as_str) == Some(p) });
                }
                let q = ListQuery { project_id: None, runs: query.get("runs").copied(), test: query.get("test").copied(), limit: query.get("limit").copied() };
                shown(all, q).map_or_else(refused, |v| (200, Value::Arr(v)))
            }
            ("POST", ["conversations", "cleanup-tests"]) => {
                let mut store = FakeChatStore::default();
                self.library.chats().into_iter().for_each(|c| store.save(ChatRecord(c)).unwrap());
                match cleanup_plan(&store, Some(body), 4e12) {
                    // The recording's chats are new: only "older than 0 hours" takes one.
                    Ok(ids) => {
                        let ids = if body.get("olderThanHours").is_some() { ids } else { Vec::new() };
                        ids.iter().for_each(|id| self.library.delete_chat(id).unwrap());
                        (200, Value::Obj(vec![("removed".to_string(), Value::number(ids.len() as f64))]))
                    }
                    Err(e) => refused(e),
                }
            }
            ("GET", ["conversations", id]) => match self.library.summary(id) {
                Some(summary) => (200, summary.clone()),
                None => (404, error("Conversation not found")),
            },
            ("PATCH", ["conversations", id]) => {
                let chat = self.library.chat(id);
                // The checks come first, so a bad body is refused for a chat that is not there too.
                match update_chat(chat.as_ref().unwrap_or(&Value::Obj(Vec::new())), body) {
                    Err(e) => refused(e),
                    Ok(_) if chat.is_none() => (404, error("Conversation not found")),
                    Ok(next) => {
                        let now = self.clock.now();
                        self.library.save_chat(&next, &now).unwrap();
                        (200, self.library.summary(id).unwrap().clone())
                    }
                }
            }
            ("DELETE", ["conversations", id]) => {
                self.library.delete_chat(id).unwrap();
                (200, ok())
            }
            _ => panic!("no route for {method} {url}"),
        }
    }

    /// Plays one recorded step and compares the answer's text. `restart_before` names the step a restart comes before.
    fn play(&mut self, name: &str, restart_before: &str) {
        for step in items(get(&part(name, &self.data), "steps")) {
            let why = text(step, "why");
            if why == restart_before {
                self.restart();
            }
            let (method, url) = (text(step, "method"), text(step, "url"));
            let (status, mut reply) = self.call(method, url, step.get("payload"));
            let mut wanted = get(step, "reply").clone();
            // An open chat also answers with its session and events: the sessions' part.
            if let Value::Obj(m) = &mut wanted {
                m.retain(|(k, _)| k != "session" && k != "events");
            }
            // The delete part records only these of each chat, in this order.
            if name == "delete" && url == "/api/conversations" {
                let mut rows: Vec<Value> = items(&reply)
                    .iter()
                    .map(|c| Value::Obj(["id", "test", "pinned"].iter().filter_map(|k| c.get(k).map(|v| (k.to_string(), v.clone()))).collect()))
                    .collect();
                rows.sort_by_key(|c| (u8::from(c.get("test").is_some()) + u8::from(c.get("pinned").is_some()), c.get("id").and_then(Value::as_str).map(str::to_string)));
                reply = Value::Arr(rows);
            }
            assert_eq!((u64::from(status), clean(&reply).write()), (get(step, "status").as_f64().unwrap() as u64, wanted.write()), "{name}: {why}");
        }
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.data);
    }
}

#[test]
fn projects_answer_as_recorded() {
    let mut w = World::new("projects");
    let steps = part("projects", &w.data);
    let all = items(get(&steps, "steps"));
    let at = all.iter().position(|s| text(s, "why") == "its chats").unwrap();
    // The chat the recording makes beside its requests, in the first project made.
    for (i, step) in all.iter().enumerate() {
        if i == at {
            w.chat(&[("projectId", Value::text("id-1"))]);
        }
        let (status, mut reply) = w.call(text(step, "method"), text(step, "url"), step.get("payload"));
        let mut wanted = get(step, "reply").clone();
        if let Value::Obj(m) = &mut wanted {
            m.retain(|(k, _)| k != "session" && k != "events");
        }
        if let Value::Obj(m) = &mut reply {
            m.retain(|(k, _)| k != "events");
        }
        let why = text(step, "why");
        assert_eq!((u64::from(status), clean(&reply).write()), (get(step, "status").as_f64().unwrap() as u64, wanted.write()), "projects: {why}");
    }
}

#[test]
fn new_chats_and_lists_answer_as_recorded() {
    World::new("chats").play("chats", "after a restart");
}

#[test]
fn changes_answer_as_recorded() {
    let mut w = World::new("patch");
    let chat = w.chat(&[]);
    let body = Value::parse(r#"{"name":"Example"}"#).unwrap();
    assert_eq!(w.call("POST", "/api/projects", Some(&body)).0, 200);
    assert_eq!(chat, "id-1");
    w.play("patch", "a chat not open since the start");
}

#[test]
fn deletes_and_the_cleanup_answer_as_recorded() {
    let mut w = World::new("delete");
    let _plain = w.chat(&[]);
    let _test = w.chat(&[("test", Value::Bool(true))]);
    let pinned = w.chat(&[("test", Value::Bool(true))]);
    let pin = Value::parse(r#"{"pinned":true}"#).unwrap();
    assert_eq!(w.call("PATCH", &format!("/api/conversations/{pinned}"), Some(&pin)).0, 200);
    w.play("delete", "");
}

/// The recording's owner: it confirms, does not, or leaves the writing to the library.
#[derive(Default)]
struct Scripted {
    answers: &'static str,
    calls: Vec<Value>,
}

impl Scripted {
    fn note(&mut self, call: &str, id: &str, stamp: bool) {
        let mut members = vec![("call".to_string(), Value::text(call)), ("id".to_string(), Value::text(id))];
        if stamp {
            members.push(("stamp".to_string(), Value::Bool(true)));
        }
        members.push(("answers".to_string(), Value::text(self.answers)));
        self.calls.push(Value::Obj(members));
    }

    fn answer(&self) -> Answer {
        match self.answers {
            "confirms" => Answer::Confirmed("2026-01-02T00:00:00.000Z".to_string()),
            "does not confirm" => Answer::Unconfirmed,
            _ => Answer::Local,
        }
    }
}

impl Owner for Scripted {
    fn holds(&self) -> bool {
        self.answers != "the app writes"
    }
    fn save(&mut self, id: &str, _: &str) -> Answer {
        self.note("save", id, true);
        self.answer()
    }
    fn remove(&mut self, id: &str) -> Answer {
        self.note("remove", id, false);
        match self.answer() {
            Answer::Confirmed(_) => Answer::Local,
            other => other,
        }
    }
}

fn names(folder: &std::path::Path) -> Vec<String> {
    let mut all: Vec<String> = fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
    all.sort();
    all
}

#[test]
fn unsaved_and_delete_marks_go_as_recorded() {
    let dir = folder("marks").join("example-library");
    let open = |answers| Library::open(&dir, Scripted { answers, calls: Vec::new() }).unwrap();
    let mut library = open("the app writes");
    let mut calls = Vec::new();
    let recorded = part("marks", &dir);
    let mut steps = items(get(&recorded, "steps")).iter();
    let mut look = |library: &Library<Scripted>, done: Result<(), String>| {
        let wanted = steps.next().expect("a step");
        let unsaved = names(&dir.join("unsaved"));
        let mut all = vec![("why".to_string(), get(wanted, "why").clone())];
        if let Err(message) = done {
            all.push(("error".to_string(), Value::Str(message)));
        }
        let list = |v: Vec<String>| Value::Arr(v.into_iter().map(Value::Str).collect());
        all.push(("files".to_string(), list(names(&dir.join("conversations")))));
        all.push(("unsaved".to_string(), list(unsaved.clone())));
        all.push(("marked".to_string(), list(["chat-a", "chat-b", "chat-c"].iter().filter(|id| library.has_unsaved(id)).map(|id| id.to_string()).collect())));
        let kept = unsaved.iter().filter(|f| f.ends_with(".json")).map(|f| {
            let chat = crate::store::chats::read_json(&dir.join("unsaved").join(f)).unwrap();
            Value::Arr(vec![Value::text(f), chat.get("title").cloned().unwrap_or(Value::Null)])
        });
        all.push(("kept".to_string(), Value::Arr(kept.collect())));
        let mut listed: Vec<(String, String)> = library.chats().iter().map(|c| (text(c, "id").to_string(), text(c, "title").to_string())).collect();
        listed.sort();
        all.push(("listed".to_string(), Value::Arr(listed.into_iter().map(|(id, title)| Value::Arr(vec![Value::Str(id), Value::Str(title)])).collect())));
        assert_eq!(Value::Obj(all).write(), wanted.write());
    };
    let chat = |id: &str, title: &str| {
        Value::parse(&format!(
            r#"{{"id":"{id}","projectId":null,"title":"{title}","kind":"chat","modelId":"scripted/m","mode":"ask","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","messages":[],"events":[]}}"#
        ))
        .unwrap()
    };
    let mut clock = Clock::default();

    let done = ["chat-a", "chat-b", "chat-c"].iter().try_for_each(|id| library.save_chat(&chat(id, &format!("{id}, first")), &clock.now()).map(drop));
    look(&library, done);
    library.owner().answers = "does not confirm";
    let done = library.save_chat(&chat("chat-a", "chat-a, changed"), &clock.now()).map(drop);
    look(&library, done);
    let done = library.delete_chat("chat-b");
    look(&library, done);
    let done = library.keep(&chat("chat-c", "chat-c, on closing"), &clock.now());
    look(&library, done);
    library.owner().answers = "confirms";
    let done = library.save_chat(&chat("chat-c", "chat-c, confirmed"), &clock.now()).map(drop);
    look(&library, done);
    library.owner().answers = "does not confirm";
    let done = library.keep_aside(&chat("chat-c", "chat-c, aside"), &clock.now());
    look(&library, done);
    calls.append(&mut library.owner().calls);
    library = open("the app writes");
    look(&library, Ok(()));
    let later = with(&chat("chat-a", "chat-a, written later elsewhere"), "updatedAt", Value::text("2100-01-01T00:00:00.000Z"));
    fs::write(dir.join("conversations/chat-a.json"), later.write()).unwrap();
    fs::create_dir_all(dir.join("unsaved")).unwrap();
    fs::write(dir.join("unsaved/chat-a.json"), chat("chat-a", "chat-a, from the side file").write()).unwrap();
    fs::write(dir.join("unsaved/chat-c.json"), "{}").unwrap();
    library = open("the app writes");
    look(&library, Ok(()));
    calls.append(&mut library.owner().calls);
    assert_eq!(Value::Arr(calls).write(), get(&recorded, "ownerCalls").write());
    assert_eq!(library.delete_chat("../x"), Err("Invalid id \"../x\"".to_string()));
    assert_ne!(NOT_SAVED, "");
    let _ = fs::remove_dir_all(dir.parent().unwrap());
}
