//! GE1.3: the Unreal link sends a fake editor the same messages, events and reports as the TypeScript
//! (tools/identity/fixtures/unreal-link.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

mod fake_editor;

use std::cell::{Cell, RefCell};
use std::fs;
use std::rc::Rc;
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

use fake_editor::{pause, Fake, Log, Reply};
use kesher_core::json::Value;
use kesher_games::unreal_bridge::UnrealBridge;
use kesher_games::unreal_link::{timeout, SyncHost, UnrealLink};

const BASE: &str = "2026-01-30T00:00:00.000Z";
/// The time the clashing asset is saved, and how it reads.
const LATER_SECS: u64 = 1_900_000_000;
const LATER: &str = "2030-03-17T17:46:40.000Z";

fn word(s: &str) -> Value {
    Value::text(s)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn parse(s: &str) -> Value {
    Value::parse(s).unwrap()
}

struct Host(Log);

impl SyncHost for Host {
    fn event(&mut self, name: &str, playing: bool) {
        let mut out = vec![("event", word(name))];
        if name == "play" {
            out.push(("playing", Value::Bool(playing)));
        }
        self.0.lock().unwrap().push(obj(out));
    }
    fn checkpoint(&mut self, batch: Value) {
        self.0.lock().unwrap().push(obj(vec![("checkpoint", batch)]));
    }
    fn report(&mut self, report: Value) {
        self.0.lock().unwrap().push(obj(vec![("report", report)]));
    }
}

/// The fake's "closed" lines last: when they are seen depends on the two ends of the socket.
fn closed_last(log: &mut [Value]) {
    log.sort_by_key(|l| matches!(l, Value::Obj(m) if m[0].0.starts_with("closed ")));
}

struct Recording {
    root: String,
    log: Log,
    lines: Vec<Value>,
    line: usize,
    /// The ids shown so far: each reads as `ID` and its place, as in the recording.
    ids: Vec<String>,
}

impl Recording {
    fn number(&mut self, text: &str) -> String {
        let mut parts = text.split('@');
        let mut out = parts.next().unwrap_or_default().to_string();
        while let (Some(id), Some(rest)) = (parts.next(), parts.next()) {
            let at = self.ids.iter().position(|i| i == id).unwrap_or_else(|| {
                self.ids.push(id.to_string());
                self.ids.len() - 1
            });
            out.push_str(&format!("ID{}{rest}", at + 1));
        }
        out
    }

    fn step(&mut self, ue: &mut UnrealLink, name: &str, said: Value) {
        pause();
        ue.pump(&mut Host(self.log.clone()));
        pause();
        let mut log: Vec<Value> = self.log.lock().unwrap().drain(..).collect();
        closed_last(&mut log);
        let got = obj(vec![("said", said), ("log", Value::Arr(log))]).write().replace(&self.root, "ROOT").replace(BASE, "NOW").replace(LATER, "NOW");
        let got = self.number(&got);
        let mut want = self.lines[self.line].get(name).unwrap_or_else(|| panic!("no step {name}")).clone();
        if let Value::Obj(members) = &mut want {
            if let Some((_, Value::Arr(log))) = members.iter_mut().find(|m| m.0 == "log") {
                closed_last(log);
            }
        }
        assert_eq!(got, want.write(), "{name}");
    }
}

fn usual(command: &str, message: &Value) -> String {
    match command {
        "list" => r#"{"blueprints":[{"path":"/Game/BP_Example","name":"BP_Example"}]}"#.to_string(),
        "graph" => {
            let path = message.get("path").and_then(Value::as_str).unwrap();
            let name = path.rsplit('/').next().unwrap();
            format!(r#"{{"path":"{path}","name":"{name}","parent":"Actor","variables":[],"graphs":[{{"name":"EventGraph","nodes":[]}}]}}"#)
        }
        _ => "{}".to_string(),
    }
}

/// Lets what the editor sent arrive, then takes it in.
fn settle(ue: &mut UnrealLink, log: &Log) {
    pause();
    ue.pump(&mut Host(log.clone()));
}

fn result(r: Result<Value, String>) -> Value {
    r.unwrap_or_else(|e| obj(vec![("refused", word(&e))]))
}

fn queue(ue: &UnrealLink) -> Value {
    Value::Arr(ue.bridge.queue().into_iter().map(|q| match q {
        Value::Obj(mut m) => {
            m.retain(|f| f.0 != "baseSig");
            Value::Obj(m)
        }
        q => q,
    }).collect())
}

#[test]
fn the_messages_events_and_reports_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-unreal-link-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("Example/Content")).unwrap();
    let root = fs::canonicalize(root).unwrap();
    let project = root.join("Example/Example.uproject");
    fs::write(&project, "{}").unwrap();
    let p = Value::text(project.to_string_lossy()).write();
    let hello = |extra: &str| format!(r#"{{"event":"hello","project":"Example","engine":"5.8","bridge":"0.1.33"{extra}}}"#);
    let good = hello(&format!(r#","projectFile":{p}"#));
    let fixture = include_str!("../../kesher-core/tests/fixtures/unreal-link.jsonl");
    let log: Log = Log::default();
    let mut rec = Recording { root: root.to_string_lossy().into_owned(), log: log.clone(), lines: fixture.lines().map(parse).collect(), line: 0, ids: Vec::new() };
    let next = Rc::new(Cell::new(0));
    let short: Rc<RefCell<Option<Duration>>> = Rc::default();
    let bridge_in = |name: &str| {
        let (next, short) = (next.clone(), short.clone());
        let id = move || {
            next.set(next.get() + 1);
            format!("@{}@", next.get())
        };
        let bridge = UnrealBridge::new(root.join(name), "Unreal Editor", Box::new(id), Box::new(|| (BASE.to_string(), 1.0)));
        UnrealLink::new(bridge, Rc::new(move |c: &str| short.borrow().unwrap_or_else(|| timeout(c))))
    };
    let level = |ue: &mut UnrealLink| ue.bridge.request("level_move", &[]);

    // --- the link ---
    let mut ue = bridge_in("link");
    let link = ue.link();
    let a = result(level(&mut ue));
    rec.step(&mut ue, "notConnected", a);
    let first = Fake::connect(&link, "first", log.clone(), usual);
    first.say("not json");
    first.say(r#"{"id":"nobody","ok":true}"#);
    settle(&mut ue, &log);
    let request = level(&mut ue).unwrap_err();
    let said = obj(vec![("connected", Value::Bool(ue.bridge.is_connected())), ("request", word(&request))]);
    rec.step(&mut ue, "attachedWithoutHello", said);
    first.say(&hello(&format!(r#","pid":-1,"projectFile":{}"#, Value::text(root.join("Example/Missing.uproject").to_string_lossy()).write())));
    settle(&mut ue, &log);
    let said = obj(vec![("connected", Value::Bool(ue.bridge.is_connected())), ("status", ue.status())]);
    rec.step(&mut ue, "hello", said);
    first.say(&good);
    settle(&mut ue, &log);
    let said = obj(vec![("status", ue.status()), ("last", parse(&fs::read_to_string(root.join("link/last.json")).unwrap()))]);
    rec.step(&mut ue, "helloWithProject", said);
    first.answer("level_move", Reply::Result(r#"{"moved":1}"#));
    let a = result(ue.bridge.request("level_move", &[("path", word("/Game/L")), ("moves", Value::Arr(Vec::new()))]));
    rec.step(&mut ue, "answer", a);
    first.answer("level_move", Reply::Refuse("no such actor"));
    let a = result(level(&mut ue));
    rec.step(&mut ue, "refusedWithWords", a);
    first.answer("level_move", Reply::Refuse(""));
    let a = result(level(&mut ue));
    rec.step(&mut ue, "refusedWithout", a);
    first.answer("level_move", Reply::Silent);
    *short.borrow_mut() = Some(Duration::from_millis(100));
    let a = result(level(&mut ue));
    *short.borrow_mut() = None;
    rec.step(&mut ue, "noAnswerInTime", a);
    first.say(r#"{"event":"play","on":true}"#);
    first.say(r#"{"event":"play"}"#);
    rec.step(&mut ue, "play", Value::Null);
    first.say(r#"{"event":"changed"}"#);
    rec.step(&mut ue, "changed", Value::Null);

    // A second editor comes while the first is asked: the question is rejected at once.
    let other = {
        let (link, log) = (link.clone(), log.clone());
        thread::spawn(move || {
            pause();
            Fake::connect(&link, "second", log, usual)
        })
    };
    let waiting = level(&mut ue).unwrap_err();
    let second = other.join().unwrap();
    first.say(r#"{"event":"play","on":true}"#);
    second.say(r#"{"event":"hello","project":"Other","engine":"5.8","bridge":"0.1.33"}"#);
    settle(&mut ue, &log);
    let said = obj(vec![("connected", Value::Bool(ue.bridge.is_connected())), ("playing", Value::Bool(ue.bridge.playing)), ("project", word(&ue.bridge.last_project().unwrap())), ("waiting", word(&waiting))]);
    rec.step(&mut ue, "secondEditorReplaces", said);
    second.answer("level_move", Reply::Close);
    let a = result(level(&mut ue));
    rec.step(&mut ue, "disconnectWhileWaiting", a);
    let said = obj(vec![("connected", Value::Bool(ue.bridge.is_connected())), ("project", word(&ue.bridge.last_project().unwrap()))]);
    rec.step(&mut ue, "afterDisconnect", said);

    // --- changes made with the editor closed ---
    rec.line = 1;
    let mut ue = bridge_in("queued");
    let link = ue.link();
    let first = Fake::connect(&link, "first", log.clone(), usual);
    first.say(&good);
    settle(&mut ue, &log);
    first.close();
    settle(&mut ue, &log);
    log.lock().unwrap().clear();
    for name in ["BP_Example", "BP_Clash"] {
        let path = format!("/Game/{name}");
        let graph = parse(&usual("graph", &obj(vec![("path", word(&path))])));
        ue.bridge.remember(&path, &graph).unwrap();
    }
    let edits = [
        r#"{"project":"Example","path":"/Game/BP_New","graph":"EventGraph","ops":[],"kind":"create","parent":"Pawn"}"#,
        r#"{"project":"Example","path":"/Game/BP_Example","graph":"EventGraph","ops":[{"op":"remove","id":"a"}],"request":"first"}"#,
        r#"{"project":"Example","path":"/Game/BP_Example","graph":"EventGraph","ops":[{"op":"remove","id":"b"}],"request":"second"}"#,
        r#"{"project":"Example","path":"/Game/BP_Clash","graph":"EventGraph","ops":[{"op":"remove","id":"c"}],"request":"clashes"}"#,
        r#"{"project":"Another","path":"/Game/BP_Example","graph":"EventGraph","ops":[]}"#,
    ];
    for edit in edits {
        ue.bridge.add(&parse(edit)).unwrap();
    }
    // Saved in Unreal after the change was made here.
    let asset = root.join("Example/Content/BP_Clash.uasset");
    fs::write(&asset, "x").unwrap();
    fs::File::options().write(true).open(&asset).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(LATER_SECS)).unwrap();
    let a = queue(&ue);
    rec.step(&mut ue, "added", a);
    let second = Fake::connect(&link, "second", log.clone(), usual);
    second.answer("apply", Reply::Refuse("made-up"));
    second.say(&good);
    settle(&mut ue, &log);
    let a = queue(&ue);
    rec.step(&mut ue, "connectsAndRefuses", a);
    second.answers.lock().unwrap().remove("apply");
    second.answer("compile", Reply::Result(r#"{"ok":true,"messages":[]}"#));
    ue.sync_now(&mut Host(log.clone())).unwrap();
    let a = queue(&ue);
    rec.step(&mut ue, "syncAgain", a);
    let clash = ue.bridge.queue().iter().find(|q| q.get("path").and_then(Value::as_str) == Some("/Game/BP_Clash")).and_then(|q| q.get("id")).and_then(Value::as_str).unwrap().to_string();
    let found = ue.decide(&clash, "mine", &mut |_| log.lock().unwrap().push(obj(vec![("scheduled", Value::Bool(true))]))).unwrap();
    let said = obj(vec![("found", Value::Bool(found)), ("queue", queue(&ue))]);
    rec.step(&mut ue, "keepMine", said);
    ue.sync_now(&mut Host(log.clone())).unwrap();
    let a = queue(&ue);
    rec.step(&mut ue, "syncMine", a);
    second.close();

    // --- closing the editor ---
    rec.line = 2;
    let mut ue = bridge_in("close");
    let link = ue.link();
    let mut alive = |_: u32| false;
    let mut sleep = |ms: u64| thread::sleep(Duration::from_millis(ms));
    log.lock().unwrap().clear();
    let a = result(ue.bridge.close_editor(true, &mut alive, &mut sleep));
    rec.step(&mut ue, "notOpen", a);
    let editor = Fake::connect(&link, "editor", log.clone(), usual);
    editor.answer("close_editor", Reply::Refuse("Unknown command close_editor"));
    editor.answer("quit_for_update", Reply::Result(r#"{"ok":false}"#));
    editor.say(&good);
    settle(&mut ue, &log);
    log.lock().unwrap().clear();
    let a = result(ue.bridge.close_editor(true, &mut alive, &mut sleep));
    rec.step(&mut ue, "olderPlugin", a);
    editor.answer("close_editor", Reply::Refuse("made-up"));
    let a = result(ue.bridge.close_editor(true, &mut alive, &mut sleep));
    rec.step(&mut ue, "refused", a);
    let a = result(ue.close_for_update(2000, &mut alive, &mut sleep).map(|()| Value::Null));
    rec.step(&mut ue, "updateCancelled", a);
    editor.answer("close_editor", Reply::Close);
    let a = result(ue.bridge.close_editor(false, &mut alive, &mut sleep));
    rec.step(&mut ue, "closesWithoutAnswer", a);
    let again = Fake::connect(&link, "again", log.clone(), usual);
    again.answer("close_editor", Reply::Quit);
    again.say(&good);
    settle(&mut ue, &log);
    log.lock().unwrap().clear();
    let a = result(ue.bridge.close_editor(false, &mut alive, &mut sleep));
    rec.step(&mut ue, "answersAndCloses", a);
    let _ = fs::remove_dir_all(&root);
}
