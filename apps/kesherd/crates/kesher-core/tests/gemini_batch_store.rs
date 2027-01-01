use std::fs;
use std::path::PathBuf;

use kesher_base::json::Value;
use kesher_core::gemini_batch_2::BatchStore;
use kesher_core::gemini_batch_store::{FileBatchStore, FILE_NAME};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesherd-gemini-batch-store-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn state(text: &str) -> Value {
    Value::parse(text).expect("valid JSON")
}

#[test]
fn missing_file_is_empty_marks() {
    let dir = temp_dir("missing");
    let mut store = FileBatchStore::in_folder(&dir);
    assert_eq!(store.load().write(), r#"{"marks":{}}"#);
    assert_eq!(store.file(), dir.join(FILE_NAME));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn write_then_read_round_trips() {
    let dir = temp_dir("round-trip");
    let saved = r#"{"marks":{"design:1":{"at":"2026-12-31T00:00:00.000Z","title":"Made up"}},"limits":{"maxInFlight":10,"perCopy":10,"copyChars":7000},"limitsVersion":2,"mode":"link"}"#;
    let mut store = FileBatchStore::in_folder(&dir);
    store.save(state(saved));
    assert_eq!(fs::read_to_string(store.file()).unwrap(), saved);
    assert_eq!(store.load().write(), saved);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn broken_file_is_empty_marks() {
    let dir = temp_dir("broken");
    let file = dir.join(FILE_NAME);
    for bad in ["{", r#"{"marks":{"design:1":{"at":""#, "not json", "", "[]", "42", "\"text\"", "null"] {
        fs::write(&file, bad).unwrap();
        let mut store = FileBatchStore::in_folder(&dir);
        assert_eq!(store.load().write(), r#"{"marks":{}}"#, "broken file: {bad:?}");
    }
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn hebrew_text_is_byte_for_byte() {
    let dir = temp_dir("hebrew");
    let saved = r#"{"marks":{"design:1":{"at":"2026-12-31T00:00:00.000Z","title":"שלום עולם 😀"}}}"#;
    let mut store = FileBatchStore::in_folder(&dir);
    store.save(state(saved));
    assert_eq!(fs::read_to_string(store.file()).unwrap(), saved);
    assert_eq!(store.load().write(), saved);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_failed_write_leaves_the_old_file_whole() {
    let dir = temp_dir("failed-write");
    let file = dir.join(FILE_NAME);
    let old = r#"{"marks":{"design:1":{"at":"2026-12-31T00:00:00.000Z"}}}"#;
    fs::write(&file, old).unwrap();
    // A folder where the file should be: the rename cannot replace it, so the save fails.
    let mut store = FileBatchStore::new(dir.join("blocked.json"));
    store.save(state(r#"{"marks":{}}"#));
    assert_eq!(fs::read_to_string(dir.join("blocked.json")).unwrap(), r#"{"marks":{}}"#);
    // Now make the real file a directory: the old content is gone, but a failed save writes nothing.
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    let mut store = FileBatchStore::in_folder(&dir);
    store.save(state(r#"{"marks":{"design:2":{"at":"2026-12-31T00:00:00.000Z"}}}"#));
    assert!(file.is_dir(), "the old file is left as it was");
    assert!(
        fs::read_dir(&dir).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".tmp")),
        "no temporary file left"
    );
    let _ = fs::remove_dir_all(&dir);
}
