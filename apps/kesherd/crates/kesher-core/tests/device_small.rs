//! DH5.4: the link watch, the address order and the phone question router do what the TypeScript does
//! (tools/identity/fixtures/device-small.ts writes the fixture; made-up data only).

mod golden;
mod same;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use kesher_core::device_small as d;
use kesher_core::json::Value;
use same::{list, num, object, s, strings, text};

struct Link {
    current: Arc<Mutex<Option<String>>>,
    told: Arc<Mutex<Vec<Value>>>,
    token: String,
    now: f64,
}

impl d::LinkHost for Link {
    fn current(&self) -> Option<String> {
        self.current.lock().unwrap().clone()
    }
    fn tell(&self, link: &str, address: &str) {
        self.told.lock().unwrap().push(Value::Arr(vec![s(link), s(address)]));
    }
    fn token(&self) -> String {
        self.token.clone()
    }
    fn now_ms(&self) -> f64 {
        self.now
    }
}

fn link(input: &Value, number: usize) -> Value {
    let dir = std::env::temp_dir().join(format!("kesher-link-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join(format!("link-{number}.json"));
    let _ = std::fs::remove_file(&file);
    if let Some(saved) = input.get("saved").and_then(Value::as_str) {
        std::fs::write(&file, saved).unwrap();
    }
    let current = Arc::new(Mutex::new(None));
    let told = Arc::new(Mutex::new(Vec::new()));
    let host = Link { current: current.clone(), told: told.clone(), token: text(input, "token").to_string(), now: num(input, "now") };
    let mut watch = d::LinkWatch::open(host, file.clone()).expect("a watch");
    watch.check();
    let out = list(input, "current")
        .iter()
        .map(|next| {
            *current.lock().unwrap() = next.as_str().map(str::to_string);
            let new = watch.check();
            let saved = std::fs::read_to_string(&file).map_or(Value::Null, Value::Str);
            object(vec![("told", Value::Bool(new)), ("file", saved)])
        })
        .collect();
    let _ = std::fs::remove_file(&file);
    let told = told.lock().unwrap().clone();
    object(vec![("out", Value::Arr(out)), ("told", Value::Arr(told))])
}

fn find(input: &Value) -> Value {
    let answers = input.get("answers").expect("answers").clone();
    let probe: Arc<d::Probe<String>> = Arc::new(move |url| {
        let ms = answers.get(url).and_then(Value::as_f64)?;
        std::thread::sleep(Duration::from_millis(ms as u64));
        Some(format!("answer of {url}"))
    });
    let last = input.get("last").and_then(Value::as_str);
    d::find_address(&strings(input, "urls"), last, probe, num(input, "lastMs") as u64)
        .map_or(Value::Null, |(url, value)| object(vec![("url", Value::Str(url)), ("value", Value::Str(value))]))
}

#[test]
fn the_device_helpers_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("device-small") {
        let input = case.get("in").expect("in");
        let got = match text(&case, "fn") {
            "route" => {
                let (to, reason) = d::route_phone_question(input);
                object(vec![("to", s(to)), ("reason", Value::Str(reason))])
            }
            "order" => {
                let last = input.get("last").and_then(Value::as_str);
                Value::Arr(d::address_order(&strings(input, "urls"), last).into_iter().map(Value::Str).collect())
            }
            "find" => find(input),
            "link" => link(input, checked),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 100, "{checked}");
}

#[test]
fn a_saved_file_that_is_not_json_is_an_error() {
    let file = std::env::temp_dir().join(format!("kesher-link-bad-{}.json", std::process::id()));
    std::fs::write(&file, "not json").unwrap();
    let host = Link { current: Arc::default(), told: Arc::default(), token: String::new(), now: 0.0 };
    assert!(d::LinkWatch::open(host, file.clone()).is_err());
    let _ = std::fs::remove_file(file);
}
