//! reroute_offer.rs against the TypeScript (packages/core/src/reroute-offer.ts), and its refusals.

mod golden;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::reroute_offer::*;

fn ev(ty: &str, steered: Option<bool>) -> Value {
    let mut members = vec![("type".to_string(), Value::text(ty))];
    if let Some(s) = steered {
        members.push(("steered".to_string(), Value::Bool(s)));
    }
    Value::Obj(members)
}

#[test]
fn golden_cases() {
    for (line, value) in golden::cases("reroute_offer") {
        let Value::Obj(members) = &value else { panic!("a case is an object: {line}") };
        let get = |k: &str| members.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
        let fn_name = get("fn").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        let input = get("in").unwrap_or(Value::Null);
        let expected = get("out").unwrap_or(Value::Null);
        let got = match fn_name.as_str() {
            "isOutOfMemory" => Value::Bool(is_out_of_memory(input.as_str().unwrap_or(""))),
            "offerShown" => {
                let events: Vec<Value> = match &input {
                    Value::Arr(items) => items.clone(),
                    _ => Vec::new(),
                };
                Value::Bool(offer_shown(&events))
            }
            other => panic!("unknown {other}"),
        };
        assert_eq!(got.write(), expected.write(), "{line}");
    }
}

#[test]
fn a_silent_model_call_makes_one_offer_a_first_word_cancels_it() {
    let slow: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&slow);
    let watch = watch_first_word(move |reason| seen.lock().unwrap().push(reason.to_string()), 10);
    std::thread::sleep(Duration::from_millis(40));
    watch.stop();
    assert_eq!(*slow.lock().unwrap(), vec!["slow"]);

    let quick: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&quick);
    let watch = watch_first_word(move |reason| seen.lock().unwrap().push(reason.to_string()), 10);
    watch.word();
    std::thread::sleep(Duration::from_millis(40));
    watch.stop();
    assert!(quick.lock().unwrap().is_empty());
}

#[test]
fn stopping_a_watch_does_not_wait_for_its_timer() {
    let started = std::time::Instant::now();
    watch_first_word(|_| panic!("stopped before the timer ended"), 60_000).stop();
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[test]
fn the_reroute_mark_is_per_chat_and_ends_with_clear() {
    let mut m = RerouteMarks::default();
    m.mark("c1");
    assert!(m.has("c1"));
    assert!(!m.has("c2"));
    m.clear("c1");
    assert!(!m.has("c1"));
}

#[test]
fn offer_shown_scans_back_to_the_last_user_message() {
    assert!(offer_shown(&[ev("user", None), ev("reroute_offer", None)]));
    assert!(!offer_shown(&[ev("user", None), ev("reroute_offer", None), ev("user", None)]));
    assert!(!offer_shown(&[]));
    assert!(offer_shown(&[ev("user", Some(true)), ev("reroute_offer", None)]));
    assert!(!offer_shown(&[ev("reroute_offer", None), ev("user", Some(false))]));
}
