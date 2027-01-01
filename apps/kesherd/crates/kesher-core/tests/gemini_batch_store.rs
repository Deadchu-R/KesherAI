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
fn a_file_that_is_not_json_reads_empty_and_is_never_written_over() {
    let dir = temp_dir("broken");
    let file = dir.join(FILE_NAME);
    for bad in ["{", r#"{"marks":{"design:1":{"at":""#, "not json", ""] {
        fs::write(&file, bad).unwrap();
        let mut store = FileBatchStore::in_folder(&dir);
        assert_eq!(store.load().write(), r#"{"marks":{}}"#, "broken file: {bad:?}");
        assert!(store.damaged());
        store.save(state(r#"{"marks":{}}"#));
        assert_eq!(fs::read_to_string(&file).unwrap(), bad);
    }
    // JSON that is not an object spreads to nothing, and is saved over.
    for other in ["[]", "42", "\"text\"", "null"] {
        fs::write(&file, other).unwrap();
        let mut store = FileBatchStore::in_folder(&dir);
        assert_eq!(store.load().write(), r#"{"marks":{}}"#, "file: {other:?}");
        store.save(state(r#"{"marks":{},"mode":"link"}"#));
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"marks":{},"mode":"link"}"#);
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
    // Folders where the next temporary files would go: nothing can be written.
    for n in 1..=500 {
        fs::create_dir(dir.join(format!("{FILE_NAME}.{}-{n}.tmp", std::process::id()))).unwrap();
    }
    FileBatchStore::in_folder(&dir).save(state(r#"{"marks":{}}"#));
    assert_eq!(fs::read_to_string(&file).unwrap(), old);
    let _ = fs::remove_dir_all(&dir);
}

/// A link to itself cannot be read (and is not "not found"): the save must not put a new file in its place.
#[cfg(unix)]
#[test]
fn a_file_that_cannot_be_read_is_never_written_over() {
    let dir = temp_dir("unreadable");
    let file = dir.join(FILE_NAME);
    std::os::unix::fs::symlink(FILE_NAME, &file).unwrap();
    let mut store = FileBatchStore::in_folder(&dir);
    assert!(store.damaged());
    store.save(state(r#"{"marks":{}}"#));
    assert!(fs::symlink_metadata(&file).unwrap().file_type().is_symlink());
    fs::remove_dir_all(&dir).unwrap();
}
