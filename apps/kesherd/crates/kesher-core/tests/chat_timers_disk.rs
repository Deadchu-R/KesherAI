use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_base::json::Value;
use kesher_core::chat_timers::{TimerFile, TimerStorage};
use kesher_core::chat_timers_disk::DiskTimerStorage;

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("kesher-chat-timers-disk-{label}-{}-{id}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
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

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

#[test]
fn missing_files_read_as_none() {
    let dir = TempDir::new("missing");
    let mut store = DiskTimerStorage::new(dir.path());
    assert_eq!(store.path(TimerFile::Timers), dir.path().join("timers.json"));
    assert_eq!(store.path(TimerFile::ScheduledRuns), dir.path().join("scheduled-runs.json"));
    assert_eq!(store.read(TimerFile::Timers), None);
    assert_eq!(store.read(TimerFile::ScheduledRuns), None);
}

#[test]
fn write_then_read_matches_typescript_bytes() {
    let dir = TempDir::new("roundtrip");
    let mut store = DiskTimerStorage::new(dir.path().join("nested"));

    let timers = vec![obj(vec![
        ("id", Value::text("abc12345")),
        ("convId", Value::text("chat-1")),
        ("prompt", Value::text("Check the build")),
        ("due", Value::number(1_765_000_000_000.0)),
        ("setAt", Value::number(1_764_999_000_000.0)),
        ("meta", obj(vec![("nested", Value::Arr(vec![Value::Bool(true), Value::Null]))])),
    ])];
    store.write(TimerFile::Timers, &timers);

    let raw_timers = fs::read_to_string(store.path(TimerFile::Timers)).expect("read timers.json");
    let expected_timers = concat!(
        "[\n",
        " {\n",
        "  \"id\": \"abc12345\",\n",
        "  \"convId\": \"chat-1\",\n",
        "  \"prompt\": \"Check the build\",\n",
        "  \"due\": 1765000000000,\n",
        "  \"setAt\": 1764999000000,\n",
        "  \"meta\": {\n",
        "   \"nested\": [\n",
        "    true,\n",
        "    null\n",
        "   ]\n",
        "  }\n",
        " }\n",
        "]",
    );
    assert_eq!(raw_timers, expected_timers);
    assert_eq!(store.read(TimerFile::Timers), Some(Value::Arr(timers)));

    let runs = vec![obj(vec![
        ("id", Value::text("run00001")),
        ("taskId", Value::text("task0001")),
        ("name", Value::text("Morning check")),
        ("convId", Value::text("chat-2")),
        ("at", Value::number(1_765_000_000_000.0)),
        ("status", Value::text("ok")),
    ])];
    store.write(TimerFile::ScheduledRuns, &runs);

    let raw_runs = fs::read_to_string(store.path(TimerFile::ScheduledRuns)).expect("read scheduled-runs.json");
    let expected_runs = r#"[{"id":"run00001","taskId":"task0001","name":"Morning check","convId":"chat-2","at":1765000000000,"status":"ok"}]"#;
    assert_eq!(raw_runs, expected_runs);
    assert_eq!(store.read(TimerFile::ScheduledRuns), Some(Value::Arr(runs)));
}

#[test]
fn empty_lists_write_empty_array_bytes() {
    let dir = TempDir::new("empty");
    let mut store = DiskTimerStorage::new(dir.path());
    store.write(TimerFile::Timers, &[]);
    store.write(TimerFile::ScheduledRuns, &[]);
    assert_eq!(fs::read_to_string(store.path(TimerFile::Timers)).unwrap(), "[]");
    assert_eq!(fs::read_to_string(store.path(TimerFile::ScheduledRuns)).unwrap(), "[]");
    assert_eq!(store.read(TimerFile::Timers), Some(Value::Arr(vec![])));
    assert_eq!(store.read(TimerFile::ScheduledRuns), Some(Value::Arr(vec![])));
}

#[test]
fn broken_file_reads_none_and_is_backed_up_before_overwrite() {
    let dir = TempDir::new("broken");
    let mut store = DiskTimerStorage::new(dir.path());
    let path = store.path(TimerFile::Timers);
    let broken = "{not valid json";
    fs::write(&path, broken).expect("seed broken file");

    assert_eq!(store.read(TimerFile::Timers), None);

    let replacement = vec![obj(vec![
        ("id", Value::text("t1")),
        ("convId", Value::text("c1")),
        ("prompt", Value::text("ok")),
        ("due", Value::number(42.0)),
        ("setAt", Value::number(1.0)),
    ])];
    store.write(TimerFile::Timers, &replacement);

    assert_eq!(store.read(TimerFile::Timers), Some(Value::Arr(replacement)));

    let backups: Vec<_> = fs::read_dir(dir.path())
        .expect("list dir")
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().starts_with("timers.json.damaged-"))
        .collect();
    assert_eq!(backups.len(), 1, "damaged file must be copied aside once");
    assert_eq!(fs::read_to_string(backups[0].path()).unwrap(), broken);
}

#[test]
fn hebrew_text_roundtrips_byte_for_byte() {
    let dir = TempDir::new("hebrew");
    let mut store = DiskTimerStorage::new(dir.path());
    let prompt = "לבדוק את הבנייה בעוד שעה (שלום עולם!)";
    let name = "סיכום בוקר יומי";
    let timers = vec![obj(vec![
        ("id", Value::text("heb1")),
        ("convId", Value::text("chat-heb")),
        ("prompt", Value::text(prompt)),
        ("due", Value::number(1_765_000_060_000.0)),
        ("setAt", Value::number(1_765_000_000_000.0)),
    ])];
    let runs = vec![obj(vec![
        ("id", Value::text("r1")),
        ("taskId", Value::text("heb1")),
        ("name", Value::text(name)),
        ("convId", Value::text("chat-heb")),
        ("at", Value::number(1_765_000_060_000.0)),
        ("status", Value::text("ok")),
        ("excerpt", Value::text("הכול עבר בהצלחה")),
    ])];

    store.write(TimerFile::Timers, &timers);
    store.write(TimerFile::ScheduledRuns, &runs);

    let raw_timers = fs::read(store.path(TimerFile::Timers)).expect("read timers bytes");
    let expected_prompt_field = format!("\"prompt\": \"{prompt}\"");
    assert!(
        raw_timers.windows(expected_prompt_field.len()).any(|w| w == expected_prompt_field.as_bytes()),
        "Hebrew UTF-8 bytes must be written unescaped"
    );

    let raw_runs = fs::read(store.path(TimerFile::ScheduledRuns)).expect("read runs bytes");
    let expected_name_field = format!("\"name\":\"{name}\"");
    assert!(
        raw_runs.windows(expected_name_field.len()).any(|w| w == expected_name_field.as_bytes()),
        "Hebrew UTF-8 bytes in scheduled-runs.json must be written unescaped"
    );

    assert_eq!(store.read(TimerFile::Timers), Some(Value::Arr(timers)));
    assert_eq!(store.read(TimerFile::ScheduledRuns), Some(Value::Arr(runs)));
}

#[test]
fn failed_write_leaves_old_file_whole() {
    let dir = TempDir::new("failed-write");
    let mut store = DiskTimerStorage::new(dir.path());
    let path = store.path(TimerFile::Timers);

    let original = vec![obj(vec![
        ("id", Value::text("orig")),
        ("convId", Value::text("chat-1")),
        ("prompt", Value::text("keep me")),
        ("due", Value::number(100.0)),
        ("setAt", Value::number(10.0)),
    ])];
    store.write(TimerFile::Timers, &original);
    let original_bytes = fs::read(&path).expect("read original bytes");

    // Hold the lock file so `try_write` / `write` cannot acquire it.
    let lock_path = dir.path().join("timers.json.lock");
    fs::write(&lock_path, "").expect("create lock");

    let next = vec![obj(vec![
        ("id", Value::text("new")),
        ("convId", Value::text("chat-1")),
        ("prompt", Value::text("should not land")),
        ("due", Value::number(200.0)),
        ("setAt", Value::number(20.0)),
    ])];
    let err = store.try_write(TimerFile::Timers, &next).expect_err("write must fail while locked");
    assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock);
    assert_eq!(fs::read(&path).unwrap(), original_bytes);

    store.write(TimerFile::Timers, &next);
    assert_eq!(fs::read(&path).unwrap(), original_bytes);
    fs::remove_file(&lock_path).expect("remove lock");

    // No stray temporary files should remain.
    let temps: Vec<_> = fs::read_dir(dir.path())
        .expect("list dir")
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(temps.is_empty(), "failed write must not leave temp files");

    // Also verify writing through a path whose parent is a file fails cleanly.
    let not_a_dir = dir.path().join("not-a-dir");
    fs::write(&not_a_dir, "blocker").expect("create blocking file");
    let bad_store = DiskTimerStorage::new(&not_a_dir);
    assert!(bad_store.try_write(TimerFile::Timers, &next).is_err());
    assert_eq!(fs::read_to_string(&not_a_dir).unwrap(), "blocker");
}

#[test]
fn non_utf8_broken_file_reads_none_and_is_backed_up() {
    let dir = TempDir::new("non-utf8");
    let mut store = DiskTimerStorage::new(dir.path());
    let path = store.path(TimerFile::ScheduledRuns);
    let broken_bytes = vec![0xff, 0xfe, 0x00, b'{'];
    fs::write(&path, &broken_bytes).expect("write invalid utf-8");

    assert_eq!(store.read(TimerFile::ScheduledRuns), None);
    store.write(TimerFile::ScheduledRuns, &[]);
    assert_eq!(store.read(TimerFile::ScheduledRuns), Some(Value::Arr(vec![])));

    let backups: Vec<_> = fs::read_dir(dir.path())
        .expect("list dir")
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().starts_with("scheduled-runs.json.damaged-"))
        .collect();
    assert_eq!(backups.len(), 1);
    assert_eq!(fs::read(backups[0].path()).unwrap(), broken_bytes);
}
