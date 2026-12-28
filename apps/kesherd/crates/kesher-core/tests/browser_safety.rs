//! MC2.2: the browser rules give what the TypeScript gives (tools/identity/fixtures/browser-safety.ts).

mod golden;

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::time::Duration;

use kesher_core::browser_safety as b;
use kesher_core::json::Value;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn or_null<S: Into<String>>(v: Option<S>) -> Value {
    v.map_or(Value::Null, |s| Value::Str(s.into()))
}

struct Deps {
    answers: Option<RefCell<Vec<String>>>,
    reads: RefCell<Vec<String>>,
    asked: RefCell<Vec<Value>>,
}

impl b::SignInDeps for Deps {
    fn markers(&self) -> Option<b::SignInMarkers> {
        None
    }
    fn reread(&self) -> Result<String, String> {
        Ok(self.reads.borrow_mut().remove(0))
    }
    fn url(&self) -> Option<String> {
        None
    }
    fn hand_over(&self, card: &b::SignInCard<'_>) -> Option<String> {
        let answers = self.answers.as_ref()?;
        self.asked.borrow_mut().push(Value::Arr(vec![Value::text(&card.question), Value::text(card.wall), Value::text(&card.site)]));
        Some(answers.borrow_mut().remove(0))
    }
}

fn texts(v: &Value) -> Vec<String> {
    list(v).iter().map(|s| s.as_str().unwrap().to_string()).collect()
}

#[test]
fn the_browser_rules_match_the_typescript() {
    let mut checked = 0;
    let mut wrong = Vec::new();
    for (_, case) in golden::cases("browser-safety") {
        let input = case.get("in").expect("in");
        let s = || input.as_str().unwrap();
        let at = |i: usize| &list(input)[i];
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "texts" => Value::Arr(vec![Value::text(b::UNTRUSTED_RULE), Value::text(b::PAUSED_MESSAGE), Value::text(b::SIGN_IN_PROBE)]),
            "url" => obj(vec![("host", or_null(b::host_of(s()))), ("redacted", Value::Str(b::redact_url(s())))]),
            "hint" => or_null(b::injection_hint(s())),
            "untrusted" => Value::Str(b::untrusted(at(0).as_str().unwrap(), at(1).as_str().unwrap(), at(2).as_str().unwrap())),
            "headers" => {
                let Value::Obj(headers) = input else { panic!("an object") };
                Value::Obj(b::redact_headers(headers).into_iter().map(|(k, v)| (k, Value::Str(v))).collect())
            }
            "body" => Value::Str(b::redact_body(Some(s()))),
            "upload" => {
                let stat = match at(1) {
                    Value::Bool(file) => Some((*file, at(2).as_f64().unwrap() as u64)),
                    _ => None,
                };
                or_null(b::upload_refusal(at(0).as_str().unwrap(), stat))
            }
            "log" => {
                let mut log = b::BrowserLog::default();
                let action = b::BrowserAction { tool: "browser_click".into(), site: Some("example.com".into()), target: Some("t".repeat(300)), note: Some("n".repeat(400)), ..Default::default() };
                log.add(action, 1000.0);
                let Value::Obj(row) = log.last(30)[0].to_value() else { panic!("an object") };
                let get = |k: &str| row.iter().find(|(n, _)| n == k).unwrap().1.clone();
                obj(vec![("target", get("target")), ("note", get("note")), ("keys", Value::Arr(row.iter().map(|(k, _)| Value::text(k)).collect()))])
            }
            "detect" => or_null(b::detect_sign_in(s(), None)),
            "markers" => {
                let on = |i| *at(i) == Value::Bool(true);
                or_null(b::detect_sign_in("x", Some(b::SignInMarkers { password: on(0), otp: on(1), captcha: on(2) })))
            }
            "field" => or_null(b::secret_field_kind(input.as_str())),
            "fieldError" => Value::Str(b::secret_field_error(s())),
            "handOver" => Value::Str(b::hand_over_message(at(0).as_str().unwrap(), at(1).as_str().unwrap(), at(2).as_str().unwrap(), at(3).as_str().unwrap())),
            "question" => Value::Str(b::sign_in_question(s(), "example.com")),
            "pageUrl" => or_null(b::page_url_of(s())),
            "resolve" => {
                let deps = Deps {
                    answers: input.get("answers").filter(|a| **a != Value::Null).map(|a| RefCell::new(texts(a))),
                    reads: RefCell::new(texts(input.get("pages").unwrap())),
                    asked: RefCell::default(),
                };
                let forced = input.get("forced").and_then(Value::as_str).map(|f| if f == "code" { "code" } else { "login" });
                let out = b::resolve_sign_in(input.get("output").and_then(Value::as_str).unwrap(), "pane", &deps, forced).unwrap();
                obj(vec![("out", Value::Str(out)), ("asked", Value::Arr(deps.asked.take()))])
            }
            "leave" => {
                let stop = std::sync::Arc::new(AtomicBool::new(false));
                let later = stop.clone();
                let timer = std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(400));
                    later.store(true, SeqCst);
                });
                let to = at(1).as_str().unwrap().to_string();
                let left = b::watch_leave(&|| Some(to.clone()), at(0).as_str().unwrap(), &stop, Duration::from_millis(5));
                timer.join().unwrap();
                Value::Bool(left)
            }
            "said" => Value::Arr(vec![Value::Bool(b::needs_own_sign_in(input.as_str())), or_null(b::named_browser(input.as_str()))]),
            "choose" => match b::choose_browser(at(0).as_str(), *at(1) == Value::Bool(true), *at(2) == Value::Bool(true), at(3).as_str()) {
                b::BrowserChoice::Use(x) => obj(vec![("browser", Value::text(x))]),
                b::BrowserChoice::Ask(x) => obj(vec![("ask", Value::Str(x))]),
            },
            other => panic!("{other}"),
        };
        let want = case.get("out").expect("out").write();
        if got.write() != want {
            wrong.push(format!("{}\n  rust {}\n  ts   {want}", input.write(), got.write()));
        }
        checked += 1;
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
    assert!(checked > 230, "{checked}");
}

#[test]
fn a_body_too_deep_to_read_shows_nothing() {
    let deep = format!("{}{{\"password\":\"example\"}}{}", "[".repeat(300), "]".repeat(300));
    assert_eq!(b::redact_body(Some(&deep)), "(hidden)");
}
