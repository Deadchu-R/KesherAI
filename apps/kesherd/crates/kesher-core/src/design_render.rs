//! The design doc's render (SD5.6), as a library: the same decisions, arguments and texts as
//! packages/core/src/design-render.ts, which stays the one in use: change both together. Nothing calls it yet. The disk,
//! the render's server, the browser and the hub page's helpers (design-hub.ts) are behind [`Host`], [`Browser`] and
//! [`Page`]. `tests/design_render.rs` replays a fixture that `design-render.identity.test.ts` writes.

use std::cmp::Ordering;

use grep_matcher::Matcher;
use kesher_base::js;

use crate::design_canvas::{apply_board_notes, board_html, diff_renders, merge_canvas, read_canvas, MergeBoard, RenderDiff, Shot, BOARD_WIDTH_DESKTOP, BOARD_WIDTH_PHONE};
use crate::js_coerce;
use crate::json::Value;

/// Where scenarios live in the repo.
pub const SCENARIO_DIR: &str = "tools/design/scenarios";
/// The design-out folder under the repo.
pub const OUT_DIR: &str = "tools/design/out/kesher";
/// The scenarios shipped inside the app.
pub const BUNDLED_SCENARIOS: &str = "design-scenarios";
/// A board file name the Design page may ask for (never a path).
pub const BOARD_NAME: &str = r"^[A-Za-z][A-Za-z0-9-]{0,70}\.dc\.html$";
/// The render's own server port.
const RENDER_PORT: u16 = 7466;

/// The fake phone recorder, run in the page before its scripts.
const NATIVE_REC_JS: &str = r#"(st) => {
  const pieces = Array.from({ length: st.pieces }, (_, i) => ({ file: "piece-" + String(i).padStart(4, "0") + ".wav", start: i * 30 }));
  const ok = async () => undefined;
  const plugin = { recStart: ok, recPause: ok, recClear: ok, recRead: async () => ({ wav: "" }),
    recStop: async () => ({ pieces, gaps: [] }),
    recState: async () => ({ ...st, startedAt: Date.now() - st.recordedMs, pieces, gaps: [] }) };
  window.Capacitor = { ...(window.Capacitor || {}), Plugins: { ...((window.Capacitor || {}).Plugins || {}), KesherSpeech: plugin } };
}"#;

/// The `top` step: scrolls the element under the header.
pub const TOP_JS: &str = r#"(node) => {
  node.style.scrollMarginTop = "76px";
  node.scrollIntoView({ block: "start" });
}"#;

/// The `select` step: selects the element's text, then the mouse up the page listens for.
pub const SELECT_JS: &str = r#"(node) => {
  const r = document.createRange();
  r.selectNodeContents(node);
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
  node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
}"#;

// ---------------------------------------------------------------------------------------------------------------------
// Small helpers

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

fn num(x: f64) -> Value {
    Value::number(x)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|x| x != 0.0),
        Some(_) => true,
    }
}

/// `o[key] = value`: a key that is there keeps its place.
fn set(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(had) => had.1 = value,
        None => members.push((key.into(), value)),
    }
}

/// `join` / `resolve` of an absolute folder and parts, as Node normalises them (Windows paths on any computer too).
pub fn join_path(windows: bool, parts: &[&str]) -> String {
    let sep = if windows { "\\" } else { "/" };
    let is_sep = |c: char| c == '/' || (windows && c == '\\');
    let all = parts.iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join("/");
    let lead = all.chars().take_while(|&c| is_sep(c)).count();
    let root = match lead {
        0 => String::new(),
        1 => sep.to_string(),
        _ if windows => sep.repeat(2),
        _ => sep.to_string(),
    };
    let mut out: Vec<&str> = Vec::new();
    for part in all.split(is_sep) {
        match part {
            "" | "." => {}
            ".." => match out.last() {
                Some(&last) if last != ".." && !last.ends_with(':') => {
                    out.pop();
                }
                Some(&last) if last.ends_with(':') => {}
                _ if root.is_empty() => out.push(".."),
                _ => {}
            },
            other => out.push(other),
        }
    }
    let joined = format!("{root}{}", out.join(sep));
    if joined.is_empty() { ".".into() } else { joined }
}

/// `JSON.stringify(value, null, 1)`.
fn pretty(value: &Value, depth: usize, out: &mut String) {
    let gap = |out: &mut String, n: usize| {
        out.push('\n');
        out.extend(std::iter::repeat_n(' ', n));
    };
    match value {
        Value::Arr(a) if !a.is_empty() => {
            out.push('[');
            for (i, v) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                gap(out, depth + 1);
                pretty(v, depth + 1, out);
            }
            gap(out, depth);
            out.push(']');
        }
        Value::Obj(m) if !m.is_empty() => {
            out.push('{');
            for (i, (k, v)) in m.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                gap(out, depth + 1);
                out.push_str(&text(k.clone()).write());
                out.push_str(": ");
                pretty(v, depth + 1, out);
            }
            gap(out, depth);
            out.push('}');
        }
        other => out.push_str(&other.write()),
    }
}

fn indented(value: &Value) -> Vec<u8> {
    let mut out = String::new();
    pretty(value, 0, &mut out);
    out.into_bytes()
}

// ---------------------------------------------------------------------------------------------------------------------
// The calls the render makes

/// An init script of a page.
#[derive(Debug, Clone, PartialEq)]
pub enum Init {
    /// Stores the language (and on a phone the pairing token) before the page's scripts.
    Locale {
        /// The job's locale.
        locale: String,
        /// A phone board.
        phone: bool,
    },
    /// A script's text.
    Script(String),
}

/// What a routed request is answered by.
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    /// The server's answer through [`version_answer`].
    Version,
    /// The server's answer through [`onboarding_answer`].
    Onboarding,
    /// A scenario's mock, through [`mock_answer`].
    Mock(Value),
}

/// One message a mocked WebSocket sends as it opens.
#[derive(Debug, Clone, PartialEq)]
pub enum Message {
    /// A text frame.
    Text(String),
    /// A binary frame, in base64.
    Base64(String),
}

/// The phone or computer window of one board (a Playwright context and its page).
pub trait Page {
    /// `clock.setFixedTime`.
    fn set_fixed_time(&mut self, ms: f64) -> Result<(), String>;
    /// `route(url, handler)`: the route added last is tried first.
    fn route(&mut self, url: &str, route: Route) -> Result<(), String>;
    /// `addInitScript`.
    fn add_init_script(&mut self, init: Init) -> Result<(), String>;
    /// `evaluate(expression)`.
    fn evaluate(&mut self, expression: &str) -> Result<Value, String>;
    /// `routeWebSocket(new RegExp(pattern))`.
    fn route_web_socket(&mut self, pattern: &str, messages: Vec<Message>) -> Result<(), String>;
    /// `goto(url, options)`.
    fn goto(&mut self, url: &str, options: &Value) -> Result<(), String>;
    /// `waitForTimeout`.
    fn wait_for_timeout(&mut self, ms: f64) -> Result<(), String>;
    /// `locator(selector).first().click(options)`.
    fn click(&mut self, selector: &str, options: &Value) -> Result<(), String>;
    /// `waitFor({timeout})` of the first match.
    fn wait_for(&mut self, selector: &str, timeout: f64) -> Result<(), String>;
    /// `fill(value, {timeout})`.
    fn fill(&mut self, selector: &str, value: &str, timeout: f64) -> Result<(), String>;
    /// `selectOption(value, {timeout})`.
    fn select_option(&mut self, selector: &str, value: &str, timeout: f64) -> Result<(), String>;
    /// `hover({timeout})`.
    fn hover(&mut self, selector: &str, timeout: f64) -> Result<(), String>;
    /// `scrollIntoViewIfNeeded({timeout})`.
    fn scroll_into_view(&mut self, selector: &str, timeout: f64) -> Result<(), String>;
    /// Runs a function ([`TOP_JS`], [`SELECT_JS`]) on the element.
    fn evaluate_on(&mut self, selector: &str, function: &str) -> Result<(), String>;
    /// A picture of the element, or of the page without a selector.
    fn screenshot(&mut self, selector: Option<&str>, options: &Value) -> Result<Vec<u8>, String>;
    /// Closes the context.
    fn close(&mut self) -> Result<(), String>;
}

/// The browser: the app's own Chromium (design-cdp.ts) or Playwright's.
pub trait Browser {
    /// True when it also gives WebP pictures.
    fn webp(&self) -> bool;
    /// `newContext(options)` and its `newPage()`.
    fn new_context(&mut self, options: &Value) -> Result<Box<dyn Page>, String>;
    /// Closes the browser.
    fn close(&mut self) -> Result<(), String>;
}

/// The scripts and constants of design-hub.ts.
#[derive(Debug, Clone, Default)]
pub struct HubScripts {
    /// `HUB_SEED_JS`.
    pub seed_js: String,
    /// `HUB_PUSH_JS`.
    pub push_js: String,
    /// `HUB_ORIGIN_JS`.
    pub origin_js: String,
    /// `FAKE_VAPID`.
    pub fake_vapid: String,
}

/// The computer as the render sees it. Paths are absolute.
pub trait Host {
    /// Whether paths are Windows paths.
    fn windows(&self) -> bool;
    /// The repo this server runs from (`../../..` of its own folder).
    fn here(&self) -> String;
    /// The folder of the running server's `main.js`.
    fn own_dir(&self) -> String;
    /// The app's resources folder.
    fn resources_path(&self) -> Option<String>;
    /// The clock, ms since 1970.
    fn now(&mut self) -> f64;
    /// `existsSync`.
    fn exists(&self, path: &str) -> bool;
    /// The names in a folder.
    fn list_dir(&mut self, path: &str) -> Result<Vec<String>, String>;
    /// A file's bytes.
    fn read(&mut self, path: &str) -> Result<Vec<u8>, String>;
    /// `mkdir -p`.
    fn make_dir(&mut self, path: &str) -> Result<(), String>;
    /// Writes through a temp file, so a reader never sees half a file.
    fn write_atomic(&mut self, path: &str, data: &[u8]) -> Result<(), String>;
    /// A new empty folder `kesher-design-…` in the system's temp folder.
    fn make_temp_dir(&mut self) -> Result<String, String>;
    /// Removes a folder [`Host::make_temp_dir`] made, and nothing outside it; errors are ignored.
    fn remove_temp_dir(&mut self, path: &str);
    /// Listens on 127.0.0.1 and closes again: the port that was taken (0 asks for any).
    fn try_port(&mut self, port: u16) -> Option<u16>;
    /// Starts this program with `args` and `ELECTRON_RUN_AS_NODE=1`, hidden, output ignored.
    fn start_server(&mut self, args: &[String]) -> Result<(), String>;
    /// Stops that server.
    fn stop_server(&mut self);
    /// `setTimeout`.
    fn sleep(&mut self, ms: f64);
    /// Whether a GET of a loopback address answers with a 2xx.
    fn get_ok(&mut self, url: &str) -> bool;
    /// A PUT of JSON to a loopback address.
    fn put_json(&mut self, url: &str, body: &str) -> Result<(), String>;
    /// Loads Playwright from the repo's `package.json` (or this app); false when it is not there.
    fn load_playwright(&mut self, repo: Option<&str>) -> bool;
    /// The app's tabs when `tabs`, else Playwright's Chromium (`KESHER_CHROME` names an installed one).
    fn launch(&mut self, tabs: bool) -> Result<Box<dyn Browser>, String>;
    /// Whether two PNG shots look different (design-png.ts).
    fn shots_differ(&mut self, a: &[u8], b: &[u8]) -> bool;
    /// Serves the hub page's files: the base address.
    fn start_hub(&mut self, root: &str) -> Result<String, String>;
    /// Stops the hub server.
    fn stop_hub(&mut self);
    /// The hub's scripts.
    fn hub_scripts(&self) -> HubScripts;
    /// `hubPlan(seed, now)`.
    fn hub_plan(&mut self, seed: &Value, now: f64) -> Result<Value, String>;
    /// `hubOwnerState(seed, presence)`.
    fn hub_owner_state(&mut self, seed: &Value, presence: &[Value]) -> Result<Value, String>;
    /// A progress line.
    fn log(&mut self, line: &str);
}

// ---------------------------------------------------------------------------------------------------------------------
// Where things are

/// The first candidate (then `here`) that has scenarios (`findDesignRepo`).
pub fn find_design_repo(windows: bool, candidates: &[Option<String>], here: &str, exists: &dyn Fn(&str) -> bool) -> Option<String> {
    candidates
        .iter()
        .map(|c| c.as_deref())
        .chain([Some(here)])
        .flatten()
        .find(|d| !d.is_empty() && exists(&join_path(windows, &[d, SCENARIO_DIR])))
        .map(str::to_string)
}

/// Where the Design page reads scenarios and writes boards.
#[derive(Debug, Clone, PartialEq)]
pub struct DesignSources {
    /// The KesherAI source folder, when one has scenarios.
    pub repo: Option<String>,
    /// The scenarios folder.
    pub scenarios: String,
    /// The design-out folder.
    pub out: String,
    /// The scenarios are the copy shipped in the app.
    pub bundled: bool,
}

/// A source folder with scenarios, else the scenarios shipped inside the app (`findDesignSources`).
pub fn find_design_sources(windows: bool, candidates: &[Option<String>], here: &str, resources_path: Option<&str>, data_dir: &str, exists: &dyn Fn(&str) -> bool) -> Option<DesignSources> {
    if let Some(repo) = find_design_repo(windows, candidates, here, exists) {
        let scenarios = join_path(windows, &[&repo, SCENARIO_DIR]);
        let out = join_path(windows, &[&repo, OUT_DIR]);
        return Some(DesignSources { repo: Some(repo), scenarios, out, bundled: false });
    }
    let shipped = join_path(windows, &[resources_path.filter(|r| !r.is_empty())?, BUNDLED_SCENARIOS]);
    exists(&shipped).then(|| DesignSources { repo: None, scenarios: shipped, out: join_path(windows, &[data_dir, "design-out"]), bundled: true })
}

// ---------------------------------------------------------------------------------------------------------------------
// The answers of routed requests

/// `/api/version` with only major.minor and no commit.
pub fn version_answer(server: &Value) -> Result<Value, String> {
    if *server == Value::Null {
        return Err("Cannot read properties of null (reading 'version')".into());
    }
    let mut m = match server {
        Value::Obj(m) => m.clone(),
        _ => Vec::new(),
    };
    let version = server.get("version").filter(|v| **v != Value::Null).map(js_coerce::string).unwrap_or_default();
    set(&mut m, "version", text(version.split('.').take(2).collect::<Vec<_>>().join(".")));
    m.retain(|(k, _)| k != "commit");
    Ok(Value::Obj(m))
}

/// `/api/onboarding` with the welcome off; `None` lets the request go on (not a GET). `server` is `None` when the
/// server's answer is not JSON.
pub fn onboarding_answer(method: &str, server: Option<&Value>) -> Option<Value> {
    if method != "GET" {
        return None;
    }
    let mut m = match server {
        Some(Value::Obj(m)) => m.clone(),
        _ => Vec::new(),
    };
    set(&mut m, "show", Value::Bool(false));
    Some(Value::Obj(m))
}

/// What a mock does with one request.
#[derive(Debug, Clone, PartialEq)]
pub enum MockAnswer {
    /// Another route answers.
    Fallback,
    /// The request fails.
    Abort(&'static str),
    /// Answered. A `body` of `{"base64": …}` stands for those bytes. With `delay_ms`, wait first and ignore an error.
    Fulfill {
        /// Playwright's `fulfill` options.
        answer: Value,
        /// The wait before it.
        delay_ms: Option<f64>,
    },
}

/// A scenario mock's answer to a request (`addMocks`).
pub fn mock_answer(mock: &Value, method: &str) -> MockAnswer {
    if truthy(mock.get("method")) && mock.get("method").and_then(Value::as_str) != Some(method) {
        return MockAnswer::Fallback;
    }
    if truthy(mock.get("abort")) {
        return MockAnswer::Abort("internetdisconnected");
    }
    let given = |key: &str| mock.get(key).filter(|v| **v != Value::Null).cloned();
    let mut answer = vec![("status", given("status").unwrap_or_else(|| num(200.0)))];
    match mock.get("json") {
        Some(json) => answer.push(("json", json.clone())),
        None => {
            let body = match mock.get("bodyBase64") {
                Some(b) => object(vec![("base64", b.clone())]),
                None => given("body").unwrap_or_else(|| text("")),
            };
            answer.push(("body", body));
            answer.push(("contentType", given("contentType").unwrap_or_else(|| text("text/plain"))));
        }
    }
    let delay_ms = mock.get("delayMs").filter(|d| truthy(Some(d))).and_then(Value::as_f64);
    MockAnswer::Fulfill { answer: object(answer), delay_ms }
}

fn add_mocks(page: &mut dyn Page, mocks: &[Value]) -> Result<(), String> {
    for m in mocks.iter().rev() {
        page.route(word(m, "url"), Route::Mock(m.clone()))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------------
// One board

/// Runs one step before the shot (`runStep`).
pub fn run_step(page: &mut dyn Page, s: &Value) -> Result<(), String> {
    const T: f64 = 15_000.0;
    let has = |key: &str| s.get(key).is_some();
    if has("click") {
        let optional = truthy(s.get("optional"));
        let mut options = vec![("timeout", num(if optional { 2500.0 } else { T }))];
        if truthy(s.get("force")) {
            options.push(("force", Value::Bool(true)));
        }
        let got = page.click(word(s, "click"), &object(options));
        if !optional {
            got?;
        }
    } else if has("wait") {
        page.wait_for(word(s, "wait"), T)?;
    } else if has("waitMs") {
        page.wait_for_timeout(s.get("waitMs").and_then(Value::as_f64).unwrap_or(0.0))?;
    } else if let Some(local) = s.get("local") {
        let part = |key: &str| local.get(key).map_or_else(|| "undefined".into(), Value::write);
        page.evaluate(&format!("localStorage.setItem({}, {}); location.reload()", part("key"), part("value")))?;
        page.wait_for_timeout(1200.0)?;
    } else if has("fill") {
        // A <select> takes its value as the chosen option.
        let (selector, value) = (word(s, "fill"), word(s, "value"));
        if let Err(e) = page.fill(selector, value, T) {
            if !js::pattern("not an? <input>|<select>", true).is_match(e.as_bytes()).unwrap_or(false) {
                return Err(e);
            }
            page.select_option(selector, value, T)?;
        }
    } else if has("hover") {
        page.hover(word(s, "hover"), T)?;
    } else if has("scroll") {
        page.scroll_into_view(word(s, "scroll"), T)?;
    } else if has("top") {
        page.wait_for(word(s, "top"), T)?;
        page.evaluate_on(word(s, "top"), TOP_JS)?;
    } else if has("select") {
        page.wait_for(word(s, "select"), T)?;
        page.evaluate_on(word(s, "select"), SELECT_JS)?;
    }
    Ok(())
}

/// Gets a hub board's page ready (`prepareHub`).
fn prepare_hub(host: &mut dyn Host, page: &mut dyn Page, hub_base: &str, job: &Value) -> Result<(), String> {
    let seed = job.get("hub").cloned().ok_or("Cannot read properties of undefined (reading 'signedIn')")?;
    let scripts = host.hub_scripts();
    let plan = host.hub_plan(&seed, job.get("now").and_then(Value::as_f64).unwrap_or(f64::NAN))?;
    page.goto(&format!("{hub_base}/__blank"), &object(vec![("waitUntil", text("load"))]))?;
    let sealed = page.evaluate(&format!("({})({})", scripts.seed_js, plan.write()))?;
    let mut presence = items(sealed.get("presence")).to_vec();
    // This browser is a device of the hub too (a phone), as the real hub lists it.
    if truthy(seed.get("device")) {
        let mut me = Vec::new();
        me.extend(plan.get("deviceId").map(|v| ("id", v.clone())));
        me.extend(seed.get("device").and_then(|d| d.get("name")).map(|v| ("name", v.clone())));
        me.extend([("kind", text("phone")), ("publicKey", text("")), ("online", Value::Bool(true)), ("busy", Value::Bool(false))]);
        me.extend(plan.get("optIn").map(|v| ("optIn", v.clone())));
        me.push(("agents", Value::Arr(Vec::new())));
        presence.push(object(me));
    }
    let owner = host.hub_owner_state(&seed, &presence)?;
    let mock = |url: &str, body: Value, method: Option<&str>, status: f64| {
        let mut m = vec![("url", text(url))];
        m.extend(method.map(|x| ("method", text(x))));
        m.push(("status", num(status)));
        m.push(("json", body));
        object(m)
    };
    let mut config = vec![("googleClientId", text("")), ("vapidPublicKey", text(scripts.fake_vapid.clone()))];
    config.extend(seed.get("setup").filter(|s| truthy(Some(s))).map(|s| ("setup", s.clone())));
    let mut agents = Vec::new();
    agents.extend(sealed.get("envs").map(|e| ("envs", e.clone())));
    agents.push(("more", Value::Bool(false)));
    // The defaults first, so the board's own mocks win.
    let defaults = [
        mock("**/api/config", object(config), None, 200.0),
        if truthy(seed.get("signedIn")) { mock("**/api/state", owner, None, 200.0) } else { mock("**/api/state", Value::Obj(Vec::new()), None, 401.0) },
        mock("**/api/ticket", object(vec![("ticket", text("design-ticket"))]), Some("POST"), 200.0),
        mock("**/api/agents*", object(agents), None, 200.0),
        mock("**/api/push/*", object(vec![("ok", Value::Bool(true))]), Some("POST"), 200.0),
    ];
    add_mocks(page, &defaults)?;
    let mut welcome = vec![("t", text("welcome"))];
    welcome.extend(plan.get("deviceId").map(|v| ("deviceId", v.clone())));
    welcome.extend(sealed.get("hubKey").map(|v| ("hubKey", v.clone())));
    welcome.extend([("presence", Value::Arr(presence)), ("paused", Value::Bool(false)), ("rotateDue", Value::Bool(false))]);
    let mut messages = vec![Message::Text(object(welcome).write())];
    // The PCs' shared boards come as sealed snapshots, as the real hub delivers them.
    let envs = items(sealed.get("boardEnvs"));
    messages.extend(envs.iter().map(|env| Message::Text(object(vec![("t", text("deliver")), ("env", env.clone())]).write())));
    page.route_web_socket(r"\/ws\/device", messages)
}

struct Pictures {
    png: Vec<u8>,
    webp: Option<Vec<u8>>,
}

fn shoot_page(host: &mut dyn Host, page: &mut dyn Page, webp: bool, base: &str, job: &Value, hub_base: Option<&str>) -> Result<Pictures, String> {
    let phone = word(job, "viewport") == "phone";
    let hub = word(job, "target") == "hub";
    let hub_base = hub_base.unwrap_or("undefined");
    page.set_fixed_time(job.get("now").and_then(Value::as_f64).unwrap_or(f64::NAN))?;
    if !hub {
        // Only major.minor shows, and the first-run welcome never covers a board. Added before the file's mocks.
        page.route("**/api/version", Route::Version)?;
        page.route("**/api/onboarding", Route::Onboarding)?;
    }
    page.add_init_script(Init::Locale { locale: word(job, "locale").into(), phone })?;
    if let Some(rec) = job.get("nativeRec").filter(|r| truthy(Some(r))) {
        page.add_init_script(Init::Script(format!("({NATIVE_REC_JS})({})", rec.write())))?;
    }
    if hub {
        let push = host.hub_scripts().push_js;
        if truthy(job.get("hub").and_then(|h| h.get("push"))) {
            page.add_init_script(Init::Script(format!("window.__pushOn = true; {push}")))?;
        } else {
            page.add_init_script(Init::Script(push))?;
        }
        prepare_hub(host, page, hub_base, job)?;
    }
    add_mocks(page, items(job.get("mocks")))?;
    // Live sockets: answered with the board's messages as soon as they open.
    for w in items(job.get("ws")) {
        let path = word(w, "path").replace('/', "\\/").replace('-', "\\-");
        let messages = items(w.get("messages"))
            .iter()
            .map(|m| match m.get("json") {
                Some(json) => Message::Text(json.write()),
                None => Message::Base64(word(m, "base64").into()),
            })
            .collect();
        page.route_web_socket(&format!("{path}(\\?|$)"), messages)?;
    }
    let route = word(job, "route");
    let route = if hub { route.strip_prefix('/').unwrap_or(route) } else { route };
    let at = if hub { hub_base } else { base };
    page.goto(&format!("{at}/{route}"), &object(vec![("waitUntil", text("load")), ("timeout", num(30_000.0))]))?;
    page.wait_for_timeout(1200.0)?;
    for s in items(job.get("steps")) {
        run_step(page, s)?;
    }
    if hub {
        page.evaluate(&host.hub_scripts().origin_js)?;
    }
    page.wait_for_timeout(400.0)?;
    let element = job.get("shot").and_then(Value::as_str).filter(|s| !s.is_empty());
    let take = |page: &mut dyn Page, kind: &str| {
        let mut o = vec![("animations", text("disabled")), ("caret", text("hide")), ("type", text(kind))];
        if element.is_none() {
            o.extend(job.get("fullPage").map(|f| ("fullPage", f.clone())));
        }
        page.screenshot(element, &object(o))
    };
    // Wait for a still picture (two shots in a row the same).
    let mut png = take(page, "png")?;
    for _ in 0..4 {
        page.wait_for_timeout(350.0)?;
        let next = take(page, "png")?;
        if next == png {
            break;
        }
        png = next;
    }
    let webp = if webp { Some(take(page, "webp")?) } else { None };
    Ok(Pictures { png, webp })
}

/// Shoots one job (`shoot`); the context is closed however it ends.
fn shoot(host: &mut dyn Host, browser: &mut dyn Browser, base: &str, job: &Value, hub_base: Option<&str>) -> Result<Pictures, String> {
    let side = |key: &str| job.get(key).cloned().unwrap_or(Value::Null);
    let mut options = vec![
        ("viewport", object(vec![("width", side("width")), ("height", side("height"))])),
        ("locale", text(if word(job, "locale") == "he" { "he-IL" } else { "en-US" })),
    ];
    if word(job, "viewport") == "phone" {
        options.extend([("deviceScaleFactor", num(2.0)), ("isMobile", Value::Bool(true)), ("hasTouch", Value::Bool(true))]);
    }
    let mut page = browser.new_context(&object(options))?;
    let webp = browser.webp();
    let got = shoot_page(host, page.as_mut(), webp, base, job, hub_base);
    page.close()?;
    got
}

// ---------------------------------------------------------------------------------------------------------------------
// The render

/// Options for [`render_design`].
#[derive(Debug, Clone, Default)]
pub struct RenderOptions {
    /// The KesherAI source folder; absent with the scenarios shipped in the app.
    pub repo: Option<String>,
    /// The scenarios folder.
    pub scenarios: Option<String>,
    /// The design-out folder.
    pub out: Option<String>,
    /// The built interface.
    pub web: Option<String>,
    /// Render only these board ids or names.
    pub only: Option<Vec<String>>,
    /// The app's own browser tabs are there.
    pub tabs: bool,
}

fn read_text(host: &mut dyn Host, path: &str) -> Option<String> {
    host.read(path).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// `readJson`: the fallback when the file cannot be read or is not JSON.
fn read_json(host: &mut dyn Host, path: &str, fallback: Value) -> Value {
    read_text(host, path).and_then(|t| Value::parse(&t)).map_or(fallback, js_coerce::as_parsed)
}

fn empty_state() -> Value {
    object(vec![("boards", Value::Obj(Vec::new())), ("pending", Value::Arr(Vec::new())), ("base", text(""))])
}

fn base_version(host: &mut dyn Host, out: &str) -> String {
    let path = join_path(host.windows(), &[out, "BASE_VERSION"]);
    js::trim(&read_text(host, &path).unwrap_or_default()).to_string()
}

/// The members of `state.boards`.
fn boards_of(state: &Value) -> Result<Vec<(String, Value)>, String> {
    match state.get("boards") {
        Some(Value::Obj(m)) => Ok(m.clone()),
        Some(Value::Null) | None => Err("Cannot convert undefined or null to object".into()),
        Some(_) => Ok(Vec::new()),
    }
}

fn pending_of(state: &Value) -> Result<Vec<Value>, String> {
    match state.get("pending") {
        Some(Value::Arr(a)) => Ok(a.clone()),
        _ => Err("state.pending is not a list".into()),
    }
}

/// The notes as `[name, text]`; a note that is not text fails as `text.trim` does.
fn note_list(notes: &Value) -> Result<Vec<(String, String)>, String> {
    let Value::Obj(m) = notes else { return Ok(Vec::new()) };
    m.iter().map(|(k, v)| v.as_str().map(|t| (k.clone(), t.to_string())).ok_or_else(|| "text.trim is not a function".to_string())).collect()
}

/// publish.json: the boards waiting to be published and canvas.json.
fn write_publish_list(host: &mut dyn Host, out: &str, pending: &[Value]) -> Result<(), String> {
    let windows = host.windows();
    let mut names: Vec<String> = pending.iter().map(js_coerce::string).filter(|n| host.exists(&join_path(windows, &[out, "project", n]))).collect();
    names.push("canvas.json".into());
    let list = names.iter().map(|n| object(vec![("as", text(format!("project/{n}"))), ("path", text(join_path(windows, &[out, "project", n])))])).collect();
    host.write_atomic(&join_path(windows, &[out, "publish.json"]), &indented(&Value::Arr(list)))
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    let r = x.floor();
    if x - r >= 0.5 { r + 1.0 } else { r }
}

fn png_size(png: &[u8]) -> Result<(f64, f64), String> {
    let at = |from: usize| png.get(from..from + 4).map(|b| f64::from(u32::from_be_bytes([b[0], b[1], b[2], b[3]])));
    at(16).zip(at(20)).ok_or_else(|| "Attempt to access memory outside buffer bounds".to_string())
}

fn without_dc(name: &str) -> &str {
    name.strip_suffix(".dc.html").unwrap_or(name)
}

fn without_phone_dc(name: &str) -> &str {
    name.strip_suffix("Phone.dc.html").unwrap_or_else(|| without_dc(name))
}

/// Shoots every job against the render's own server: the pictures by board name, in order.
fn shoot_all(host: &mut dyn Host, jobs: &[Value], base: &str, tabs: bool, hub_base: Option<&str>, errors: &mut Vec<String>) -> Result<Vec<(Value, Pictures)>, String> {
    let health = format!("{base}/api/health");
    let mut up = false;
    for _ in 0..80 {
        host.sleep(250.0);
        up = host.get_ok(&health);
        if up {
            break;
        }
    }
    if !up {
        return Err("The render's own KesherAI server did not start.".into());
    }
    // Past the welcome, with every part shown.
    host.put_json(&format!("{base}/api/onboarding"), &object(vec![("done", Value::Bool(true)), ("simple", Value::Bool(false))]).write())?;
    let mut browser = host.launch(tabs)?;
    let mut shots = Vec::new();
    for job in jobs {
        host.log(&format!("{} ({})", word(job, "name"), word(job, "viewport")));
        match shoot(host, browser.as_mut(), base, job, hub_base) {
            Ok(p) => shots.push((job.clone(), p)),
            Err(e) => errors.push(format!("{}: {}", word(job, "name"), e.split('\n').next().unwrap_or(""))),
        }
    }
    browser.close()?;
    Ok(shots)
}

/// Renders every scenario to PNG and `.dc.html` boards, updates canvas.json and publish.json and marks what is new or
/// changed since Claude last published (`renderDesign`). Gives the result as the object written to last.json.
pub fn render_design(host: &mut dyn Host, o: &RenderOptions) -> Result<Value, String> {
    let started = host.now();
    let windows = host.windows();
    let repo = o.repo.as_deref().filter(|r| !r.is_empty());
    let empty = |v: &Option<String>| v.as_deref().is_none_or(str::is_empty);
    if repo.is_none() && (empty(&o.scenarios) || empty(&o.out)) {
        return Err("No scenarios: no KesherAI source folder and none shipped in the app.".into());
    }
    let in_repo = |part: &str| join_path(windows, &[repo.unwrap_or(""), part]);
    let out = o.out.clone().unwrap_or_else(|| in_repo(OUT_DIR));
    let sdir = o.scenarios.clone().unwrap_or_else(|| in_repo(SCENARIO_DIR));
    let at = |parts: &[&str]| {
        let mut all = vec![out.as_str()];
        all.extend_from_slice(parts);
        join_path(windows, &all)
    };
    let mut names: Vec<String> = host.list_dir(&sdir)?.into_iter().filter(|f| f.ends_with(".json")).collect();
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let mut files = Vec::new();
    for name in names {
        let body = host.read(&join_path(windows, &[&sdir, &name]))?;
        files.push((name, String::from_utf8_lossy(&body).into_owned()));
    }
    let (mut jobs, mut errors) = crate::design_scenarios::parse_scenarios(&files);
    let only: Option<Vec<&str>> = o.only.as_ref().map(|list| list.iter().map(|n| without_dc(n)).collect());
    if let Some(only) = &only {
        jobs.retain(|j| only.contains(&without_dc(word(j, "name"))) || only.contains(&without_phone_dc(word(j, "name"))));
    }
    if jobs.is_empty() {
        return Err(errors.first().cloned().unwrap_or_else(|| "No scenarios to render (tools/design/scenarios/*.json).".into()));
    }

    // Without a source folder the render shoots this app itself.
    let main = match repo {
        Some(_) => in_repo("packages/core/dist/main.js"),
        None => join_path(windows, &[&host.own_dir(), "main.js"]),
    };
    let web = o.web.clone().unwrap_or_else(|| match repo {
        Some(_) => in_repo("apps/web/dist"),
        None => join_path(windows, &[&host.resources_path().unwrap_or_default(), "web"]),
    });
    if !host.exists(&main) || !host.exists(&join_path(windows, &[&web, "index.html"])) {
        return Err(if repo.is_some() { "Build KesherAI in this folder first (pnpm build): the render shoots the built interface." } else { "This install has no built interface to render the boards from." }.into());
    }
    // The app's own Chromium first; Playwright is the developer's fallback.
    if !o.tabs && !host.load_playwright(repo) {
        return Err(if repo.is_some() {
            "Playwright is not installed in this folder (pnpm install)."
        } else {
            "Rendering the boards needs KesherAI's own browser, which is part of the desktop app: open KesherAI on the computer. The boards rendered before still show."
        }
        .into());
    }

    for d in ["project", "shots"] {
        host.make_dir(&at(&[d]))?;
    }
    let data = host.make_temp_dir()?;
    let port = host.try_port(RENDER_PORT).or_else(|| host.try_port(0)).ok_or("no port")?;
    let base = format!("http://127.0.0.1:{port}");
    // A fresh server with an empty data folder: what is not mocked comes back empty.
    let args: Vec<String> = [&main, "--port", &port.to_string(), "--data-dir", &data, "--no-autodetect", "--web", &web].iter().map(|a| a.to_string()).collect();
    host.start_server(&args)?;
    let hub_base = match repo.filter(|_| jobs.iter().any(|j| word(j, "target") == "hub")) {
        Some(_) => Some(host.start_hub(&in_repo("apps/hub/public"))?),
        None => None,
    };
    let shot = shoot_all(host, &jobs, &base, o.tabs, hub_base.as_deref(), &mut errors);
    if hub_base.is_some() {
        host.stop_hub();
    }
    host.stop_server();
    host.remove_temp_dir(&data);
    let shots = shot?;

    // Change detection against the last render.
    let state_file = at(&["state.json"]);
    let Value::Obj(mut state) = read_json(host, &state_file, empty_state()) else { return Err("state.json is not an object".into()) };
    let base_now = base_version(host, &out);
    let had_base = state.iter().find(|(k, _)| k == "base").and_then(|(_, v)| v.as_str());
    if had_base != Some(base_now.as_str()) {
        set(&mut state, "pending", Value::Arr(Vec::new()));
    }
    set(&mut state, "base", text(base_now));
    let state_value = Value::Obj(state.clone());
    let before = boards_of(&state_value)?;
    let mut pending = pending_of(&state_value)?;
    let time = crate::local_time::iso(host.now());
    let old_board = |name: &str| before.iter().find(|(k, _)| k == name).map(|(_, v)| v).filter(|v| truthy(Some(v)));
    let mut now: Vec<(String, Vec<(String, Value)>)> = Vec::new();
    for (job, p) in &shots {
        let (pw, ph) = png_size(&p.png)?;
        let viewport = word(job, "viewport");
        let w = if viewport == "phone" { BOARD_WIDTH_PHONE } else { BOARD_WIDTH_DESKTOP };
        let side = |key: &str| job.get(key).cloned().unwrap_or(Value::Null);
        let board = [("title", side("title")), ("group", side("group")), ("viewport", side("viewport")), ("w", num(w)), ("h", num(round((ph * w) / pw))), ("hash", text(crate::hash::sha256(&p.png))), ("changedAt", text(time.clone()))];
        now.push((word(job, "name").to_string(), board.into_iter().map(|(k, v)| (k.to_string(), v)).collect()));
    }
    let picture = |name: &str| shots.iter().find(|(j, _)| word(j, "name") == name);
    // Chromium draws a few pixels a little differently each time: a picture that looks the same keeps its old hash.
    for (name, b) in &mut now {
        let Some(old) = old_board(name) else { continue };
        if old.get("hash") == b.iter().find(|(k, _)| k == "hash").map(|(_, v)| v) {
            continue;
        }
        let prev = host.read(&at(&["shots", &format!("{}.png", without_dc(name))])).ok();
        if let (Some(prev), Some((_, p))) = (prev, picture(name)) {
            if !host.shots_differ(&prev, &p.png) {
                match old.get("hash") {
                    Some(h) => set(b, "hash", h.clone()),
                    None => b.retain(|(k, _)| k != "hash"),
                }
            }
        }
    }
    let member = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    let shot_of = |name: &str, v: &Value| Shot { name: name.into(), hash: member(v, "hash"), title: member(v, "title") };
    let old_shots: Vec<Shot> = before.iter().filter(|(_, v)| truthy(Some(v))).map(|(k, v)| shot_of(k, v)).collect();
    let new_shots: Vec<Shot> = now.iter().map(|(k, m)| shot_of(k, &Value::Obj(m.clone()))).collect();
    let mut diff: RenderDiff = diff_renders(&old_shots, &new_shots);
    // Boards not rendered this time (only, or failed) are neither removed nor changed.
    diff.removed = match only {
        Some(_) => Vec::new(),
        None => before.iter().map(|(k, _)| k).filter(|k| !now.iter().any(|(n, _)| n == *k) && !jobs.iter().any(|j| word(j, "name") == k.as_str())).cloned().collect(),
    };
    for name in diff.added.iter().chain(&diff.changed) {
        let (Some((job, p)), Some((_, b))) = (picture(name), now.iter().find(|(n, _)| n == name)) else { continue };
        host.write_atomic(&at(&["shots", &format!("{}.png", without_dc(name))]), &p.png)?;
        if let Some(webp) = &p.webp {
            host.write_atomic(&at(&["shots", &format!("{}.webp", without_dc(name))]), webp)?;
        }
        let board = Value::Obj(b.clone());
        let side = |key: &str| board.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN);
        let html = board_html(word(&board, "title"), side("w"), side("h"), &crate::websocket::base64(&p.png), word(job, "locale"));
        host.write_atomic(&at(&["project", name]), html.as_bytes())?;
        if !pending.iter().any(|n| n.as_str() == Some(name)) {
            pending.push(text(name.clone()));
        }
    }
    for name in &diff.same {
        let at_old = old_board(name).and_then(|b| b.get("changedAt"));
        if let Some((_, b)) = now.iter_mut().find(|(n, _)| n == name) {
            match at_old {
                Some(v) => set(b, "changedAt", v.clone()),
                None => b.retain(|(k, _)| k != "changedAt"),
            }
        }
    }
    pending.retain(|n| !diff.removed.iter().any(|r| n.as_str() == Some(r)));
    set(&mut state, "pending", Value::Arr(pending.clone()));
    let mut all: Vec<(String, Value)> = before.iter().filter(|(k, _)| !diff.removed.contains(k)).cloned().collect();
    for (name, b) in &now {
        set(&mut all, name, Value::Obj(b.clone()));
    }
    set(&mut state, "boards", Value::Obj(all));

    // The canvas: new boards placed, the newest notes on everything Claude has not published yet.
    let notes = note_list(&read_json(host, &at(&["notes.json"]), Value::Obj(Vec::new())))?;
    let canvas_file = at(&["project", "canvas.json"]);
    let canvas = read_canvas(&read_text(host, &canvas_file).unwrap_or_default())?;
    let marks: Vec<String> = if diff.added.len() + diff.changed.len() > 0 { pending.iter().map(js_coerce::string).collect() } else { Vec::new() };
    let boards: Vec<MergeBoard> = jobs
        .iter()
        .filter_map(|j| now.iter().find(|(n, _)| n == word(j, "name")))
        .map(|(name, b)| {
            let b = Value::Obj(b.clone());
            let side = |key: &str| b.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN);
            MergeBoard { name: name.clone(), title: word(&b, "title").into(), group: word(&b, "group").into(), w: side("w"), h: side("h") }
        })
        .collect();
    let (added, changed): (Vec<String>, Vec<String>) = marks.into_iter().partition(|n| !truthy(canvas.get("boards").and_then(|b| b.get(n))));
    let merged = merge_canvas(&canvas, &boards, &added, &changed, &notes);
    host.write_atomic(&canvas_file, &indented(&merged))?;
    host.write_atomic(&state_file, &indented(&Value::Obj(state)))?;
    write_publish_list(host, &out, &pending)?;
    let list = |l: &[String]| Value::Arr(l.iter().map(|n| text(n.clone())).collect());
    let ms = host.now() - started;
    let result = object(vec![
        ("at", text(time)),
        ("ms", num(ms)),
        ("diff", object(vec![("added", list(&diff.added)), ("changed", list(&diff.changed)), ("same", list(&diff.same)), ("removed", list(&diff.removed))])),
        ("errors", list(&errors)),
    ]);
    host.write_atomic(&at(&["last.json"]), &indented(&result))?;
    host.log(&format!("done: {} new, {} changed, {} errors", diff.added.len(), diff.changed.len(), errors.len()));
    Ok(result)
}

// ---------------------------------------------------------------------------------------------------------------------
// The Design page

/// The boards (newest first), the last render and the artifact version canvas.json came from (`readDesignOut`).
pub fn read_design_out(host: &mut dyn Host, out: &str) -> Result<Value, String> {
    let windows = host.windows();
    let at = |name: &str| join_path(windows, &[out, name]);
    let state = read_json(host, &at("state.json"), empty_state());
    let notes = read_json(host, &at("notes.json"), Value::Obj(Vec::new()));
    let last = read_json(host, &at("last.json"), Value::Null);
    let version = base_version(host, out);
    if state == Value::Null || notes == Value::Null {
        return Err("Cannot read properties of null".into());
    }
    let published = state.get("base").and_then(Value::as_str) != Some(version.as_str());
    let entries = boards_of(&state)?;
    let pending = if published || entries.is_empty() { Vec::new() } else { pending_of(&state)? };
    let mut boards = Vec::new();
    for (name, b) in entries {
        let mut m = match b {
            Value::Obj(m) => m,
            _ => Vec::new(),
        };
        let newest = pending.iter().any(|n| n.as_str() == Some(&name));
        let note = notes.get(&name).filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| text(""));
        set(&mut m, "name", text(name));
        set(&mut m, "newest", Value::Bool(newest));
        set(&mut m, "note", note);
        boards.push(Value::Obj(m));
    }
    if boards.len() > 1 && boards.iter().any(|b| b.get("changedAt").and_then(Value::as_str).is_none()) {
        return Err("Cannot read properties of undefined (reading 'localeCompare')".into());
    }
    let order = |a: &Value, b: &Value| -> Ordering {
        let newest = |v: &Value| truthy(v.get("newest"));
        newest(b)
            .cmp(&newest(a))
            .then_with(|| crate::agent_files::name_order(word(b, "changedAt"), word(a, "changedAt")))
            .then_with(|| crate::agent_files::name_order(word(a, "name"), word(b, "name")))
    };
    boards.sort_by(order);
    let mut result = vec![("boards", Value::Arr(boards))];
    if truthy(Some(&last)) {
        result.push(("last", last));
    }
    result.push(("baseVersion", text(version)));
    Ok(object(result))
}

/// Saves the owner's note on a board and puts it on the canvas beside the board (`setBoardNote`).
pub fn set_board_note(host: &mut dyn Host, out: &str, name: &str, body: &str) -> Result<(), String> {
    // `$` in JavaScript is the very end of the text; a name with a line break never passes.
    if name.contains('\n') || !js::pattern(BOARD_NAME, false).is_match(name.as_bytes()).unwrap_or(false) {
        return Err("bad board name".into());
    }
    let windows = host.windows();
    let at = |parts: &[&str]| {
        let mut all = vec![out];
        all.extend_from_slice(parts);
        join_path(windows, &all)
    };
    host.make_dir(&at(&["project"]))?;
    let notes_file = at(&["notes.json"]);
    let mut notes = read_json(host, &notes_file, Value::Obj(Vec::new()));
    let trimmed = js::trim(body);
    match &mut notes {
        Value::Obj(m) if !trimmed.is_empty() => set(m, name, text(js::head(trimmed, 2000))),
        Value::Obj(m) => m.retain(|(k, _)| k != name),
        Value::Arr(_) => {}
        Value::Null => return Err("Cannot set properties of null".into()),
        _ if trimmed.is_empty() => {}
        _ => return Err("Cannot create a property on a value that is not an object".into()),
    }
    host.write_atomic(&notes_file, &indented(&notes))?;
    let file = at(&["project", "canvas.json"]);
    let canvas = read_canvas(&read_text(host, &file).unwrap_or_default())?;
    host.write_atomic(&file, &indented(&apply_board_notes(&canvas, &[(name.to_string(), body.to_string())])))?;
    let state = read_json(host, &at(&["state.json"]), empty_state());
    write_publish_list(host, out, &pending_of(&state)?)
}
