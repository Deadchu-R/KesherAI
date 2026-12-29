//! Replays the cases that packages/core/src/design-cdp.identity.test.ts writes. The tab, the clock, the network and the
//! pane are fakes: nothing opens a window, a socket or waits.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use kesher_core::design_cdp::*;
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/design_cdp.jsonl");

type Log = Rc<RefCell<Vec<Value>>>;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn record(log: &Log, name: &str, params: Value) {
    log.borrow_mut().push(Value::Arr(vec![Value::text(name), params]));
}

/// Base64 as the fixture holds a picture.
fn b64(data: &[u8]) -> String {
    match data {
        b"img" => "aW1n".into(),
        b"" => String::new(),
        other => panic!("a picture the fixture does not have: {other:?}"),
    }
}

struct FakeTab {
    log: Log,
    answers: RefCell<HashMap<String, Vec<Value>>>,
    loads: bool,
}

struct Loaded(bool);

impl EventWait for Loaded {
    fn wait(self: Box<Self>, _timeout_ms: f64) -> bool {
        self.0
    }
}

impl Transport for &FakeTab {
    fn send(&self, method: &str, params: Value) -> Result<Value, String> {
        record(&self.log, method, params);
        let mut answers = self.answers.borrow_mut();
        let answer = match answers.get_mut(method) {
            Some(q) if q.len() > 1 => q.remove(0),
            Some(q) => q[0].clone(),
            None => object(vec![]),
        };
        match answer.get("fail") {
            Some(why) => Err(why.as_str().unwrap_or_default().to_string()),
            None => Ok(answer),
        }
    }
    fn expect_event(&self, _method: &str) -> Box<dyn EventWait + '_> {
        Box::new(Loaded(self.loads))
    }
}

/// A clock that only moves when something sleeps.
#[derive(Default)]
struct FakeClock(Cell<f64>);

impl Clock for FakeClock {
    fn now_ms(&self) -> f64 {
        self.0.get()
    }
    fn sleep_ms(&self, ms: f64) {
        self.0.set(self.0.get() + ms);
    }
}

struct FakeWeb(Log);

impl Web for FakeWeb {
    fn fetch(&self, url: &str, method: &str) -> Result<String, String> {
        record(&self.0, "web", object(vec![("url", Value::text(url)), ("method", Value::text(method))]));
        Ok(r#"{"b":1.50,"a":["ש"],"2":1e3,"b":2}"#.to_string())
    }
}

struct OneTab<'a> {
    tab: &'a FakeTab,
    closed: Cell<u32>,
}

struct Opened<'a> {
    transport: &'a FakeTab,
    closed: &'a Cell<u32>,
}

impl Tab for Opened<'_> {
    fn transport(&self) -> &dyn Transport {
        &self.transport
    }
    fn close(&self) -> Result<(), String> {
        self.closed.set(self.closed.get() + 1);
        Err("gone".into())
    }
}

impl Tabs for OneTab<'_> {
    fn open(&self) -> Result<Box<dyn Tab + '_>, String> {
        Ok(Box::new(Opened { transport: self.tab, closed: &self.closed }))
    }
}

fn handler(spec: Value) -> Handler {
    Box::new(move |r: &Route<'_>| match str_of(&spec, "act") {
        "fulfill" => {
            let o = spec.get("o").unwrap();
            let body = o.get("body").and_then(Value::as_str).map(|b| b.as_bytes().to_vec());
            r.fulfill(Fulfill { json: o.get("json").cloned(), body, content_type: o.get("contentType").cloned(), status: o.get("status").cloned() })
        }
        "fallback" => r.fallback(),
        "abort" => r.abort(spec.get("code").and_then(Value::as_str)),
        "fetch" => {
            let json = r.fetch_json()?;
            r.fulfill(Fulfill { json: Some(json), ..Fulfill::default() })
        }
        "post" if r.method() == "POST" => r.fulfill(Fulfill { body: Some(b"posted".to_vec()), ..Fulfill::default() }),
        "post" => r.fallback(),
        "throw" => Err("no".into()),
        other => panic!("act {other}"),
    })
}

fn step(page: &mut CdpRenderPage<'_>, s: &[Value]) -> Result<Option<Value>, String> {
    let at = |i: usize| s.get(i).filter(|v| **v != Value::Null);
    let words = |i: usize| at(i).and_then(Value::as_str).unwrap_or_default();
    let number = |i: usize| at(i).and_then(Value::as_f64);
    let empty = object(vec![]);
    let done = |r: Result<(), String>| r.map(|()| None);
    let picture = |r: Result<Vec<u8>, String>| r.map(|p| Some(Value::text(b64(&p))));
    match words(0) {
        "route" => done(page.route(words(1), handler(s[2].clone()))),
        "paused" => {
            let request = object(vec![("url", s[2].clone()), ("method", s[3].clone())]);
            page.event("Fetch.requestPaused", &object(vec![("requestId", s[1].clone()), ("request", request)]));
            Ok(None)
        }
        "socket" => done(page.route_web_socket(words(1), words(2), |sent| {
            sent.extend(list(at(3)).iter().map(|m| match m {
                Value::Str(t) => SocketMessage::Text(t.clone()),
                bytes => SocketMessage::Binary(list(Some(bytes)).iter().map(|b| b.as_f64().unwrap() as u8).collect()),
            }))
        })),
        "initScript" => done(page.add_init_script(words(1))),
        "initFunction" => done(page.add_init_function(words(1), s.get(2))),
        "clock" => done(page.set_fixed_time(number(1).unwrap())),
        "evaluate" => page.evaluate(words(1)),
        "goto" => done(page.goto(words(1), number(2))),
        "wait" => {
            page.wait_for_timeout(number(1).unwrap());
            Ok(None)
        }
        "screenshot" => picture(page.screenshot(&s[1])),
        "locator" => {
            let l = page.locator(words(1));
            let o = at(3).unwrap_or(&empty);
            let action = Action { timeout: o.get("timeout").and_then(Value::as_f64), force: o.get("force") == Some(&Value::Bool(true)) };
            match words(2) {
                "waitFor" => done(l.wait_for(action)),
                "click" => done(l.click(action)),
                "hover" => done(l.hover(action)),
                "fill" => done(l.fill(words(4), action)),
                "select" => done(l.select_option(words(4), action)),
                "scroll" => done(l.scroll_into_view_if_needed(action)),
                "evaluate" => done(l.evaluate(words(4))),
                "shot" => picture(l.screenshot(o)),
                other => panic!("action {other}"),
            }
        }
        other => panic!("step {other}"),
    }
}

fn outcome(r: Result<Option<Value>, String>) -> Value {
    match r {
        Ok(v) => object(vec![("ok", v.unwrap_or(Value::Null))]),
        Err(e) => object(vec![("error", Value::text(e))]),
    }
}

fn run(case: &Value) -> Value {
    let log: Log = Log::default();
    let answers = match case.get("answers") {
        Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), list(Some(v)).to_vec())).collect(),
        _ => HashMap::new(),
    };
    let tab = FakeTab { log: log.clone(), answers: RefCell::new(answers), loads: case.get("loads") == Some(&Value::Bool(true)) };
    let tabs = OneTab { tab: &tab, closed: Cell::new(0) };
    let (clock, web) = (FakeClock::default(), FakeWeb(log.clone()));
    let browser = CdpRenderBrowser::new(&tabs, &clock, &web);
    let context = browser.new_context(case.get("context").unwrap()).unwrap();
    let mut results = Vec::new();
    match context.new_page() {
        Ok(mut page) => {
            results.push(outcome(Ok(None)));
            for s in list(case.get("steps")) {
                results.push(outcome(step(&mut page, list(Some(s)))));
            }
            page.dispose();
        }
        Err(e) => results.push(outcome(Err(e))),
    }
    context.close();
    browser.close();
    let log = Value::Arr(log.borrow().clone());
    object(vec![("results", Value::Arr(results)), ("log", log), ("closed", Value::number(f64::from(tabs.closed.get())))])
}

struct FakeLink {
    has: bool,
    ready: f64,
    close_fails: bool,
    looks: Cell<u32>,
    log: Log,
    tab: FakeTab,
}

impl PaneLink for FakeLink {
    fn has_pane(&self) -> bool {
        self.has
    }
    fn pane_call(&self, action: &str, args: Value) -> Result<Value, String> {
        record(&self.log, action, args);
        if action == "pane-close" && self.close_fails {
            return Err("no tab".into());
        }
        Ok(Value::number(7.0))
    }
    fn pane_cdp(&self, _tab_id: &Value) -> Option<Box<dyn Transport + '_>> {
        self.looks.set(self.looks.get() + 1);
        (f64::from(self.looks.get()) == self.ready).then(|| Box::new(&self.tab) as Box<dyn Transport>)
    }
}

fn pane(case: &Value) -> Value {
    let log: Log = Log::default();
    let link = FakeLink {
        has: case.get("hasPane") == Some(&Value::Bool(true)),
        ready: case.get("ready").and_then(Value::as_f64).unwrap(),
        close_fails: case.get("closeFails") == Some(&Value::Bool(true)),
        looks: Cell::new(0),
        log: log.clone(),
        tab: FakeTab { log: Log::default(), answers: RefCell::default(), loads: false },
    };
    let clock = FakeClock::default();
    let Some(tabs) = pane_tabs(&link, &clock, case.get("wait").and_then(Value::as_f64)) else {
        return object(vec![("tabs", Value::Bool(false)), ("log", Value::Arr(vec![]))]);
    };
    let opened = outcome(tabs.open().and_then(|tab| tab.close()).map(|()| None));
    let log = Value::Arr(log.borrow().clone());
    object(vec![("tabs", Value::Bool(true)), ("opened", opened), ("log", log)])
}

#[test]
fn the_same_as_the_typescript() {
    let mut seen = 0;
    for line in FIXTURE.lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a JSON line");
        let out = case.get("out");
        let got = match str_of(&case, "fn") {
            "parseSelector" => match parse_selector(str_of(&case, "in")) {
                Ok(alts) => {
                    let alts = alts.iter().map(|a| Value::Arr(a.iter().map(SelectorPart::to_value).collect())).collect();
                    object(vec![("ok", Value::Arr(alts))])
                }
                Err(e) => object(vec![("error", Value::text(e))]),
            },
            "glob" => {
                let glob = glob_to_reg_exp(str_of(&case, "in"));
                assert_eq!(glob.source(), str_of(&case, "source"), "{line}");
                Value::Arr(list(case.get("urls")).iter().map(|u| Value::Bool(glob.test(u.as_str().unwrap()))).collect())
            }
            "findJs" => Value::text(FIND_JS),
            "fakeSocket" => Value::text(fake_socket_script(str_of(&case, "source"), str_of(&case, "flags"), list(case.get("messages")))),
            "fixedTime" => Value::text(fixed_time_script(str_of(&case, "ms").parse().unwrap())),
            "run" => run(&case),
            "pane" => pane(&case),
            other => panic!("fn {other}"),
        };
        assert_eq!(Some(got.write()), out.map(Value::write), "{line}");
        seen += 1;
    }
    assert!(seen > 80, "{seen} cases");
}
