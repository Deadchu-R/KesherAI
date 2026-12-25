//! The chat files are written as the app writes them: replays `fixtures/chats.jsonl`, which
//! tools/identity/fixtures/chats.ts writes. Where `node` is on the PATH, it unpacks what Rust gzipped.

mod golden;

use std::fs;
use std::process::Command;

use kesher_core::gzip::gunzip;
use kesher_core::json::Value;
use kesher_core::store::api::{ChatRecord, ChatStore};
use kesher_core::store::chats::FileChatStore;

#[test]
fn writes_the_text_the_app_writes() {
    let data = std::env::temp_dir().join(format!("kesher-chats-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    let mut store = FileChatStore::new(&data);
    assert_eq!(store.list().unwrap().len(), 0);
    let cases = golden::cases("chats");
    for (_, case) in &cases {
        let text = |key| case.get(key).and_then(Value::as_str).unwrap();
        let count = case.get("count").and_then(Value::as_f64).unwrap() as usize;
        let expected = text("text").replace("<fill>", &text("fill").repeat(count).replace('\n', "\\n"));
        let chat = ChatRecord(Value::parse(&expected).unwrap());
        store.save(chat.clone()).unwrap();
        let file = data.join("conversations").join(format!("{}.json", text("id")));
        let mut bytes = fs::read(&file).unwrap();
        let packed = bytes.starts_with(&[0x1f, 0x8b]);
        assert_eq!(Some(&Value::Bool(packed)), case.get("gzip"), "{}", text("id"));
        if packed {
            let script = "process.stdout.write(require('node:zlib').gunzipSync(require('node:fs').readFileSync(process.argv[1])))";
            if let Ok(node) = Command::new("node").arg("-e").arg(script).arg(&file).output() {
                assert!(node.status.success() && node.stdout == expected.as_bytes(), "Node reads it: {}", text("id"));
            }
            bytes = gunzip(&bytes, usize::MAX >> 1).unwrap();
        }
        assert!(bytes == expected.as_bytes(), "{}", text("id"));
        assert_eq!(store.get(text("id")).unwrap(), Some(chat));
    }
    assert_eq!(store.list().unwrap().len(), cases.len());
    let names: Vec<_> = fs::read_dir(data.join("conversations")).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert!(names.iter().all(|n| n.to_string_lossy().ends_with(".json")), "no temporary files: {names:?}");
    assert!(store.delete("small").unwrap() && !store.delete("small").unwrap());
    assert_eq!(store.get("small").unwrap(), None);
    assert!(store.save(ChatRecord(Value::parse(r#"{"id":"../out"}"#).unwrap())).is_err());
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn lists_the_chats_as_the_app_does() {
    let data = std::env::temp_dir().join(format!("kesher-chat-list-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    let folder = data.join("conversations");
    fs::create_dir_all(&folder).unwrap();
    let store = FileChatStore::new(&data);
    let mut asked = 0;
    for (line, case) in golden::cases("chat-list") {
        if let Some(name) = case.get("name").and_then(Value::as_str) {
            fs::write(folder.join(format!("{name}.json")), case.get("text").and_then(Value::as_str).unwrap()).unwrap();
            continue;
        }
        let project = (case.get("all") != Some(&Value::Bool(true))).then(|| case.get("project").and_then(Value::as_str));
        assert_eq!(Value::Arr(store.summaries(project).unwrap()).write(), case.get("out").unwrap().write(), "{line}");
        asked += 1;
    }
    assert_eq!(asked, 4);
    fs::write(folder.join("broken.json"), "{").unwrap();
    assert!(store.summaries(None).is_err(), "left to the app");
    let _ = fs::remove_dir_all(&data);
}

/// The app's saves and deletes, step by step on one folder (tools/identity/fixtures/chat-replay.ts).
#[test]
fn a_replay_leaves_the_files_and_lists_the_app_has() {
    let data = std::env::temp_dir().join(format!("kesher-chat-replay-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    let folder = data.join("conversations");
    let mut store = FileChatStore::new(&data);
    let cases = golden::cases("chat-replay");
    let head = &cases[0].1;
    let count = head.get("count").and_then(Value::as_f64).unwrap() as usize;
    let fill = Value::text(head.get("fill").and_then(Value::as_str).unwrap().repeat(count)).write();
    let long = |text: &str| text.replace("<fill>", &fill[1..fill.len() - 1]);
    let mut packed = 0;
    for (line, case) in &cases[1..] {
        let text = |value: &Value, key: &str| value.get(key).and_then(Value::as_str).unwrap().to_string();
        replay(&mut store, &folder, &long, case);
        let Some(Value::Arr(files)) = case.get("files") else { panic!("{line}") };
        let mut names: Vec<String> = fs::read_dir(&folder).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, files.iter().map(|f| text(f, "name")).collect::<Vec<_>>(), "{line}");
        for file in files {
            let mut bytes = fs::read(folder.join(text(file, "name"))).unwrap();
            let gzip = bytes.starts_with(&[0x1f, 0x8b]);
            assert_eq!(Some(&Value::Bool(gzip)), file.get("gzip"), "{line}");
            if gzip {
                packed += 1;
                bytes = gunzip(&bytes, usize::MAX >> 1).unwrap();
            }
            assert!(bytes == long(&text(file, "text")).as_bytes(), "{line}: {}", text(file, "name"));
        }
        for (key, project) in [("all", None), ("loose", Some(None)), ("p1", Some(Some("p1")))] {
            assert_eq!(Value::Arr(store.summaries(project).unwrap()).write(), case.get(key).unwrap().write(), "{line}: {key}");
        }
    }
    assert!(packed > 0, "a gzipped chat was replayed");
    let _ = fs::remove_dir_all(&data);
}

/// One step, through the trait only.
fn replay(store: &mut dyn ChatStore, folder: &std::path::Path, long: &dyn Fn(&str) -> String, case: &Value) {
    let text = |key| case.get(key).and_then(Value::as_str).unwrap();
    if text("op") == "save" {
        store.save(ChatRecord(Value::parse(&long(text("chat"))).unwrap())).unwrap();
    } else {
        let had = folder.join(format!("{}.json", text("id"))).exists();
        assert_eq!(store.delete(text("id")).unwrap(), had);
    }
}
