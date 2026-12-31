//! travel_flights.rs against packages/core/src/travel/flights.ts (packages/core/src/travel-flights.identity.test.ts):
//! the same result for every case, with a fake network.

mod golden;

use std::cell::RefCell;

use kesher_core::json::Value;
use kesher_core::travel_flights::*;

struct Fake {
    reply: HttpReply,
    calls: RefCell<Vec<Value>>,
}

impl HttpFetch for Fake {
    fn get(&self, url: &str, headers: &[(&str, &str)]) -> Result<HttpReply, String> {
        let header = |name: &str| headers.iter().find(|(k, _)| *k == name).map_or(Value::Null, |(_, v)| Value::text(*v));
        self.calls.borrow_mut().push(Value::Obj(vec![("url".into(), Value::text(url)), ("token".into(), header("X-Access-Token")), ("accept".into(), header("Accept"))]));
        Ok(self.reply.clone())
    }
}

fn fares(v: &[Fare]) -> Value {
    Value::Arr(v.iter().map(Fare::to_value).collect())
}

fn list(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(a) => a.clone(),
        _ => panic!("an array"),
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap().to_string()
}

fn source(input: &Value) -> Value {
    let now = input.get("now").and_then(Value::as_f64).unwrap();
    let body = match input.get("body") {
        Some(Value::Str(s)) => s.clone(),
        Some(b) => b.write(),
        None => unreachable!(),
    };
    let reply = HttpReply { status: input.get("status").and_then(Value::as_f64).unwrap() as u16, retry_after: input.get("retryAfter").and_then(Value::as_str).map(str::to_string), body: Some(body) };
    let fake = Fake { reply, calls: RefCell::new(vec![]) };
    let clock = move || now;
    let src = Travelpayouts::new(&text(input, "token"), &fake, &clock);
    let q = input.get("q").unwrap();
    let query = || MonthQuery { from: text(q, "from"), to: text(q, "to"), month: text(q, "month"), return_month: q.get("returnMonth").and_then(Value::as_str).map(str::to_string), currency: text(q, "currency") };
    let result = match text(input, "kind").as_str() {
        "month" => src.month(&query()).map(|f| fares(&f)),
        "pairs" => src.pairs(&query()).map(|f| fares(&f)),
        _ => src.anywhere(&text(q, "from"), q.get("month").and_then(Value::as_str), &text(q, "currency")).map(|c| Value::Arr(c.iter().map(AnywhereCity::to_value).collect())),
    };
    let calls = Value::Arr(fake.calls.borrow().clone());
    match result {
        Ok(r) => Value::Obj(vec![("calls".into(), calls), ("result".into(), r)]),
        Err(e) => {
            let mut err = vec![("code".into(), Value::text(e.code())), ("message".into(), Value::text(e.message()))];
            if let FlightsError::RateLimited(r) = &e {
                err.push(("retryAfterMs".into(), Value::number(r.retry_after_ms)));
            }
            Value::Obj(vec![("calls".into(), calls), ("error".into(), Value::Obj(err))])
        }
    }
}

#[test]
fn same_as_typescript() {
    let mut seen = std::collections::BTreeSet::new();
    for (_, case) in golden::cases("travel_flights") {
        let name = text(&case, "fn");
        let input = case.get("in").unwrap();
        let want = case.get("out").unwrap();
        let got = match name.as_str() {
            "constants" => Value::Obj(vec![
                ("FLIGHTS_TIMEOUT_MS".into(), Value::number(FLIGHTS_TIMEOUT_MS)),
                ("DEFAULT_COOLDOWN_MS".into(), Value::number(DEFAULT_COOLDOWN_MS)),
                ("MAX_COOLDOWN_MS".into(), Value::number(MAX_COOLDOWN_MS)),
                ("TRAVELPAYOUTS_URL".into(), Value::text(TRAVELPAYOUTS_URL)),
                ("FLIGHTS_TTL_MS".into(), Value::number(FLIGHTS_TTL_MS)),
            ]),
            "retryAfterMs" => Value::number(retry_after_ms(input.get("v").and_then(Value::as_str), input.get("now").and_then(Value::as_f64).unwrap())),
            "bestPerDay" => fares(&best_per_day(&list(input).iter().map(Fare::from_value).collect::<Vec<_>>())),
            "parseTravelpayoutsFare" => parse_travelpayouts_fare(input).map_or(Value::Null, |f| f.to_value()),
            "cheapestPerCity" => Value::Arr(cheapest_per_city(&list(input.get("raw").unwrap()), &text(input, "from")).iter().map(AnywhereCity::to_value).collect()),
            "travelpayouts" => source(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{name}: {}", input.write());
        seen.insert(name);
    }
    assert_eq!(seen.len(), 6);
}

#[test]
fn a_rate_limit_says_the_wait_in_whole_seconds() {
    assert_eq!(RateLimitedError { retry_after_ms: 1500.0 }.message(), "Travelpayouts asked to wait (too many requests); try again in 2 s.");
}
