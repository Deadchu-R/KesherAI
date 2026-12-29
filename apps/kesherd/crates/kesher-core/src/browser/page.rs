//! One tab over CDP (`cdp.ts`): the accessibility snapshot with refs, acting by ref, keys, the console and network
//! buffers, pictures and recording. A password, code or card field is never written to, and its value never shown.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use kesher_base::js;

use super::{js_text, num, obj, round, text, Cdp, Clock, Watch};
use crate::browser_safety::{redact_body, redact_headers, redact_url, secret_field_error, SignInMarkers, SIGN_IN_PROBE};
use crate::js_coerce;
use crate::json::Value;
use crate::privacy_small::{key_allowed_in_secret_field, secret_field_of, secret_field_refusal, FieldFacts, SecretFieldKind};

/// Why a step did not run.
#[derive(Debug, Clone, PartialEq)]
pub enum Failed {
    /// What the model reads.
    Text(String),
    /// A password (`login`) or one-time code (`code`) field: the sign-in card takes over.
    Secret(&'static str),
}

impl Failed {
    /// What the model reads.
    pub fn message(&self) -> String {
        match self {
            Failed::Text(t) => t.clone(),
            Failed::Secret(wall) => secret_field_error(wall),
        }
    }
}

impl From<String> for Failed {
    fn from(t: String) -> Self {
        Failed::Text(t)
    }
}

impl From<&str> for Failed {
    fn from(t: &str) -> Self {
        Failed::Text(t.into())
    }
}

/// One console line.
#[derive(Debug, Clone)]
pub struct ConsoleEntry {
    /// When (ms).
    pub at: f64,
    /// `log`, `warn`, `error`…
    pub level: String,
    /// The line.
    pub text: String,
    /// Where it came from.
    pub place: Option<String>,
}

impl ConsoleEntry {
    /// As the TypeScript's object.
    pub fn to_value(&self) -> Value {
        let mut out = vec![("at".to_string(), num(self.at)), ("level".into(), text(&self.level)), ("text".into(), text(&self.text))];
        out.extend(self.place.as_ref().map(|w| ("where".to_string(), text(w))));
        Value::Obj(out)
    }
}

/// One request, as the object the TypeScript keeps: `n`, `id`, `at`, `method`, `url` and what came later.
#[derive(Debug, Clone)]
pub struct NetworkEntry(pub Value);

impl NetworkEntry {
    /// A member as text.
    pub fn str(&self, key: &str) -> Option<&str> {
        self.0.get(key).and_then(Value::as_str)
    }

    /// A member as a number.
    pub fn number(&self, key: &str) -> Option<f64> {
        self.0.get(key).and_then(Value::as_f64)
    }

    /// Why it failed.
    pub fn failed(&self) -> Option<&str> {
        self.str("failed")
    }

    fn bad(&self) -> bool {
        self.failed().is_some() || self.number("status").unwrap_or(0.0) >= 400.0
    }

    fn set(&mut self, key: &str, value: Option<Value>) {
        let (Value::Obj(members), Some(value)) = (&mut self.0, value) else { return };
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(found) => found.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

/// How the page is shown.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Emulation {
    /// `phone`, `desktop` or `none`.
    pub device: &'static str,
    /// `dark`, `light` or `auto`.
    pub scheme: &'static str,
}

/// A picture of the page.
#[derive(Debug, Clone)]
pub struct Shot {
    /// The PNG.
    pub data: Vec<u8>,
    /// Width in pixels.
    pub width: f64,
    /// Height in pixels.
    pub height: f64,
}

/// One view of [`TryResult`].
#[derive(Debug, Clone)]
pub struct View {
    /// `phone` or `desktop`.
    pub device: &'static str,
    /// The picture.
    pub shot: Shot,
    /// CSS pixels wider than the view.
    pub overflow: f64,
}

/// What "Try my change" found.
#[derive(Debug, Clone)]
pub struct TryResult {
    /// The page.
    pub url: String,
    /// Errors and warnings since the reload.
    pub errors: Vec<ConsoleEntry>,
    /// Failed requests since the reload.
    pub failed: Vec<NetworkEntry>,
    /// The phone and the desktop.
    pub views: Vec<View>,
}

/// One frame of a recording.
#[derive(Debug, Clone)]
pub struct Frame {
    /// The PNG.
    pub data: Vec<u8>,
    /// When (ms).
    pub at: f64,
}

struct Recording {
    frames: Vec<Frame>,
    started: f64,
    stopped: bool,
}

/// How [`Page::inspect`] finds the element.
#[derive(Debug, Clone, Default)]
pub struct Place {
    /// A snapshot ref.
    pub at_ref: Option<String>,
    /// The ref is of the user's own Elements view.
    pub user: bool,
    /// A point of the last screenshot.
    pub x: f64,
    /// Down.
    pub y: f64,
    /// A point as a fraction of the visible area.
    pub fraction: Option<(f64, f64)>,
    /// The element the user picked.
    pub picked: bool,
    /// Show it on the page.
    pub highlight: bool,
}

const ACTIONABLE: [&str; 19] = [
    "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "menuitem", "menuitemcheckbox", "menuitemradio",
    "tab", "switch", "slider", "spinbutton", "option", "listbox", "treeitem", "textarea", "PopUpButton",
];
const ALSO_ACTIONABLE: &str = "ComboBoxGrouping";
const SKIP: [&str; 16] = ["generic", "none", "presentation", "InlineTextBox", "LineBreak", "RootWebArea", "WebArea", "Section", "paragraph", "LayoutTable", "LayoutTableRow", "LayoutTableCell", "group", "ListMarker", "LabelText", "MenuListPopup"];
const CONTAINERS: [&str; 8] = ["combobox", "listbox", "menu", "menubar", "tablist", "tree", "radiogroup", "PopUpButton"];
const SHOWN: [&str; 9] = ["checked", "pressed", "selected", "expanded", "disabled", "required", "level", "focused", "invalid"];
const INSPECT_STYLES: [&str; 27] = ["display", "position", "width", "height", "margin", "padding", "box-sizing", "flex", "flex-direction", "gap", "grid-template-columns", "overflow", "white-space", "text-overflow", "font-size", "font-family", "font-weight", "line-height", "color", "background-color", "border", "border-radius", "z-index", "opacity", "visibility", "direction", "text-align"];
const BUFFER: usize = 300;
const RECORD_FRAMES: usize = 300;
const RECORD_MS: f64 = 60_000.0;

fn key_of(name: &str) -> Option<(&'static str, u32, Option<&'static str>)> {
    Some(match name {
        "Enter" => ("Enter", 13, Some("\r")),
        "Tab" => ("Tab", 9, None),
        "Escape" => ("Escape", 27, None),
        "Backspace" => ("Backspace", 8, None),
        "Delete" => ("Delete", 46, None),
        "Space" => ("Space", 32, Some(" ")),
        "ArrowUp" => ("ArrowUp", 38, None),
        "ArrowDown" => ("ArrowDown", 40, None),
        "ArrowLeft" => ("ArrowLeft", 37, None),
        "ArrowRight" => ("ArrowRight", 39, None),
        "Home" => ("Home", 36, None),
        "End" => ("End", 35, None),
        "PageUp" => ("PageUp", 33, None),
        "PageDown" => ("PageDown", 34, None),
        _ => return None,
    })
}

fn modifier(name: &str) -> Option<u32> {
    Some(match name {
        "Alt" => 1,
        "Control" | "Ctrl" => 2,
        "Meta" => 4,
        "Shift" => 8,
        _ => return None,
    })
}

fn capital(s: &str) -> String {
    let mut chars = s.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// `str` of `cdp.ts`: nothing is empty.
fn string_of(v: Option<&Value>) -> String {
    v.filter(|v| !matches!(v, Value::Null)).map(js_coerce::string).unwrap_or_default()
}

fn member<'a>(v: &'a Value, path: &[&str]) -> Option<&'a Value> {
    path.iter().try_fold(v, |v, key| v.get(key))
}

fn number_at(v: &Value, path: &[&str]) -> f64 {
    member(v, path).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// A described DOM node's tag (lower case) and attributes by lower-case name.
fn attributes_of(node: Option<&Value>) -> (String, Vec<(String, String)>) {
    let list = items(node.and_then(|n| n.get("attributes")));
    let attrs = list.as_chunks::<2>().0.iter().map(|p| (string_of(p.first()).to_lowercase(), string_of(p.get(1)))).collect();
    (string_of(node.and_then(|n| n.get("nodeName"))).to_lowercase(), attrs)
}

fn secret_of_facts(tag: String, attrs: Vec<(String, String)>, label: Option<&str>) -> Option<SecretFieldKind> {
    secret_field_of(&FieldFacts { tag: Some(tag).filter(|t| !t.is_empty()), attrs, label: label.filter(|l| !l.is_empty()).map(str::to_string) })
}

fn refuse_write(kind: SecretFieldKind) -> Failed {
    match kind {
        SecretFieldKind::Password => Failed::Secret("login"),
        SecretFieldKind::Otp => Failed::Secret("code"),
        SecretFieldKind::Card => Failed::Text(secret_field_refusal(kind, true)),
    }
}

/// `JSON.stringify(v, null, 1)`.
fn pretty(v: &Value, depth: usize) -> String {
    let (open, close, parts): (char, char, Vec<String>) = match v {
        Value::Arr(a) => ('[', ']', a.iter().map(|x| pretty(x, depth + 1)).collect()),
        Value::Obj(o) => ('{', '}', o.iter().map(|(k, x)| format!("{}: {}", text(k).write(), pretty(x, depth + 1))).collect()),
        other => return other.write(),
    };
    if parts.is_empty() {
        return format!("{open}{close}");
    }
    let inner = " ".repeat(depth + 1);
    format!("{open}\n{inner}{}\n{}{close}", parts.join(&format!(",\n{inner}")), " ".repeat(depth))
}

fn one_line(s: &str) -> String {
    js::trim(&js::one_space(s)).to_string()
}

/// The words of a button or link, from a label such as `button "Send"`.
pub fn control_name(target: Option<&str>) -> Option<&str> {
    let target = target?;
    let name = target.match_indices('"').find_map(|(at, _)| {
        let rest = &target[at + 1..];
        let end = rest.find(['"', '\n'])?;
        (end > 0 && rest[end..].starts_with('"')).then(|| &rest[..end])
    })?;
    Some(js::trim(name)).filter(|n| !n.is_empty())
}

/// One tab driven over CDP.
pub struct Page {
    t: Box<dyn Cdp>,
    clock: Arc<dyn Clock>,
    watch: Arc<Watch>,
    refs: HashMap<String, f64>,
    user_refs: HashMap<String, f64>,
    /// ref → what it is, for approval cards, in the order of the snapshot.
    pub labels: Vec<(String, String)>,
    console: Vec<ConsoleEntry>,
    network: Vec<NetworkEntry>,
    next_request: f64,
    loading: bool,
    /// The pop-up waiting: (type, message, default prompt).
    pub dialog: Option<(String, String, Option<String>)>,
    /// The element the user picked.
    pub picked: Option<f64>,
    /// Whether pick mode is on.
    pub picking: bool,
    /// How the page is shown.
    pub emulation: Emulation,
    recording: Option<Recording>,
    shot_scale: f64,
    overlay_on: bool,
}

impl Page {
    /// A page over a connection; call [`Page::enable`] next.
    pub fn new(t: Box<dyn Cdp>, clock: Arc<dyn Clock>, watch: Arc<Watch>) -> Page {
        Page {
            t,
            clock,
            watch,
            refs: HashMap::new(),
            user_refs: HashMap::new(),
            labels: Vec::new(),
            console: Vec::new(),
            network: Vec::new(),
            next_request: 1.0,
            loading: false,
            dialog: None,
            picked: None,
            picking: false,
            emulation: Emulation { device: "none", scheme: "auto" },
            recording: None,
            shot_scale: 1.0,
            overlay_on: false,
        }
    }

    /// A page on its own, with no time limit and no switches to press (the user's own Debug view).
    pub fn alone(t: Box<dyn Cdp>, clock: Arc<dyn Clock>) -> Page {
        let watch = Arc::new(Watch::new(Arc::default(), clock.clone()));
        Page::new(t, clock, watch)
    }

    /// What a ref is.
    pub fn label(&self, at: &str) -> Option<&str> {
        self.labels.iter().find(|(r, _)| r == at).map(|(_, l)| l.as_str())
    }

    /// Sends a command, unless the call was stopped or ran out of time.
    fn send(&mut self, method: &str, params: Option<Value>) -> Result<Value, String> {
        self.watch.check()?;
        self.t.send(method, params)
    }

    fn sleep(&mut self, ms: u64) -> Result<(), String> {
        self.clock.sleep(ms);
        self.pump();
        self.watch.check()
    }

    /// Reads the events that came in.
    pub fn pump(&mut self) {
        for (method, p) in self.t.events() {
            self.event(&method, &p);
        }
        // A recording stops by itself.
        if self.recording.as_ref().is_some_and(|r| !r.stopped && self.clock.now() - r.started >= RECORD_MS) {
            if let Some(r) = &mut self.recording {
                r.stopped = true;
            }
            let _ = self.t.send("Page.stopScreencast", None);
        }
    }

    fn event(&mut self, method: &str, p: &Value) {
        let now = self.clock.now();
        match method {
            "Runtime.consoleAPICalled" => {
                let words: Vec<String> = items(p.get("args"))
                    .iter()
                    .map(|a| match a.get("value") {
                        Some(Value::Str(s)) => s.clone(),
                        Some(v) => v.write(),
                        None => string_of(a.get("description").or_else(|| a.get("type"))),
                    })
                    .collect();
                let frame = items(member(p, &["stackTrace", "callFrames"])).first();
                let place = frame.filter(|f| !string_of(f.get("url")).is_empty()).map(|f| format!("{}:{}", redact_url(&string_of(f.get("url"))), js_coerce::string(&num(number_at(f, &["lineNumber"]) + 1.0))));
                let kind = string_of(p.get("type"));
                let level = if kind == "warning" { "warn".into() } else if kind.is_empty() { "log".into() } else { kind };
                self.add_console(ConsoleEntry { at: now, level, text: words.join(" "), place });
            }
            "Runtime.exceptionThrown" => {
                let d = p.get("exceptionDetails");
                let at = |path: &[&str]| d.and_then(|d| member(d, path)).map(js_coerce::string);
                let line = d.and_then(|d| d.get("lineNumber")).and_then(Value::as_f64).unwrap_or(0.0);
                let place = at(&["url"]).filter(|u| !u.is_empty()).map(|u| format!("{}:{}", redact_url(&u), js_coerce::string(&num(line + 1.0))));
                let words = at(&["exception", "description"]).or_else(|| at(&["text"])).unwrap_or_else(|| "Uncaught error".into());
                self.add_console(ConsoleEntry { at: now, level: "error".into(), text: words, place });
            }
            "Log.entryAdded" => {
                let Some(e) = p.get("entry") else { return };
                let level = match e.get("level").and_then(Value::as_str) {
                    Some("warning") => "warn".into(),
                    Some(l) => l.to_string(),
                    None => "log".into(),
                };
                let url = string_of(e.get("url"));
                self.add_console(ConsoleEntry { at: now, level, text: string_of(e.get("text")), place: (!url.is_empty()).then(|| redact_url(&url)) });
            }
            "Network.requestWillBeSent" => {
                let r = p.get("request");
                let id = string_of(p.get("requestId"));
                let old = self.network.iter().position(|e| e.str("id") == Some(&id)).map(|i| self.network.remove(i));
                // A redirect reuses the id: the request keeps its number.
                let n = old.and_then(|e| e.number("n")).unwrap_or_else(|| {
                    self.next_request += 1.0;
                    self.next_request - 1.0
                });
                let field = |key: &str, default: &str| text(r.and_then(|r| r.get(key)).and_then(Value::as_str).unwrap_or(default));
                let mut entry = vec![("n".to_string(), num(n)), ("id".into(), text(&id)), ("at".into(), num(now)), ("method".into(), field("method", "GET")), ("url".into(), field("url", ""))];
                let kind = string_of(p.get("type"));
                if !kind.is_empty() {
                    entry.push(("type".into(), text(kind)));
                }
                entry.extend(r.and_then(|r| r.get("headers")).map(|h| ("requestHeaders".to_string(), h.clone())));
                if r.and_then(|r| r.get("hasPostData")) == Some(&Value::Bool(true)) {
                    entry.push(("hasPostData".into(), Value::Bool(true)));
                }
                self.network.push(NetworkEntry(Value::Obj(entry)));
                if self.network.len() > BUFFER {
                    self.network.drain(..self.network.len() - BUFFER);
                }
            }
            "Network.responseReceived" | "Network.loadingFinished" | "Network.loadingFailed" => {
                let id = string_of(p.get("requestId"));
                let Some(e) = self.network.iter_mut().find(|e| e.str("id") == Some(&id)) else { return };
                if method == "Network.loadingFinished" {
                    e.set("size", Some(num(p.get("encodedDataLength").map_or(0.0, js_coerce::number))));
                } else if method == "Network.loadingFailed" {
                    let why = string_of(p.get("errorText"));
                    e.set("failed", Some(text(if why.is_empty() { "failed".into() } else { why })));
                } else if let Some(r) = p.get("response") {
                    e.set("status", r.get("status").cloned());
                    e.set("mimeType", r.get("mimeType").cloned());
                    e.set("responseHeaders", r.get("headers").cloned());
                }
            }
            "Page.frameNavigated" => {
                if string_of(member(p, &["frame", "parentId"])).is_empty() {
                    self.refs.clear();
                    self.labels.clear();
                    self.user_refs.clear();
                    self.dialog = None;
                }
            }
            "Page.frameStartedLoading" => self.loading = true,
            "Page.frameStoppedLoading" | "Page.loadEventFired" => self.loading = false,
            "Page.javascriptDialogOpening" => {
                let prompt = string_of(p.get("defaultPrompt"));
                let message = string_of(p.get("message"));
                self.dialog = Some((string_of(p.get("type")), js::head(&message, 2000).to_string(), (!prompt.is_empty()).then_some(prompt)));
            }
            "Page.javascriptDialogClosed" => self.dialog = None,
            "Overlay.inspectNodeRequested" => {
                self.picked = Some(number_at(p, &["backendNodeId"]));
                self.picking = false;
                let _ = self.t.send("Overlay.setInspectMode", Some(obj([("mode", text("none")), ("highlightConfig", obj([]))])));
            }
            "Page.screencastFrame" => {
                let _ = self.t.send("Page.screencastFrameAck", p.get("sessionId").map(|s| obj([("sessionId", s.clone())])));
                if let Some(r) = self.recording.as_mut().filter(|r| r.frames.len() < RECORD_FRAMES) {
                    r.frames.push(Frame { data: crate::parts_manifest::base64(&string_of(p.get("data"))), at: now });
                }
            }
            _ => {}
        }
    }

    fn add_console(&mut self, mut e: ConsoleEntry) {
        e.text = js::head(&e.text, 2000).to_string();
        self.console.push(e);
        if self.console.len() > BUFFER {
            self.console.remove(0);
        }
    }

    fn no_dialog(&mut self) -> Result<(), Failed> {
        self.pump();
        match &self.dialog {
            Some((kind, message, _)) => Err(format!("The page shows a {kind} pop-up (\"{}\"). Answer it with browser_dialog first.", js::head(message, 200)).into()),
            None => Ok(()),
        }
    }

    fn unknown_ref(at: &str) -> Failed {
        format!("There is no ref {at} on this page now. Take a new browser_snapshot and use its refs.").into()
    }

    /// Runs steps on a ref's node; a node that left the page says to take a new snapshot.
    fn on_node<T>(&mut self, at: &str, f: impl FnOnce(&mut Self, f64) -> Result<T, Failed>) -> Result<T, Failed> {
        let id = *self.refs.get(js::trim(at)).ok_or_else(|| Self::unknown_ref(at))?;
        f(self, id).map_err(|e| {
            let lower = e.message().to_ascii_lowercase();
            if matches!(e, Failed::Text(_)) && ["no node", "not found", "could not compute", "does not belong", "detached"].iter().any(|w| lower.contains(w)) {
                format!("Ref {at} is no longer on the page (it changed). Take a new browser_snapshot.").into()
            } else {
                e
            }
        })
    }

    /// The tab's address and title.
    pub fn whereabouts(&mut self) -> Result<(String, String), Failed> {
        self.pump();
        let h = self.send("Page.getNavigationHistory", None)?;
        let index = number_at(&h, &["currentIndex"]);
        let e = items(h.get("entries")).get(index as usize).filter(|_| index >= 0.0);
        Ok((string_of(e.and_then(|e| e.get("url"))), string_of(e.and_then(|e| e.get("title")))))
    }

    /// Turns on the events the buffers need.
    pub fn enable(&mut self) {
        for method in ["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"] {
            let _ = self.send(method, None);
        }
    }

    fn attributes(&mut self, id: f64) -> Result<(String, Vec<(String, String)>), Failed> {
        let r = self.send("DOM.describeNode", Some(obj([("backendNodeId", num(id))])))?;
        Ok(attributes_of(r.get("node")))
    }

    /// Whether a node is a password, code or card field; when its attributes cannot be read, only its label counts.
    fn secret_of(&mut self, id: f64, label: Option<&str>) -> Option<SecretFieldKind> {
        let (tag, attrs) = self.attributes(id).unwrap_or_default();
        secret_of_facts(tag, attrs, label)
    }

    fn focused_secret(&mut self) -> Option<SecretFieldKind> {
        let ask = obj([("expression", text(js_text::FOCUSED_ELEMENT)), ("returnByValue", Value::Bool(false)), ("objectGroup", text("kesher-focus"))]);
        let r = self.send("Runtime.evaluate", Some(ask)).ok()?;
        let id = member(&r, &["result", "objectId"]).and_then(Value::as_str).filter(|s| !s.is_empty())?.to_string();
        let d = self.send("DOM.describeNode", Some(obj([("objectId", text(id))]))).ok();
        let _ = self.send("Runtime.releaseObjectGroup", Some(obj([("objectGroup", text("kesher-focus"))])));
        let d = d?;
        let (tag, attrs) = attributes_of(Some(d.get("node")?));
        secret_of_facts(tag, attrs, None)
    }

    /// The page as an accessibility tree, as text, and the number of refs. `for_user` keeps its own refs.
    pub fn snapshot(&mut self, for_user: bool) -> Result<(String, usize), Failed> {
        self.no_dialog()?;
        let tree = self.send("Accessibility.getFullAXTree", None)?;
        let nodes = items(tree.get("nodes"));
        let id_of = |n: &Value| string_of(n.get("nodeId"));
        let by_id: HashMap<String, &Value> = nodes.iter().map(|n| (id_of(n), n)).collect();
        let root = nodes.iter().find(|n| {
            let parent = string_of(n.get("parentId"));
            parent.is_empty() || !by_id.contains_key(&parent)
        });
        // A password, code or card field's value never reaches the model: checked for each field with one.
        let mut hidden = HashSet::new();
        for n in nodes {
            let Some(backend) = n.get("backendDOMNodeId").and_then(Value::as_f64) else { continue };
            if n.get("ignored") == Some(&Value::Bool(true)) || string_of(member(n, &["value", "value"])).is_empty() {
                continue;
            }
            if self.secret_of(backend, Some(&string_of(member(n, &["name", "value"])))).is_some() {
                hidden.insert(id_of(n));
            }
        }
        self.watch.check()?;
        let mut walk = Walk { by_id, hidden, refs: HashMap::new(), labels: Vec::new(), lines: Vec::new(), chars: 0, cut: 0, n: 0, seen: HashSet::new() };
        if let Some(root) = root {
            walk.visit(root, 0);
        }
        if walk.cut > 0 {
            walk.lines.push(format!("({} more elements not shown: scroll or use browser_wait / browser_snapshot after narrowing down)", walk.cut));
        }
        let (refs, n) = (walk.refs, walk.n);
        if for_user {
            self.user_refs = refs;
        } else {
            self.refs = refs;
            self.labels = walk.labels;
        }
        let out = walk.lines.join("\n");
        Ok((if out.is_empty() { "(the page has no readable content)".into() } else { out }, n))
    }

    /// The middle of a node on screen, after scrolling it into view.
    fn center(&mut self, id: f64) -> Result<(f64, f64), Failed> {
        let _ = self.send("DOM.scrollIntoViewIfNeeded", Some(obj([("backendNodeId", num(id))])));
        let r = self.send("DOM.getBoxModel", Some(obj([("backendNodeId", num(id))])))?;
        let q: Vec<f64> = items(member(&r, &["model", "content"])).iter().map(js_coerce::number).collect();
        if q.len() < 8 {
            return Err("Could not compute box model.".into());
        }
        Ok((round((q[0] + q[2] + q[4] + q[6]) / 4.0), round((q[1] + q[3] + q[5] + q[7]) / 4.0)))
    }

    fn settle(&mut self, ms: f64) -> Result<(), Failed> {
        self.sleep(300)?;
        let end = self.clock.now() + ms;
        while self.loading && self.clock.now() < end {
            self.sleep(100)?;
        }
        Ok(())
    }

    fn mouse_event(&mut self, kind: &str, x: f64, y: f64, more: Option<(&str, f64)>) -> Result<(), Failed> {
        let mut params = vec![("type".to_string(), text(kind)), ("x".into(), num(x)), ("y".into(), num(y))];
        if let Some((button, count)) = more {
            params.push(("button".into(), text(button)));
            params.push(("clickCount".into(), num(count)));
        }
        self.send("Input.dispatchMouseEvent", Some(Value::Obj(params)))?;
        Ok(())
    }

    fn mouse(&mut self, x: f64, y: f64, button: &str, clicks: u32) -> Result<(), Failed> {
        self.mouse_event("mouseMoved", x, y, None)?;
        for i in 1..=clicks {
            self.mouse_event("mousePressed", x, y, Some((button, f64::from(i))))?;
            self.mouse_event("mouseReleased", x, y, Some((button, f64::from(i))))?;
        }
        Ok(())
    }

    /// Clicks the middle of a ref's element.
    pub fn click(&mut self, at: &str, double: bool, button: &str) -> Result<(), Failed> {
        self.no_dialog()?;
        self.on_node(at, |p, id| {
            let (x, y) = p.center(id)?;
            p.mouse(x, y, button, if double { 2 } else { 1 })
        })?;
        self.settle(8000.0)
    }

    /// Moves the mouse over a ref's element.
    pub fn hover(&mut self, at: &str) -> Result<(), Failed> {
        self.no_dialog()?;
        self.on_node(at, |p, id| {
            let (x, y) = p.center(id)?;
            p.mouse_event("mouseMoved", x, y, None)
        })?;
        Ok(self.sleep(300)?)
    }

    /// Clicks a point of the last screenshot.
    pub fn click_at(&mut self, x: f64, y: f64) -> Result<(), Failed> {
        self.no_dialog()?;
        let (cx, cy) = (round(x / self.shot_scale), round(y / self.shot_scale));
        self.mouse(cx, cy, "left", 1)?;
        self.settle(8000.0)
    }

    fn call_on(&mut self, id: f64, function: &str, args: Vec<Value>) -> Result<Value, Failed> {
        let node = self.send("DOM.resolveNode", Some(obj([("backendNodeId", num(id))])))?;
        let object = string_of(member(&node, &["object", "objectId"]));
        let args = Value::Arr(args.into_iter().map(|v| obj([("value", v)])).collect());
        let ask = obj([("objectId", text(object)), ("functionDeclaration", text(function)), ("arguments", args), ("returnByValue", Value::Bool(true)), ("awaitPromise", Value::Bool(true))]);
        let r = self.send("Runtime.callFunctionOn", Some(ask))?;
        if let Some(e) = r.get("exceptionDetails") {
            let why = member(e, &["exception", "description"]).or_else(|| e.get("text")).map(js_coerce::string);
            return Err(why.unwrap_or_else(|| "The page refused.".into()).into());
        }
        Ok(member(&r, &["result", "value"]).cloned().unwrap_or(Value::Null))
    }

    /// Types into a ref's field, replacing what is there. Never into a password, card or code field.
    pub fn type_text(&mut self, at: &str, words: &str, submit: bool) -> Result<(), Failed> {
        self.no_dialog()?;
        self.on_node(at, |p, id| {
            let label = p.label(js::trim(at)).map(str::to_string);
            if let Some(kind) = p.secret_of(id, label.as_deref()) {
                return Err(refuse_write(kind));
            }
            let _ = p.send("DOM.focus", Some(obj([("backendNodeId", num(id))])));
            p.call_on(id, js_text::SELECT_ALL, Vec::new())?;
            p.send("Input.insertText", Some(obj([("text", text(words))])))?;
            Ok(())
        })?;
        if submit {
            self.press_key("Enter")
        } else {
            Ok(self.sleep(150)?)
        }
    }

    /// Chooses options of a `<select>`; their words.
    pub fn select(&mut self, at: &str, values: &[String]) -> Result<Vec<String>, Failed> {
        self.no_dialog()?;
        self.on_node(at, |p, id| {
            let (tag, attrs) = p.attributes(id)?;
            if tag != "select" {
                return Err(format!("Ref {at} is not a list box (<select>): click it, then click the option's ref.").into());
            }
            if let Some(kind) = secret_of_facts(tag, attrs, p.label(js::trim(at))) {
                return Err(refuse_write(kind));
            }
            let chosen = p.call_on(id, js_text::CHOOSE, vec![Value::Arr(values.iter().map(text).collect())])?;
            let chosen: Vec<String> = items(Some(&chosen)).iter().map(js_coerce::string).collect();
            if chosen.is_empty() {
                return Err("None of those options are in the list.".into());
            }
            Ok(chosen)
        })
    }

    fn metrics(&mut self) -> Result<Value, Failed> {
        Ok(self.send("Page.getLayoutMetrics", None)?)
    }

    /// Scrolls a ref's element into view, or the page by screens.
    pub fn scroll(&mut self, at: Option<&str>, direction: Option<&str>, screens: Option<f64>) -> Result<(), Failed> {
        self.no_dialog()?;
        if let Some(at) = at.filter(|r| !r.is_empty()) {
            return self.on_node(at, |p, id| {
                p.send("DOM.scrollIntoViewIfNeeded", Some(obj([("backendNodeId", num(id))])))?;
                Ok(())
            });
        }
        let m = self.metrics()?;
        let (w, h) = (number_at(&m, &["cssVisualViewport", "clientWidth"]), number_at(&m, &["cssVisualViewport", "clientHeight"]));
        let k = screens.unwrap_or(1.0).clamp(0.1, 10.0);
        let dir = direction.unwrap_or("down");
        let dy = match dir {
            "down" => h * 0.8 * k,
            "up" => -h * 0.8 * k,
            _ => 0.0,
        };
        let dx = match dir {
            "right" => w * 0.8 * k,
            "left" => -w * 0.8 * k,
            _ => 0.0,
        };
        let params = obj([("type", text("mouseWheel")), ("x", num(round(w / 2.0))), ("y", num(round(h / 2.0))), ("deltaX", num(dx)), ("deltaY", num(dy))]);
        self.send("Input.dispatchMouseEvent", Some(params))?;
        Ok(self.sleep(300)?)
    }

    /// Presses a key or a combination.
    pub fn press_key(&mut self, combo: &str) -> Result<(), Failed> {
        self.no_dialog()?;
        if !key_allowed_in_secret_field(combo) {
            if let Some(kind) = self.focused_secret() {
                return Err(refuse_write(kind));
            }
        }
        let mut parts: Vec<&str> = combo.split('+').map(js::trim).filter(|p| !p.is_empty()).collect();
        let name = parts.pop().unwrap_or_default();
        let mut modifiers = 0;
        for m in parts {
            let lower = m.to_lowercase();
            let bit = modifier(&capital(&lower)).ok_or_else(|| Failed::Text(format!("Unknown modifier {m}: use Control, Shift, Alt or Meta.")))?;
            modifiers |= bit;
        }
        let (key, code, key_code, typed) = if let Some((code, key_code, typed)) = key_of(name).or_else(|| key_of(&capital(name))) {
            let key = if name == "Space" { " " } else { name };
            (key.to_string(), code.to_string(), key_code, typed.map(str::to_string))
        } else if let (Some(c), 1) = (name.chars().next(), name.chars().count()) {
            let up = name.to_uppercase();
            let code = if up.chars().any(|c| c.is_ascii_uppercase()) {
                format!("Key{up}")
            } else if c.is_ascii_digit() {
                format!("Digit{name}")
            } else {
                String::new()
            };
            (name.to_string(), code, up.encode_utf16().next().map_or(0, u32::from), Some(name.to_string()))
        } else {
            return Err(format!("Unknown key {name}.").into());
        };
        // With Control, Alt or Meta the key is a shortcut, not text.
        let typed = typed.filter(|_| modifiers & 7 == 0);
        let common = vec![("key".to_string(), text(key)), ("code".into(), text(code)), ("windowsVirtualKeyCode".into(), num(f64::from(key_code))), ("modifiers".into(), num(f64::from(modifiers)))];
        let mut down = vec![("type".to_string(), text(if typed.is_some() { "keyDown" } else { "rawKeyDown" }))];
        down.extend(common.clone());
        if let Some(t) = &typed {
            down.push(("text".into(), text(t)));
            down.push(("unmodifiedText".into(), text(t)));
        }
        self.send("Input.dispatchKeyEvent", Some(Value::Obj(down)))?;
        let mut up = vec![("type".to_string(), text("keyUp"))];
        up.extend(common);
        self.send("Input.dispatchKeyEvent", Some(Value::Obj(up)))?;
        self.settle(if name == "Enter" { 8000.0 } else { 0.0 })
    }

    /// Sends files to a file field. The caller checks the paths.
    pub fn upload(&mut self, at: &str, files: &[String]) -> Result<(), Failed> {
        self.no_dialog()?;
        self.on_node(at, |p, id| {
            let (tag, attrs) = p.attributes(id)?;
            let kind = attrs.iter().rev().find(|(k, _)| k == "type").map(|(_, v)| v.to_lowercase());
            if tag != "input" || kind.as_deref() != Some("file") {
                return Err(format!("Ref {at} is not a file field.").into());
            }
            p.send("DOM.setFileInputFiles", Some(obj([("files", Value::Arr(files.iter().map(text).collect())), ("backendNodeId", num(id))])))?;
            Ok(())
        })
    }

    fn evaluate_quietly(&mut self, expression: &str, timeout: Option<f64>) -> Option<Value> {
        let mut ask = vec![("expression".to_string(), text(expression)), ("returnByValue".into(), Value::Bool(true))];
        ask.extend(timeout.map(|t| ("timeout".to_string(), num(t))));
        let r = self.send("Runtime.evaluate", Some(Value::Obj(ask))).ok()?;
        member(&r, &["result", "value"]).cloned()
    }

    /// Waits until text shows, or leaves, or for a time.
    pub fn wait_for(&mut self, words: Option<&str>, gone: Option<&str>, ms: Option<f64>, timeout_ms: Option<f64>) -> Result<String, Failed> {
        let words = words.filter(|w| !w.is_empty());
        let gone = gone.filter(|w| !w.is_empty());
        if words.is_none() && gone.is_none() {
            let ms = ms.unwrap_or(1000.0).clamp(0.0, 30_000.0);
            self.sleep(ms as u64)?;
            return Ok(format!("Waited {} s.", js_coerce::string(&num(round(ms / 100.0) / 10.0))));
        }
        let end = self.clock.now() + timeout_ms.unwrap_or(10_000.0).min(30_000.0);
        loop {
            self.no_dialog()?;
            let body = string_of(self.evaluate_quietly("document.body ? document.body.innerText : ''", None).as_ref());
            if let Some(w) = words.filter(|w| body.contains(w)) {
                return Ok(format!("\"{w}\" is on the page."));
            }
            if let Some(g) = gone.filter(|g| !body.contains(g)) {
                return Ok(format!("\"{g}\" is gone from the page."));
            }
            if self.clock.now() > end {
                let what = words.map_or_else(|| format!("\"{}\" is there", gone.unwrap_or_default()), |w| format!("no \"{w}\""));
                return Err(format!("Still {what} after {} s.", js_coerce::string(&num(round(timeout_ms.unwrap_or(10_000.0) / 1000.0)))).into());
            }
            self.sleep(250)?;
        }
    }

    /// Back, forward or reload.
    pub fn history(&mut self, what: &str) -> Result<(), Failed> {
        self.no_dialog()?;
        if what == "reload" {
            self.send("Page.reload", None)?;
        } else {
            let h = self.send("Page.getNavigationHistory", None)?;
            let index = number_at(&h, &["currentIndex"]) + if what == "back" { -1.0 } else { 1.0 };
            let e = items(h.get("entries")).get(index as usize).filter(|_| index >= 0.0);
            let Some(e) = e else {
                return Err(if what == "back" { "There is no page to go back to." } else { "There is no page to go forward to." }.into());
            };
            let id = e.get("id").cloned().unwrap_or(Value::Null);
            self.send("Page.navigateToHistoryEntry", Some(obj([("entryId", id)])))?;
        }
        self.loading = true;
        self.settle(15_000.0)
    }

    /// Answers the pop-up.
    pub fn answer_dialog(&mut self, accept: bool, words: Option<&str>) -> Result<String, Failed> {
        self.pump();
        let Some((kind, message, _)) = self.dialog.clone() else { return Err("No pop-up is open.".into()) };
        let mut ask = vec![("accept".to_string(), Value::Bool(accept))];
        ask.extend(words.map(|w| ("promptText".to_string(), text(w))));
        self.send("Page.handleJavaScriptDialog", Some(Value::Obj(ask)))?;
        self.dialog = None;
        Ok(format!("{} the {kind} \"{}\".", if accept { "Accepted" } else { "Dismissed" }, js::head(&message, 200)))
    }

    /// Whether the page shows a password field, a code field or a robot check.
    pub fn sign_in_markers(&mut self) -> Option<SignInMarkers> {
        self.pump();
        if self.dialog.is_some() {
            return None;
        }
        let v = self.evaluate_quietly(SIGN_IN_PROBE, Some(3000.0))?;
        let on = |key: &str| v.get(key) == Some(&Value::Bool(true));
        matches!(v, Value::Obj(_)).then(|| SignInMarkers { password: on("password"), otp: on("otp"), captcha: on("captcha") })
    }

    /// Whether the page still shows a button or link with this name.
    pub fn has_control(&mut self, name: &str) -> Option<bool> {
        self.pump();
        if self.dialog.is_some() {
            return None;
        }
        let probe = format!("{}{})", js_text::PROBE, text(js::head(name, 60)).write());
        match self.evaluate_quietly(&probe, Some(3000.0))? {
            Value::Bool(b) => Some(b),
            _ => None,
        }
    }

    /// Runs JavaScript and gives its result as JSON.
    pub fn evaluate(&mut self, expression: &str) -> Result<String, Failed> {
        self.no_dialog()?;
        let ask = obj([("expression", text(expression)), ("returnByValue", Value::Bool(true)), ("awaitPromise", Value::Bool(true)), ("userGesture", Value::Bool(true)), ("timeout", num(10_000.0))]);
        let r = self.send("Runtime.evaluate", Some(ask))?;
        if let Some(e) = r.get("exceptionDetails") {
            let why = member(e, &["exception", "description"]).or_else(|| e.get("text")).map(js_coerce::string);
            let all = format!("The code failed: {}", why.unwrap_or_else(|| "error".into()));
            return Err(js::head(&all, 2000).to_string().into());
        }
        let out = match member(&r, &["result", "value"]) {
            None => member(&r, &["result", "description"]).or_else(|| member(&r, &["result", "type"])).map_or_else(|| "undefined".into(), js_coerce::string),
            Some(Value::Str(s)) => s.clone(),
            Some(v) => pretty(v, 0),
        };
        Ok(if js::len(&out) > 8000 { format!("{}\n(cut: {} characters)", js::head(&out, 8000), js::len(&out)) } else { out })
    }

    /// The console: `errors` only errors and warnings; `clear` empties it; `last` how many (60).
    pub fn console_lines(&mut self, errors: bool, clear: bool, last: Option<f64>) -> Vec<ConsoleEntry> {
        self.pump();
        let list: Vec<ConsoleEntry> = self.console.iter().filter(|e| !errors || bad_level(&e.level)).cloned().collect();
        if clear {
            self.console.clear();
        }
        newest(list, last)
    }

    /// The requests: `filter` words in the address, `failed` only failed ones and status 400+.
    pub fn requests(&mut self, filter: Option<&str>, failed: bool, last: Option<f64>) -> Vec<NetworkEntry> {
        self.pump();
        let f = filter.map(str::to_lowercase).filter(|f| !f.is_empty());
        let list = self.network.iter().filter(|e| f.as_ref().is_none_or(|f| e.str("url").unwrap_or_default().to_lowercase().contains(f.as_str())) && (!failed || e.bad())).cloned().collect();
        newest(list, last)
    }

    /// One request in full, sign-ins and secret fields hidden.
    pub fn request_detail(&mut self, n: f64) -> Result<String, Failed> {
        self.pump();
        let Some(e) = self.network.iter().find(|e| e.number("n") == Some(n)).cloned() else {
            return Err(format!("There is no request #{} (it may be old). Look at browser_network again.", js_coerce::string(&num(n))).into());
        };
        let shown = |key: &str| e.0.get(key).map(js_coerce::string);
        let status = match e.failed() {
            Some(why) => format!("failed ({why})"),
            None => shown("status").unwrap_or_else(|| "no answer yet".into()),
        };
        let mime = e.str("mimeType").filter(|m| !m.is_empty()).map(|m| format!(" · {m}")).unwrap_or_default();
        let size = shown("size").map(|s| format!(" · {s} bytes")).unwrap_or_default();
        let mut lines = vec![format!("#{} {} {}", shown("n").unwrap_or_default(), e.str("method").unwrap_or_default(), redact_url(e.str("url").unwrap_or_default())), format!("Status: {status}{mime}{size}")];
        let headers = |v: Option<&Value>| -> Vec<String> {
            let members = match v {
                Some(Value::Obj(m)) => m.as_slice(),
                _ => &[],
            };
            redact_headers(members).into_iter().map(|(k, v)| format!("  {k}: {v}")).collect()
        };
        lines.extend([String::new(), "Request headers:".into()]);
        lines.extend(headers(e.0.get("requestHeaders")));
        let id = obj([("requestId", text(e.str("id").unwrap_or_default()))]);
        if e.0.get("hasPostData") == Some(&Value::Bool(true)) {
            let r = self.send("Network.getRequestPostData", Some(id.clone())).ok();
            let sent = redact_body(r.as_ref().and_then(|r| r.get("postData")).and_then(Value::as_str));
            lines.extend([String::new(), "Sent:".into(), if sent.is_empty() { "(not available)".into() } else { sent }]);
        }
        if e.0.get("responseHeaders").is_some() {
            lines.extend([String::new(), "Answer headers:".into()]);
            lines.extend(headers(e.0.get("responseHeaders")));
        }
        if e.0.get("status").is_some() && e.failed().is_none() {
            match self.send("Network.getResponseBody", Some(id)) {
                Err(_) => lines.extend([String::new(), "Answer: (not kept by the browser)".into()]),
                Ok(b) => {
                    let body = b.get("body").and_then(Value::as_str);
                    if b.get("base64Encoded") == Some(&Value::Bool(true)) {
                        let about = round(body.map_or(0, js::len) as f64 * 0.75);
                        lines.extend([String::new(), format!("Answer: (binary, about {} bytes)", js_coerce::string(&num(about)))]);
                    } else {
                        let body = redact_body(body);
                        lines.extend([String::new(), "Answer:".into(), if body.is_empty() { "(empty)".into() } else { body }]);
                    }
                }
            }
        }
        Ok(lines.join("\n"))
    }

    fn capture(&mut self, params: Value) -> Result<Vec<u8>, Failed> {
        let r = self.send("Page.captureScreenshot", Some(params))?;
        Ok(crate::parts_manifest::base64(&string_of(r.get("data"))))
    }

    /// A small JPEG of the visible area, for the user to watch.
    pub fn peek(&mut self, max_width: f64) -> Result<Vec<u8>, Failed> {
        let m = self.metrics()?;
        let v = |key: &str| number_at(&m, &["cssVisualViewport", key]);
        let scale = (max_width / v("clientWidth").max(1.0)).min(1.0);
        let clip = obj([("x", num(v("pageX"))), ("y", num(v("pageY"))), ("width", num(v("clientWidth"))), ("height", num(v("clientHeight"))), ("scale", num(scale))]);
        self.capture(obj([("format", text("jpeg")), ("quality", num(60.0)), ("clip", clip)]))
    }

    /// A PNG of the visible area, the whole page, one element or a part of the last picture.
    pub fn screenshot(&mut self, full: bool, at: Option<&str>, area: Option<[f64; 4]>) -> Result<Shot, Failed> {
        self.no_dialog()?;
        let m = self.metrics()?;
        let v = |m: &Value, key: &str| number_at(m, &["cssVisualViewport", key]);
        let mut clip = [v(&m, "pageX"), v(&m, "pageY"), v(&m, "clientWidth"), v(&m, "clientHeight")];
        let at = at.filter(|r| !r.is_empty());
        if let Some(at) = at {
            clip = self.on_node(at, |p, id| {
                let _ = p.send("DOM.scrollIntoViewIfNeeded", Some(obj([("backendNodeId", num(id))])));
                let r = p.send("DOM.getBoxModel", Some(obj([("backendNodeId", num(id))])))?;
                let q: Vec<f64> = items(member(&r, &["model", "border"])).iter().map(js_coerce::number).collect();
                if q.len() < 8 {
                    return Err("Could not compute box model.".into());
                }
                let span = |from: usize| {
                    let points = [q[from], q[from + 2], q[from + 4], q[from + 6]];
                    let (low, high) = points.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), p| (l.min(*p), h.max(*p)));
                    (low, (high - low).max(1.0))
                };
                let ((x, width), (y, height)) = (span(0), span(1));
                let after = p.metrics()?;
                Ok([x + v(&after, "pageX"), y + v(&after, "pageY"), width, height])
            })?;
        } else if let (true, Some(size)) = (full, m.get("cssContentSize")) {
            clip = [0.0, 0.0, number_at(size, &["width"]), number_at(size, &["height"]).min(12_000.0)];
        } else if let Some([ax, ay, aw, ah]) = area {
            let k = if self.shot_scale == 0.0 { 1.0 } else { self.shot_scale };
            let (x, y) = ((ax / k).max(0.0), (ay / k).max(0.0));
            clip = [x + v(&m, "pageX"), y + v(&m, "pageY"), (aw / k).min(v(&m, "clientWidth") - x).max(1.0), (ah / k).min(v(&m, "clientHeight") - y).max(1.0)];
        }
        let [x, y, width, height] = clip;
        let scale = (1600.0 / width.max(1.0)).min(1.0);
        self.t.painted();
        let clip = obj([("x", num(x)), ("y", num(y)), ("width", num(width)), ("height", num(height)), ("scale", num(scale))]);
        let data = self.capture(obj([("format", text("png")), ("clip", clip), ("captureBeyondViewport", Value::Bool(full || at.is_some()))]))?;
        // Only a picture of the visible area maps back to clicks.
        if !full && at.is_none() && area.is_none() {
            self.shot_scale = scale;
        }
        Ok(Shot { data, width: round(width * scale), height: round(height * scale) })
    }

    fn overlay(&mut self) {
        if !self.overlay_on {
            let _ = self.send("DOM.enable", None);
            let _ = self.send("Overlay.enable", None);
            self.overlay_on = true;
        }
    }

    /// Describes one element; secret values hidden.
    pub fn inspect(&mut self, place: &Place) -> Result<Value, Failed> {
        self.no_dialog()?;
        let id = if let Some(at) = place.at_ref.as_deref().filter(|r| !r.is_empty()) {
            let refs = if place.user { &self.user_refs } else { &self.refs };
            *refs.get(js::trim(at)).ok_or_else(|| Self::unknown_ref(at))?
        } else if place.picked {
            self.picked.ok_or("No element was picked on the page.")?
        } else {
            let (x, y) = if let Some((fx, fy)) = place.fraction {
                let m = self.metrics()?;
                let v = |key: &str| number_at(&m, &["cssVisualViewport", key]);
                (round(fx.clamp(0.0, 1.0) * v("clientWidth")), round(fy.clamp(0.0, 1.0) * v("clientHeight")))
            } else {
                (round(place.x / self.shot_scale), round(place.y / self.shot_scale))
            };
            if !x.is_finite() || !y.is_finite() {
                return Err("Give a ref, or x and y of the last screenshot.".into());
            }
            let r = self.send("DOM.getNodeForLocation", Some(obj([("x", num(x)), ("y", num(y)), ("ignorePointerEventsNone", Value::Bool(true))])))?;
            r.get("backendNodeId").and_then(Value::as_f64).ok_or("There is no element at that point.")?
        };
        let secret = self.secret_of(id, None).is_some();
        let styles = Value::Arr(INSPECT_STYLES.iter().map(|s| text(*s)).collect());
        let info = self.call_on(id, js_text::DESCRIBE, vec![styles, Value::Bool(secret)])?;
        if !matches!(info, Value::Obj(_)) {
            return Err("That is not an element.".into());
        }
        if place.highlight {
            self.overlay();
            let color = |r: f64, g: f64, b: f64, a: f64| obj([("r", num(r)), ("g", num(g)), ("b", num(b)), ("a", num(a))]);
            let config = obj([("showInfo", Value::Bool(true)), ("contentColor", color(111.0, 168.0, 220.0, 0.45)), ("paddingColor", color(147.0, 196.0, 125.0, 0.4)), ("marginColor", color(246.0, 178.0, 107.0, 0.4))]);
            let _ = self.send("Overlay.highlightNode", Some(obj([("backendNodeId", num(id)), ("highlightConfig", config)])));
        }
        Ok(info)
    }

    /// Pick mode: the next element the user clicks is kept.
    pub fn pick(&mut self, on: bool) -> Result<(), Failed> {
        self.pump();
        self.overlay();
        if on {
            self.picked = None;
        }
        let color = obj([("r", num(111.0)), ("g", num(168.0)), ("b", num(220.0)), ("a", num(0.45))]);
        let config = obj([("showInfo", Value::Bool(true)), ("contentColor", color)]);
        self.send("Overlay.setInspectMode", Some(obj([("mode", text(if on { "searchForNode" } else { "none" })), ("highlightConfig", config)])))?;
        self.picking = on;
        Ok(())
    }

    /// Shows the page as a phone, a desktop or its own size, and in dark or light colors.
    pub fn emulate(&mut self, device: Option<&'static str>, scheme: Option<&'static str>) -> Result<Emulation, Failed> {
        self.pump();
        let next = Emulation { device: device.unwrap_or(self.emulation.device), scheme: scheme.unwrap_or(self.emulation.scheme) };
        if device.is_some() {
            let phone = next.device == "phone";
            if next.device == "none" {
                self.send("Emulation.clearDeviceMetricsOverride", None)?;
            } else {
                let (w, h) = if phone { (390.0, 844.0) } else { (1280.0, 800.0) };
                self.send("Emulation.setDeviceMetricsOverride", Some(obj([("width", num(w)), ("height", num(h)), ("deviceScaleFactor", num(1.0)), ("mobile", Value::Bool(phone))])))?;
            }
            let mut touch = vec![("enabled".to_string(), Value::Bool(phone))];
            if phone {
                touch.push(("maxTouchPoints".into(), num(5.0)));
            }
            let _ = self.send("Emulation.setTouchEmulationEnabled", Some(Value::Obj(touch)));
        }
        if scheme.is_some() {
            let value = if next.scheme == "auto" { "" } else { next.scheme };
            let feature = obj([("name", text("prefers-color-scheme")), ("value", text(value))]);
            self.send("Emulation.setEmulatedMedia", Some(obj([("features", Value::Arr(vec![feature]))])))?;
        }
        self.emulation = next;
        Ok(next)
    }

    fn views(&mut self) -> Result<Vec<View>, Failed> {
        let mut views = Vec::new();
        for (device, width) in [("phone", 390), ("desktop", 1280)] {
            self.emulate(Some(device), None)?;
            self.sleep(400)?;
            let overflow = self.evaluate_quietly(&format!("Math.max(0, document.documentElement.scrollWidth - {width})"), None);
            let shot = self.screenshot(false, None, None)?;
            let overflow = overflow.as_ref().map_or(0.0, js_coerce::number);
            views.push(View { device, shot, overflow: if overflow.is_nan() { 0.0 } else { overflow } });
        }
        Ok(views)
    }

    /// Reloads, then gathers what went wrong and pictures at 390 px and on a desktop.
    pub fn try_change(&mut self) -> Result<TryResult, Failed> {
        let since = self.clock.now();
        let before = self.emulation;
        self.history("reload")?;
        self.sleep(700)?;
        let errors = self.console.iter().filter(|e| e.at >= since && bad_level(&e.level)).cloned().collect();
        let failed = self.network.iter().filter(|e| e.number("at").unwrap_or(0.0) >= since && e.bad()).cloned().collect();
        let views = self.views();
        let _ = self.emulate(Some(before.device), None);
        let views = views?;
        Ok(TryResult { url: self.whereabouts()?.0, errors, failed, views })
    }

    /// Whether a recording runs.
    pub fn recording(&self) -> bool {
        self.recording.is_some()
    }

    /// Starts recording; it stops by itself after 60 seconds or 300 frames.
    pub fn start_recording(&mut self) -> Result<(), Failed> {
        self.pump();
        if self.recording.is_some() {
            return Err("A recording is already running: stop it first.".into());
        }
        let params = obj([("format", text("png")), ("maxWidth", num(800.0)), ("maxHeight", num(800.0)), ("everyNthFrame", num(1.0))]);
        self.send("Page.startScreencast", Some(params))?;
        self.recording = Some(Recording { frames: Vec::new(), started: self.clock.now(), stopped: false });
        Ok(())
    }

    /// Stops and gives the frames, with a last picture.
    pub fn stop_recording(&mut self) -> Result<Vec<Frame>, Failed> {
        self.pump();
        let Some(mut rec) = self.recording.take() else { return Err("No recording is running.".into()) };
        let _ = self.send("Page.stopScreencast", None);
        if let Ok(last) = self.screenshot(false, None, None) {
            rec.frames.push(Frame { data: last.data, at: self.clock.now() });
        }
        Ok(rec.frames)
    }
}

fn bad_level(level: &str) -> bool {
    matches!(level, "error" | "warn" | "assert")
}

fn newest<T>(mut list: Vec<T>, last: Option<f64>) -> Vec<T> {
    let n = last.unwrap_or(60.0).max(1.0).min(BUFFER as f64) as usize;
    list.split_off(list.len().saturating_sub(n))
}

struct Walk<'a> {
    by_id: HashMap<String, &'a Value>,
    hidden: HashSet<String>,
    refs: HashMap<String, f64>,
    labels: Vec<(String, String)>,
    lines: Vec<String>,
    chars: usize,
    cut: usize,
    n: usize,
    /// Nodes printed already: a page cannot make the tree a circle.
    seen: HashSet<String>,
}

impl<'a> Walk<'a> {
    fn visit(&mut self, node: &'a Value, depth: usize) {
        let id = string_of(node.get("nodeId"));
        if depth > 500 || !self.seen.insert(id.clone()) {
            return;
        }
        let role = string_of(member(node, &["role", "value"]));
        let name = one_line(&string_of(member(node, &["name", "value"])));
        let actionable = ACTIONABLE.contains(&role.as_str()) || role == ALSO_ACTIONABLE;
        let print = node.get("ignored") != Some(&Value::Bool(true)) && !SKIP.contains(&role.as_str()) && !((role == "StaticText" || role == "image") && name.is_empty());
        if print {
            let line = if role == "StaticText" { format!("- text: {}", js::head(&name, 300)) } else { self.element(node, &id, &role, &name, actionable) };
            let indented = format!("{}{line}", "  ".repeat(depth));
            let length = js::len(&indented);
            if self.lines.len() < 800 && self.chars + length < 24_000 {
                self.lines.push(indented);
                self.chars += length + 1;
            } else {
                self.cut += 1;
            }
        }
        if print && actionable && !CONTAINERS.contains(&role.as_str()) {
            return;
        }
        for c in items(node.get("childIds")) {
            let Some(child) = self.by_id.get(&js_coerce::string(c)).copied() else { continue };
            // A control's own text is in its name already, and so is text that only repeats a heading's name.
            if print && string_of(member(child, &["role", "value"])) == "StaticText" && (actionable || one_line(&string_of(member(child, &["name", "value"]))) == name) {
                continue;
            }
            self.visit(child, if print { depth + 1 } else { depth });
        }
    }

    fn element(&mut self, node: &Value, id: &str, role: &str, name: &str, actionable: bool) -> String {
        let props: Vec<String> = items(node.get("properties"))
            .iter()
            .filter_map(|p| {
                let key = string_of(p.get("name"));
                let value = member(p, &["value", "value"])?;
                if !SHOWN.contains(&key.as_str()) || *value == Value::Bool(false) || value.as_str() == Some("false") {
                    return None;
                }
                Some(if *value == Value::Bool(true) { key } else { format!("{key}={}", string_of(Some(value))) })
            })
            .collect();
        let value = if self.hidden.contains(id) { "(hidden)".to_string() } else { js::head(&string_of(member(node, &["value", "value"])), 200).to_string() };
        let mut at = String::new();
        if let Some(backend) = node.get("backendDOMNodeId").and_then(Value::as_f64).filter(|_| actionable) {
            self.n += 1;
            at = format!("e{}", self.n);
            self.refs.insert(at.clone(), backend);
            let short = if name.is_empty() { String::new() } else { format!(" \"{}\"", js::head(name, 80)) };
            self.labels.push((at.clone(), format!("{role}{short}")));
        }
        let mut line = format!("- {role}");
        if !name.is_empty() {
            line.push_str(&format!(" \"{}\"", js::head(name, 200)));
        }
        if !props.is_empty() {
            line.push_str(&format!(" [{}]", props.join(", ")));
        }
        if !at.is_empty() {
            line.push_str(&format!(" [ref={at}]"));
        }
        if !value.is_empty() && value != name {
            line.push_str(&format!(": {value}"));
        }
        line
    }
}
