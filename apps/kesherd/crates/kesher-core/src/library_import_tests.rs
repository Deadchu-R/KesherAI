//! `port/library_import.rs` against the app: replays `tests/fixtures/chat-import.jsonl`
//! (tools/identity/fixtures/chat-import.ts): branches, coding folders, cuts, skips, phone chats, counts and removal.

use std::fs;
use std::path::PathBuf;

use super::super::library_chats::Refusal;
use super::*;
use crate::gzip::gunzip;
use crate::store::chats::FileChatStore;

const FIXTURE: &str = include_str!("../tests/fixtures/chat-import.jsonl");

fn str_of<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no {key}"))
}

fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(all)) => all,
        _ => panic!("no {key}"),
    }
}

fn members(done: &Imported) -> Vec<(String, Value)> {
    vec![
        ("added".to_string(), Value::number(done.added as f64)),
        ("skipped".to_string(), Value::number(done.skipped as f64)),
        ("ids".to_string(), Value::Arr(done.ids.iter().map(Value::text).collect())),
    ]
}

fn error(refusal: Refusal) -> (u16, String) {
    match refusal {
        Refusal::Bad(message) => (400, Value::Obj(vec![("error".to_string(), Value::text(message))]).write()),
        Refusal::Leave(why) => panic!("left to the app: {why}"),
    }
}

#[test]
fn imports_give_the_apps_answers_and_files() {
    let dir: PathBuf = std::env::temp_dir().join(format!("kesher-chat-import-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let home = dir.join("home");
    fs::create_dir_all(home.join("inside")).unwrap();
    fs::create_dir_all(dir.join("code")).unwrap();
    fs::write(dir.join("file.txt"), "x").unwrap();
    let data = dir.join("data");
    let mut store = FileChatStore::new(&data);
    let file = |id: &str| data.join("conversations").join(format!("{id}.json"));
    // The fixture writes the made-up folder as `{DIR}`, with forward slashes (which Windows takes too).
    let real = dir.to_str().unwrap().replace('\\', "/");
    let home = PathBuf::from(format!("{real}/home"));
    let mut asked = 0;
    for line in FIXTURE.lines() {
        let line = line.replace("{DIR}", &real);
        let case = Value::parse(&line).unwrap();
        let written: Vec<(&str, &str)> = items(&case, "written").iter().map(|w| (str_of(w, "id"), str_of(w, "text"))).collect();
        // The app stamps each chat with the time it saved it.
        let mut stamp = |id: &str| {
            let text = written.iter().find(|(w, _)| *w == id).unwrap_or_else(|| panic!("the app did not write {id}: {line}")).1;
            str_of(&Value::parse(text).unwrap(), "updatedAt").to_string()
        };
        let (status, out) = match str_of(&case, "op") {
            "import" => {
                let target = Target { project_id: case.get("projectId").and_then(Value::as_str), model_id: str_of(&case, "modelId"), home: &home };
                let done = import_chats(&mut store, items(&case, "chats"), target, &mut stamp).unwrap_or_else(|e| panic!("{}: {line}", error(e).1));
                (200, Value::Obj(members(&done)).write())
            }
            "phone" => {
                let now = written.first().map_or_else(String::new, |(_, text)| str_of(&Value::parse(text).unwrap(), "createdAt").to_string());
                let target = Target { project_id: None, model_id: "", home: &home };
                match phone_chat(case.get("body").unwrap(), &now).and_then(|chat| import_chats(&mut store, &[chat], target, &mut stamp)) {
                    Ok(done) => {
                        let mut out = members(&done);
                        out.push(("id".to_string(), Value::text(&done.ids[0])));
                        (200, Value::Obj(out).write())
                    }
                    Err(e) => error(e),
                }
            }
            "counts" => (200, counts(&store).unwrap().write()),
            "remove" => match imported_from(&store, str_of(&case, "source")) {
                Ok(mut ids) => {
                    ids.sort();
                    let mut gone: Vec<&str> = items(&case, "removed").iter().map(|r| r.as_str().unwrap()).collect();
                    gone.sort_unstable();
                    assert_eq!(ids, gone, "{line}");
                    for id in &ids {
                        assert!(store.delete(id).unwrap());
                    }
                    (200, format!("{{\"removed\":{}}}", ids.len()))
                }
                Err(e) => error(e),
            },
            other => panic!("unknown case {other}"),
        };
        let expected = case.get("status").and_then(Value::as_f64).unwrap_or(200.0);
        assert_eq!((f64::from(status), out.as_str()), (expected, str_of(&case, "out")), "{line}");
        for (id, text) in &written {
            let mine = fs::read(file(id)).unwrap();
            let mine = if mine.starts_with(&[0x1f, 0x8b]) { gunzip(&mine, usize::MAX >> 1).unwrap() } else { mine };
            assert_eq!(String::from_utf8(mine).unwrap(), *text, "{line}");
        }
        asked += 1;
    }
    assert!(asked > 25, "{asked}");
    let _ = fs::remove_dir_all(&dir);
}
