use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_base::json::Value;
use kesher_core::chat_timers::{TimerFile, TimerStorage};
use kesher_core::chat_timers_disk::DiskTimerStorage;

static NEXT: AtomicU64 = AtomicU64::new(0);

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "kesher-timers-disk-{name}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn timer(id: &str, prompt: &str) -> Value {
    Value::Obj(vec![
        ("id".into(), Value::text(id)),
        ("convId".into(), Value::text("c1")),
        ("prompt".into(), Value::text(prompt)),
        ("due".into(), Value::number(1_800_000_000_000.0)),
        ("setAt".into(), Value::number(1_700_000_000_000.0)),
    ])
}

fn run(id: &str, name: &str) -> Value {
    Value::Obj(vec![
        ("id".into(), Value::text(id)),
        ("taskId".into(), Value::text("t1")),
        ("name".into(), Value::text(name)),
        ("convId".into(), Value::text("c1")),
        ("at".into(), Value::number(1_700_000_000_000.0)),
        ("status".into(), Value::text("ok")),
    ])
}

#[test]
fn missing_file_reads_as_none() {
    let dir = folder("missing");
    let mut storage = DiskTimerStorage::new(&dir);
    assert_eq!(storage.read(TimerFile::Timers), None);
    assert_eq!(storage.read(TimerFile::ScheduledRuns), None);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn write_then_read_round_trips_both_files() {
    let dir = folder("round-trip");
    let mut storage = DiskTimerStorage::new(&dir);
    let timers = vec![timer("a1", "check the build"), timer("a2", "check the build again")];
    let runs = vec![run("r1", "News")];
    storage.write(TimerFile::Timers, &timers);
    storage.write(TimerFile::ScheduledRuns, &runs);
    assert_eq!(storage.read(TimerFile::Timers), Some(Value::Arr(timers.clone())));
    assert_eq!(storage.read(TimerFile::ScheduledRuns), Some(Value::Arr(runs.clone())));
    // The files are the TypeScript's: timers indented one space, runs compact.
    let timers_text = fs::read_to_string(dir.join("timers.json")).unwrap();
    assert!(timers_text.starts_with("[\n {\n  \"id\": \"a1\""), "timers.json:\n{timers_text}");
    assert!(!timers_text.ends_with('\n'));
    let runs_text = fs::read_to_string(dir.join("scheduled-runs.json")).unwrap();
    assert_eq!(runs_text, Value::Arr(runs).write());
    // A second write replaces the first.
    storage.write(TimerFile::Timers, &[]);
    assert_eq!(storage.read(TimerFile::Timers), Some(Value::Arr(vec![])));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn broken_file_reads_as_none() {
    let dir = folder("broken");
    fs::write(dir.join("timers.json"), "not json at all").unwrap();
    fs::write(dir.join("scheduled-runs.json"), "[{\"id\":").unwrap();
    let mut storage = DiskTimerStorage::new(&dir);
    assert_eq!(storage.read(TimerFile::Timers), None);
    assert_eq!(storage.read(TimerFile::ScheduledRuns), None);
    // A broken file is not a list: a JSON object reads back as itself, not as an array.
    fs::write(dir.join("timers.json"), "{\"id\": \"x\"}").unwrap();
    assert_eq!(storage.read(TimerFile::Timers), Value::parse("{\"id\": \"x\"}"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn hebrew_text_round_trips_byte_for_byte() {
    let dir = folder("hebrew");
    let mut storage = DiskTimerStorage::new(&dir);
    let timers = vec![timer("h1", "תבדוק את הבנייה בעוד שעה")];
    storage.write(TimerFile::Timers, &timers);
    assert_eq!(storage.read(TimerFile::Timers), Some(Value::Arr(timers.clone())));
    let text = fs::read_to_string(dir.join("timers.json")).unwrap();
    assert!(text.contains("תבדוק את הבנייה בעוד שעה"), "timers.json:\n{text}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn failed_write_leaves_the_old_file_whole() {
    let dir = folder("failed-write");
    let mut storage = DiskTimerStorage::new(&dir);
    let first = vec![timer("a1", "first")];
    storage.write(TimerFile::Timers, &first);
    let before = fs::read_to_string(dir.join("timers.json")).unwrap();
    // A directory in the way of every temp name makes the write fail before the rename.
    for n in 0..10_000 {
        let _ = fs::create_dir(dir.join(format!("timers.json.{}-{n}.tmp", std::process::id())));
    }
    storage.write(TimerFile::Timers, &[timer("a2", "second")]);
    assert_eq!(fs::read_to_string(dir.join("timers.json")).unwrap(), before);
    assert_eq!(storage.read(TimerFile::Timers), Some(Value::Arr(first)));
    let _ = fs::remove_dir_all(&dir);
}
