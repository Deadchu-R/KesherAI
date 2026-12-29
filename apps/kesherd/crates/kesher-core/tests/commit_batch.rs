//! commit_batch.rs against the TypeScript (packages/core/src/commit-batch.identity.test.ts writes the fixture).

use kesher_core::commit_batch::*;
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/commit_batch.jsonl");

fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::Arr(a) => a.iter().map(|s| s.as_str().expect("a string").to_string()).collect(),
        _ => panic!("not an array"),
    }
}

fn switch(n: &Value, key: &str) -> Option<bool> {
    match n.get(key) {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

fn event(items: Vec<Value>) -> Value {
    Value::Arr(items)
}

fn batcher(input: &Value) -> Value {
    let quiet = input.get("quietMs").and_then(Value::as_f64).unwrap();
    let mut b = CommitBatcher::new(quiet, input.get("maxWaitMs").and_then(Value::as_f64));
    let mut events: Vec<Value> = Vec::new();
    let (mut clock, mut timer_set) = (0.0f64, false);
    let Some(Value::Arr(ops)) = input.get("ops") else { panic!("no ops") };
    for o in ops {
        if let Some(at) = o.get("at").and_then(Value::as_f64) {
            clock = at;
        }
        let fail = o.get("fail") == Some(&Value::Bool(true));
        let rethrow = o.get("rethrow") == Some(&Value::Bool(true));
        let flush = |b: &mut CommitBatcher, events: &mut Vec<Value>, timer_set: &mut bool, rethrow: bool| {
            let mut made: Vec<Value> = Vec::new();
            let mut commit = |m: &str| {
                made.push(event(vec![Value::text("commit"), Value::text(m)]));
                if fail { Err("commit failed".to_string()) } else { Ok(()) }
            };
            let r = b.flush(clock, &mut commit);
            if r.cleared {
                events.push(event(vec![Value::text("clear")]));
            }
            events.extend(made);
            *timer_set = false;
            if let Some(e) = r.failed {
                events.push(event(vec![Value::text("error"), Value::text(e.clone())]));
                if rethrow {
                    events.push(event(vec![Value::text("reject"), Value::text(e)]));
                }
            }
        };
        match o.get("op").and_then(Value::as_str).unwrap() {
            "mark" => match b.mark(o.get("message").and_then(Value::as_str).unwrap_or(""), clock) {
                Marked::Flush => flush(&mut b, &mut events, &mut timer_set, true),
                Marked::Timer { cleared, wait_ms } => {
                    if cleared {
                        events.push(event(vec![Value::text("clear")]));
                    }
                    timer_set = true;
                    events.push(event(vec![Value::text("timer"), Value::number(wait_ms)]));
                }
            },
            "flush" => flush(&mut b, &mut events, &mut timer_set, rethrow),
            _ => {
                if timer_set {
                    flush(&mut b, &mut events, &mut timer_set, false);
                }
            }
        }
        events.push(event(vec![Value::text("waiting"), Value::number(b.waiting() as f64)]));
    }
    Value::Arr(events)
}

#[test]
fn same_as_typescript() {
    let mut n = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let input = case.get("in").unwrap();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "batchMessage" => Value::text(batch_message(&strings(input))),
            "runNoteAllowed" => {
                let kind = input.get("kind").and_then(Value::as_str);
                let s = input.get("n").unwrap();
                Value::Bool(run_note_allowed(kind, switch(s, "runDone"), switch(s, "runFailed"), switch(s, "runApproval")))
            }
            "batcher" => batcher(input),
            other => panic!("unknown fn {other}"),
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
        n += 1;
    }
    assert!(n > 100);
}
