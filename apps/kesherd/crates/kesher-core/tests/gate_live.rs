//! TO-08 against the app: replays `fixtures/gate-live.jsonl` (tools/identity/fixtures/gate-live.ts) with the same
//! stand-in translator. Made-up text only.

use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

use kesher_core::gate_live::{Chunk, LiveTranslation, SentenceSplitter};
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/gate-live.jsonl");

fn lines(part: &str) -> Vec<Value> {
    let all: Vec<Value> = FIXTURE.lines().map(|l| Value::parse(l).expect("json")).filter(|v| v.get("part").and_then(Value::as_str) == Some(part)).collect();
    assert!(!all.is_empty(), "{part}");
    all
}

fn texts(v: &Value, key: &str) -> Vec<String> {
    match v.get(key) {
        Some(Value::Arr(all)) => all.iter().map(|t| t.as_str().expect("text").to_string()).collect(),
        _ => panic!("no list {key}"),
    }
}

fn chunk_values(chunks: Vec<Chunk>) -> Value {
    Value::Arr(chunks.into_iter().map(|c| Value::Arr(vec![Value::Str(c.text), Value::Str(c.gap), Value::Bool(c.keep)])).collect())
}

#[test]
fn a_stream_is_cut_as_recorded() {
    for case in lines("split") {
        let mut splitter = SentenceSplitter::default();
        let mut steps: Vec<Value> = texts(&case, "deltas").iter().map(|d| chunk_values(splitter.push(d))).collect();
        steps.push(chunk_values(splitter.flush()));
        let why = case.get("why").expect("why").write();
        assert_eq!(Value::Arr(steps).write(), case.get("chunks").expect("chunks").write(), "{why}");
    }
}

#[test]
fn a_stream_is_translated_as_recorded() {
    for case in lines("live") {
        let why = case.get("why").expect("why").write();
        let rule = case.get("rule").and_then(Value::as_str).expect("rule").to_string();
        let stop_after = case.get("stopAfter").and_then(Value::as_f64).map(|n| n as usize);
        let asked = Arc::new(Mutex::new(Vec::<String>::new()));
        let parts = Arc::new(Mutex::new(Vec::<String>::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let (seen, got) = (asked.clone(), parts.clone());
        let translate = Box::new(move |sentence: &str, stop: &AtomicBool| {
            let mut asked = seen.lock().unwrap();
            asked.push(sentence.to_string());
            if Some(asked.len()) == stop_after {
                stop.store(true, SeqCst);
            }
            match rule.as_str() {
                "fail-second" if asked.len() == 2 => Err("no translator".to_string()),
                "empty" => Ok("  ".to_string()),
                "padded" => Ok(format!("  [{sentence}]\n")),
                _ => Ok(format!("[{sentence}]")),
            }
        });
        let mut live = LiveTranslation::new(translate, Box::new(move |p| got.lock().unwrap().push(p.to_string())), stop).expect("thread");
        texts(&case, "deltas").iter().for_each(|d| live.push(d));
        match live.finish() {
            Ok(text) => assert_eq!(case.get("text").and_then(Value::as_str), Some(text.as_str()), "{why}"),
            Err(error) => assert_eq!(case.get("error").and_then(Value::as_str), Some(error.as_str()), "{why}"),
        }
        assert_eq!(*asked.lock().unwrap(), texts(&case, "asked"), "{why}");
        assert_eq!(*parts.lock().unwrap(), texts(&case, "parts"), "{why}");
    }
}
