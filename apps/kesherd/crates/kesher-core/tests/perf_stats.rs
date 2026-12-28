//! SH3.2: the load signals give what the TypeScript gives (tools/identity/fixtures/perf-stats.ts writes the fixture;
//! made-up data only).

mod golden;

use kesher_core::json::Value;
use kesher_core::perf_stats as p;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("text")
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).expect("a number")
}

fn limit(v: &Value, default: f64) -> f64 {
    v.get("limit").and_then(Value::as_f64).unwrap_or(default)
}

fn line(l: Option<String>) -> Value {
    l.map_or(Value::Null, Value::Str)
}

fn lag(windows: &[Value]) -> Value {
    let mut lag = p::LoopLag::default();
    let out = windows.iter().map(|w| {
        let w = items(w);
        let number = |i: usize| w[i].as_f64().expect("a number");
        let over = lag.note(number(0), number(1), w[2].as_f64().unwrap_or(p::LOOP_LAG_MS));
        let seen = [("lastMaxMs", lag.last_max_ms), ("peakMs", lag.peak_ms), ("lastOverAt", lag.last_over_at), ("overCount", lag.over_count as f64)];
        Value::Arr(vec![Value::Bool(over), Value::Obj(seen.into_iter().map(|(k, v)| (k.to_string(), Value::number(v))).collect())])
    });
    Value::Arr(out.collect())
}

#[test]
fn the_load_signals_match_the_typescript() {
    let mut checked = 0;
    for (written, case) in golden::cases("perf-stats") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match text(&case, "fn") {
            "const" => Value::Arr([p::LOOP_LAG_MS, p::SLOW_ROUTE_MS, p::LAG_FAULT_MS, p::LAG_FAULT_EVERY_MS, p::SLOW_GIT_MS].map(Value::number).to_vec()),
            "lag" => lag(items(input)),
            "line" => line(p::loop_lag_line(num(input, "max"), num(input, "p99"), limit(input, p::LOOP_LAG_MS))),
            "route" => line(p::slow_route_line("POST", text(input, "route"), num(input, "ms"), 500, limit(input, p::SLOW_ROUTE_MS))),
            "category" => {
                let args: Vec<&str> = items(input.get("args").expect("args")).iter().map(|a| a.as_str().expect("an argument")).collect();
                Value::Str(p::spawn_category(text(input, "command"), &args))
            }
            "low" => Value::Bool(p::low_priority_category(input.as_str().expect("a category"))),
            "git" => line(p::slow_git_line(text(input, "category"), num(input, "ms"), input.get("sync") == Some(&Value::Bool(true)))),
            "stats" => {
                let mut stats = p::SpawnStats::default();
                for n in items(input.get("notes").expect("notes")) {
                    stats.note(n.as_str().expect("a category"));
                }
                let top = input.get("top").and_then(Value::as_f64).map_or(8, |n| n as usize);
                Value::Arr(vec![line(stats.flush(top)), line(stats.flush(8))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{written}");
        checked += 1;
    }
    assert!(checked > 120, "{checked}");
}
