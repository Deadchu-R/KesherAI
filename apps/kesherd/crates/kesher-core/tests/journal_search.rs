//! Replays what the TypeScript `Journal.search` found (`fixtures/journal-search.gen.mjs`).

use kesher_core::journal_search::{search, SearchHost};
use kesher_core::json::Value;
use std::cell::RefCell;

struct Fake<'a> {
    fixture: &'a Value,
    elsewhere: Option<&'a Value>,
    asked: RefCell<Value>,
}

fn items(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

impl Fake<'_> {
    fn day(&self, day: &str, key: &str) -> Option<&Value> {
        self.fixture.get("data")?.get(day)?.get(key)
    }
}

impl SearchHost for Fake<'_> {
    fn entities(&self) -> Vec<Value> {
        items(self.fixture.get("entities"))
    }
    fn days(&self) -> Vec<String> {
        items(self.fixture.get("days")).iter().filter_map(Value::as_str).map(String::from).collect()
    }
    fn insights(&self, day: &str) -> Value {
        self.day(day, "insights").unwrap().clone()
    }
    fn meetings(&self, day: &str) -> Vec<Value> {
        items(self.day(day, "meetings"))
    }
    fn captures(&self, day: &str) -> Vec<Value> {
        items(self.day(day, "captures"))
    }
    fn elsewhere(&self, words: &[String], have: usize, limit: usize) -> Option<Vec<Value>> {
        let found = self.elsewhere.filter(|e| **e != Value::Null)?;
        *self.asked.borrow_mut() = Value::Obj(vec![
            ("words".into(), Value::Arr(words.iter().map(Value::text).collect())),
            ("have".into(), Value::number(have as f64)),
            ("limit".into(), Value::number(limit as f64)),
        ]);
        Some(items(Some(found)))
    }
}

#[test]
fn matches_the_typescript() {
    let fixture = Value::parse(include_str!("fixtures/journal-search.json")).unwrap();
    for case in items(fixture.get("cases")) {
        let name = case.get("name").and_then(Value::as_str).unwrap();
        let host = Fake { fixture: &fixture, elsewhere: case.get("elsewhere"), asked: RefCell::new(Value::Null) };
        let q = case.get("q").and_then(Value::as_str).unwrap();
        let limit = case.get("limit").and_then(Value::as_f64).unwrap() as usize;
        let out = Value::Arr(search(&host, q, limit)).write();
        assert_eq!(Some(out.as_str()), case.get("out").and_then(Value::as_str), "{name}");
        assert_eq!(case.get("asked"), Some(&*host.asked.borrow()), "{name}");
    }
}
