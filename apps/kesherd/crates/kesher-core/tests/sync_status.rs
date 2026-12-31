//! R196 against the TypeScript's answers (packages/core/src/sync-status.identity.test.ts writes
//! `fixtures/sync_status.jsonl`), and the status written back into the settings. Made-up data only.

use std::sync::{Arc, Mutex};

use kesher_core::json::Value;
use kesher_core::sync::status::{google_view, onedrive_view, read_status, write_status, SectionStore};
use kesher_core::sync::{StatusStore, SyncStatus};

#[test]
fn the_same_as_the_typescript() {
    let mut seen = 0;
    for line in include_str!("fixtures/sync_status.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        seen += 1;
        let input = case.get("in").unwrap();
        let section = input.get("section").unwrap();
        let client = input.get("client").and_then(Value::as_str);
        let got = match case.get("op").and_then(Value::as_str).unwrap() {
            "google" => google_view(section, client),
            "onedrive" => onedrive_view(section, client),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
    }
    assert_eq!(seen, 12);
}

#[test]
fn the_status_is_kept_beside_the_sign_in() {
    let before = r#"{"google":{"refreshToken":"made-up","lastError":"x","email":"a","pendingDeletes":["chat/a"]},"port":1}"#;
    let config = Arc::new(Mutex::new(Value::parse(before).unwrap()));
    let saved = Arc::new(Mutex::new(String::new()));
    let out = saved.clone();
    let store = SectionStore {
        config,
        section: "google",
        persist: Box::new(move |c| {
            *out.lock().unwrap() = c.write();
            Ok(())
        }),
    };
    store.save(&SyncStatus { last_sync: Some("t".into()), last_error: None, pending_deletes: Vec::new() }).unwrap();
    assert_eq!(*saved.lock().unwrap(), r#"{"google":{"refreshToken":"made-up","email":"a","lastSync":"t"},"port":1}"#);
    let mut section = Value::parse("{}").unwrap();
    let status = SyncStatus { last_sync: None, last_error: Some("e".into()), pending_deletes: vec!["a/b".into()] };
    write_status(&mut section, &status);
    assert_eq!(read_status(&section), status);
}
