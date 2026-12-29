//! SD5.6: the design render as the TypeScript does it (packages/core/src/design-render.identity.test.ts writes the
//! fixture; made-up data only). The disk is a map in memory, the server and the browser are fakes that write down every
//! call, and the calls, the files and the results are compared as written.

mod same;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use kesher_core::design_render as d;
use kesher_core::json::Value;
use same::{flag, list, num, object, s, text};

const HUB_BASE: &str = "http://127.0.0.1:5555";

#[derive(Default)]
struct World {
    files: BTreeMap<String, Vec<u8>>,
    log: Vec<Value>,
    input: Option<Value>,
    board: String,
    taken: usize,
}

impl World {
    fn input(&self) -> &Value {
        self.input.as_ref().expect("a case")
    }

    fn call(&mut self, name: &str, args: Vec<Value>) -> Result<(), String> {
        let mut entry = vec![s(name)];
        entry.extend(args);
        self.log.push(Value::Arr(entry));
        let key = format!("{} {name}", self.board);
        match self.input.as_ref().and_then(|i| i.get("fail")).and_then(|f| f.get(&key)).and_then(Value::as_str) {
            Some(message) => Err(message.to_string()),
            None => Ok(()),
        }
    }
}

type Shared = Rc<RefCell<World>>;

fn bytes(text: &str) -> Vec<u8> {
    match text.strip_prefix("base64:") {
        Some(b) => decode(b),
        None => text.as_bytes().to_vec(),
    }
}

fn decode(text: &str) -> Vec<u8> {
    let (mut all, mut bits, mut out) = (0u32, 0, Vec::new());
    for c in text.bytes().take_while(|&c| c != b'=') {
        let v = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".iter().position(|&x| x == c).expect("base64");
        all = (all << 6 | v as u32) & 0xff_ffff;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((all >> bits) as u8);
        }
    }
    out
}

fn encode(data: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in data.chunks(3) {
        let n = c.iter().enumerate().fold(0u32, |n, (i, &b)| n | u32::from(b) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= c.len() { char::from(A[(n >> (18 - 6 * i) & 63) as usize]) } else { '=' });
        }
    }
    out
}

struct FakePage {
    world: Shared,
    routes: Vec<d::Route>,
}

impl FakePage {
    fn call(&self, name: &str, args: Vec<Value>) -> Result<(), String> {
        self.world.borrow_mut().call(name, args)
    }

    fn answer_routes(&self) {
        let games = self.world.borrow().board.starts_with("Games");
        let server = Value::parse(r#"{"version":"1.2.3","commit":"abc","done":true,"show":true}"#).unwrap();
        for route in &self.routes {
            for method in ["GET", "POST"] {
                let fulfill = |v: Value| vec![s("fulfill"), v];
                let fallback = || vec![s("fallback")];
                let entries = match route {
                    d::Route::Version if games => vec![vec![s("routeFailed"), s("not JSON")]],
                    d::Route::Version => vec![fulfill(object(vec![("json", d::version_answer(&server).unwrap())]))],
                    d::Route::Onboarding => vec![d::onboarding_answer(method, (!games).then_some(&server)).map_or_else(fallback, |v| fulfill(object(vec![("json", v)])))],
                    d::Route::Mock(mock) => match d::mock_answer(mock, method) {
                        d::MockAnswer::Fallback => vec![fallback()],
                        d::MockAnswer::Abort(code) => vec![vec![s("abort"), s(code)]],
                        d::MockAnswer::Fulfill { answer, delay_ms } => {
                            let mut all: Vec<Vec<Value>> = delay_ms.map(|ms| vec![s("sleep"), Value::number(ms)]).into_iter().collect();
                            all.push(fulfill(answer));
                            all
                        }
                    },
                };
                self.world.borrow_mut().log.extend(entries.into_iter().map(Value::Arr));
            }
        }
    }
}

impl d::Page for FakePage {
    fn set_fixed_time(&mut self, ms: f64) -> Result<(), String> {
        self.call("fixedTime", vec![Value::number(ms)])
    }
    fn route(&mut self, url: &str, route: d::Route) -> Result<(), String> {
        self.call("route", vec![s(url)])?;
        self.routes.push(route);
        Ok(())
    }
    fn add_init_script(&mut self, init: d::Init) -> Result<(), String> {
        match init {
            d::Init::Locale { locale, phone } => self.call("initLocale", vec![object(vec![("locale", s(&locale)), ("phone", Value::Bool(phone))])]),
            d::Init::Script(script) => self.call("initScript", vec![s(&script)]),
        }
    }
    fn evaluate(&mut self, expression: &str) -> Result<Value, String> {
        self.call("evaluate", vec![s(expression)])?;
        let sealed = self.world.borrow().input().get("sealed").cloned();
        Ok(if expression.starts_with("(<seed_js>)") { sealed.expect("sealed") } else { Value::Null })
    }
    fn route_web_socket(&mut self, pattern: &str, messages: Vec<d::Message>) -> Result<(), String> {
        let sent = messages
            .into_iter()
            .map(|m| match m {
                d::Message::Text(t) => s(&t),
                d::Message::Base64(b) => object(vec![("base64", s(&b))]),
            })
            .collect();
        self.call("webSocket", vec![s(pattern), Value::Arr(sent)])
    }
    fn goto(&mut self, url: &str, options: &Value) -> Result<(), String> {
        self.call("goto", vec![s(url), options.clone()])?;
        if !url.ends_with("/__blank") {
            self.answer_routes();
        }
        Ok(())
    }
    fn wait_for_timeout(&mut self, ms: f64) -> Result<(), String> {
        self.call("wait", vec![Value::number(ms)])
    }
    fn click(&mut self, selector: &str, options: &Value) -> Result<(), String> {
        self.call("click", vec![s(selector), options.clone()])
    }
    fn wait_for(&mut self, selector: &str, timeout: f64) -> Result<(), String> {
        self.call("waitFor", vec![s(selector), Value::number(timeout)])
    }
    fn fill(&mut self, selector: &str, value: &str, timeout: f64) -> Result<(), String> {
        self.call("fill", vec![s(selector), s(value), Value::number(timeout)])
    }
    fn select_option(&mut self, selector: &str, value: &str, timeout: f64) -> Result<(), String> {
        self.call("selectOption", vec![s(selector), s(value), Value::number(timeout)])
    }
    fn hover(&mut self, selector: &str, timeout: f64) -> Result<(), String> {
        self.call("hover", vec![s(selector), Value::number(timeout)])
    }
    fn scroll_into_view(&mut self, selector: &str, timeout: f64) -> Result<(), String> {
        self.call("scroll", vec![s(selector), Value::number(timeout)])
    }
    fn evaluate_on(&mut self, selector: &str, function: &str) -> Result<(), String> {
        let which = if function == d::TOP_JS { "top" } else { "select" };
        self.call("evaluateOn", vec![s(selector), s(which)])
    }
    fn screenshot(&mut self, selector: Option<&str>, options: &Value) -> Result<Vec<u8>, String> {
        self.call("screenshot", vec![selector.map_or(Value::Null, s), options.clone()])?;
        let mut world = self.world.borrow_mut();
        if text(options, "type") == "webp" {
            return Ok(format!("webp {}", world.board).into_bytes());
        }
        let pictures = world.input().get("shots").and_then(|shots| shots.get(&world.board)).cloned();
        let Some(Value::Arr(pictures)) = pictures else { return Ok(decode(&blank())) };
        let at = world.taken.min(pictures.len() - 1);
        world.taken += 1;
        Ok(decode(pictures[at].as_str().expect("base64")))
    }
    fn close(&mut self) -> Result<(), String> {
        self.world.borrow_mut().log.push(Value::Arr(vec![s("closeContext")]));
        Ok(())
    }
}

/// The picture of a board the case gives none for (the fixture's consts line has it).
fn blank() -> String {
    let cases = cases();
    cases.iter().find(|c| text(c, "fn") == "consts").map(|c| text(c, "blank").to_string()).expect("blank")
}

struct FakeBrowser {
    world: Shared,
}

impl d::Browser for FakeBrowser {
    fn webp(&self) -> bool {
        flag(self.world.borrow().input(), "webp")
    }
    fn new_context(&mut self, options: &Value) -> Result<Box<dyn d::Page>, String> {
        self.world.borrow_mut().taken = 0;
        self.world.borrow_mut().call("context", vec![options.clone()])?;
        Ok(Box::new(FakePage { world: self.world.clone(), routes: Vec::new() }))
    }
    fn close(&mut self) -> Result<(), String> {
        self.world.borrow_mut().log.push(Value::Arr(vec![s("closeBrowser")]));
        Ok(())
    }
}

struct FakeHost {
    world: Shared,
}

impl FakeHost {
    fn push(&self, entry: Vec<Value>) {
        self.world.borrow_mut().log.push(Value::Arr(entry));
    }
    fn flag(&self, key: &str) -> bool {
        flag(self.world.borrow().input(), key)
    }
    fn given(&self, key: &str) -> Value {
        self.world.borrow().input().get(key).cloned().expect("given")
    }
}

impl d::Host for FakeHost {
    fn windows(&self) -> bool {
        false
    }
    fn here(&self) -> String {
        "<here>".into()
    }
    fn own_dir(&self) -> String {
        "<here>/packages/core/src".into()
    }
    fn resources_path(&self) -> Option<String> {
        None
    }
    fn now(&mut self) -> f64 {
        num(self.world.borrow().input(), "now")
    }
    fn exists(&self, path: &str) -> bool {
        let under = format!("{path}/");
        self.world.borrow().files.keys().any(|k| k == path || k.starts_with(&under))
    }
    fn list_dir(&mut self, path: &str) -> Result<Vec<String>, String> {
        let under = format!("{path}/");
        Ok(self.world.borrow().files.keys().filter_map(|k| k.strip_prefix(&under)).filter(|k| !k.contains('/')).map(str::to_string).collect())
    }
    fn read(&mut self, path: &str) -> Result<Vec<u8>, String> {
        self.world.borrow().files.get(path).cloned().ok_or_else(|| "ENOENT".into())
    }
    fn make_dir(&mut self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn write_atomic(&mut self, path: &str, data: &[u8]) -> Result<(), String> {
        self.world.borrow_mut().files.insert(path.into(), data.to_vec());
        Ok(())
    }
    fn make_temp_dir(&mut self) -> Result<String, String> {
        Ok("<data>".into())
    }
    fn remove_temp_dir(&mut self, path: &str) {
        assert_eq!(path, "<data>");
    }
    fn try_port(&mut self, port: u16) -> Option<u16> {
        self.push(vec![s("port"), Value::number(port.into())]);
        let taken = self.flag("noPort") || (self.flag("busyPort") && port != 0);
        (!taken).then_some(if port == 0 { 40000 } else { port })
    }
    fn start_server(&mut self, args: &[String]) -> Result<(), String> {
        self.push(vec![s("server"), Value::Arr(args.iter().map(|a| s(a)).collect())]);
        Ok(())
    }
    fn stop_server(&mut self) {
        self.push(vec![s("stopServer")]);
    }
    fn sleep(&mut self, ms: f64) {
        self.push(vec![s("sleep"), Value::number(ms)]);
    }
    fn get_ok(&mut self, url: &str) -> bool {
        self.push(vec![s("get"), s(url)]);
        !self.flag("down")
    }
    fn put_json(&mut self, url: &str, body: &str) -> Result<(), String> {
        self.push(vec![s("put"), s(url), s(body)]);
        Ok(())
    }
    fn load_playwright(&mut self, _: Option<&str>) -> bool {
        !self.flag("noPlaywright")
    }
    fn launch(&mut self, tabs: bool) -> Result<Box<dyn d::Browser>, String> {
        assert!(!tabs);
        self.push(vec![s("launch")]);
        Ok(Box::new(FakeBrowser { world: self.world.clone() }))
    }
    /// The fixture's pictures are one grey value everywhere (at byte 49) and differ by more than 48 or not at all.
    fn shots_differ(&mut self, a: &[u8], b: &[u8]) -> bool {
        a[20..24] != b[20..24] || a[49].abs_diff(b[49]) > 48
    }
    fn start_hub(&mut self, root: &str) -> Result<String, String> {
        assert_eq!(root, "<tmp>/repo/apps/hub/public");
        self.push(vec![s("hub")]);
        Ok(HUB_BASE.into())
    }
    fn stop_hub(&mut self) {
        self.push(vec![s("stopHub")]);
    }
    fn hub_scripts(&self) -> d::HubScripts {
        d::HubScripts { seed_js: "<seed_js>".into(), push_js: "<push_js>".into(), origin_js: "<origin_js>".into(), fake_vapid: format!("B{}", "x".repeat(86)) }
    }
    fn hub_plan(&mut self, _: &Value, _: f64) -> Result<Value, String> {
        Ok(self.given("plan"))
    }
    fn hub_owner_state(&mut self, _: &Value, _: &[Value]) -> Result<Value, String> {
        Ok(self.given("owner"))
    }
    /// The board a progress line names is the one whose calls follow.
    fn log(&mut self, line: &str) {
        if let Some(name) = line.strip_suffix(" (desktop)").or_else(|| line.strip_suffix(" (phone)")) {
            self.world.borrow_mut().board = name.into();
        }
        self.push(vec![s("log"), s(line)]);
    }
}

fn host(files: &[Value], under: &str, input: Value) -> (FakeHost, Shared) {
    let files = files
        .iter()
        .map(|f| {
            let Value::Arr(pair) = f else { panic!("a pair") };
            (format!("{under}{}", pair[0].as_str().unwrap()), bytes(pair[1].as_str().unwrap()))
        })
        .collect();
    let world = Rc::new(RefCell::new(World { files, input: Some(input), ..World::default() }));
    (FakeHost { world: world.clone() }, world)
}

/// The files under a folder of `<tmp>`, folder by folder in name order, as the TypeScript lists them.
fn tree(world: &Shared, at: &str) -> Vec<Value> {
    let world = world.borrow();
    let mut found: Vec<(Vec<&str>, &Vec<u8>)> = world.files.iter().filter_map(|(k, v)| Some((k.strip_prefix("<tmp>/")?.split('/').collect(), v))).filter(|(k, _): &(Vec<&str>, _)| k.join("/").starts_with(&format!("{at}/"))).collect();
    found.sort();
    found
        .into_iter()
        .map(|(k, v)| {
            let name = k.join("/");
            let body = if name.ends_with(".png") || name.ends_with(".webp") { format!("base64:{}", encode(v)) } else { String::from_utf8(v.clone()).expect("text") };
            Value::Arr(vec![s(&name), s(&body)])
        })
        .collect()
}

fn optional(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn candidates(v: &Value) -> Vec<Option<String>> {
    list(v, "candidates").iter().map(|c| c.as_str().map(str::to_string)).collect()
}

fn answer(name: &str, i: &Value) -> Value {
    match name {
        "repo" => {
            let existing: Vec<String> = list(i, "existing").iter().map(|e| d::join_path(false, &[e.as_str().unwrap(), d::SCENARIO_DIR])).collect();
            d::find_design_repo(false, &candidates(i), "<here>", &|p| existing.iter().any(|e| e == p)).map_or(Value::Null, |r| s(&r))
        }
        "sources" => {
            let existing: Vec<String> = list(i, "existing")
                .iter()
                .map(|e| e.as_str().unwrap())
                .map(|e| if e.ends_with(d::BUNDLED_SCENARIOS) { e.to_string() } else { format!("{e}/{}", d::SCENARIO_DIR) })
                .collect();
            let resources = optional(i, "resources");
            let got = d::find_design_sources(false, &candidates(i), "<here>", resources.as_deref(), "/data", &|p| existing.iter().any(|e| e == p));
            got.map_or(Value::Null, |g| {
                let mut m: Vec<(&str, Value)> = g.repo.as_deref().map(|r| ("repo", s(r))).into_iter().collect();
                m.extend([("scenarios", s(&g.scenarios)), ("out", s(&g.out)), ("bundled", Value::Bool(g.bundled))]);
                object(m)
            })
        }
        "render" => {
            let (mut host, world) = host(list(i, "files"), "<tmp>/", i.clone());
            let o = i.get("o").expect("options");
            let only = o.get("only").map(|_| list(o, "only").iter().map(|x| x.as_str().unwrap().to_string()).collect());
            let options = d::RenderOptions { repo: optional(o, "repo"), scenarios: optional(o, "scenarios"), out: optional(o, "out"), web: optional(o, "web"), only, tabs: false };
            let got = d::render_design(&mut host, &options);
            let mut files = tree(&world, "out");
            if o.get("out").is_none() {
                files.extend(tree(&world, &format!("repo/{}", d::OUT_DIR)));
            }
            let log = Value::Arr(world.borrow().log.clone());
            object(vec![
                ("result", got.as_ref().map_or(Value::Null, Clone::clone)),
                ("error", got.err().map_or(Value::Null, |e| s(&e))),
                ("log", log),
                ("files", Value::Arr(files)),
                ("dataLeft", Value::Bool(false)),
            ])
        }
        "read" | "note" => {
            let (mut host, world) = host(list(i, "files"), "<tmp>/out/", i.clone());
            let got = if name == "read" {
                d::read_design_out(&mut host, "<tmp>/out")
            } else {
                d::set_board_note(&mut host, "<tmp>/out", text(i, "name"), text(i, "text")).map(|()| Value::Null)
            };
            let files = if name == "note" { tree(&world, "out") } else { Vec::new() };
            let error = got.as_ref().err().map(|e| s(if e == "bad board name" { e } else { "failed" }));
            object(vec![("result", got.unwrap_or(Value::Null)), ("error", error.unwrap_or(Value::Null)), ("files", Value::Arr(files))])
        }
        other => panic!("unknown: {other}"),
    }
}

fn cases() -> Vec<Value> {
    include_str!("fixtures/design_render.jsonl").lines().map(|l| Value::parse(l).expect("JSON")).collect()
}

#[test]
fn the_fixture_gives_the_typescripts_answers() {
    let cases = cases();
    assert!(cases.len() > 50, "{}", cases.len());
    for case in &cases {
        let name = text(case, "fn");
        if name == "consts" {
            let made = Value::Arr(vec![s(d::SCENARIO_DIR), s(d::OUT_DIR), s(d::BUNDLED_SCENARIOS), s(d::BOARD_NAME), Value::Bool(true)]);
            assert_eq!(made.write(), case.get("o").expect("out").write());
            continue;
        }
        let made = answer(name, case.get("i").expect("in"));
        let title = case.get("name").and_then(Value::as_str).unwrap_or(name);
        assert_eq!(made.write(), case.get("o").expect("out").write(), "{title}: {}", case.get("i").unwrap().write());
    }
}

#[test]
fn paths_are_joined_as_node_joins_them() {
    assert_eq!(d::join_path(false, &["/a/b/", "../c", "./d"]), "/a/c/d");
    assert_eq!(d::join_path(false, &["/", ".."]), "/");
    assert_eq!(d::join_path(false, &["a", "../.."]), "..");
    assert_eq!(d::join_path(true, &[r"C:\work", "tools/design"]), r"C:\work\tools\design");
    assert_eq!(d::join_path(true, &[r"C:\", ".."]), "C:");
    assert_eq!(d::join_path(true, &[r"\\server\share", "out"]), r"\\server\share\out");
}
