//! `port/library_chats.rs` and `port/library_import.rs` against the app: replays `tests/fixtures/library-crud-replay.jsonl`
//! (tools/identity/fixtures/library-crud-replay.ts), real HTTP requests with what each changed on disk.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use super::super::library_chats::{apply_patch, check_patch, cleanup_plan, list, patch_text, ListQuery, Refusal};
use super::*;
use crate::gzip::gunzip;
use crate::store::api::FakeChatStore;
use crate::store::chats::FileChatStore;

const FIXTURE: &str = include_str!("../tests/fixtures/library-crud-replay.jsonl");

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-library-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn str_of<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no {key}"))
}

fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(all)) => all,
        _ => panic!("no {key}"),
    }
}

fn error(refusal: Refusal) -> (u16, String) {
    match refusal {
        Refusal::Bad(message) => (400, Value::Obj(vec![("error".to_string(), Value::text(message))]).write()),
        Refusal::Leave(why) => panic!("left to the app: {why}"),
    }
}

fn imported(done: &Imported) -> Vec<(String, Value)> {
    vec![
        ("added".to_string(), Value::number(done.added as f64)),
        ("skipped".to_string(), Value::number(done.skipped as f64)),
        ("ids".to_string(), Value::Arr(done.ids.iter().map(Value::text).collect())),
    ]
}

fn without(chat: &Value, keys: &[&str]) -> Value {
    match chat {
        Value::Obj(m) => Value::Obj(m.iter().filter(|(k, _)| !keys.contains(&k.as_str())).cloned().collect()),
        other => other.clone(),
    }
}

/// A chat's members whatever their order.
fn sorted(chat: &Value) -> Value {
    match without(chat, &["updatedAt"]) {
        Value::Obj(mut m) => {
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        other => other,
    }
}

/// The app's delayed save of an open session: the same members, in the session's order and with a new time. Taken in,
/// as the list orders by the time and writes the members in that order.
fn take_in(store: &mut FileChatStore, id: &str, theirs: &Value, line: &str) {
    let mine = store.get(id).unwrap().unwrap();
    assert_eq!(sorted(&mine.0), sorted(theirs), "{line}");
    store.save(ChatRecord(theirs.clone())).unwrap();
}

/// The answer kesherd would give, as the app's status and body; `None` where the app's answer is not this code's.
fn answer(store: &mut FileChatStore, case: &Value, written: &BTreeMap<String, Value>) -> Option<(u16, String)> {
    let (method, url) = (str_of(case, "method"), str_of(case, "url"));
    let (path, query) = url.split_once('?').unwrap_or((url, ""));
    let query: BTreeMap<&str, &str> = query.split('&').filter_map(|p| p.split_once('=')).collect();
    let body = case.get("body");
    let at = case.get("at").and_then(Value::as_f64).unwrap();
    let mut stamp = |id: &str| str_of(&written[id], "updatedAt").to_string();
    let home = Path::new("/nowhere");
    let target = Target { project_id: None, model_id: "quiet/m", home };
    let removed = |store: &mut FileChatStore, ids: Vec<String>| {
        for id in &ids {
            assert!(store.delete(id).unwrap());
        }
        (200, format!("{{\"removed\":{}}}", ids.len()))
    };
    Some(match (method, path) {
        ("POST", "/api/import/phone-chat") => {
            let now = written.values().next().map_or("", |c| str_of(c, "createdAt"));
            match phone_chat(body.unwrap(), now).and_then(|chat| import_chats(store, &[chat], target, &mut stamp)) {
                Ok(done) => {
                    let mut out = imported(&done);
                    out.push(("id".to_string(), Value::text(&done.ids[0])));
                    (200, Value::Obj(out).write())
                }
                Err(e) => error(e),
            }
        }
        ("POST", "/api/import/chats") => {
            let done = import_chats(store, items(case, "chats"), target, &mut stamp).unwrap();
            let mut out = vec![("source".to_string(), Value::text("chatgpt")), ("found".to_string(), Value::number(done.ids.len() as f64))];
            out.extend(imported(&done));
            (200, Value::Obj(out).write())
        }
        ("GET", "/api/conversations") => {
            let q = ListQuery { project_id: query.get("projectId").copied(), runs: query.get("runs").copied(), test: query.get("test").copied(), limit: query.get("limit").copied() };
            match list(store, q) {
                Ok(chats) => (200, Value::Arr(chats).write()),
                Err(e) => error(e),
            }
        }
        ("GET", "/api/import/chats/counts") => (200, counts(store).unwrap().write()),
        ("POST", "/api/conversations/cleanup-tests") => match cleanup_plan(store, body, at) {
            Ok(ids) => removed(store, ids),
            Err(e) => error(e),
        },
        ("DELETE", "/api/import/chats") => match imported_from(store, query["source"]) {
            Ok(ids) => removed(store, ids),
            Err(e) => error(e),
        },
        ("PATCH", _) => {
            let id = path.rsplit('/').next().unwrap();
            let patch = match check_patch(body.unwrap()) {
                Ok(patch) => patch,
                Err(e) => return Some(error(e)),
            };
            let Some(chat) = store.get(id).unwrap() else { return Some((404, r#"{"error":"Conversation not found"}"#.to_string())) };
            // The owner's way, over the file's text, changes the same things in the same order.
            let applied = apply_patch(&chat, &patch).unwrap();
            let patched = patch_text(&chat.0.write(), &body.unwrap().write()).unwrap();
            assert_eq!(patched, applied.0.write(), "{id}");
            let Value::Obj(mut members) = applied.0 else { panic!() };
            set(&mut members, "updatedAt", Value::text(stamp(id)));
            let next = ChatRecord(Value::Obj(members));
            store.save(next.clone()).unwrap();
            (200, without(&next.0, &["messages", "events"]).write())
        }
        _ => return None,
    })
}

#[test]
fn the_apps_requests_give_the_same_answers_and_files() {
    let data = folder("replay");
    let mut store = FileChatStore::new(&data);
    let file = |id: &str| data.join("conversations").join(format!("{id}.json"));
    let mut asked = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).unwrap();
        if str_of(&case, "method") == "SEED" {
            store.save(ChatRecord(Value::parse(str_of(&case, "text")).unwrap())).unwrap();
            continue;
        }
        let written: BTreeMap<String, Value> = items(&case, "written").iter().map(|w| (str_of(w, "id").to_string(), Value::parse(str_of(w, "text")).unwrap())).collect();
        let method = str_of(&case, "method");
        // A GET writes nothing: a file that changed during one is the app's delayed save, and the answer shows it.
        if method == "GET" {
            for (id, chat) in &written {
                take_in(&mut store, id, chat, line);
            }
        }
        let (status, out) = answer(&mut store, &case, &written).unwrap_or_else(|| panic!("not replayed: {line}"));
        assert_eq!((Some(f64::from(status)), out.as_str()), (case.get("status").and_then(Value::as_f64), str_of(&case, "out")), "{line}");
        asked += 1;
        for gone in items(&case, "removed") {
            assert!(!file(gone.as_str().unwrap()).exists(), "{line}");
        }
        let target = str_of(&case, "url").rsplit('/').next().unwrap();
        for w in items(&case, "written") {
            let (id, text) = (str_of(w, "id"), str_of(w, "text"));
            if method == "GET" || (method == "PATCH" && (status != 200 || id != target)) {
                take_in(&mut store, id, &written[id], line);
            } else {
                let mine = fs::read(file(id)).unwrap();
                let mine = if mine.starts_with(&[0x1f, 0x8b]) { gunzip(&mine, usize::MAX >> 1).unwrap() } else { mine };
                assert_eq!(String::from_utf8(mine).unwrap(), text, "{line}");
            }
        }
    }
    assert!(asked > 30, "{asked}");
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn an_import_never_writes_over_a_chat() {
    let chat = |original: &str, extra: &str| Value::parse(&format!(r#"{{"source":"claude","originalId":"{original}","title":"T","createdAt":"2026","messages":[{{"role":"user","text":"new"}}]{extra}}}"#)).unwrap();
    let target = Target { project_id: None, model_id: "", home: Path::new("/nowhere") };
    let mut stamp = |_: &str| "2027".to_string();
    let data = folder("damaged");
    let mut store = FileChatStore::new(&data);
    let damaged = data.join("conversations").join(format!("{}.json", imported_chat_id("claude", "b")));
    fs::create_dir_all(data.join("conversations")).unwrap();
    fs::write(&damaged, "{").unwrap();
    let refused = import_chats(&mut store, &[chat("a", ""), chat("b", "")], target, &mut stamp);
    assert!(matches!(refused, Err(Refusal::Leave(_))));
    assert_eq!((fs::read_to_string(&damaged).unwrap().as_str(), fs::read_dir(data.join("conversations")).unwrap().count()), ("{", 1));
    let _ = fs::remove_dir_all(&data);

    let mut fake = FakeChatStore::default();
    let kept = ChatRecord(Value::Obj(vec![("id".to_string(), Value::text(imported_chat_id("claude", "a")))]));
    fake.save(kept.clone()).unwrap();
    let done = import_chats(&mut fake, &[chat("a", ""), chat("c", ""), chat("c", "")], target, &mut stamp).unwrap();
    assert_eq!((done.added, done.skipped, fake.get(kept.id()).unwrap()), (1, 2, Some(kept)));
    // Attached files are the app's to copy: nothing is saved.
    let files = chat("d", "").write().replace(r#""text":"new""#, r#""text":"new","files":[{"name":"a"}]"#);
    assert!(import_chats(&mut fake, &[Value::parse(&files).unwrap()], target, &mut stamp).is_err());
    assert_eq!(fake.0.len(), 2);
}
