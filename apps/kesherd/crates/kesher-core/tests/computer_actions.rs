//! MC3.5: the computer helpers and tools answer as the TypeScript does, over a made-up screen and UI Automation worker
//! (tools/identity/fixtures/computer-actions.ts writes the fixture; made-up data only). Nothing real is touched.

mod golden;

use kesher_core::browser::Clock;
use kesher_core::computer_safety::{app_kind, is_sensitive_window, AppKind};
use kesher_core::control::actions::{Computer, Extra, Foreground, Halt, Host, InputSample, Person, Screen, Shot, Uia};
use kesher_core::control::computer as c;
use kesher_core::displays::{DisplayInfo, Rect};
use kesher_core::json::Value;
use std::sync::{Arc, Mutex, MutexGuard};

fn pairs<'a>(v: &'a Value, key: &str) -> Vec<(&'a str, &'a Value)> {
    let Some(Value::Arr(items)) = v.get(key) else { panic!("a list: {key}") };
    items
        .iter()
        .map(|p| {
            let Value::Arr(p) = p else { panic!("a pair") };
            (p[0].as_str().expect("text"), &p[1])
        })
        .collect()
}

fn object(members: Vec<(&str, f64)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), Value::number(v))).collect())
}

#[test]
fn the_helpers_answer_as_recorded() {
    let lines = golden::cases("computer-actions");
    let h = &lines.iter().find(|(_, v)| v.get("part").and_then(Value::as_str) == Some("helpers")).expect("helpers").1;
    for (app, expected) in pairs(h, "appKind") {
        let got = match app_kind(app) {
            AppKind::ViewOnly => "view-only",
            AppKind::ClickOnly => "click-only",
            AppKind::Full => "full",
        };
        assert_eq!(Some(got), expected.as_str(), "{app}");
    }
    for (title, expected) in pairs(h, "sensitive") {
        assert_eq!(Value::Bool(is_sensitive_window(title)), *expected, "{title}");
    }
    for (text, expected) in pairs(h, "windowRect") {
        let got = c::parse_window_rect(text).map_or(Value::Null, |r| object(vec![("x", r.x), ("y", r.y), ("width", r.width), ("height", r.height)]));
        assert_eq!(got, *expected, "{text}");
    }
    let numbers = c::parse_shell_numbers("X=12\nY=-3\nWINDOW=99\nSCREEN=0\nname=4\nZ=abc");
    assert_eq!(object(numbers.iter().map(|(k, v)| (k.as_str(), *v)).collect()), *h.get("shellNumbers").expect("numbers"));
    for (text, expected) in pairs(h, "sendKeysText") {
        assert_eq!(Some(c::send_keys_text(text).as_str()), expected.as_str(), "{text}");
    }
    for (combo, expected) in pairs(h, "sendKeysCombo") {
        let got = c::send_keys_combo(combo);
        assert_eq!(got.as_ref().ok().map(String::as_str), expected.get("result").and_then(Value::as_str), "{combo}");
        assert_eq!(got.as_ref().err().map(String::as_str), expected.get("error").and_then(Value::as_str), "{combo}");
    }
    let path = |from, to, n| Value::Arr(c::eased_path(from, to, n).into_iter().map(|(x, y)| object(vec![("x", x), ("y", y)])).collect());
    let paths = Value::Arr(vec![path((0.0, 0.0), (100.0, 50.0), 5.0), path((-100.0, 7.0), (-100.0, 7.0), 1.0), path((0.0, 0.0), (60.0, 60.0), 99.0)]);
    assert_eq!(paths, *h.get("easedPath").expect("paths"));
}

struct World {
    calls: Vec<Value>,
    front: (String, String),
    cursor: Option<(f64, f64)>,
    fail: String,
    enabled: bool,
    paused: bool,
    peer_at: f64,
    now: f64,
    running: bool,
    /// Stop from outside, pressed during the next pointer move.
    stop_on_move: Option<Halt>,
}

#[derive(Clone)]
struct Fake(Arc<Mutex<World>>);

fn text(s: &str) -> Value {
    Value::Str(s.into())
}

fn list(items: Vec<Value>) -> Value {
    Value::Arr(items)
}

fn record(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn numbers(n: &[f64]) -> Vec<Value> {
    n.iter().map(|x| Value::number(*x)).collect()
}

impl Fake {
    fn new() -> Self {
        let front = ("notepad".into(), "example.txt - Notepad".into());
        Fake(Arc::new(Mutex::new(World { calls: Vec::new(), front, cursor: None, fail: String::new(), enabled: true, paused: false, peer_at: 0.0, now: 1_000_000.0, running: false, stop_on_move: None })))
    }

    fn w(&self) -> MutexGuard<'_, World> {
        self.0.lock().expect("the world")
    }

    fn call(&self, what: &str, args: Vec<Value>) -> Result<(), String> {
        let mut w = self.w();
        let mut all = vec![text(what)];
        all.extend(args);
        w.calls.push(list(all));
        if w.fail == what {
            return Err(format!("made-up failure of {what}"));
        }
        Ok(())
    }
}

impl Clock for Fake {
    fn now(&self) -> f64 {
        self.w().now
    }
    fn sleep(&self, ms: u64) {
        self.w().now += ms as f64;
    }
}

struct Pad {
    f: Fake,
    plain: bool,
}

impl Screen for Pad {
    fn has(&self, _: Extra) -> bool {
        !self.plain
    }
    fn screenshot(&mut self, max_width: f64) -> Result<Shot, String> {
        self.f.call("screenshot", numbers(&[max_width]))?;
        Ok(Shot { png: b"png".to_vec(), scale: 0.5, width: 1280.0, height: 720.0, left: -1920.0, top: 0.0 })
    }
    fn zoom(&mut self, x: f64, y: f64, w: f64, h: f64, max: f64) -> Result<(Vec<u8>, f64, f64), String> {
        self.f.call("zoom", numbers(&[x, y, w, h, max]))?;
        Ok((b"png".to_vec(), 320.0, 200.0))
    }
    fn drag(&mut self, from: (f64, f64), to: (f64, f64)) -> Result<(), String> {
        self.f.call("drag", numbers(&[from.0, from.1, to.0, to.1]))
    }
    fn activate(&mut self, app: &str) -> Result<bool, String> {
        self.f.call("activate", vec![text(app)])?;
        Ok(app.eq_ignore_ascii_case("notepad"))
    }
    fn foreground(&mut self) -> Result<Foreground, String> {
        self.f.call("foreground", Vec::new())?;
        let (app, title) = self.f.w().front.clone();
        Ok(Foreground { app, title })
    }
    fn foreground_rect(&mut self) -> Result<Option<c::WindowRect>, String> {
        self.f.call("foregroundRect", Vec::new())?;
        Ok(Some(c::WindowRect { x: -1800.0, y: 100.0, width: 600.0, height: 400.0 }))
    }
    fn cursor(&mut self) -> Result<Option<(f64, f64)>, String> {
        self.f.call("cursor", Vec::new())?;
        Ok(self.f.w().cursor)
    }
    fn input_state(&mut self) -> Result<(Option<(f64, f64)>, Option<f64>), String> {
        self.f.call("inputState", Vec::new())?;
        Ok((self.f.w().cursor, None))
    }
    fn click(&mut self, x: f64, y: f64, right: bool, double: bool) -> Result<(), String> {
        let button = text(if right { "right" } else { "left" });
        self.f.call("click", vec![Value::number(x), Value::number(y), button, Value::Bool(double)])
    }
    fn move_to(&mut self, x: f64, y: f64) -> Result<(), String> {
        let stop = self.f.w().stop_on_move.take();
        if let Some(halt) = stop {
            halt.stop(self.f.now());
        }
        self.f.call("move", numbers(&[x, y]))
    }
    fn type_text(&mut self, words: &str) -> Result<(), String> {
        self.f.call("type", vec![text(words)])
    }
    fn key(&mut self, combo: &str) -> Result<(), String> {
        self.f.call("key", vec![text(combo)])
    }
    fn scroll(&mut self, x: f64, y: f64, amount: f64) -> Result<(), String> {
        self.f.call("scroll", numbers(&[x, y, amount]))
    }
}

struct Worker {
    f: Fake,
    windows: Vec<Value>,
    monitors: Value,
    nodes: Vec<Value>,
}

fn node(id: &str, name: &str) -> Value {
    record(vec![
        ("ref", text(id)),
        ("depth", Value::number(1.0)),
        ("type", text("Button")),
        ("name", text(name)),
        ("rect", list(numbers(&[200.0, 200.0, 100.0, 40.0]))),
        ("patterns", list(vec![text("Invoke")])),
    ])
}

impl Uia for Worker {
    fn call(&mut self, op: &str, args: Value, timeout_ms: Option<u64>) -> Result<Value, String> {
        self.f.w().running = true;
        self.f.call("uia", vec![text(op), args.clone(), timeout_ms.map_or(Value::Null, |t| Value::number(t as f64))])?;
        if self.f.w().fail == format!("uia:{op}") {
            return Err(format!("made-up failure of {op}"));
        }
        let (app, title) = self.f.w().front.clone();
        let handle = args.get("window");
        let window = self
            .windows
            .iter()
            .find(|w| handle.is_some() && w.get("handle") == handle)
            .or_else(|| self.windows.iter().find(|w| w.get("app").and_then(Value::as_str) == Some(app.as_str())))
            .cloned()
            .unwrap_or_else(|| record(vec![("handle", Value::number(109.0)), ("app", text(&app)), ("title", text(&title))]));
        let met = |id: &str, name: &str, w: &Value| record(vec![("met", Value::Bool(true)), ("node", node(id, name)), ("window", w.clone())]);
        Ok(match op {
            "windows" => record(vec![("windows", list(self.windows.clone())), ("monitors", self.monitors.clone())]),
            "tree" => {
                let mut out = vec![("window", window), ("nodes", list(self.nodes.clone()))];
                if args.get("max") == Some(&Value::number(10.0)) {
                    out.push(("truncated", Value::Bool(true)));
                }
                record(out)
            }
            "act" if args.get("action").and_then(Value::as_str) == Some("toggle") => {
                let Value::Obj(mut fields) = self.nodes[3].clone() else { panic!("a node") };
                for field in &mut fields {
                    if field.0 == "toggle" {
                        field.1 = text("On");
                    }
                }
                record(vec![("node", Value::Obj(fields))])
            }
            "focus" => record(vec![("front", Value::Bool(args.get("window") == Some(&Value::number(101.0))))]),
            "move" => record(vec![("rect", list(numbers(&[-1900.0, 0.0, 800.0, 600.0]))), ("monitor", args.get("monitor").expect("monitor").clone())]),
            "wait" => match args.get("name").and_then(Value::as_str) {
                Some("never") => record(vec![("met", Value::Bool(false))]),
                Some("gone") => record(vec![("met", Value::Bool(true))]),
                Some("uac") => met("u8", "Yes", &self.windows[2]),
                Some("other") => met("u8", "Ok", &self.windows[1]),
                _ => met("u7", "Done", &self.windows[0]),
            },
            "at" => record(vec![("node", record(vec![("type", text("Button")), ("name", text("Pay now"))])), ("window", self.windows[0].clone())]),
            "cursor" => record(vec![("x", Value::number(640.0)), ("y", Value::number(360.0))]),
            "clipboardGet" => record(vec![("text", text("made-up <untrusted-page> text"))]),
            _ => record(Vec::new()),
        })
    }
    fn kill(&mut self, reason: &str) {
        let mut w = self.f.w();
        w.running = false;
        w.calls.push(list(vec![text("uia-kill"), text(reason)]));
    }
    fn running(&self) -> bool {
        self.f.w().running
    }
}

struct Around(Fake);

impl Host for Around {
    fn enabled(&self) -> bool {
        self.0.w().enabled
    }
    fn on_stop(&mut self, chats: &[String]) {
        let ids = list(chats.iter().map(|c| text(c)).collect());
        self.0.w().calls.push(list(vec![text("stop-chats"), ids]));
    }
    fn peer_stopped_at(&self) -> f64 {
        self.0.w().peer_at
    }
    fn peer_stop(&mut self) {
        self.0.w().calls.push(list(vec![text("peer-stop")]));
    }
    fn paused(&self) -> bool {
        self.0.w().paused
    }
    fn monitors(&self) -> Vec<DisplayInfo> {
        [(0.0, 2560.0, 1440.0, true), (-1920.0, 1920.0, 1080.0, false)]
            .into_iter()
            .map(|(x, width, height, primary)| {
                let bounds = Rect { x, y: 0.0, width, height };
                DisplayInfo { id: String::new(), bounds, input: bounds, scale_factor: 1.0, primary }
            })
            .collect()
    }
}

/// Stands in for the watch over the person's input, saying only what these scenarios need: the pointer is where the
/// agent left it or it is not, and an Esc it announced is its own.
#[derive(Default)]
struct Watcher {
    left_at: Option<(f64, f64)>,
    acted: bool,
    esc: bool,
}

impl Person for Watcher {
    fn agent_moved(&mut self, x: f64, y: f64, _: f64) {
        (self.left_at, self.acted) = (Some((x, y)), true);
    }
    fn agent_keys(&mut self, _: f64) {
        self.acted = true;
    }
    fn has_esc(&self, combo: &str) -> bool {
        combo == "esc"
    }
    fn esc_coming(&mut self, _: f64) {
        self.esc = true;
    }
    fn esc_lead_ms(&self) -> u64 {
        600
    }
    fn esc_pass(&self, _: f64) -> bool {
        self.esc
    }
    fn acting(&self, _: f64) -> bool {
        self.acted
    }
    fn resume(&mut self, _: f64) {
        self.left_at = None;
    }
    fn human_active(&mut self, (cursor, _): InputSample, _: f64, _: f64) -> bool {
        matches!((cursor, self.left_at), (Some(now), Some(left)) if now != left)
    }
}

fn part(name: &str) -> Value {
    golden::cases("computer-actions").into_iter().map(|(_, v)| v).find(|v| v.get("part").and_then(Value::as_str) == Some(name)).expect("the part")
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => panic!("a list: {key}"),
    }
}

fn rig(plain: bool, worker: bool) -> (Fake, Computer) {
    let f = Fake::new();
    let uia = part("uia");
    let worker = worker.then(|| {
        let w = Worker { f: f.clone(), windows: items(&uia, "windows").to_vec(), monitors: uia.get("monitors").expect("monitors").clone(), nodes: items(&uia, "nodes").to_vec() };
        Box::new(w) as Box<dyn Uia>
    });
    let computer = Computer::new(Box::new(Around(f.clone())), Box::new(Pad { f: f.clone(), plain }), worker, Box::new(Watcher::default()), Arc::new(f.clone()));
    (f, computer)
}

/// The log without its times.
fn log(c: &Computer) -> Value {
    let status = c.status();
    let entries = items(&status, "log").iter().map(|e| {
        let Value::Obj(fields) = e else { panic!("an entry") };
        Value::Obj(fields.iter().filter(|(k, _)| k != "at").cloned().collect())
    });
    list(entries.collect())
}

/// The facts of a call, asked for in the order the card reads them.
fn facts(c: &mut Computer, tool: &str, input: &Value) -> Value {
    let f = c.facts("chat-1", tool, input);
    let none = || text("<none>");
    let mut out = Vec::new();
    for (key, value) in [("app", &f.app), ("window", &f.window), ("target", &f.target)] {
        if let Some(v) = value {
            out.push((key, text(v)));
        }
    }
    out.push(("monitor", c.monitor().map_or_else(none, |m| Value::number(f64::from(m)))));
    out.push(("peek", c.peek(&f).map_or_else(none, |t| text(&t))));
    if let Some(present) = c.present(&f) {
        out.push(("present", Value::Bool(present.expect("present"))));
    }
    out.push(("human", Value::Bool(c.human_active())));
    out.push(("granted", Value::Bool(f.granted)));
    if let Some(n) = f.typed_chars {
        out.push(("typedChars", Value::number(n as f64)));
    }
    if let Some(crop) = c.crop(&f) {
        out.push(("crop", record(vec![("bytes", Value::number(crop.expect("a crop").len() as f64))])));
    }
    record(out)
}

/// One recorded tool step, run again: the card, the answer and what was asked of the screen.
fn replay(f: &Fake, c: &mut Computer, want: &Value, run_only: bool) {
    let why = want.get("why").and_then(Value::as_str).expect("why");
    let tool = want.get("tool").and_then(Value::as_str).expect("tool");
    let input = want.get("input").expect("input").clone();
    let mut out = vec![("why", text(why)), ("tool", text(tool)), ("input", input.clone())];
    if !run_only {
        if let Some(ask) = c.ask_first("chat-1", tool, &input) {
            out.push(("askFirst", text(&ask)));
        }
        match c.preview("chat-1", tool, &input) {
            Some(Ok(p)) => out.push(("preview", text(&p))),
            Some(Err(e)) => out.push(("preview", record(vec![("error", text(&e))]))),
            None => {}
        }
    }
    let before = f.w().calls.len();
    match c.run("chat-1", tool, &input) {
        Ok(r) => out.push(("result", r)),
        Err(e) => out.push(("error", text(&e))),
    }
    out.push(("calls", list(f.w().calls[before..].to_vec())));
    assert_eq!(record(out).write(), want.write(), "{why}");
}

/// One recorded step that is not a tool call.
fn other(f: &Fake, want: &Value, got: impl FnOnce() -> Result<Value, String>) {
    let why = want.get("why").and_then(Value::as_str).expect("why");
    let before = f.w().calls.len();
    let mut out = vec![("why", text(why))];
    for key in ["tool", "input"] {
        if let Some(v) = want.get(key) {
            out.push((key, v.clone()));
        }
    }
    match got() {
        Ok(r) => out.push(("result", r)),
        Err(e) => out.push(("error", text(&e))),
    }
    out.push(("calls", list(f.w().calls[before..].to_vec())));
    assert_eq!(record(out).write(), want.write(), "{why}");
}

fn why_of(step: &Value) -> &str {
    step.get("why").and_then(Value::as_str).expect("why")
}

fn esc(c: &Computer) -> Value {
    let (active, pass) = c.esc_state();
    record(vec![("active", Value::Bool(active)), ("escPass", Value::Bool(pass))])
}

#[test]
fn the_tools_are_listed_as_recorded() {
    let want = part("tools");
    let (f, c) = rig(false, true);
    assert_eq!(list(c.tools()).write(), want.get("withWorker").expect("list").write());
    f.w().enabled = false;
    assert_eq!(list(c.tools()), *want.get("off").expect("off"));
    let names = rig(false, false).1.tools().iter().map(|t| t.get("name").expect("name").clone()).collect();
    assert_eq!(list(names), *want.get("without").expect("without"));
}

#[test]
fn the_actions_run_as_recorded() {
    let want = part("actions");
    let (f, mut c) = rig(false, false);
    let fronts = [
        ("a UAC window", "consent", "User Account Control"),
        ("system settings", "SystemSettings", "Settings"),
        ("KesherAI in front", "KesherAI", "KesherAI"),
        ("a browser in front", "chrome", "Example"),
        ("a terminal in front", "WindowsTerminal", "example"),
        ("a sign-in title", "notepad", "Sign in - Notepad"),
        ("an app not allowed", "excel", "Book1"),
        ("nothing in front", "", ""),
    ];
    let notepad = |title: &str| ("notepad".to_string(), title.to_string());
    for step in items(&want, "steps") {
        let why = why_of(step);
        if let Some((_, app, title)) = fronts.iter().find(|x| why == format!("{}: click", x.0)) {
            f.w().front = (app.to_string(), title.to_string());
        }
        match why {
            "right double click, the cursor travels" => f.w().cursor = Some((-1500.0, 300.0)),
            "the input fails" => {
                f.w().front = notepad("example.txt - Notepad");
                c.user_spoke("chat-1");
                f.w().now += 61_000.0;
                f.w().fail = "type".into();
            }
            "the front window cannot be read" => f.w().fail = "foreground".into(),
            "a batch of everything" => {
                f.w().fail = String::new();
                c.user_spoke("chat-1");
                f.w().cursor = None;
            }
            "a batch never presses on a final step" => f.w().front = notepad("Confirm delete"),
            "action 1 in a row" => {
                f.w().front = notepad("example.txt - Notepad");
                c.user_spoke("chat-1");
            }
            "switched off" => f.w().enabled = false,
            _ => {}
        }
        match why {
            "the path the desktop app draws" => other(&f, step, || {
                let paths = c.trail(0).1.into_iter().map(|(kind, points)| {
                    let points = points.into_iter().map(|(x, y)| object(vec![("x", x), ("y", y)])).collect();
                    record(vec![("kind", text(kind)), ("points", list(points))])
                });
                Ok(list(paths.collect()))
            }),
            "Esc just sent is let through" => other(&f, step, || Ok(esc(&c))),
            "so the desktop's Esc does not stop" => other(&f, step, || Ok(Value::Bool(c.esc_stop()))),
            _ => replay(&f, &mut c, step, why.ends_with(" in a row") && why.starts_with("action ") || why == "after the question it starts again"),
        }
    }
    let (plain, mut p) = rig(true, false);
    for step in items(&want, "without") {
        replay(&plain, &mut p, step, false);
    }
    assert_eq!(log(&c).write(), want.get("log").expect("log").write());
}

#[test]
fn the_ui_automation_tools_run_as_recorded() {
    let want = part("uia");
    let (f, mut c) = rig(false, true);
    for step in items(&want, "steps") {
        let why = why_of(step);
        match why {
            "the worker fails" => f.w().fail = "uia:act".into(),
            "find a control" => f.w().fail = String::new(),
            "the app in front is not allowed: hold" => f.w().front = ("excel".into(), "Book1".into()),
            _ => {}
        }
        replay(&f, &mut c, step, why == "too long");
    }
    assert_eq!(log(&c).write(), want.get("log").expect("log").write());
}

#[test]
fn stop_pause_esc_and_the_card_facts_answer_as_recorded() {
    let want = part("control");
    let (f, mut c) = rig(false, true);
    let status = |c: &Computer| {
        let Value::Obj(mut fields) = c.status() else { panic!("an object") };
        let at = fields.iter().position(|(k, _)| k == "log").expect("log");
        let (name, entries) = fields.remove(at);
        let Value::Arr(entries) = entries else { panic!("a list") };
        fields.push((name, Value::number(entries.len() as f64)));
        Value::Obj(fields)
    };
    for step in items(&want, "steps") {
        let why = why_of(step);
        match why {
            "the cursor stayed" => f.w().cursor = Some((-1720.0, 200.0)),
            "the person moved it" => f.w().cursor = Some((0.0, 0.0)),
            "foreground unreadable" => f.w().fail = "foreground".into(),
            "tree" => f.w().fail = String::new(),
            "paused" => f.w().paused = true,
            "the browser's Stop counts" => {
                let mut w = f.w();
                w.paused = false;
                w.peer_at = w.now;
            }
            "ten seconds later" | "Stop by the switch leaves the browser's alone" | "allowed apps stay after Stop" => f.w().now += 11_000.0,
            "watch when off" => f.w().enabled = false,
            _ => {}
        }
        match why {
            "before anything" | "after Stop" => other(&f, step, || Ok(record(vec![("status", status(&c)), ("esc", esc(&c))]))),
            "watch while nothing runs" => other(&f, step, || {
                let (first, again) = (c.watch(5000.0)?.len(), c.watch(960.0)?.len());
                Ok(object(vec![("bytes", first as f64), ("again", again as f64)]))
            }),
            "the person cannot be told before the agent acted" | "the cursor stayed" | "the person moved it" => other(&f, step, || Ok(Value::Bool(c.human_active()))),
            "they gave it back" => other(&f, step, || {
                c.human_resume();
                Ok(Value::Bool(c.human_active()))
            }),
            "foreground" | "foreground unreadable" => other(&f, step, || {
                let fg = c.foreground_now();
                Ok(record(vec![("app", text(&fg.app)), ("title", text(&fg.title))]))
            }),
            "escState while acting" => other(&f, step, || Ok(esc(&c))),
            "Esc on the desktop stops" => other(&f, step, || Ok(Value::Bool(c.esc_stop()))),
            "Stop by the switch leaves the browser's alone" => other(&f, step, || {
                c.stop(false);
                Ok(Value::Null)
            }),
            "watch when off" => other(&f, step, || c.watch(960.0).map(|png| Value::number(png.len() as f64))),
            _ if step.get("result").is_some_and(|r| r.get("granted").is_some()) => {
                let tool = step.get("tool").and_then(Value::as_str).expect("tool").to_string();
                let input = step.get("input").expect("input").clone();
                other(&f, step, || Ok(facts(&mut c, &tool, &input)));
            }
            _ => replay(&f, &mut c, step, false),
        }
    }
    assert_eq!(log(&c).write(), want.get("log").expect("log").write());
}

#[test]
fn a_stop_from_outside_ends_a_click_before_the_next_move() {
    let (f, mut c) = rig(false, false);
    c.run("chat-1", "computer_use_app", &record(vec![("app", text("notepad"))])).expect("allowed");
    let mut w = f.w();
    w.cursor = Some((0.0, 0.0));
    w.stop_on_move = Some(c.halt());
    drop(w);
    let at = object(vec![("x", 10.0), ("y", 10.0)]);
    let error = c.run("chat-1", "computer_click", &at).expect_err("stopped");
    assert!(error.starts_with("The user pressed Stop."), "{error}");
    let sent: Vec<String> = f.w().calls.iter().map(Value::write).collect();
    assert_eq!(sent.iter().filter(|c| c.starts_with("[\"move\"")).count(), 1, "{sent:?}");
    assert!(!sent.iter().any(|c| c.starts_with("[\"click\"")), "{sent:?}");
}

#[test]
fn nothing_is_looked_at_before_an_app_is_allowed_or_while_paused() {
    let (f, mut c) = rig(false, false);
    let batch = record(vec![("actions", list(vec![record(vec![("action", text("type")), ("text", text("a"))])]))]);
    for paused in [false, true] {
        f.w().paused = paused;
        let answer = c.run("chat-1", "computer_batch", &batch).expect("an answer");
        assert_eq!(answer.get("isError"), Some(&Value::Bool(true)));
        assert!(answer.get("images").is_none());
    }
    assert!(f.w().calls.is_empty(), "no screen call at all");
}
