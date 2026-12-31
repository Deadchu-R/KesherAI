//! `travel_ils` against the cases the TypeScript wrote (packages/core/src/travel-ils.identity.test.ts), and the
//! decisions that fixture cannot show.

use std::cell::RefCell;
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_core::travel_ils::{parse_boi, Ils, IlsRates, RateFile, RateSource, BOI_ACCEPT, BOI_URL, RATES_TTL_MS};

const CASES: &str = include_str!("fixtures/travel_ils.jsonl");

#[derive(Default)]
struct Log {
    calls: usize,
    first: Option<(String, String)>,
    file: Option<String>,
}

struct Fake {
    response: Option<Value>,
    log: Rc<RefCell<Log>>,
}

impl RateSource for Fake {
    fn get_json(&self, url: &str, accept: &str, _timeout_ms: u64) -> Option<Value> {
        let mut log = self.log.borrow_mut();
        log.calls += 1;
        log.first.get_or_insert((url.to_string(), accept.to_string()));
        self.response.clone()
    }
}

struct Mem(Rc<RefCell<Log>>);

impl RateFile for Mem {
    fn read(&self) -> Option<String> {
        self.0.borrow().file.clone()
    }
    fn write(&self, text: &str) {
        self.0.borrow_mut().file = Some(text.to_string());
    }
}

fn text(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
}

fn ils_value(r: Option<Ils>) -> Value {
    match r {
        None => Value::Null,
        Some(i) => Value::Obj(vec![
            ("ils".into(), Value::number(i.ils)),
            ("date".into(), Value::text(i.date)),
            ("stale".into(), Value::Bool(i.stale)),
        ]),
    }
}

fn rates_with(response: Option<Value>, file: Option<String>, now: f64) -> (IlsRates, Rc<RefCell<Log>>) {
    let log = Rc::new(RefCell::new(Log { file, ..Log::default() }));
    let rates = IlsRates::new(Box::new(Fake { response, log: log.clone() }), Some(Box::new(Mem(log.clone()))), Box::new(move || now));
    (rates, log)
}

#[test]
fn the_same_answers_as_the_app() {
    let mut parsed = 0;
    let mut runs = 0;
    for (n, line) in CASES.lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let kind = text(case.get("kind")).unwrap();
        let num = |key: &str| case.get(key).and_then(Value::as_f64).unwrap();
        match kind {
            "const" => {
                assert_eq!(text(case.get("boiUrl")), Some(BOI_URL));
                assert_eq!(case.get("ttl").and_then(Value::as_f64), Some(RATES_TTL_MS));
            }
            "parse" => {
                let got = parse_boi(case.get("input").unwrap(), num("now")).map_or(Value::Null, |t| t.to_value());
                assert_eq!(got.write(), case.get("out").unwrap().write(), "case {n}");
                parsed += 1;
            }
            "ils" => {
                let name = text(case.get("name")).unwrap();
                let file = text(case.get("file")).map(str::to_string);
                let response = match case.get("response").unwrap() {
                    Value::Obj(_) => case.get("response").and_then(|r| r.get("ok")).filter(|ok| **ok == Value::Bool(true)).and(case.get("response").and_then(|r| r.get("json")).cloned()),
                    _ => None,
                };
                let (mut rates, log) = rates_with(response, file, num("now"));
                let Some(Value::Arr(steps)) = case.get("steps") else { panic!("steps") };
                let mut out = Vec::new();
                for step in steps {
                    let Value::Arr(pair) = step else { panic!("step") };
                    out.push(ils_value(rates.to_ils(pair[0].as_f64().unwrap(), pair[1].as_str().unwrap())));
                }
                assert_eq!(Value::Arr(out).write(), case.get("out").unwrap().write(), "{name}");
                let log = log.borrow();
                assert_eq!(log.calls as f64, num("calls"), "{name}: calls");
                assert_eq!(log.file.as_deref(), text(case.get("after")), "{name}: file");
                if log.calls > 0 {
                    let want = case.get("calledWith").unwrap();
                    let Value::Arr(w) = want else { panic!("calledWith") };
                    let first = log.first.as_ref().unwrap();
                    assert_eq!((first.0.as_str(), first.1.as_str()), (w[0].as_str().unwrap(), w[1].get("Accept").and_then(Value::as_str).unwrap()), "{name}");
                    assert_eq!(first.1, BOI_ACCEPT);
                }
                runs += 1;
            }
            other => panic!("kind {other}"),
        }
    }
    assert!(parsed >= 20 && runs >= 10, "the fixture is read ({parsed}, {runs})");
}

#[test]
fn the_table_is_asked_for_once_while_it_is_fresh() {
    let body = Value::parse(r#"{"exchangeRates":[{"key":"EUR","currentExchangeRate":4,"unit":1,"lastUpdate":"2026-11-28"}]}"#).unwrap();
    let (mut rates, log) = rates_with(Some(body), None, 1_800_000_000_000.0);
    assert_eq!(rates.to_ils(2.0, "eur").map(|i| (i.ils, i.date, i.stale)), Some((8.0, "2026-11-28".to_string(), false)));
    assert_eq!(rates.to_ils(1.0, "EUR").map(|i| i.ils), Some(4.0));
    assert_eq!(log.borrow().calls, 1);
}

#[test]
fn hebrew_text_and_wrong_types_are_left_out() {
    assert_eq!(parse_boi(&Value::parse(r#"{"exchangeRates":[{"key":"דולר","currentExchangeRate":3}]}"#).unwrap(), 0.0), None);
    assert_eq!(parse_boi(&Value::parse("[]").unwrap(), 0.0), None);
    assert_eq!(parse_boi(&Value::parse(r#""שלום""#).unwrap(), 0.0), None);
    assert_eq!(parse_boi(&Value::Null, 0.0), None);
}
