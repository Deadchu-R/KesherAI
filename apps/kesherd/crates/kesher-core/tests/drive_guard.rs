//! CX4.2: the drive guard gives what the TypeScript gives (tools/identity/fixtures/drive-guard.ts writes the fixture;
//! made-up readings), and the watch and the real free-space read work.

mod golden;

use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kesher_core::drive_guard as d;
use kesher_core::json::Value;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn reading(v: &Value) -> Option<f64> {
    match v.as_str() {
        Some("nan") => Some(f64::NAN),
        Some("inf") => Some(f64::INFINITY),
        Some(_) => None,
        None => v.as_f64(),
    }
}

#[test]
fn the_drive_guard_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("drive-guard") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "texts" => {
                let pair = |(a, b): (&str, &str)| Value::Arr(vec![Value::text(a), Value::text(b)]);
                Value::Arr(vec![Value::number(d::PAUSE_BELOW), Value::number(d::RESUME_ABOVE), Value::text(d::LOW_SPACE_NOTE), pair(d::LOW_SPACE_NOTICE), pair(d::RESUMED_NOTICE)])
            }
            "guard" => {
                let mut guard = match input.get("limits").expect("limits") {
                    Value::Arr(l) => d::DriveGuard::new(l[0].as_f64().unwrap(), l[1].as_f64().unwrap()),
                    _ => d::DriveGuard::default(),
                };
                let steps = list(input.get("readings").expect("readings")).iter().map(|r| {
                    let u = guard.update(reading(r));
                    Value::Obj(vec![
                        ("paused".into(), Value::Bool(u.paused)),
                        ("changed".into(), Value::Bool(u.changed)),
                        ("free".into(), guard.free_bytes().map_or(Value::Null, Value::number)),
                        ("now".into(), Value::Bool(guard.paused())),
                    ])
                });
                Value::Arr(steps.collect())
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert_eq!(checked, 4);
}

#[test]
fn the_watch_reads_at_once_reports_each_change_and_stops() {
    let guard = Arc::new(Mutex::new(d::DriveGuard::new(10.0, 20.0)));
    let (said, hears) = channel();
    let mut readings = vec![5.0, 6.0, 25.0].into_iter();
    let watch = d::watch_drive(guard.clone(), Duration::from_millis(5), move || readings.next(), move |paused, free| said.send((paused, free)).unwrap());
    let wait = Duration::from_secs(10);
    assert_eq!(hears.recv_timeout(wait), Ok((true, 5.0)));
    assert_eq!(hears.recv_timeout(wait), Ok((false, 25.0)));
    drop(watch);
    assert!(!guard.lock().unwrap().paused());
    assert!(hears.try_recv().is_err());
}

#[test]
fn the_free_space_of_the_temp_folder_is_read() {
    assert!(d::free_bytes_of(&std::env::temp_dir()).is_some_and(|free| free > 0.0));
    assert_eq!(d::free_bytes_of(&std::env::temp_dir().join("kesher-no-such-folder-1234")), None);
}
