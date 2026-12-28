//! SD6.5: the search texts and the geocoder give what the TypeScript gives (tools/identity/fixtures/travel-format.ts
//! writes the fixture; made-up data only).

mod golden;

use kesher_core::json::Value;
use kesher_core::travel_format as t;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The fake clock, answers and stop of one run.
struct Fake<'a> {
    now: f64,
    answers: std::slice::Iter<'a, Value>,
    asked: Vec<Value>,
    slept: Vec<Value>,
    left: f64,
}

impl t::GeoHost for Fake<'_> {
    fn now(&mut self) -> f64 {
        self.now
    }
    fn sleep(&mut self, ms: f64) {
        self.slept.push(Value::number(ms));
        self.now += ms;
    }
    fn stopped(&mut self) -> bool {
        self.left <= 0.0
    }
    fn get(&mut self, url: &str, headers: &[(&str, &str)]) -> Result<(u16, String), String> {
        let headers = headers.iter().map(|(k, v)| Value::Arr(vec![Value::text(*k), Value::text(*v)])).collect();
        self.asked.push(obj(vec![("url", Value::text(url)), ("headers", Value::Arr(headers))]));
        self.left -= 1.0;
        match self.answers.next() {
            Some(Value::Arr(a)) => Ok((a[0].as_f64().unwrap() as u16, text(&a[1]).to_string())),
            _ => Err("offline".to_string()),
        }
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-travel-format-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("cache.json");
    let mut geo = t::Geocoder::new(Some(file.clone()));
    let mut now = 1000.0;
    let mut checked = 0;
    for (line, case) in golden::cases("travel-format") {
        let input = of(&case, "in");
        let want = of(&case, "out");
        let got = match text(of(&case, "fn")) {
            "price" => {
                let a = items(input);
                Value::text(t::price_text(a[0].as_f64().unwrap(), text(&a[1]), a[2].as_f64()))
            }
            "leg" => Value::text(t::leg_text(input)),
            "flights" => Value::text(t::flights_text(of(input, "q"), of(input, "r"))),
            "stays" => Value::text(t::stays_text(of(input, "q"), of(input, "r"))),
            "cache-start" => {
                std::fs::write(&file, text(want)).unwrap();
                continue;
            }
            "lookup" => {
                if input.get("fresh").is_some() {
                    geo = t::Geocoder::new(Some(file.clone()));
                }
                let names: Vec<&str> = items(of(input, "names")).iter().map(text).collect();
                let left = input.get("stopAfter").and_then(Value::as_f64).unwrap_or(f64::INFINITY);
                let mut host = Fake { now: now + 500.0, answers: items(of(input, "answers")).iter(), asked: Vec::new(), slept: Vec::new(), left };
                let got = geo.lookup(&names, text(of(input, "city")), &mut host);
                now = host.now;
                let points = got.points.into_iter().map(|(k, v)| Value::Arr(vec![Value::Str(k), v])).collect();
                obj(vec![
                    ("asked", Value::Arr(host.asked)),
                    ("slept", Value::Arr(host.slept)),
                    ("points", Value::Arr(points)),
                    ("missing", Value::number(got.missing as f64)),
                    ("cache", Value::Str(std::fs::read_to_string(&file).unwrap())),
                ])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    let _ = std::fs::remove_dir_all(&dir);
    assert!(checked > 40, "{checked}");
}
