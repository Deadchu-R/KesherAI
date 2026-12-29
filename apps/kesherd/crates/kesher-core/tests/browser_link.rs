//! MC2.3: the browser link answers as the TypeScript does, call by call (tools/identity/fixtures/browser-link.ts writes
//! the recording; a made-up page behind a fake CDP transport, a fake extension socket and a fake pane).

mod golden;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use kesher_core::browser::bridge::{pane_limit, Bridge, CommandIds, ExtensionSocket, Pane, Received};
use kesher_core::browser::page::{control_name, ConsoleEntry, Failed, Frame, NetworkEntry, Page, Place, Shot};
use kesher_core::browser::tools::{self, Context, Spec, ToolHost, Tools};
use kesher_core::browser::{Abort, Cdp, Clock, Switches};
use kesher_core::browser_safety::SignInCard;
use kesher_core::json::Value;

fn json(text: &str) -> Value {
    Value::parse(text).unwrap_or_else(|| panic!("not JSON: {text}"))
}
fn obj(members: &[(&str, Value)]) -> Value {
    Value::Obj(members.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())
}
fn s(text: &str) -> Value {
    Value::text(text)
}
fn n(x: f64) -> Value {
    Value::number(x)
}
fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}
fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => panic!("a list: {key}"),
    }
}
fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().expect("a lock")
}

#[derive(Default)]
struct Time {
    now: Mutex<f64>,
    /// Gives the pane back on the next wait.
    give_back: Mutex<Option<Arc<Switches>>>,
}
impl Time {
    fn start() -> Arc<Time> {
        Arc::new(Time { now: Mutex::new(1_000_000.0), ..Time::default() })
    }
    fn later(&self, ms: f64) {
        *locked(&self.now) += ms;
    }
}
impl Clock for Time {
    fn now(&self) -> f64 {
        *locked(&self.now)
    }
    fn sleep(&self, ms: u64) {
        self.later(ms as f64);
        if let Some(switches) = locked(&self.give_back).take() {
            switches.set_taken(false);
        }
    }
}

struct State {
    tree: Value,
    dom: Value,
    url: String,
    title: String,
    index: f64,
    text: String,
    focus: i64,
    markers: (bool, bool, bool),
    control: bool,
    calls: Vec<Value>,
    queue: Vec<(String, Value)>,
    painted: Vec<usize>,
    /// Where the current step's own commands begin, after what an event between steps sent.
    own: usize,
}
type Fake = Arc<Mutex<State>>;

fn fake(tree: Value, dom: Value) -> Fake {
    Arc::new(Mutex::new(State {
        tree,
        dom,
        url: "https://shop.example/p?q=1&token=made-up".into(),
        title: "Example shop".into(),
        index: 1.0,
        text: "Welcome to the example shop".into(),
        focus: 40,
        markers: (false, false, false),
        control: true,
        calls: Vec::new(),
        queue: Vec::new(),
        painted: Vec::new(),
        own: 0,
    }))
}

impl State {
    fn emit(&mut self, method: &str, params: &str) {
        self.queue.push((method.into(), json(params)));
    }

    fn reply(&mut self, method: &str, p: &Value) -> Result<Value, String> {
        let number = |key: &str| p.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN);
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAD0lEQVR4nGM4QQAwjAwFACcRyAFnOMn1AAAAAElFTkSuQmCC";
        let boxed = "[10,20,110,20,110,60,10,60]";
        Ok(match method {
            "Accessibility.getFullAXTree" => obj(&[("nodes", self.tree.clone())]),
            "Page.getNavigationHistory" => obj(&[
                ("currentIndex", n(self.index)),
                ("entries", Value::Arr(vec![json(r#"{"id":100,"url":"https://shop.example/","title":"Home"}"#), obj(&[("id", n(101.0)), ("url", s(&self.url)), ("title", s(&self.title))])])),
            ]),
            "DOM.describeNode" => {
                let id = if p.get("objectId").is_some() { self.focus } else { number("backendNodeId") as i64 };
                self.dom.get(&id.to_string()).map_or_else(|| json("{}"), |node| obj(&[("node", node.clone())]))
            }
            "DOM.getBoxModel" => {
                if number("backendNodeId") == 999.0 {
                    return Err("Could not compute box model.".into());
                }
                json(&format!(r#"{{"model":{{"content":{boxed},"border":{boxed}}}}}"#))
            }
            "DOM.resolveNode" => obj(&[("object", obj(&[("objectId", s(&format!("obj-{}", number("backendNodeId"))))]))]),
            "DOM.getNodeForLocation" => json(if number("x") > 500.0 { "{}" } else { r#"{"backendNodeId":30}"# }),
            "Runtime.callFunctionOn" => {
                let f = str_of(p, "functionDeclaration");
                if f.contains("this.options") {
                    let red = p.get("arguments").is_some_and(|a| a.write().contains("Red"));
                    json(if red { r#"{"result":{"value":["Red"]}}"# } else { r#"{"result":{"value":[]}}"# })
                } else if f.contains("getBoundingClientRect") {
                    json(r#"{"result":{"value":{"tag":"button","attributes":{"class":"go"},"box":{"x":10,"y":20,"width":100,"height":40},"styles":{"display":"block"},"text":"Send","html":"<button class=\"go\">Send</button>","cut":false}}}"#)
                } else {
                    json(r#"{"result":{}}"#)
                }
            }
            "Runtime.evaluate" => {
                let e = str_of(p, "expression");
                let value = |v: Value| obj(&[("result", obj(&[("value", v)]))]);
                if e.contains("document.activeElement") {
                    json(r#"{"result":{"objectId":"focused"}}"#)
                } else if e == "document.body ? document.body.innerText : ''" {
                    value(s(&self.text))
                } else if e.contains("scrollWidth - ") {
                    value(n(if e.contains("390") { 12.0 } else { 0.0 }))
                } else {
                    match e {
                        "1 + 1" => value(n(2.0)),
                        "({ a: 1 })" => value(json(r#"{"a":1}"#)),
                        "'x'.repeat(9000)" => value(s(&"x".repeat(9000))),
                        "undefined" => json(r#"{"result":{"type":"undefined"}}"#),
                        "nope()" => json(r#"{"exceptionDetails":{"text":"Uncaught","exception":{"description":"ReferenceError: nope is not defined"}}}"#),
                        _ if e.contains("captcha") => {
                            let (password, otp, captcha) = self.markers;
                            value(obj(&[("password", Value::Bool(password)), ("otp", Value::Bool(otp)), ("captcha", Value::Bool(captcha))]))
                        }
                        _ => value(Value::Bool(self.control)),
                    }
                }
            }
            "Page.getLayoutMetrics" => json(r#"{"cssVisualViewport":{"pageX":0,"pageY":100,"clientWidth":2000,"clientHeight":800},"cssContentSize":{"width":2000,"height":20000}}"#),
            "Page.captureScreenshot" => obj(&[("data", s(png))]),
            "Network.getRequestPostData" => json(r#"{"postData":"name=made-up&password=made-up-secret"}"#),
            "Network.getResponseBody" => {
                if str_of(p, "requestId") == "r2" {
                    obj(&[("body", s(&"AAAA".repeat(10))), ("base64Encoded", Value::Bool(true))])
                } else {
                    json(r#"{"body":"{\"ok\":true,\"token\":\"made-up\"}"}"#)
                }
            }
            "Page.reload" => {
                self.emit("Runtime.consoleAPICalled", r#"{"type":"error","args":[{"value":"made-up error after reload"}]}"#);
                self.emit("Page.loadEventFired", "{}");
                json("{}")
            }
            "Page.navigateToHistoryEntry" => {
                self.index = if number("entryId") == 100.0 { 0.0 } else { 1.0 };
                self.emit("Page.loadEventFired", "{}");
                json("{}")
            }
            _ => json("{}"),
        })
    }

    fn command(&mut self, method: &str, params: Option<&Value>) -> Result<Value, String> {
        let mut call = vec![s(method)];
        call.extend(params.cloned());
        self.calls.push(Value::Arr(call));
        self.reply(method, params.unwrap_or(&json("{}")))
    }

    /// Events every tab starts with: console lines and requests.
    fn traffic(&mut self) {
        self.emit("Runtime.consoleAPICalled", r#"{"type":"log","args":[{"value":"made-up log"},{"value":{"n":1}},{"description":"Object"},{"type":"undefined"}],"stackTrace":{"callFrames":[{"url":"https://shop.example/a.js?key=made-up","lineNumber":4}]}}"#);
        self.emit("Runtime.consoleAPICalled", r#"{"type":"warning","args":[{"value":"careful"}]}"#);
        self.emit("Runtime.exceptionThrown", r#"{"exceptionDetails":{"text":"Uncaught","url":"https://shop.example/b.js","lineNumber":0,"exception":{"description":"Error: made-up"}}}"#);
        self.emit("Log.entryAdded", r#"{"entry":{"level":"warning","text":"deprecated","url":"https://shop.example/"}}"#);
        self.emit("Network.requestWillBeSent", r#"{"requestId":"r1","type":"XHR","request":{"method":"POST","url":"https://shop.example/api?session=made-up","headers":{"Authorization":"made-up","content-type":"application/x-www-form-urlencoded"},"hasPostData":true}}"#);
        self.emit("Network.responseReceived", r#"{"requestId":"r1","response":{"status":200,"mimeType":"application/json","headers":{"set-cookie":"made-up","server":"example"}}}"#);
        self.emit("Network.loadingFinished", r#"{"requestId":"r1","encodedDataLength":2048}"#);
        self.emit("Network.requestWillBeSent", r#"{"requestId":"r2","type":"Image","request":{"method":"GET","url":"https://shop.example/missing.png"}}"#);
        self.emit("Network.responseReceived", r#"{"requestId":"r2","response":{"status":404,"mimeType":"image/png"}}"#);
        self.emit("Network.requestWillBeSent", r#"{"requestId":"r3","request":{"method":"GET","url":"https://other.example/x"}}"#);
        self.emit("Network.loadingFailed", r#"{"requestId":"r3","errorText":"net::ERR_FAILED"}"#);
    }
}

struct Transport(Fake);
impl Cdp for Transport {
    fn send(&mut self, method: &str, params: Option<Value>) -> Result<Value, String> {
        locked(&self.0).command(method, params.as_ref())
    }
    fn events(&mut self) -> Vec<(String, Value)> {
        std::mem::take(&mut locked(&self.0).queue)
    }
    fn painted(&mut self) {
        let mut state = locked(&self.0);
        let at = state.calls.len();
        state.painted.push(at);
    }
}

fn bytes(data: &[u8]) -> Value {
    obj(&[("bytes", n(data.len() as f64))])
}
fn result(v: Value) -> Vec<(String, Value)> {
    vec![("result".into(), v)]
}
fn failure(e: &Failed) -> Vec<(String, Value)> {
    let mut out = vec![("error".to_string(), s(&e.message()))];
    if let Failed::Secret(wall) = e {
        out.push(("wall".into(), s(wall)));
    }
    out
}
fn attempt<T>(r: Result<T, Failed>, to: impl FnOnce(T) -> Value) -> Vec<(String, Value)> {
    r.map_or_else(|e| failure(&e), |v| result(to(v)))
}
fn done(r: Result<(), Failed>) -> Vec<(String, Value)> {
    attempt(r, |()| Value::Null)
}
fn words(r: Result<String, Failed>) -> Vec<(String, Value)> {
    attempt(r, |v| s(&v))
}
fn timed(v: Value) -> Value {
    match v {
        Value::Obj(m) => Value::Obj(m.into_iter().map(|(k, v)| if k == "at" { (k, s("<time>")) } else { (k, v) }).collect()),
        other => other,
    }
}
fn console(lines: &[ConsoleEntry]) -> Value {
    Value::Arr(lines.iter().map(|l| timed(l.to_value())).collect())
}
fn requests(list: &[NetworkEntry]) -> Value {
    Value::Arr(list.iter().map(|r| timed(r.0.clone())).collect())
}
fn shot(x: Shot) -> Value {
    obj(&[("data", bytes(&x.data)), ("width", n(x.width)), ("height", n(x.height))])
}

fn between(f: &Fake) {
    let mut state = locked(f);
    state.own = state.calls.len();
}

fn page_step(p: &mut Page, f: &Fake, why: &str) -> Vec<(String, Value)> {
    let red = vec!["Red".to_string()];
    let blue = vec!["Blue".to_string()];
    let files = vec!["/example/a.txt".to_string()];
    let focus = |id| locked(f).focus = id;
    let emit = |method: &str, params: &str| locked(f).emit(method, params);
    let at = |r: &str| Place { at_ref: Some(r.into()), ..Place::default() };
    let point = |x, y| Place { x, y, ..Place::default() };
    let emulation = |e: kesher_core::browser::page::Emulation| obj(&[("device", s(e.device)), ("scheme", s(e.scheme))]);
    if let Some(key) = why.strip_prefix("key ") {
        return done(p.press_key(key));
    }
    if let Some(code) = why.strip_prefix("run ") {
        return words(p.evaluate(code));
    }
    if let Some(number) = why.strip_prefix("request ") {
        return words(p.request_detail(number.parse().expect("a number")));
    }
    match why {
        "enable" => {
            p.enable();
            result(Value::Null)
        }
        "where" => attempt(p.whereabouts(), |(url, title)| obj(&[("url", s(&url)), ("title", s(&title))])),
        "a ref before any snapshot" | "click" => done(p.click("e1", false, "left")),
        "snapshot" => attempt(p.snapshot(false), |(tree, refs)| obj(&[("tree", s(&tree)), ("refs", n(refs as f64))])),
        "labels" => result(Value::Obj(p.labels.iter().map(|(r, l)| (r.clone(), s(l))).collect())),
        "double right click" => done(p.click(" e1 ", true, "right")),
        "a ref whose node left the page" => done(p.click("e8", false, "left")),
        "hover" => done(p.hover("e1")),
        "type" => done(p.type_text("e2", "example words", false)),
        "type and submit" => done(p.type_text("e2", "example", true)),
        "never a password field" => done(p.type_text("e3", "x", false)),
        "never a card field" => done(p.type_text("e7", "x", false)),
        "choose in a list" => attempt(p.select("e4", &red), |v| Value::Arr(v.iter().map(|x| s(x)).collect())),
        "no such option" => attempt(p.select("e4", &blue), |_| Value::Null),
        "not a list box" => attempt(p.select("e1", &red), |_| Value::Null),
        "scroll to a ref" => done(p.scroll(Some("e1"), None, None)),
        "scroll down" => done(p.scroll(None, None, None)),
        "scroll left, far" => done(p.scroll(None, Some("left"), Some(99.0))),
        "scroll up a little" => done(p.scroll(None, Some("up"), Some(0.0))),
        "a character into a focused password field" => {
            focus(50);
            done(p.press_key("a"))
        }
        "Tab out of a password field" => done(p.press_key("Tab")),
        "paste into a focused card field" => {
            focus(80);
            done(p.press_key("Control+v"))
        }
        "upload" => {
            focus(40);
            done(p.upload("e6", &files))
        }
        "upload into a button" => done(p.upload("e1", &files)),
        "wait for text" => words(p.wait_for(Some("Welcome"), None, None, None)),
        "wait until gone" => words(p.wait_for(None, Some("Loading"), None, None)),
        "wait a time" => words(p.wait_for(None, None, Some(20.0), None)),
        "text that never comes" => words(p.wait_for(Some("Never"), None, None, Some(1.0))),
        "back" | "back past the start" => done(p.history("back")),
        "forward" | "forward past the end" => done(p.history("forward")),
        "no pop-up to answer" => words(p.answer_dialog(true, None)),
        "a pop-up blocks the snapshot" => {
            emit("Page.javascriptDialogOpening", r#"{"type":"prompt","message":"Name?","defaultPrompt":"x"}"#);
            attempt(p.snapshot(false), |_| Value::Null)
        }
        "a pop-up blocks a click" => done(p.click("e1", false, "left")),
        "sign-in markers under a pop-up" | "sign-in markers" => result(p.sign_in_markers().map_or(Value::Null, |m| obj(&[("password", Value::Bool(m.password)), ("otp", Value::Bool(m.otp)), ("captcha", Value::Bool(m.captcha))]))),
        "a control under a pop-up" | "the button is still there" => result(p.has_control("Send").map_or(Value::Null, Value::Bool)),
        "answer the pop-up" => words(p.answer_dialog(true, Some("example"))),
        "console" | "console after clear" => result(console(&p.console_lines(false, false, None))),
        "errors only, then clear" => result(console(&p.console_lines(true, true, Some(2.0)))),
        "requests" => result(requests(&p.requests(None, false, None))),
        "failed requests" => result(requests(&p.requests(None, true, None))),
        "requests by address" => result(requests(&p.requests(Some("API"), false, Some(1.0)))),
        "a small picture to watch" => attempt(p.peek(960.0), |b| bytes(&b)),
        "screenshot" => attempt(p.screenshot(false, None, None), shot),
        "click at a point of it" => done(p.click_at(80.0, 40.0)),
        "an area of it" => attempt(p.screenshot(false, None, Some([-50.0, 10.0, 240.0, 150.0])), shot),
        "the whole page" => attempt(p.screenshot(true, None, None), shot),
        "one element" => attempt(p.screenshot(false, Some("e1"), None), shot),
        "inspect a ref" => attempt(p.inspect(&at("e1")), |v| v),
        "inspect a point" => attempt(p.inspect(&point(8.0, 8.0)), |v| v),
        "inspect a tap, highlighted" => attempt(p.inspect(&Place { fraction: Some((0.1, 2.0)), highlight: true, ..Place::default() }), |v| v),
        "inspect nothing there" => attempt(p.inspect(&point(900.0, 8.0)), |v| v),
        "inspect without a place" => attempt(p.inspect(&point(f64::NAN, f64::NAN)), |v| v),
        "inspect before a pick" | "inspect the picked one" => {
            if why == "inspect the picked one" {
                // The page reports the pick between steps; what that sends is not part of the next step's calls.
                                emit("Overlay.inspectNodeRequested", r#"{"backendNodeId":30}"#);
                p.pump();
                between(f);
            }
            attempt(p.inspect(&Place { picked: true, ..Place::default() }), |v| v)
        }
        "pick on" => done(p.pick(true)),
        "pick off" => done(p.pick(false)),
        "phone, dark" => attempt(p.emulate(Some("phone"), Some("dark")), emulation),
        "its own size and colors" => attempt(p.emulate(Some("none"), Some("auto")), emulation),
        "try my change" => attempt(p.try_change(), |r| {
            let views = r.views.iter().map(|v| obj(&[("device", s(v.device)), ("data", n(v.shot.data.len() as f64)), ("width", n(v.shot.width)), ("height", n(v.shot.height)), ("overflow", n(v.overflow))])).collect();
            obj(&[("url", s(&r.url)), ("errors", console(&r.errors)), ("failed", requests(&r.failed)), ("views", Value::Arr(views))])
        }),
        "stop with no recording" => attempt(p.stop_recording(), |_| Value::Null),
        "record" | "a second recording" => done(p.start_recording()),
        "stop" => {
                        emit("Page.screencastFrame", &format!(r#"{{"sessionId":1,"data":"{}"}}"#, "A".repeat(96)));
            p.pump();
            between(f);
            attempt(p.stop_recording(), |frames: Vec<Frame>| Value::Arr(frames.iter().map(|f| obj(&[("data", bytes(&f.data)), ("at", s("<time>"))])).collect()))
        }
        "a child frame keeps the refs" => {
            emit("Page.frameNavigated", r#"{"frame":{"parentId":"child"}}"#);
            p.pump();
            result(n(p.labels.len() as f64))
        }
        "a new page drops them" => {
            emit("Page.frameNavigated", r#"{"frame":{}}"#);
            done(p.click("e1", false, "left"))
        }
        other => panic!("an unknown step: {other}"),
    }
}

/// The commands a step sent, and what the recording expects them to be.
fn same(part: &str, why: &str, got: Vec<(String, Value)>, expected: &Value) {
    let got = Value::Obj(got);
    assert_eq!(got.write(), expected.write(), "{part}: {why}");
}

fn part(name: &str) -> Value {
    golden::cases("browser-link").into_iter().map(|(_, v)| v).find(|v| str_of(v, "part") == name).expect("a part")
}

fn ids() -> CommandIds {
    let mut at = 0;
    Box::new(move || {
        at += 1;
        format!("c{at}")
    })
}

#[test]
fn a_tab_over_cdp_answers_as_recorded() {
    let recorded = part("page");
    let time = Time::start();
    let f = fake(recorded.get("tree").expect("tree").clone(), recorded.get("dom").expect("dom").clone());
    let mut p = Page::alone(Box::new(Transport(f.clone())), time);
    let steps = list(&recorded, "steps");
    for step in steps {
        let why = str_of(step, "why");
        let before = locked(&f).calls.len();
        let mut got = page_step(&mut p, &f, why);
        if why == "enable" {
            locked(&f).traffic();
        }
        got.insert(0, ("why".into(), s(why)));
        let own = locked(&f).own.max(before);
        got.push(("calls".into(), Value::Arr(locked(&f).calls[own..].to_vec())));
        same("page", why, got, step);
    }
    let painted: Vec<Value> = locked(&f).painted.iter().map(|at| n(*at as f64)).collect();
    assert_eq!(Value::Arr(painted), *recorded.get("paintedBefore").expect("painted"));
}

#[derive(Default)]
struct Wire {
    sent: Vec<Value>,
    incoming: VecDeque<Received>,
    silent: String,
    /// Set when the silent command is sent: the chat's stop.
    abort: Option<Abort>,
    drop_on_send: bool,
}
type Line = Arc<Mutex<Wire>>;

/// What the made-up other side answers to a command: nothing, a result or an error.
type Answer = Box<dyn FnMut(&str, &Value) -> Result<Option<Value>, String> + Send>;

struct Socket {
    wire: Line,
    answer: Answer,
}
impl ExtensionSocket for Socket {
    fn send(&mut self, message: &str) {
        let m = json(message);
        let mut wire = locked(&self.wire);
        let action = str_of(&m, "action").to_string();
        wire.sent.push(m.clone());
        if m.get("id").is_none() {
            return;
        }
        if wire.drop_on_send {
            wire.incoming.push_back(Received::Closed);
        } else if action == wire.silent {
            if let Some(abort) = &wire.abort {
                abort.store(true, Ordering::Relaxed);
            }
        } else {
            let id = m.get("id").expect("id").clone();
            let answer = match (self.answer)(&action, m.get("args").expect("args")) {
                Ok(Some(v)) => obj(&[("id", id), ("ok", Value::Bool(true)), ("result", v)]),
                Ok(None) => obj(&[("id", id), ("ok", Value::Bool(false))]),
                Err(e) => obj(&[("id", id), ("ok", Value::Bool(false)), ("error", s(&e))]),
            };
            wire.incoming.push_back(Received::Message(answer.write()));
        }
    }
    fn close(&mut self) {
        locked(&self.wire).sent.push(json(r#"{"closed":true}"#));
    }
    fn receive(&mut self) -> Received {
        locked(&self.wire).incoming.pop_front().unwrap_or(Received::Nothing)
    }
}

const TABS: &str = r#"[{"id":7,"title":"Example shop","url":"https://shop.example/p","active":true},{"id":8,"title":"Mail","url":"https://mail.example/","active":false}]"#;

fn socket(wire: &Line, f: &Fake) -> Box<Socket> {
    let f = f.clone();
    let answer = move |action: &str, args: &Value| match action {
        "tabs" => Ok(Some(json(TABS))),
        "cdp-send" => locked(&f).command(str_of(args, "method"), args.get("params")).map(Some),
        "refuse" => Ok(None),
        "fail" => Err("made-up refusal by the browser".to_string()),
        _ => Ok(Some(obj(&[("done", s(action))]))),
    };
    Box::new(Socket { wire: wire.clone(), answer: Box::new(answer) })
}

#[test]
fn the_extension_link_answers_as_recorded() {
    let recorded = part("extension");
    let page = part("page");
    let time = Time::start();
    let f = fake(page.get("tree").expect("tree").clone(), page.get("dom").expect("dom").clone());
    let wire = Line::default();
    let mut b = Bridge::new(time.clone(), ids());
    let limits = ["tabs", "hidden-read", "reader-open"].map(|a| Value::Arr(vec![s(a), n(pane_limit(a))]));
    assert_eq!(Value::Arr(limits.to_vec()), *recorded.get("limits").expect("limits"));

    let snap = |b: &mut Bridge| {
        let r = b.with_cdp(&json(r#"{"browser":"chrome"}"#), None, |p, tab| Ok((tab, p.snapshot(false)?.1)));
        attempt(r, |(tab, refs)| obj(&[("tabId", n(tab as f64)), ("refs", n(refs as f64))]))
    };
    let called = |r: Result<Value, String>| attempt(r.map_err(Failed::Text), |v| v);
    let say = |b: &mut Bridge, m: &str| {
        locked(&wire).incoming.push_back(Received::Message(m.to_string()));
        b.pump();
        result(Value::Null)
    };
    let hello = |b: &mut Bridge, h: &str| b.attach(socket(&wire, &f), &json(h));
    let empty = || json("{}");

    for step in list(&recorded, "steps") {
        let why = str_of(step, "why");
        let before = locked(&wire).sent.len();
        let mut got = match why {
            "not connected" => called(b.call("tabs", empty(), None)),
            "cdp with no extension" => attempt(b.with_cdp(&empty(), None, |_, _| Ok(())), |()| Value::Null),
            "an old Chrome extension" => {
                hello(&mut b, r#"{"browser":"Chrome","version":"0.2.0"}"#);
                snap(&mut b)
            }
            "Firefox" => {
                hello(&mut b, r#"{"browser":"Firefox","version":"0.4.0","features":"cdp"}"#);
                snap(&mut b)
            }
            "Chrome with cdp" => {
                hello(&mut b, r#"{"browser":"Chrome","version":"0.3.0","features":"cdp"}"#);
                result(Value::Null)
            }
            "a ping" => say(&mut b, r#"{"type":"ping"}"#),
            "not JSON, and an unknown id" => {
                say(&mut b, "{");
                say(&mut b, r#"{"id":"nobody","ok":true}"#)
            }
            "tabs" => called(b.call("tabs", json(r#"{"browser":"chrome"}"#), None)),
            "the browser's own refusal" => called(b.call("fail", empty(), None)),
            "a refusal with no words" => called(b.call("refuse", empty(), None)),
            "the first cdp step attaches" | "so the next step attaches again" | "ten seconds later" => {
                if why == "ten seconds later" {
                    time.later(11_000.0);
                }
                snap(&mut b)
            }
            "the second does not" => done(b.with_cdp(&json(r#"{"tabId":7}"#), None, |p, _| p.click("e1", false, "left"))),
            "its label for cards" => result(Value::Arr(vec![b.cdp_label(7, "e1", "chrome").map_or(Value::Null, |l| s(&l)), b.chrome_driving().map_or(Value::Null, |l| s(&l))])),
            "an event of another tab" => say(&mut b, r#"{"type":"cdp-event","tabId":8,"method":"Page.javascriptDialogOpening","params":{"type":"alert","message":"x"}}"#),
            "an event of this tab" => {
                say(&mut b, r#"{"type":"cdp-event","tabId":7,"method":"Page.javascriptDialogOpening","params":{"type":"alert","message":"made-up"}}"#);
                done(b.with_cdp(&json(r#"{"tabId":7}"#), None, |p, _| p.click("e1", false, "left")))
            }
            "front" => called(b.front_tab(&json(r#"{"browser":"chrome"}"#), None).map(|id| n(id as f64))),
            "close" => called(b.close_tab(&json(r#"{"tabId":8}"#), None).map(|id| n(id as f64))),
            "the debugger was taken" => say(&mut b, r#"{"type":"cdp-detached","tabId":7,"reason":"target_closed"}"#),
            "Cancel on the debugging bar is Stop" => say(&mut b, r#"{"type":"cdp-detached","tabId":7,"reason":"canceled_by_user"}"#),
            "refused after Stop" => called(b.call("tabs", empty(), None)),
            "Stop detaches every tab" => {
                b.stop();
                result(Value::Null)
            }
            "pause" | "resume" => {
                if why == "pause" {
                    time.later(30_000.0);
                }
                b.set_paused(why == "pause");
                called(b.call("tabs", empty(), None))
            }
            "the chat's stop" => {
                let abort = Abort::new(AtomicBool::new(false));
                locked(&wire).silent = "tabs".into();
                locked(&wire).abort = Some(abort.clone());
                called(b.call("tabs", empty(), Some(&abort)))
            }
            "no answer in time" => {
                locked(&wire).abort = None;
                called(b.call("tabs", empty(), None))
            }
            "the extension disconnects" => {
                locked(&wire).drop_on_send = true;
                called(b.call("tabs", empty(), None))
            }
            other => panic!("an unknown step: {other}"),
        };
        got.insert(0, ("why".into(), s(why)));
        got.push(("sent".into(), Value::Arr(locked(&wire).sent[before..].to_vec())));
        let status = match b.status() {
            Value::Obj(m) => Value::Obj(m.into_iter().filter(|(k, _)| k != "since").collect()),
            other => other,
        };
        got.push(("status".into(), status));
        same("extension", why, got, step);
    }
    assert_eq!(log_of(&b), *recorded.get("log").expect("log"));
}

fn log_of(b: &Bridge) -> Value {
    let kept = b.log.last(100);
    let rows = kept.iter().map(|a| match a.to_value() {
        Value::Obj(m) => Value::Obj(m.into_iter().filter(|(k, _)| k != "at").collect()),
        other => other,
    });
    Value::Arr(rows.collect())
}

struct ThePane {
    f: Fake,
    calls: Arc<Mutex<Vec<Value>>>,
    password_shown: Arc<AtomicBool>,
}
fn read_page(f: &Fake, password: bool) -> Value {
    let state = locked(f);
    let mut elements = vec![s("1: button \"Send\"")];
    if password {
        elements.push(s("2: textbox \"Password\""));
    }
    elements.extend([s("3: textbox \"Card number\""), s("[ref=4]: textbox \"Name\"")]);
    obj(&[("url", s(&state.url)), ("title", s(&state.title)), ("text", s(&state.text)), ("elements", Value::Arr(elements))])
}
impl Pane for ThePane {
    fn call(&mut self, action: &str, args: Value, _: f64) -> Result<Value, String> {
        locked(&self.calls).push(obj(&[("action", s(action)), ("args", args)]));
        Ok(match action {
            "tabs" => {
                let state = locked(&self.f);
                Value::Arr(vec![obj(&[("id", n(1.0)), ("title", s(&state.title)), ("url", s(&state.url)), ("active", Value::Bool(true))])])
            }
            "screenshot" => obj(&[("dataUrl", s("data:image/png;base64,AAAA"))]),
            a if a.starts_with("pane-") => json("{}"),
            _ => read_page(&self.f, self.password_shown.load(Ordering::Relaxed)),
        })
    }
}

#[derive(Default)]
struct Files {
    assets: Arc<Mutex<Vec<Value>>>,
}
impl ToolHost for Files {
    fn save_asset(&self, data: &[u8], mime: &str) -> Option<String> {
        let mut assets = locked(&self.assets);
        assets.push(obj(&[("bytes", n(data.len() as f64)), ("mimeType", s(mime))]));
        Some(format!("asset-{}", assets.len()))
    }
    fn stat(&self, path: &str) -> Option<(bool, u64)> {
        match path {
            "/made-up-tmp" => Some((false, 0)),
            "/made-up-tmp/example.txt" | "/made-up-tmp/id_rsa" => Some((true, 7)),
            _ => None,
        }
    }
    fn encode_recording(&self, frames: &[Frame], _: bool) -> Result<(Vec<u8>, String, Option<String>), String> {
        assert!(!frames.is_empty());
        Ok((vec![0; 853], "image/gif".into(), None))
    }
}

fn spec_value(t: &Spec) -> Value {
    obj(&[("name", s(&t.name)), ("risk", s(&t.risk)), ("description", s(&t.description)), ("inputSchema", t.input_schema.clone())])
}

#[test]
fn the_browser_tools_answer_as_recorded() {
    let recorded = part("tools");
    let page = part("page");
    let tree = page.get("tree").expect("tree").clone();
    // The same refs either way: a plain button stands where the password field is.
    let open = match &tree {
        Value::Arr(nodes) => Value::Arr(nodes.iter().map(|node| if str_of(node, "nodeId") == "5" { json(r#"{"nodeId":"5","role":{"value":"button"},"name":{"value":"Help"},"parentId":"1","backendDOMNodeId":30}"#) } else { node.clone() }).collect()),
        _ => panic!("a tree"),
    };
    let time = Time::start();
    let f = fake(open.clone(), page.get("dom").expect("dom").clone());
    let pane_calls = Arc::new(Mutex::new(Vec::new()));
    let ext = Line::default();
    let password_shown = Arc::new(AtomicBool::new(false));
    let the_pane = || Box::new(ThePane { f: f.clone(), calls: pane_calls.clone(), password_shown: password_shown.clone() });

    // What the tools are with each way of being connected. The vision tool comes from its own part of the app.
    let configs = list(&recorded, "configs");
    let vision = configs.iter().flat_map(|c| list(c, "tools")).find(|t| str_of(t, "name") == "browser_find_visual").expect("vision");
    let vision = Spec { name: str_of(vision, "name").into(), risk: str_of(vision, "risk").into(), description: str_of(vision, "description").into(), input_schema: vision.get("inputSchema").expect("schema").clone() };
    let config = |at: usize, b: &Bridge, vision: Option<Spec>| {
        let got: Vec<Value> = tools::specs(b, vision).iter().map(spec_value).collect();
        let expected = list(&configs[at], "tools");
        assert_eq!(got.len(), expected.len(), "{}", str_of(&configs[at], "why"));
        for (got, expected) in got.iter().zip(expected) {
            assert_eq!(got.write(), expected.write(), "{}", str_of(&configs[at], "why"));
        }
    };
    config(0, &Bridge::new(time.clone(), ids()), None);
    let mut old = Bridge::new(time.clone(), ids());
    old.attach(socket(&Line::default(), &f), &json(r#"{"browser":"Firefox","version":"0.4.0"}"#));
    config(1, &old, None);

    let mut b = Bridge::new(time.clone(), ids());
    b.attach_pane(Some(the_pane()));
    b.attach_cdp_tab(1, Box::new(Transport(f.clone())));
    locked(&f).traffic();
    config(2, &b, Some(vision));
    let answering = {
        let f = f.clone();
        let password_shown = password_shown.clone();
        move |action: &str, _: &Value| Ok(Some(if action == "tabs" { json(TABS) } else { read_page(&f, password_shown.load(Ordering::Relaxed)) }))
    };
    b.attach(Box::new(Socket { wire: ext.clone(), answer: Box::new(answering) }), &json(r#"{"browser":"Chrome","version":"0.2.0"}"#));
    config(3, &b, None);

    let files = Files::default();
    let assets = files.assets.clone();
    let mut t = Tools::new(files);
    let cards = Arc::new(Mutex::new(Vec::<Value>::new()));
    let answers = Mutex::new(VecDeque::<String>::new());
    let ask = |card: &SignInCard<'_>| {
        let info = obj(&[("wall", s(card.wall)), ("site", s(&card.site)), ("browser", s(card.browser))]);
        locked(&cards).push(obj(&[("question", s(&card.question)), ("info", info)]));
        locked(&answers).pop_front().unwrap_or_else(|| "skip".into())
    };

    for call in list(&recorded, "calls") {
        let why = str_of(call, "why");
        let name = str_of(call, "tool");
        let input = call.get("input").expect("input").clone();
        // The recording's folder is written "<tmp>"; a file to upload is named by a full path.
        let run = Value::parse(&input.write().replace("<tmp>", "/made-up-tmp")).expect("input");
        match why {
            "a password field, skipped" => {
                password_shown.store(true, Ordering::Relaxed);
                locked(&f).tree = tree.clone();
            }
            "a card number field" => {
                password_shown.store(false, Ordering::Relaxed);
                locked(&f).tree = open.clone();
            }
            "a tab without a debugger" => {}
            "the phone drives the tab: cdp" => b.set_driving(Some(1)),
            "a sign-in page: the user signs in, then time runs out" => {
                b.set_driving(None);
                locked(&f).markers = (true, false, false);
                locked(&answers).extend(["continue".to_string(), "(timed out)".into()]);
            }
            "still a sign-in page" => locked(&answers).extend(["continue"; 3].map(str::to_string)),
            "the user took over and gave back" => {
                locked(&f).markers = (false, false, false);
                b.set_take_over(true);
                *locked(&time.give_back) = Some(b.switches());
            }
            "paused" => b.set_paused(true),
            "after Stop" => {
                b.set_paused(false);
                b.stop();
            }
            _ => {}
        }
        let ctx = Context {
            last_user: match why {
                "the preferred browser is the pane" => Some("read it".into()),
                "the user named Chrome" => Some("open it in my chrome".into()),
                _ => None,
            },
            hand_over: (!matches!(why, "read the sign-in page" | "a password field by number, no card" | "a sign-in page with no card")).then_some(&ask as &dyn Fn(&SignInCard<'_>) -> String),
            abort: None,
        };
        let before = (locked(&pane_calls).len(), locked(&f).calls.len(), locked(&ext).sent.len(), locked(&cards).len());
        let mut got = vec![("why".to_string(), s(why)), ("tool".into(), s(name)), ("input".into(), input.clone())];
        if why != "the user took over and gave back" {
            if let Some(p) = tools::preview(&mut b, name, &run, &ctx) {
                got.push(("preview".into(), obj(&[("result", s(&p))])));
            }
            if let Some(scope) = tools::scope(&mut b, name, &run, &ctx) {
                let scope = attempt(scope.map_err(Failed::Text), |v| v.map_or(Value::Null, |v| s(&v)));
                got.push(("scope".into(), Value::Obj(scope)));
            }
            got.extend(tools::ask_first(name).map(|w| ("askFirst".to_string(), s(w))));
        }
        got.extend(attempt(t.run(&mut b, name, &run, &ctx), |o| o.to_value()));
        got.push(("pane".into(), Value::Arr(locked(&pane_calls)[before.0..].to_vec())));
        let world = locked(&f);
        let methods = world.calls[before.1..].iter().map(|c| match c {
            Value::Arr(c) => c[0].clone(),
            other => other.clone(),
        });
        got.push(("cdp".into(), Value::Arr(methods.collect())));
        drop(world);
        let sent: Vec<Value> = locked(&ext).sent[before.2..].iter().map(|m| obj(&[("action", m.get("action").cloned().unwrap_or(Value::Null)), ("args", m.get("args").cloned().unwrap_or(Value::Null))])).collect();
        if !sent.is_empty() {
            got.push(("extension".into(), Value::Arr(sent)));
        }
        if locked(&cards).len() > before.3 {
            got.push(("cards".into(), Value::Arr(locked(&cards)[before.3..].to_vec())));
        }
        let written = Value::Obj(got).write().replace("/made-up-tmp", "<tmp>");
        assert_eq!(written, call.write(), "tools: {why}");
    }
    assert_eq!(Value::Arr(locked(&assets).clone()), *recorded.get("assets").expect("assets"));
    assert_eq!(log_of(&b).write().replace("/made-up-tmp", "<tmp>"), recorded.get("log").expect("log").write());
}

#[test]
fn a_stop_from_outside_ends_a_running_step_before_its_next_command() {
    let page = part("page");
    let f = fake(page.get("tree").expect("tree").clone(), page.get("dom").expect("dom").clone());
    let mut b = Bridge::new(Time::start(), ids());
    b.attach_pane(Some(Box::new(ThePane { f: f.clone(), calls: Arc::default(), password_shown: Arc::default() })));
    b.attach_cdp_tab(1, Box::new(Transport(f.clone())));
    let switches = b.switches();
    let mut sent = 0;
    let r = b.with_cdp(&json(r#"{"tabId":1}"#), None, |p, _| {
        p.snapshot(false)?;
        switches.stop(1_000_000.0);
        sent = locked(&f).calls.len();
        p.click("e1", false, "left")
    });
    assert_eq!(r.map_err(|e| e.message()), Err(kesher_core::browser::STOPPED_RUNNING_MESSAGE.to_string()));
    assert_eq!(locked(&f).calls.len(), sent, "nothing was sent after Stop");
    assert_eq!(control_name(Some("button \"Send\" (ref e1)")), Some("Send"));
}
