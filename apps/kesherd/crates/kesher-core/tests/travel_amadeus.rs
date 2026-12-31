//! travel_amadeus.rs against the TypeScript (packages/core/src/travel-amadeus.identity.test.ts writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::travel_amadeus::*;

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}

static NULL: Value = Value::Null;

fn obj(v: Option<&Value>) -> &Value {
    match v {
        Some(Value::Obj(_) | Value::Arr(_)) => v.unwrap(),
        _ => &NULL,
    }
}

fn str_of(v: Option<&Value>) -> String {
    match v {
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Num(n)) => n.clone(),
        _ => String::new(),
    }
}

fn flight_query(v: &Value) -> FlightQuery {
    FlightQuery {
        from: str_of(v.get("from")),
        to: str_of(v.get("to")),
        depart: str_of(v.get("depart")),
        back: str_of(v.get("return")),
        adults: num(v, "adults").unwrap_or(0.0) as i64,
        child_ages: items(obj(v.get("childAges"))).iter().filter_map(|a| a.as_f64()).map(|x| x as i64).collect(),
        cabin: str_of(v.get("cabin")),
        nearby: matches!(v.get("nearby"), Some(Value::Bool(true))),
    }
}

fn stay_query(v: &Value) -> StayQuery {
    StayQuery {
        city: str_of(v.get("city")),
        checkin: str_of(v.get("checkin")),
        checkout: str_of(v.get("checkout")),
        guests: num(v, "guests").unwrap_or(0.0) as i64,
    }
}

fn request_value(r: &HttpRequest) -> Value {
    let headers = Value::Obj(r.headers.iter().map(|(k, v)| (k.clone(), Value::text(v))).collect());
    Value::Obj(vec![
        ("url".into(), Value::text(&r.url)),
        ("method".into(), Value::text(r.method)),
        ("headers".into(), headers),
        ("body".into(), match &r.body {
            Some(b) => Value::text(b),
            None => Value::Null,
        }),
    ])
}

fn result_value(r: Result<Vec<FlightOffer>, TravelError>) -> Value {
    match r {
        Ok(offers) => Value::Obj(vec![("ok".into(), Value::Arr(offers.iter().map(|o| o.to_value()).collect()))]),
        Err(e) => Value::Obj(vec![("error".into(), e.to_value())]),
    }
}

fn result_stays(r: Result<Vec<StayOffer>, TravelError>) -> Value {
    match r {
        Ok(offers) => Value::Obj(vec![("ok".into(), Value::Arr(offers.iter().map(|o| o.to_value()).collect()))]),
        Err(e) => Value::Obj(vec![("error".into(), e.to_value())]),
    }
}

fn result_multi(r: Result<Option<(f64, String, String)>, TravelError>) -> Value {
    match r {
        Ok(Some((price, currency, airline))) => Value::Obj(vec![("ok".into(), Value::Obj(vec![
            ("price".into(), Value::number(price)),
            ("currency".into(), Value::text(&currency)),
            ("airline".into(), Value::text(&airline)),
        ]))]),
        Ok(None) => Value::Obj(vec![("ok".into(), Value::Null)]),
        Err(e) => Value::Obj(vec![("error".into(), e.to_value())]),
    }
}

struct Fake {
    queue: std::collections::VecDeque<(u16, String)>,
    requests: Vec<HttpRequest>,
}

impl Fake {
    fn new(responses: &[Value]) -> Self {
        let queue = responses
            .iter()
            .map(|r| {
                let status = num(r, "status").unwrap_or(0.0) as u16;
                let body = match r.get("body") {
                    Some(Value::Str(s)) => s.clone(),
                    Some(b) => b.write(),
                    None => String::new(),
                };
                (status, body)
            })
            .collect();
        Fake { queue, requests: Vec::new() }
    }
}

impl HttpFetch for Fake {
    fn fetch(&mut self, request: &HttpRequest) -> Result<HttpResponse, String> {
        self.requests.push(request.clone());
        let Some((status, body)) = self.queue.pop_front() else {
            return Err("no answer left".to_string());
        };
        Ok(HttpResponse { status, body })
    }
}

fn run_amadeus(spec: &Value) -> Value {
    let mut fake = Fake::new(items(obj(spec.get("responses"))));
    let clock = std::rc::Rc::new(std::cell::RefCell::new(0.0f64));
    let mut results = Vec::new();
    // One adapter for the whole case, like the TypeScript: the token cache survives between ops.
    let mut adapter = Amadeus::new(
        AmadeusOptions {
            key: "test-key".to_string(),
            secret: "s3cr&t x".to_string(),
            host: str_of(spec.get("host")).if_empty("test"),
            now: {
                let clock = clock.clone();
                Box::new(move || *clock.borrow())
            },
        },
        &mut fake,
    )
    .expect("host is test or production");
    for op in items(obj(spec.get("ops"))) {
        if let Some(at) = num(op, "at") {
            *clock.borrow_mut() = at;
        }
        let kind = str_of(op.get("op"));
        match kind.as_str() {
            "flights" => results.push(result_value(adapter.search_flights(&flight_query(obj(op.get("q")))))),
            "stays" => results.push(result_stays(adapter.search_stays(&stay_query(obj(op.get("q")))))),
            _ => panic!("unknown op {kind}"),
        }
    }
    Value::Obj(vec![
        ("results".into(), Value::Arr(results)),
        ("requests".into(), Value::Arr(fake.requests.iter().map(request_value).collect())),
    ])
}

fn run_duffel(spec: &Value) -> Value {
    let mut fake = Fake::new(items(obj(spec.get("responses"))));
    let mut results = Vec::new();
    // One adapter for the whole case, like the TypeScript.
    let mut adapter = Duffel::new("duffel_test_token", &mut fake);
    for op in items(obj(spec.get("ops"))) {
        let kind = str_of(op.get("op"));
        match kind.as_str() {
            "flights" => results.push(result_value(adapter.search_flights(&flight_query(obj(op.get("q")))))),
            "stays" => results.push(result_stays(adapter.search_stays(&stay_query(obj(op.get("q")))))),
            "multi" => {
                let legs: Vec<(String, String, String)> = items(obj(op.get("legs")))
                    .iter()
                    .map(|l| (str_of(l.get("from")), str_of(l.get("to")), str_of(l.get("date"))))
                    .collect();
                let q = obj(op.get("q"));
                let child_ages: Vec<i64> = items(obj(q.get("childAges"))).iter().filter_map(|a| a.as_f64()).map(|x| x as i64).collect();
                results.push(result_multi(adapter.search_multi_city(
                    &legs,
                    num(q, "adults").unwrap_or(0.0) as i64,
                    &child_ages,
                    &str_of(q.get("cabin")),
                )));
            }
            _ => panic!("unknown op {kind}"),
        }
    }
    Value::Obj(vec![
        ("results".into(), Value::Arr(results)),
        ("requests".into(), Value::Arr(fake.requests.iter().map(request_value).collect())),
    ])
}

trait IfEmpty {
    fn if_empty(self, fallback: &str) -> String;
}

impl IfEmpty for String {
    fn if_empty(self, fallback: &str) -> String {
        if self.is_empty() { fallback.to_string() } else { self }
    }
}

#[test]
fn travel_amadeus_matches_the_golden() {
    for (line, case) in golden::cases("travel_amadeus") {
        let got = match str_of(case.get("fn")).as_str() {
            "constants" => Value::Obj(vec![
                ("hosts".into(), Value::Obj(AMADEUS_HOSTS.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect())),
                ("duffel".into(), Value::text(DUFFEL_URL)),
            ]),
            "amadeus" => run_amadeus(obj(case.get("in"))),
            "duffel" => run_duffel(obj(case.get("in"))),
            other => panic!("unknown fn {other}"),
        };
        assert_eq!(&got, case.get("out").unwrap(), "{line}");
    }
}
