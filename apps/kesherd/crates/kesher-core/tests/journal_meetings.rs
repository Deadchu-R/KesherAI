//! Replays `tests/fixtures/journal-meetings.json`, recorded from the TypeScript by `fixtures/journal-meetings.gen.mjs`.

use kesher_base::json::Value;
use kesher_core::journal_meetings as m;

fn arr(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("not a list"),
    }
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

#[test]
fn same_as_the_typescript() {
    let all = Value::parse(include_str!("fixtures/journal-meetings.json")).expect("fixture");
    let now = all.get("now").and_then(Value::as_f64).expect("now");
    let dir = std::env::temp_dir().join(format!("kesher-journal-meetings-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let folder = dir.join("2026-12-31").join("meetings");
    std::fs::create_dir_all(&folder).expect("folder");
    for seed in arr(all.get("seed").expect("seed")) {
        let pair = arr(seed);
        std::fs::write(folder.join(format!("{}.json", text(&pair[0]))), text(&pair[1])).expect("seed");
    }
    for (i, step) in arr(all.get("steps").expect("steps")).iter().enumerate() {
        let a = arr(step.get("args").expect("args"));
        let day = text(&a[0]);
        let id = a.get(1).map_or("", text);
        let done = |r: Result<(), String>| r.map(|()| Value::Null);
        let got = match text(step.get("f").expect("f")) {
            "add" => m::add_segment(
                &dir,
                day,
                id,
                a[2].as_f64().unwrap_or(f64::NAN),
                text(&a[3]),
                a[4].as_str(),
                (a[5] != Value::Null).then(|| arr(&a[5])),
                now,
            ),
            "rec" => done(m::set_recording(&dir, day, id, Some(&a[2]).filter(|r| **r != Value::Null))),
            "replace" => done(m::replace_others(&dir, day, id, arr(&a[2]))),
            "read" => Ok(m::meeting(&dir, day, id).unwrap_or(Value::Null)),
            "list" => Ok(Value::Arr(m::meetings(&dir, day))),
            "delete" => done(m::delete_meeting(&dir, day, id)),
            other => panic!("unknown step {other}"),
        };
        match got {
            Ok(v) => assert_eq!(&v, step.get("result").expect("result"), "step {i}"),
            Err(e) => assert_eq!(Some(e.as_str()), step.get("error").and_then(Value::as_str), "step {i}"),
        }
        let Some(Value::Obj(files)) = step.get("files") else {
            panic!("files");
        };
        assert_eq!(std::fs::read_dir(&folder).expect("list").count(), files.len(), "step {i}");
        for (name, want) in files {
            let got = std::fs::read_to_string(folder.join(name)).expect("file");
            assert_eq!(got, text(want), "step {i} {name}");
        }
    }
    std::fs::remove_dir_all(&dir).expect("cleanup");
}
