//! SD6.7: how the travel parts are put together gives what the TypeScript gives
//! (packages/core/src/travel-index.identity.test.ts writes the fixture; made-up data only, no network).

use std::path::Path;

use kesher_core::json::Value;
use kesher_core::travel_index as t;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[derive(Default)]
struct FakeHttp(Vec<(String, Option<Value>, Option<u64>)>);

impl t::Http for FakeHttp {
    fn fetch(&mut self, url: &str, init: Option<&Value>, timeout_ms: Option<u64>) -> Result<(u16, String), String> {
        self.0.push((url.to_string(), init.cloned(), timeout_ms));
        Ok((200, String::new()))
    }
}

struct Fake<'a> {
    input: &'a Value,
    asked: Vec<Value>,
}

impl Fake<'_> {
    fn ask(&mut self, what: &str, arg: Option<Value>) {
        let mut row = vec![Value::text(what)];
        row.extend(arg);
        self.asked.push(Value::Arr(row));
    }

    fn search(&mut self, kind: &str, query: &Value) -> Result<Value, String> {
        self.ask(kind, Some(query.clone()));
        self.input.get("result").cloned().ok_or_else(|| "search failed".to_string())
    }
}

impl t::PriceHost for Fake<'_> {
    fn search_flights(&mut self, query: &Value) -> Result<Value, String> {
        self.search("flights", query)
    }

    fn search_stays(&mut self, query: &Value) -> Result<Value, String> {
        self.search("stays", query)
    }

    fn has_flight_key(&mut self) -> bool {
        self.ask("key", None);
        self.input.get("hasKey") == Some(&Value::Bool(true))
    }

    fn exact(&mut self, query: &Value) -> Result<Vec<Value>, String> {
        self.ask("exact", Some(query.clone()));
        match self.input.get("fares") {
            Some(Value::Str(_)) => Err("limited".to_string()),
            Some(fares) => Ok(items(fares).to_vec()),
            None => Ok(Vec::new()),
        }
    }

    fn usd_to(&mut self, currency: &str) -> Result<Option<f64>, String> {
        self.ask("usd", Some(Value::text(currency)));
        match self.input.get("rates").and_then(|r| r.get(currency)) {
            Some(Value::Str(_)) => Err("no rates".to_string()),
            rate => Ok(rate.and_then(Value::as_f64)),
        }
    }
}

fn run(name: &str, input: &Value) -> Value {
    match name {
        "fetch" => {
            let mut http = FakeHttp::default();
            let own = of(input, "ownSignal") == &Value::Bool(true);
            let init = Some(of(input, "init")).filter(|i| **i != Value::Null);
            t::real_fetch(&mut http, text(of(input, "url")), init, own).expect("an answer");
            let (url, init, timeout) = http.0.pop().expect("a request");
            let timeout = timeout.map_or(Value::Null, |ms| Value::number(ms as f64));
            obj(vec![("url", Value::text(url)), ("init", init.unwrap_or(Value::Obj(Vec::new()))), ("timeout", timeout)])
        }
        "files" => {
            let dir = Path::new("data");
            let f = t::travel_files(dir);
            let all = [f.rates, f.watches, f.ecb_rates, f.flight_prices, f.places, f.geocode, f.saved];
            assert!(all.iter().all(|p| p.parent() == Some(dir)));
            Value::Arr(all.iter().map(|p| Value::text(p.file_name().and_then(|n| n.to_str()).expect("a name"))).collect())
        }
        "rule" => t::watch_rule(input),
        "token" => Value::Bool(t::travelpayouts_token(input).is_some()),
        "ils" => {
            let mut fake = Fake { input, asked: Vec::new() };
            let got = t::to_ils(&mut fake, of(input, "amount").as_f64().expect("a number"), text(of(input, "currency")));
            let out = match got {
                Ok(ils) => ("ils", ils.map_or(Value::Null, Value::number)),
                Err(e) => ("error", Value::text(e)),
            };
            obj(vec![("asked", Value::Arr(fake.asked)), out])
        }
        "price" => {
            let mut fake = Fake { input, asked: Vec::new() };
            let out = match t::cheapest(&mut fake, of(input, "watch")) {
                Ok(r) => ("result", r),
                Err(e) => ("error", Value::text(e)),
            };
            obj(vec![("asked", Value::Arr(fake.asked)), out])
        }
        other => panic!("unknown case {other}"),
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut checked = 0;
    for line in include_str!("fixtures/travel_index.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let got = run(text(of(&case, "fn")), of(&case, "in"));
        assert_eq!(got.write(), of(&case, "out").write(), "{line}");
        checked += 1;
    }
    assert!(checked >= 80, "{checked}");
}
