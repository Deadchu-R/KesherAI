//! Identity test: every case the TypeScript wrote to `fixtures/travel_flight_sites.jsonl` gives the same result here.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;

use kesher_core::json::Value;
use kesher_core::travel_flight_sites::*;

const FIXTURE: &str = include_str!("fixtures/travel_flight_sites.jsonl");

fn text(s: &str) -> Value {
    Value::text(s)
}

fn opt(n: Option<u32>) -> Value {
    n.map_or(Value::Null, |n| Value::number(f64::from(n)))
}

fn rows(v: &Value) -> Vec<FlightRow> {
    match v {
        Value::Arr(items) => items.iter().map(|r| FlightRow::from_value(r).expect("a row")).collect(),
        _ => panic!("rows"),
    }
}

fn row_array(rows: &[FlightRow]) -> Value {
    Value::Arr(rows.iter().map(FlightRow::to_value).collect())
}

struct Script<'a> {
    available: bool,
    pages: HashMap<String, Result<Option<PageRead>, String>>,
    now: &'a Cell<i64>,
    asked: &'a RefCell<Vec<String>>,
    logs: &'a RefCell<Vec<Value>>,
}

impl FlightSiteDeps for Script<'_> {
    fn can_read(&self) -> bool {
        self.available
    }

    fn read(&self, url: &str) -> Result<Option<PageRead>, String> {
        let host = url.split("://").nth(1).unwrap_or("").split('/').next().unwrap_or("").to_owned();
        self.asked.borrow_mut().push(host.clone());
        self.pages.get(&host).cloned().unwrap_or(Ok(None))
    }

    fn usd_to(&self, currency: &str) -> Option<f64> {
        match currency {
            "ILS" => Some(3.65),
            "EUR" => Some(1.0 / 1.08),
            _ => None,
        }
    }

    fn log(&self, host: &str, ok: bool, note: &str) {
        self.logs.borrow_mut().push(Value::Arr(vec![text(host), Value::Bool(ok), text(note)]));
    }

    fn now(&self) -> i64 {
        self.now.get()
    }
}

fn search(input: &Value) -> Value {
    let query = FlightQuery::from_value(input.get("query").unwrap()).unwrap();
    let sites: Vec<FlightSite> = match input.get("sites") {
        Some(Value::Arr(a)) => a.iter().map(|s| FlightSite::from_key(s.as_str().unwrap()).unwrap()).collect(),
        _ => panic!("sites"),
    };
    let mut pages = HashMap::new();
    if let Some(Value::Obj(members)) = input.get("pages") {
        for (host, p) in members {
            let read = match p.get("error") {
                Some(e) => Err(e.as_str().unwrap().to_owned()),
                None => Ok(Some(PageRead { url: p.get("url").unwrap().as_str().unwrap().to_owned(), text: p.get("text").unwrap().as_str().unwrap().to_owned() })),
            };
            pages.insert(host.clone(), read);
        }
    }
    let now = Cell::new(0);
    let asked = RefCell::new(Vec::new());
    let logs = RefCell::new(Vec::new());
    let aborted = matches!(input.get("stopped"), Some(Value::Bool(true)));
    let service = FlightSiteSearch::new(Script {
        available: matches!(input.get("available"), Some(Value::Bool(true))),
        pages,
        now: &now,
        asked: &asked,
        logs: &logs,
    });
    let mut results = Vec::new();
    if let Some(Value::Arr(times)) = input.get("times") {
        for t in times {
            now.set(t.as_f64().unwrap() as i64);
            results.push(service.search(&query, &sites, aborted).to_value());
        }
    }
    let mut out = vec![("canRead".to_owned(), Value::Bool(service.can_read()))];
    if let Some(rate) = service.ils_per_usd() {
        out.push(("ilsPerUsd".to_owned(), Value::number(rate)));
    }
    out.push(("results".to_owned(), Value::Arr(results)));
    out.push(("asked".to_owned(), Value::Arr(asked.borrow().iter().map(|h| text(h)).collect())));
    out.push(("logs".to_owned(), Value::Arr(logs.borrow().clone())));
    Value::Obj(out)
}

fn run(op: &str, input: &Value) -> Value {
    match op {
        "sites" => Value::Arr(FLIGHT_SITES.iter().map(|s| text(s.key())).collect()),
        "links" => {
            let q = FlightQuery::from_value(input).unwrap();
            Value::Arr(flight_site_links(&q).iter().map(FlightSiteLink::to_value).collect())
        }
        "parsers" => {
            let line = input.as_str().unwrap();
            Value::Arr(vec![opt(duration_in(line)), opt(stops_in(line))])
        }
        "extract" => {
            let site = FlightSite::from_key(input.get("site").unwrap().as_str().unwrap()).unwrap();
            let q = FlightQuery::from_value(input.get("query").unwrap()).unwrap();
            let url = input.get("url").unwrap().as_str().unwrap();
            let page = PageRead { url: url.to_owned(), text: input.get("text").unwrap().as_str().unwrap().to_owned() };
            row_array(&extract_flight_rows(site, &page, &q, url))
        }
        "offer" => row_from_offer(input).expect("an offer").to_value(),
        "merge" => {
            let groups = match input.get("groups") {
                Some(Value::Arr(g)) => g.iter().map(rows).collect::<Vec<_>>(),
                _ => panic!("groups"),
            };
            row_array(&merge_flight_rows(&groups, input.get("rate").and_then(Value::as_f64)))
        }
        "source" => text(source_name(FlightSource::from_key(input.as_str().unwrap()).unwrap())),
        "text" => {
            let result = FlightRowsResult::from_value(input.get("result").unwrap()).expect("a result");
            let max = input.get("max").and_then(Value::as_f64).map_or(10, |m| m as i64);
            text(&flight_rows_text(&result, max))
        }
        "search" => search(input),
        other => panic!("unknown op {other}"),
    }
}

#[test]
fn every_case_matches_the_typescript() {
    let mut count = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let op = case.get("op").unwrap().as_str().unwrap();
        let input = case.get("input").unwrap();
        let got = run(op, input);
        assert_eq!(got.write(), case.get("expected").unwrap().write(), "{op}: {}", input.write());
        count += 1;
    }
    assert!(count > 50);
}
