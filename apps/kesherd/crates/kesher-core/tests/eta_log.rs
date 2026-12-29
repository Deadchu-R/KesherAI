//! Replays fixtures/eta_log.jsonl (written by packages/core/src/eta-log.identity.test.ts): the runs log, the stops
//! record and the work drive. Files are made in the test's own temporary folder.

mod golden;

use std::fs;
use std::path::Path;

use kesher_core::eta_log::{clean_stuck_records, drive_name, group_stats, other_work_drive, EtaLog, StuckDeps, StuckStop, StuckStops};
use kesher_core::json::Value;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn read(file: &Path) -> Value {
    fs::read_to_string(file).map_or(Value::Null, Value::text)
}

fn put(file: &Path, saved: Option<&Value>) {
    let _ = fs::remove_file(file);
    if let Some(saved) = saved.and_then(Value::as_str) {
        fs::write(file, saved).unwrap();
    }
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn eta(file: &Path, input: &Value) -> Value {
    put(file, input.get("saved"));
    let mut log = EtaLog::load(file);
    let mut out = vec![obj(vec![("records", Value::Arr(log.records().to_vec()))])];
    out.push(obj(vec![("n", Value::number(log.seed(list(input, "seed")) as f64)), ("file", read(file))]));
    for runs in list(input, "add") {
        let Value::Arr(runs) = runs else { panic!("runs") };
        out.push(obj(vec![("n", Value::number(log.add(runs) as f64)), ("file", read(file))]));
    }
    out.push(obj(vec![("stats", Value::Arr(group_stats(log.records())))]));
    Value::Arr(out)
}

fn stop(v: &Value) -> StuckStop {
    let text = |k| v.get(k).and_then(Value::as_str).unwrap().to_string();
    StuckStop {
        chat: text("kind") == "chat",
        reference: text("ref"),
        title: text("title"),
        minutes: v.get("minutes").and_then(Value::as_f64).unwrap(),
        waits: text("outcome") == "waits",
        at: v.get("at").and_then(Value::as_f64).unwrap(),
    }
}

struct Told {
    hebrew: bool,
    told: Vec<Value>,
}

impl StuckDeps for Told {
    fn phone(&mut self, title: &str, body: &str, path: &str) {
        self.told.push(Value::Arr(["phone", title, body, path].map(Value::text).into()));
    }
    fn lead(&mut self, kind: &str, text: &str) {
        self.told.push(Value::Arr(["lead", kind, text].map(Value::text).into()));
    }
    fn resume(&mut self, item: Value) {
        self.told.push(Value::Arr(vec![Value::text("resume"), item]));
    }
    fn hebrew(&self) -> bool {
        self.hebrew
    }
}

fn stops(file: &Path, input: &Value) -> Value {
    put(file, input.get("saved"));
    let hebrew = input.get("lang").and_then(Value::as_str) == Some("he");
    let mut record = StuckStops::new(file.to_path_buf(), Told { hebrew, told: Vec::new() });
    let before = record.recent();
    let answers = list(input, "stops").iter().map(|s| Value::Bool(record.record(&stop(s)))).collect();
    let told = record.deps().told.clone();
    let after = record.recent();
    let saved = Value::parse(&fs::read_to_string(file).unwrap()).unwrap();
    obj(vec![("before", Value::Arr(before)), ("answers", Value::Arr(answers)), ("told", Value::Arr(told)), ("after", Value::Arr(after)), ("file", saved)])
}

#[test]
fn replays_the_typescript() {
    let dir = std::env::temp_dir().join(format!("keta-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("x.json");
    for (line, case) in golden::cases("eta_log") {
        let input = case.get("in").expect("in");
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "eta" => eta(&file, input),
            "stops" => stops(&file, input),
            "line" => {
                let s = stop(input);
                Value::Arr(vec![Value::text(s.line(true)), Value::text(s.line(false)), s.resume_item()])
            }
            "clean" => Value::Arr(clean_stuck_records(input)),
            "driveName" => Value::text(drive_name(input.as_str().unwrap())),
            "drive" => {
                let Value::Arr(a) = input else { panic!("drive") };
                let at = |i: usize| a[i].as_str().unwrap();
                // Only the root is there.
                let device = |p: &str| (p == "/").then_some(1);
                other_work_drive(Some(at(0)), at(1), at(2) == "win32", &device).map_or(Value::Null, Value::text)
            }
            other => panic!("unknown op {other}"),
        };
        assert_eq!(out.write(), case.get("out").unwrap().write(), "{}", &line[..line.floor_char_boundary(300)]);
    }
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn another_disk_is_named_by_the_nearest_folder_that_is_there() {
    let device = |p: &str| match p {
        "/" => Some(1),
        "/mnt/work" => Some(2),
        _ => None,
    };
    assert_eq!(other_work_drive(Some("/mnt/work/a/b"), "/", false, &device), Some("/mnt/work".to_string()));
}
