//! The daily tidy of `turn_upkeep.rs`: only with the chat turns, once a day, and not while the inbox is paused.

use std::fs;
use std::path::PathBuf;

use super::*;
use crate::protocol;

struct Data(PathBuf);

impl Host for Data {
    fn data_dir(&self) -> Option<&Path> {
        Some(&self.0)
    }
}

fn own(data: &Data, owner: &str) {
    let head = protocol::Request { method: "POST".into(), path: "/api/turns/owner".into(), query: String::new(), headers: Vec::new() };
    let request = Request { head: &head, params: Vec::new(), body: format!("{{\"owner\":\"{owner}\"}}").into_bytes() };
    assert_eq!((super::super::chat_engine::ROUTES[1].handle)(&request, data).status, 200);
}

#[test]
fn the_tidy_runs_only_with_the_turns_and_not_while_paused() {
    let dir = std::env::temp_dir().join(format!("kesherd-turn-tidy-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("checkpoints/conv")).unwrap();
    let list = dir.join("checkpoints/conv/c1.json");
    let old = r#"{"workspace":"w","list":[{"id":"a","label":"l","at":"2020-01-01T00:00:00.000Z","files":1}]}"#;
    fs::write(&list, old).unwrap();
    let data = Data(dir.clone());

    assert!(!tidy(&dir), "the app has the turns");
    own(&data, "kesherd");
    fs::write(dir.join("config.json"), r#"{"taskInbox":{"paused":true}}"#).unwrap();
    assert!(!tidy(&dir), "paused");
    fs::write(dir.join("config.json"), "not json").unwrap();
    assert!(!tidy(&dir), "settings that cannot be read");
    assert_eq!(fs::read_to_string(&list).unwrap(), old);
    fs::write(dir.join("config.json"), "{}").unwrap();
    assert!(tidy(&dir));
    assert!(!list.exists(), "past the retention");
    assert!(!tidy(&dir), "once a day");
    own(&data, "app");
    assert!(!tidy(&dir));
    let _ = fs::remove_dir_all(&dir);
}
