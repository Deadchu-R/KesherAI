//! Replays `tests/fixtures/journal-forget.json`, recorded from the TypeScript by `fixtures/journal-forget.gen.mjs`.

use kesher_base::json::Value;
use kesher_core::journal_forget::{cleanup, forget_day, forget_recent, Keep};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

const OFFSET: fn(f64) -> i32 = |_| 330;

fn members(v: &Value) -> &[(String, Value)] {
    match v {
        Value::Obj(m) => m,
        _ => panic!("not an object"),
    }
}

fn list(root: &Path, folder: &str, out: &mut BTreeMap<String, String>) {
    for entry in std::fs::read_dir(root.join(folder)).expect("list") {
        let name = entry.expect("entry").file_name().to_string_lossy().into_owned();
        let path = if folder.is_empty() { name } else { format!("{folder}/{name}") };
        if root.join(&path).is_dir() {
            list(root, &path, out);
        } else {
            let text = std::fs::read_to_string(root.join(&path)).expect("read");
            out.insert(path, text);
        }
    }
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-journal-forget-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("dir");
    dir
}

fn put(dir: &Path, path: &str, text: &str, at: f64) {
    let path = dir.join(path);
    std::fs::create_dir_all(path.parent().expect("parent")).expect("folders");
    std::fs::write(&path, text).expect("write");
    let file = std::fs::File::options().write(true).open(&path).expect("open");
    file.set_modified(UNIX_EPOCH + Duration::from_millis(at as u64))
        .expect("time");
}

#[test]
fn same_as_the_typescript() {
    let all = Value::parse(include_str!("fixtures/journal-forget.json")).expect("fixture");
    let now = all.get("now").and_then(Value::as_f64).expect("now");
    let dir = scratch("replay");
    for (path, text) in members(all.get("seed").expect("seed")) {
        let age = all.get("ages").and_then(|a| a.get(path)).and_then(Value::as_f64);
        put(&dir, path, text.as_str().expect("text"), now - age.unwrap_or(0.0) * 86_400_000.0);
    }
    let Some(Value::Arr(steps)) = all.get("steps") else {
        panic!("steps");
    };
    let keep = Keep { text_days: 90.0, frames_days: 7.0, recording_days: 30.0 };
    for (i, step) in steps.iter().enumerate() {
        let arg = step.get("arg").expect("arg");
        match step.get("f").and_then(Value::as_str) {
            Some("recent") => {
                let n = forget_recent(&dir, arg.as_f64().expect("minutes"), now, &OFFSET).expect("recent");
                assert_eq!(Some(n as f64), step.get("result").and_then(Value::as_f64), "step {i}");
            }
            Some("day") => forget_day(&dir, arg.as_str().expect("day")).expect("day"),
            Some("cleanup") => cleanup(&dir, &keep, now, &OFFSET).expect("cleanup"),
            other => panic!("unknown step {other:?}"),
        }
        let mut got = BTreeMap::new();
        list(&dir, "", &mut got);
        let want: BTreeMap<String, String> = members(step.get("files").expect("files"))
            .iter()
            .map(|(k, v)| (k.clone(), v.as_str().expect("text").to_string()))
            .collect();
        assert_eq!(got, want, "step {i}");
    }
    std::fs::remove_dir_all(&dir).expect("cleanup");
}

/// Stricter than the TypeScript: links are not followed and a frame name cannot leave the frames folder.
#[cfg(unix)]
#[test]
fn stays_inside_the_journal() {
    use std::os::unix::fs::symlink;
    let root = scratch("links");
    let (dir, outside) = (root.join("journal"), root.join("outside"));
    let now = 1_798_711_200_000.0; // 2026-12-31 10:00 UTC
    for path in ["frames/keep.jpg", "captures.jsonl", "recording.wav"] {
        put(&outside, path, "x", 0.0);
    }
    std::fs::create_dir_all(&dir).expect("dir");
    // A linked day: its frames stay at the frames age, and only the link goes at the text age.
    symlink(&outside, dir.join("2026-12-01")).expect("link");
    symlink(&outside, dir.join("2026-01-01")).expect("link");
    symlink(&outside, dir.join("recordings")).expect("link");
    let keep = Keep { text_days: 90.0, frames_days: 7.0, recording_days: 1.0 };
    cleanup(&dir, &keep, now, &OFFSET).expect("cleanup");
    assert!(std::fs::symlink_metadata(dir.join("2026-01-01")).is_err());
    forget_day(&dir, "2026-12-01").expect("day");
    assert!(std::fs::symlink_metadata(dir.join("2026-12-01")).is_err());

    symlink(&outside, dir.join("2026-12-31")).expect("link");
    assert!(forget_recent(&dir, 1e9, now, &OFFSET).is_err());
    std::fs::remove_file(dir.join("2026-12-31")).expect("unlink");

    let line = format!("{{\"t\":{now},\"frame\":\"../../../outside/frames/keep.jpg\"}}\n");
    put(&dir, "2026-12-31/captures.jsonl", &line, now);
    std::fs::create_dir_all(dir.join("2026-12-31/frames")).expect("frames");
    assert_eq!(forget_recent(&dir, 1.0, now, &OFFSET).expect("recent"), 1);

    for path in ["frames/keep.jpg", "captures.jsonl", "recording.wav"] {
        assert!(outside.join(path).is_file(), "{path}");
    }
    std::fs::remove_dir_all(&root).expect("cleanup");
}
