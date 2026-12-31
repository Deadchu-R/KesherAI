//! Tests for [`kesher_core::dispatch_runs_disk::DiskRunsIo`] over real files in a temporary folder.

use kesher_core::dispatch_runs::{CappedJsonl, RunsIo};
use kesher_core::dispatch_runs_disk::DiskRunsIo;
use kesher_core::json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let n = DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("kesher-dispatch-runs-disk-{tag}-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run_row(at: f64, id: &str, executor: &str, why: Option<&str>) -> Value {
    let mut fields = vec![
        ("at".to_string(), Value::number(at)),
        ("id".to_string(), Value::text(id)),
        ("executor".to_string(), Value::text(executor)),
        ("cls".to_string(), Value::text("code")),
        ("ok".to_string(), Value::Bool(why.is_none())),
    ];
    if let Some(w) = why {
        fields.push(("why".to_string(), Value::text(w)));
    }
    Value::Obj(fields)
}

fn log_row(at: f64, id: &str, executor: &str, reason: &str) -> Value {
    Value::Obj(vec![
        ("at".to_string(), Value::number(at)),
        ("id".to_string(), Value::text(id)),
        ("executor".to_string(), Value::text(executor)),
        ("what".to_string(), Value::text("assign")),
        ("reason".to_string(), Value::text(reason)),
    ])
}

#[test]
fn missing_file_returns_none_and_empty_rows() {
    let tmp = TempDir::new("missing");
    let file = tmp.path().join("does-not-exist").join("runs.jsonl");
    let mut io = DiskRunsIo::new();
    assert_eq!(io.read(&file), None);

    let mut store = CappedJsonl::runs(&file, 10);
    assert!(store.rows(&mut io).is_empty());
    assert!(!file.exists());
}

#[test]
fn write_append_replace_and_read_roundtrip() {
    let tmp = TempDir::new("roundtrip");
    let file = tmp.path().join("nested").join("runs.jsonl");
    let mut io = DiskRunsIo::new();
    let mut store = CappedJsonl::runs(&file, 4);

    let r1 = run_row(1000.0, "t1", "worker-a", None);
    let r2 = run_row(2000.0, "t2", "worker-b", Some("failed check"));
    store.append(r1.clone(), &mut io);
    store.append(r2.clone(), &mut io);

    let raw = fs::read_to_string(&file).expect("file written");
    let expected = format!("{}\n{}\n", r1.write(), r2.write());
    assert_eq!(raw, expected);
    assert_eq!(io.read(&file).as_deref(), Some(expected.as_str()));

    // A fresh store reads back the same rows in order.
    let mut reloaded = CappedJsonl::runs(&file, 4);
    let rows = reloaded.rows(&mut io);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].write(), r1.write());
    assert_eq!(rows[1].write(), r2.write());

    // Appending past cap * 1.25 (4 * 1.25 = 5, so 6th row triggers replace) compacts to the newest 4.
    let mut all = vec![r1, r2];
    for i in 3..=6 {
        let r = run_row(i as f64 * 1000.0, &format!("t{i}"), "worker-a", None);
        all.push(r.clone());
        store.append(r, &mut io);
    }
    let after = fs::read_to_string(&file).expect("compacted file");
    let expected_after = all[2..].iter().map(Value::write).collect::<Vec<_>>().join("\n") + "\n";
    assert_eq!(after, expected_after);

    // No stray .tmp files left behind.
    let entries: Vec<_> = fs::read_dir(file.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(entries.len(), 1);
}

#[test]
fn broken_file_skips_bad_lines_and_append_never_rewrites() {
    let tmp = TempDir::new("broken");
    let file = tmp.path().join("runs.jsonl");

    let good1 = run_row(1.0, "a", "exec1", None);
    let good2 = run_row(2.0, "b", "exec2", None);
    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"{not json at all\n");
    bytes.extend_from_slice(b"   \n");
    bytes.extend_from_slice(format!("{}\n", good1.write()).as_bytes());
    bytes.extend_from_slice(b"{\"at\":123,\"executor\":\"missing-cls-and-ok\"}\n");
    bytes.extend_from_slice(b"bad-utf8:\xff\xfe\n");
    bytes.extend_from_slice(format!("{}\n", good2.write()).as_bytes());
    fs::write(&file, &bytes).expect("seed broken file");

    let mut io = DiskRunsIo::new();
    let mut store = CappedJsonl::runs(&file, 10);
    let rows = store.rows(&mut io);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].write(), good1.write());
    assert_eq!(rows[1].write(), good2.write());

    // Appending adds only the new line; the original broken bytes stay untouched.
    let good3 = run_row(3.0, "c", "exec1", None);
    store.append(good3.clone(), &mut io);
    let after = fs::read(&file).expect("read after append");
    let mut expected = bytes;
    expected.extend_from_slice(format!("{}\n", good3.write()).as_bytes());
    assert_eq!(after, expected);
}

#[test]
fn hebrew_text_preserved_byte_for_byte() {
    let tmp = TempDir::new("hebrew");
    let file = tmp.path().join("log.jsonl");
    let mut io = DiskRunsIo::new();
    let mut log = CappedJsonl::log(&file, 2);

    let r1 = log_row(10.0, "m1", "claude", "נבחרה המשימה הראשונה לבדיקה");
    let r2 = log_row(20.0, "m2", "gemini", "שגיאה בקובץ בעברית: שלום עולם");
    let r3 = log_row(30.0, "m3", "codex", "תיקון קצר ומהיר — הצליח");

    log.append(r1.clone(), &mut io);
    log.append(r2.clone(), &mut io);
    let before_compact = fs::read(&file).expect("read hebrew bytes");
    let expected_before = format!("{}\n{}\n", r1.write(), r2.write());
    assert_eq!(before_compact, expected_before.as_bytes());

    // Compact via replace (2 * 1.25 = 2.5, so 3rd row triggers replace).
    log.append(r3.clone(), &mut io);
    let after_compact = fs::read(&file).expect("read compacted hebrew bytes");
    let expected_after = format!("{}\n{}\n", r2.write(), r3.write());
    assert_eq!(after_compact, expected_after.as_bytes());

    let mut reloaded = CappedJsonl::log(&file, 2);
    let newest = reloaded.newest(Some(10.0), &mut io);
    assert_eq!(newest.len(), 2);
    assert_eq!(newest[0].write(), r3.write());
    assert_eq!(newest[1].write(), r2.write());
}

#[test]
fn failed_write_leaves_old_file_whole() {
    let tmp = TempDir::new("failed-write");
    let mut io = DiskRunsIo::new();

    // Case 1: target path's parent is an existing regular file.
    let blocker = tmp.path().join("blocker");
    let initial = b"original-bytes-\xd7\xa9\xd7\x9c\xd7\x95\xd7\x9d\n";
    fs::write(&blocker, initial).expect("write blocker");
    let child = blocker.join("runs.jsonl");
    assert!(!io.append(&child, "{\"ok\":true}\n"));
    assert!(!io.replace(&child, "{\"ok\":true}\n"));
    assert_eq!(fs::read(&blocker).expect("blocker intact"), initial);

    // Case 2: replace fails because target is a directory; directory content stays intact and no .tmp remains.
    let dir_target = tmp.path().join("as-dir");
    fs::create_dir_all(&dir_target).expect("create dir target");
    let inner = dir_target.join("keep.txt");
    fs::write(&inner, b"keep").expect("write inner");
    assert!(!io.replace(&dir_target, "should-fail\n"));
    assert_eq!(fs::read(&inner).expect("inner intact"), b"keep");
    let tmp_files: Vec<_> = fs::read_dir(tmp.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".tmp"))
        .collect();
    assert!(tmp_files.is_empty(), "leftover tmp files: {tmp_files:?}");

    // Case 3: CappedJsonl keeps previous in-memory rows when append fails.
    let mut store = CappedJsonl::runs(&child, 10);
    store.append(run_row(1.0, "x", "e", None), &mut io);
    assert!(store.rows(&mut io).is_empty());
}

#[cfg(windows)]
#[test]
fn failed_replace_on_locked_file_leaves_old_file_whole() {
    use std::os::windows::fs::OpenOptionsExt;

    let tmp = TempDir::new("locked-win");
    let file = tmp.path().join("runs.jsonl");
    let original = format!("{}\n", run_row(1.0, "keep", "worker", Some("שמור על הקובץ")).write());
    fs::write(&file, original.as_bytes()).expect("seed file");

    // Hold the file open with FILE_SHARE_READ only (no delete/rename sharing).
    let _lock = fs::OpenOptions::new().read(true).share_mode(1).open(&file).expect("lock file");
    let mut io = DiskRunsIo::new();
    assert!(!io.replace(&file, "overwritten\n"));

    assert_eq!(fs::read(&file).expect("read original"), original.as_bytes());
    let tmp_files: Vec<_> = fs::read_dir(tmp.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".tmp"))
        .collect();
    assert!(tmp_files.is_empty(), "leftover tmp files: {tmp_files:?}");
}
