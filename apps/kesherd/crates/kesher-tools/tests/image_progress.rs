//! `image_progress.rs` against what `image-progress.ts` answers: the header, the key, and the bounded, expiring
//! store, each case as the TypeScript wrote it in `image_progress.jsonl`.

use std::cell::Cell;
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_tools::image_progress::{image_job_key, ImageProgress, IMAGE_JOB_HEADER};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/image_progress.jsonl");

fn cases() -> Vec<Value> {
    FIXTURE.lines().filter(|line| !line.is_empty()).map(|line| Value::parse(line).expect("JSON")).collect()
}

#[test]
fn header_and_key() {
    for case in cases() {
        if case.get("fn").and_then(Value::as_str) != Some("header") && case.get("fn").and_then(Value::as_str) != Some("key") {
            continue;
        }
        match case.get("fn").and_then(Value::as_str).unwrap() {
            "header" => assert_eq!(IMAGE_JOB_HEADER, case.get("out").and_then(Value::as_str).unwrap()),
            "key" => {
                let raw = case.get("in").unwrap();
                let got = image_job_key(raw).map(Value::text).unwrap_or(Value::Null);
                assert_eq!(got.write(), case.get("out").unwrap().write(), "{}", case.write());
            }
            _ => unreachable!(),
        }
    }
}

#[test]
fn store_joins_expires_and_forgets() {
    let now = Rc::new(Cell::new(0i64));
    let clock = Rc::clone(&now);
    let mut store = ImageProgress::with_clock(move || clock.get());
    for case in cases() {
        let Some(fn_name) = case.get("fn").and_then(Value::as_str) else { continue };
        if fn_name == "header" || fn_name == "key" {
            continue;
        }
        let key = case.get("key").and_then(Value::as_str).unwrap();
        let want = case.get("out").unwrap();
        now.set(case.get("now").and_then(Value::as_f64).unwrap() as i64);
        match fn_name {
            "set" => {
                store.set(key, case.get("p").unwrap().clone());
                assert_eq!(store.get(key).map(|v| v.write()).unwrap_or_else(|| "null".to_string()), want.write(), "{}", case.write());
            }
            "get" => {
                assert_eq!(store.get(key).map(|v| v.write()).unwrap_or_else(|| "null".to_string()), want.write(), "{}", case.write());
            }
            "done" => {
                store.done(key);
                assert_eq!(store.get(key).map(|v| v.write()).unwrap_or_else(|| "null".to_string()), want.write(), "{}", case.write());
            }
            _ => panic!("unknown fn {fn_name}"),
        }
    }
}
