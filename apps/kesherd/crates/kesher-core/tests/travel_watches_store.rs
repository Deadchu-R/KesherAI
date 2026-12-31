//! `TravelWatches` answers and writes its file as the TypeScript does (travel-watches-store.identity.test.ts).

use kesher_base::json::Value;
use kesher_core::travel_watches::*;

const NOON: i64 = 1_795_867_200_000;
const HOUR: i64 = 3_600_000;

/// "every N hours" only, as the script uses.
struct Every;

impl ScheduleGrammar for Every {
    fn parse(&self, when: &str, _: i64) -> Result<ScheduleKind, String> {
        Ok(ScheduleKind::Repeat(when.to_string()))
    }
    fn next_run(&self, when: &str, after: i64) -> i64 {
        after + when.split(' ').nth(1).and_then(|h| h.parse().ok()).unwrap_or(6) * HOUR
    }
}

struct Deps {
    prices: Vec<Result<(f64, String), String>>,
    sent: Vec<Value>,
}

impl WatchDeps for Deps {
    fn price(&mut self, _: &Watch) -> Result<(f64, String), String> {
        if self.prices.is_empty() { Err("no more".into()) } else { self.prices.remove(0) }
    }
    fn notify(&mut self, title: &str, body: &str) {
        self.sent.push(Value::Arr(vec![Value::text(title), Value::text(body)]));
    }
    fn rule(&self) -> (DropRule, f64) {
        (DEFAULT_DROP, 6.0)
    }
}

fn answer(made: Result<Value, String>) -> Value {
    made.unwrap_or_else(Value::text)
}

#[test]
fn matches_the_typescript() {
    let cases: Vec<Value> = include_str!("fixtures/travel_watches_store.jsonl").lines().map(|l| Value::parse(l).unwrap()).collect();
    let folder = std::env::temp_dir().join(format!("kesher-watches-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let file = folder.join("travel-watches.json");
    std::fs::write(&file, cases[0].get("seed").and_then(Value::as_str).unwrap()).unwrap();
    let mut n = 0;
    let mut watches = TravelWatches::with_ids(file.clone(), move || {
        n += 1;
        format!("id{n}")
    });
    let mut deps = Deps {
        prices: vec![Ok((2000.0, "אל על".into())), Err("x".repeat(250)), Ok((1500.5, "w".into())), Ok((1400.0, String::new()))],
        sent: Vec::new(),
    };
    let flight = Value::parse(r#"{"from":"TLV","to":"ATH","depart":"2026-12-20","return":"2026-12-27"}"#).unwrap();
    let title = "  טיסה  ".repeat(20);
    let mut at = Now { ms: NOON, offset_min: 0 };
    let mut done = 1;
    let mut step = |answer: Value, deps: &mut Deps| {
        let got = Value::Obj(vec![
            ("answer".into(), answer),
            ("sent".into(), Value::Arr(std::mem::take(&mut deps.sent))),
            ("file".into(), Value::text(std::fs::read_to_string(&file).unwrap())),
        ]);
        assert_eq!(got.write(), cases[done].write(), "step {done}");
        done += 1;
    };
    let track = |until| Track {
        kind: "flight",
        query: flight.clone(),
        when: "every 2 hours",
        until: Some(until),
        max_ils: None,
        drop_percent: None,
        saved_id: None,
        title: None,
    };
    let b = Value::Bool;
    step(answer(watches.add("flight", flight.clone(), Some(1600.5), at).unwrap()), &mut deps);
    let tracked = Track { drop_percent: Some(2.5), saved_id: Some("s"), title: Some(&title), ..track("2026-12-01") };
    step(answer(watches.track(tracked, &Every, at).unwrap()), &mut deps);
    step(answer(watches.track(track("2026-01-01"), &Every, at).unwrap()), &mut deps);
    let polled = watches.poll_due(None, &mut deps, &Every, at).unwrap();
    step(Value::number(polled as f64), &mut deps);
    at.ms += 7 * HOUR;
    let polled = watches.poll_due(None, &mut deps, &Every, at).unwrap();
    step(Value::number(polled as f64), &mut deps);
    let ran = watches.run_now("id1", &mut deps, &Every, at).unwrap();
    step(b(ran), &mut deps);
    let ran = watches.run_now("none", &mut deps, &Every, at).unwrap();
    step(b(ran), &mut deps);
    step(b(watches.set_title("id1", "  שם  ").unwrap()), &mut deps);
    step(b(watches.set_title("id1", " ").unwrap()), &mut deps);
    step(b(watches.set_paused("id2", true).unwrap()), &mut deps);
    for (id, until) in [("id2", Some("")), ("id2", Some("bad")), ("none", None)] {
        let got = match watches.reschedule(id, "every 3 hours", until, &Every, at).unwrap() {
            None => Value::Null,
            Some(Err(e)) => Value::text(e),
            Some(Ok((due, when))) => Value::Obj(vec![("due".into(), Value::number(due as f64)), ("when".into(), Value::text(when))]),
        };
        step(got, &mut deps);
    }
    step(b(watches.remove("id2").unwrap()), &mut deps);
    step(b(watches.remove("id2").unwrap()), &mut deps);
    for _ in 0..8 {
        watches.add("flight", flight.clone(), None, at).unwrap().ok();
    }
    step(answer(watches.add("flight", flight.clone(), None, at).unwrap()), &mut deps);
    assert_eq!(done, cases.len());

    // A broken file is an error and stays as it is.
    std::fs::write(&file, "{broken").unwrap();
    let mut broken = TravelWatches::new(file.clone());
    assert!(broken.add("flight", flight.clone(), None, at).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "{broken");
    std::fs::remove_dir_all(&folder).unwrap();
}
