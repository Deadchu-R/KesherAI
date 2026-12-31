//! The golden cases of `download-slots.ts` (written by `packages/core/src/download-slots.identity.test.ts`):
//! each case runs the same scenario through the Rust `DownloadSlots` and must give back the same results.

use kesher_core::download_slots::{DownloadSlots, Slot};
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/download_slots.jsonl");

fn num(value: &Value) -> f64 {
    value.as_f64().expect("a number")
}

fn text(value: &Value) -> &str {
    value.as_str().expect("a string")
}

fn steps(case: &Value) -> Vec<(String, String, Option<usize>)> {
    let Value::Arr(steps) = case.get("steps").expect("steps") else { panic!("steps is not an array") };
    steps.iter().map(|step| {
        let op = text(step.get("op").expect("op")).to_string();
        let who = step.get("who").map(text).unwrap_or_default().to_string();
        let slot = step.get("slot").and_then(|v| v.as_f64()).map(|n| n as usize);
        (op, who, slot)
    }).collect()
}

fn run(each: f64, total: f64, steps: &[(String, String, Option<usize>)]) -> Vec<bool> {
    let slots = DownloadSlots::new(each, total);
    let mut held: Vec<Option<Slot>> = Vec::new();
    let mut released: Vec<bool> = Vec::new();
    let mut out = Vec::new();
    for (op, who, slot) in steps {
        if op == "take" {
            match slots.take(who) {
                Some(slot) => {
                    held.push(Some(slot));
                    released.push(false);
                    out.push(true);
                }
                None => out.push(false),
            }
        } else {
            let index = slot.expect("a release names its slot");
            if released[index] {
                out.push(false);
            } else {
                released[index] = true;
                let slot = held.get_mut(index).and_then(|s| s.as_mut()).expect("a taken slot");
                slot.release();
                out.push(true);
            }
        }
    }
    out
}

#[test]
fn download_slots_match_the_typescript() {
    let mut seen = 0;
    for line in FIXTURE.lines().filter(|line| !line.trim().is_empty()) {
        let case = Value::parse(line).expect("a JSON case");
        let each = num(case.get("each").expect("each"));
        let total = num(case.get("total").expect("total"));
        let Value::Arr(out) = case.get("out").expect("out") else { panic!("out is not an array") };
        let expected: Vec<bool> = out.iter().map(|v| match v {
            Value::Bool(b) => *b,
            _ => panic!("out is not a boolean"),
        }).collect();
        let got = run(each, total, &steps(&case));
        assert_eq!(got, expected, "case {seen}: {line}");
        seen += 1;
    }
    assert!(seen > 0, "the fixture has cases");
}
