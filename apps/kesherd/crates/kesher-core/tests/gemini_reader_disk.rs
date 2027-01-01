//! `DiskReaderStore` over real files in a temporary folder: missing, broken and Hebrew files, and a
//! failed write leaving the old file whole.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};

use kesher_base::json::Value;
use kesher_core::gemini_reader_disk::DiskReaderStore;
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};

static ROOT_COUNTER: AtomicUsize = AtomicUsize::new(0);

fn temp_root() -> PathBuf {
    let n = ROOT_COUNTER.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!("kesher-gemini-reader-disk-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).expect("temp folder");
    root
}

fn store() -> DiskReaderStore {
    DiskReaderStore::new(
        Box::new(|| 1000.0),
        Box::new(|| true),
        Box::new(|_| {}),
        Box::new(|_, _| {}),
        Box::new(|| {}),
        Box::new(|_| {}),
    )
}

#[test]
fn missing_file_reads_as_none_and_folders_are_made() {
    let root = temp_root();
    let mut s = store();
    let file = root.join("nested").join("gemini-reader.json");
    assert_eq!(s.read(&file), None);
    assert!(!s.is_dir(&file));
    assert!(s.is_dir(&root));
    s.write(&file, "{\"status\":\"unknown\"}").expect("write makes the folder");
    assert_eq!(s.read(&file).as_deref(), Some("{\"status\":\"unknown\"}"));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn write_then_read_round_trips_hebrew_byte_for_byte() {
    let root = temp_root();
    let mut s = store();
    let file = root.join("gemini-reader.json");
    let text = "{\"status\":\"signed-in\",\"counter\":7,\"note\":\"שלום עולם\"}";
    s.write(&file, text).expect("write");
    assert_eq!(s.read(&file).as_deref(), Some(text));
    // The bytes on disk are the same UTF-8, not a re-encoding.
    assert_eq!(std::fs::read(&file).expect("bytes"), text.as_bytes());
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_file_that_is_not_utf8_is_read_as_node_reads_it() {
    let root = temp_root();
    let s = store();
    let file = root.join("gemini-reader.json");
    // Not UTF-8: U+FFFD for the bad bytes, so a saved state is not thrown away for one of them.
    std::fs::write(&file, [0xff, 0xfe, 0x00, 0x01]).expect("write broken bytes");
    assert_eq!(s.read(&file).as_deref(), Some("\u{fffd}\u{fffd}\0\u{1}"));
    // A folder at the path is not a file either.
    let dir = root.join("a-folder");
    std::fs::create_dir(&dir).expect("folder");
    assert_eq!(s.read(&dir), None);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_failed_write_leaves_the_old_file_whole() {
    let root = temp_root();
    let mut s = store();
    let file = root.join("gemini-reader.json");
    s.write(&file, "{\"status\":\"signed-in\"}").expect("first write");
    // A regular file where a folder must be: the write cannot even start.
    let blocker = root.join("blocker");
    std::fs::write(&blocker, "not a folder").expect("blocker");
    let bad = blocker.join("gemini-reader.json");
    assert!(s.write(&bad, "{\"status\":\"error\"}").is_err());
    assert_eq!(s.read(&file).as_deref(), Some("{\"status\":\"signed-in\"}"));
    // A folder at the target: the rename fails after the temporary file was written.
    let folder = root.join("occupied");
    std::fs::create_dir(&folder).expect("folder");
    assert!(s.write(&folder, "x").is_err());
    // No temporary file is left behind by the failed writes.
    let leftovers: Vec<_> = std::fs::read_dir(&root)
        .expect("list")
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "leftover tmp files: {leftovers:?}");
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn callbacks_are_the_constructor_ones() {
    let notes: Rc<RefCell<Vec<(String, String)>>> = Rc::new(RefCell::new(Vec::new()));
    let notes2 = notes.clone();
    let changed = Rc::new(RefCell::new(0usize));
    let changed2 = changed.clone();
    let repaired = Rc::new(RefCell::new(0usize));
    let repaired2 = repaired.clone();
    let mut s = DiskReaderStore::new(
        Box::new(|| 42.5),
        Box::new(|| false),
        Box::new(|_| {}),
        Box::new(move |t, b| notes2.borrow_mut().push((t.to_owned(), b.to_owned()))),
        Box::new(move || *changed2.borrow_mut() += 1),
        Box::new(move |saved| {
            *repaired2.borrow_mut() += 1;
            assert!(saved.is_empty());
        }),
    );
    assert_eq!(s.now(), 42.5);
    assert!(!s.pane());
    s.notify("title", "body");
    s.agents_changed();
    s.repair(&mut Vec::new());
    assert_eq!(notes.borrow().as_slice(), [("title".to_owned(), "body".to_owned())]);
    assert_eq!(*changed.borrow(), 1);
    assert_eq!(*repaired.borrow(), 1);
}

#[test]
fn the_reader_loads_defaults_from_a_missing_or_broken_file() {
    let root = temp_root();
    let file = root.join("gemini-reader.json");
    let mut reader = GeminiReader::new(store(), file.clone(), root.clone());
    let view = reader.view();
    assert_eq!(view.get("status").and_then(Value::as_str), Some("unknown"));
    // A broken file: the defaults again, not an error.
    std::fs::write(&file, "{broken").expect("broken file");
    let mut reader = GeminiReader::new(store(), file.clone(), root.clone());
    let view = reader.view();
    assert_eq!(view.get("status").and_then(Value::as_str), Some("unknown"));
    // A saved file with Hebrew text comes back as written.
    let mut s = store();
    s.write(&file, "{\"status\":\"signed-in\",\"counter\":7,\"note\":\"שלום\"}").expect("write");
    let mut reader = GeminiReader::new(store(), file.clone(), root.clone());
    let view = reader.view();
    assert_eq!(view.get("status").and_then(Value::as_str), Some("signed-in"));
    assert_eq!(view.get("counter").and_then(Value::as_f64), Some(7.0));
    assert_eq!(view.get("note").and_then(Value::as_str), Some("שלום"));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_path_is_only_ever_the_argument() {
    // No environment or home is consulted: a path under the temp folder is read and written as given.
    let root = temp_root();
    let mut s = store();
    let file: &Path = &root.join("sub").join("reader.json");
    s.write(file, "x").expect("write");
    assert_eq!(s.read(file).as_deref(), Some("x"));
    let _ = std::fs::remove_dir_all(&root);
}
