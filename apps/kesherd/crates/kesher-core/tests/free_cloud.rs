//! KS-04: the free cloud rules answer as the TypeScript does (packages/core/src/free-cloud.identity.test.ts writes
//! `free_cloud.jsonl`), and as the recording of the model connections says (`provider-calls.jsonl`, part `limits`).

use kesher_core::free_cloud::*;
use kesher_core::json::Value;

const RECORDED: &str = include_str!("fixtures/free_cloud.jsonl");
const CALLS: &str = include_str!("fixtures/provider-calls.jsonl");

fn lines(text: &str) -> impl Iterator<Item = Value> + '_ {
    text.lines().filter(|l| !l.is_empty()).map(|l| Value::parse(l).expect("a JSON line"))
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or_else(|| panic!("{key} in {}", v.write()))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("{key} in {}", v.write()))
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => panic!("{key} in {}", v.write()),
    }
}

fn headers(v: &Value) -> Vec<(String, String)> {
    match v.get("headers") {
        Some(Value::Obj(m)) => m.iter().map(|(k, v)| (k.clone(), v.as_str().expect("a header").to_string())).collect(),
        _ => panic!("headers"),
    }
}

fn maybe(x: Option<f64>) -> Value {
    x.map_or(Value::Null, Value::number)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn usage(limiter: &mut RateLimiter, t: f64) -> Value {
    let (minute, day, blocked) = limiter.usage(t);
    obj(vec![("minute", Value::number(minute as f64)), ("day", Value::number(day)), ("blockedUntil", Value::number(blocked))])
}

fn limiter_step(limiter: &mut RateLimiter, step: &Value, t: f64) -> Value {
    let arg = step.get("arg").expect("arg");
    let mut result = Value::Null;
    match text(step, "act") {
        "note" => limiter.note(t),
        "rejected" => result = Value::number(limiter.rejected(&[], "x", t)),
        "wait" => result = Value::number(limiter.rejected(&[("retry-after".to_string(), arg.as_str().expect("a wait").to_string())], "x", t)),
        "success" => limiter.success(),
        "tokens" => limiter.add_tokens(arg.as_f64().expect("tokens"), t),
        _ => {}
    }
    obj(vec![
        ("act", step.get("act").expect("act").clone()),
        ("s", step.get("s").expect("s").clone()),
        ("arg", arg.clone()),
        ("result", result),
        ("check", limiter.check(t).to_value()),
        ("usage", usage(limiter, t)),
        ("tokens", Value::number(limiter.tokens(t))),
        ("kept", limiter.snapshot()),
    ])
}

fn answer(function: &str, i: &Value, expected: &Value) -> Value {
    match function {
        "redact" => {
            let keys: Vec<&str> = list(i, "keys").iter().map(|k| k.as_str().expect("a key")).collect();
            Value::text(redact(text(i, "text"), &keys))
        }
        "duration" => maybe(parse_duration(text(i, "text"))),
        "midnight" => Value::number(next_pt_midnight(num(i, "now"))),
        "wait" => maybe(retry_after_ms(&headers(i), text(i, "message"), num(i, "now"))),
        "classify" => {
            let status = i.get("status").and_then(Value::as_f64).map(|s| s as u16);
            let random = num(i, "random");
            classify_provider_error(status, &headers(i), text(i, "message"), num(i, "now"), &mut || random).to_value()
        }
        "limiter" => {
            let mut limiter = RateLimiter::new(num(i, "rpm") as u32, num(i, "rpd") as u32);
            let Value::Arr(steps) = expected else { panic!("steps") };
            Value::Arr(steps.iter().map(|s| limiter_step(&mut limiter, s, num(i, "now") + num(s, "s") * 1000.0)).collect())
        }
        "restore" => {
            let mut limiter = RateLimiter::new(1, 1);
            limiter.restore(i.get("saved"), num(i, "now"));
            limiter.snapshot()
        }
        "breaker" => {
            let open = num(i, "openMs");
            let mut breaker = CircuitBreaker::new(num(i, "threshold") as u32, open);
            let Value::Arr(steps) = expected else { panic!("steps") };
            Value::Arr(steps.iter().enumerate().map(|(n, s)| {
                let t = num(i, "now") + n as f64;
                match text(s, "act") {
                    "ok" => breaker.success(),
                    act => breaker.failure(t, act == "hard"),
                }
                obj(vec![("act", s.get("act").expect("act").clone()), ("allow", Value::Bool(breaker.allow(t))), ("until", Value::number(breaker.until(t))), ("later", Value::Bool(breaker.allow(t + open)))])
            }).collect())
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    let mut count = 0;
    for case in lines(RECORDED) {
        let expected = case.get("out").expect("out");
        let got = answer(text(&case, "fn"), case.get("in").expect("in"), expected);
        count += 1;
        if got != *expected {
            wrong.push(format!("{}\n  rust: {}", case.write(), got.write()));
        }
    }
    assert!(count > 100, "only {count} cases");
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(5).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn the_recording_of_the_model_connections_holds() {
    let limits = lines(CALLS).find(|l| l.get("part").and_then(Value::as_str) == Some("limits")).expect("the limits part");
    let now = num(&limits, "now");
    for e in list(&limits, "errors") {
        let status = e.get("status").and_then(Value::as_f64).map(|s| s as u16);
        let class = classify_provider_error(status, &headers(e), text(e, "message"), now, &mut || 0.0);
        assert_eq!(&class.to_value(), e.get("class").expect("class"), "{}", e.write());
        assert_eq!(&maybe(retry_after_ms(&headers(e), text(e, "message"), now)), e.get("wait").expect("wait"), "{}", e.write());
    }
    for d in list(&limits, "durations") {
        assert_eq!(&maybe(parse_duration(text(d, "text"))), d.get("ms").expect("ms"), "{}", d.write());
    }
    for m in list(&limits, "nextPtMidnight") {
        assert_eq!(next_pt_midnight(num(m, "from")), num(m, "at"), "{}", m.write());
    }
    let key = "example-key-000000";
    let raw = format!("Bearer abcdefghijklmnop and {key} and sk-{}", "0".repeat(14));
    assert_eq!(redact(&raw, &[key]), text(&limits, "redacted"));
}
