//! Replays `tests/fixtures/journal-capture.json`, recorded from the TypeScript by `fixtures/journal-capture.gen.mjs`.

use kesher_base::json::Value;
use kesher_core::journal_capture::{CaptureLoop, CaptureSettings, Screen};
use std::path::Path;

fn arr(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("not a list"),
    }
}

struct Fake(Value);

impl Screen for Fake {
    fn capture(&mut self, frame: &Path, _: &[&str]) -> Result<Value, String> {
        if let Value::Str(message) = &self.0 {
            return Err(message.clone());
        }
        std::fs::write(frame, "x").expect("frame");
        Ok(self.0.clone())
    }
}

#[test]
fn same_as_the_typescript() {
    let all = Value::parse(include_str!("fixtures/journal-capture.json")).expect("fixture");
    let dir = std::env::temp_dir().join(format!("kesher-journal-capture-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut journal = CaptureLoop::new(dir.clone());
    for (i, step) in arr(&all).iter().enumerate() {
        let get = |key: &str| step.get(key).expect(key);
        let s = get("settings");
        let settings = CaptureSettings {
            enabled: s.get("enabled") == Some(&Value::Bool(true)),
            interval_sec: s.get("intervalSec").and_then(Value::as_f64).expect("interval"),
            paused_until: s.get("pausedUntil").and_then(Value::as_f64),
            exclude: arr(s.get("excludeApps").expect("exclude"))
                .iter()
                .map(|a| a.as_str().expect("app").to_string())
                .collect(),
        };
        let now = get("now").as_f64().expect("now");
        let tick = journal.tick(&settings, &mut Fake(get("grab").clone()), &|| now, &|_| 330);
        tick.result.expect("files");
        assert_eq!(tick.summarize.as_deref(), get("summarized").as_str(), "step {i}");
        assert_eq!(tick.next_ms, get("delay").as_f64(), "step {i}");
        assert_eq!(&journal.state(), get("state"), "step {i}");
        let Value::Obj(days) = get("files") else {
            panic!("files");
        };
        assert_eq!(std::fs::read_dir(&dir).map_or(0, Iterator::count), days.len());
        for (day, want) in days {
            let folder = dir.join(day);
            let mut frames: Vec<String> = std::fs::read_dir(folder.join("frames"))
                .expect("frames")
                .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
                .collect();
            frames.sort();
            let want_frames: Vec<&str> = arr(want.get("frames").expect("frames"))
                .iter()
                .map(|f| f.as_str().expect("name"))
                .collect();
            assert_eq!(frames, want_frames, "step {i} {day}");
            let log = std::fs::read_to_string(folder.join("captures.jsonl")).unwrap_or_default();
            assert_eq!(Some(log.as_str()), want.get("log").and_then(Value::as_str), "step {i}");
        }
    }
    std::fs::remove_dir_all(&dir).expect("cleanup");
}
