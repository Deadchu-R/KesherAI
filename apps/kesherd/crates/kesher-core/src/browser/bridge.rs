//! The link to the extension and to KesherAI's own pane (`browser-bridge.ts`, `browser-ext-cdp.ts`): which browser a
//! call goes to, the time limits, Stop, Pause and take-over, the extension's messages and the action log.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use super::page::{Failed, Page};
use super::{num, obj, text, Abort, Cdp, Clock, Switches, Watch, STOPPED_RUNNING_MESSAGE};
use crate::browser_safety::{host_of, redact_url, BrowserAction, BrowserLog};
use crate::js_coerce;
use crate::json::Value;
use kesher_base::js;

/// KesherAI's own browser pane (the desktop app).
pub trait Pane: Send {
    /// Carries out one command within `limit_ms`.
    fn call(&mut self, action: &str, args: Value, limit_ms: f64) -> Result<Value, String>;
}

/// What came from the extension's socket.
#[derive(Debug, Clone, PartialEq)]
pub enum Received {
    /// One message.
    Message(String),
    /// Nothing yet.
    Nothing,
    /// The socket closed.
    Closed,
}

/// The extension's WebSocket. It must not block.
pub trait ExtensionSocket: Send {
    /// Sends a message.
    fn send(&mut self, message: &str);
    /// Closes it.
    fn close(&mut self);
    /// The next message, if one came.
    fn receive(&mut self) -> Received;
}

/// New command ids (random ones, so that no one can answer for the extension).
pub type CommandIds = Box<dyn FnMut() -> String + Send>;

#[derive(Default)]
struct Link {
    socket: Option<Box<dyn ExtensionSocket>>,
    ids: Option<CommandIds>,
    /// The tabs a page listens to, and their events.
    events: HashMap<i64, VecDeque<(String, Value)>>,
    /// Tabs whose debugger went, and whether the user cancelled it.
    detached: VecDeque<(i64, bool)>,
}

enum Handled {
    Answer(String, Result<Value, String>),
    Other,
}

impl Link {
    fn send(&mut self, message: &Value) {
        if let Some(socket) = &mut self.socket {
            socket.send(&message.write());
        }
    }

    fn command(&mut self, action: &str, args: Value) -> Option<String> {
        self.socket.as_ref()?;
        let id = self.ids.as_mut()?();
        self.send(&obj([("id", text(&id)), ("action", text(action)), ("args", args)]));
        Some(id)
    }

    fn handle(&mut self, raw: &str) -> Handled {
        let Some(msg) = Value::parse(raw) else { return Handled::Other };
        let tab = msg.get("tabId").and_then(Value::as_f64).map(|t| t as i64);
        match msg.get("type").and_then(Value::as_str) {
            Some("ping") => self.send(&obj([("type", text("pong"))])),
            Some("cdp-event") => {
                let method = msg.get("method").and_then(Value::as_str);
                if let (Some(queue), Some(method)) = (tab.and_then(|t| self.events.get_mut(&t)), method) {
                    let params = msg.get("params").filter(|p| matches!(p, Value::Obj(_) | Value::Arr(_))).cloned().unwrap_or(Value::Obj(Vec::new()));
                    queue.push_back((method.to_string(), params));
                }
            }
            Some("cdp-detached") if tab.is_some() => {
                let tab = tab.unwrap_or_default();
                self.events.remove(&tab);
                self.detached.push_back((tab, msg.get("reason").and_then(Value::as_str) == Some("canceled_by_user")));
            }
            _ => {
                let Some(id) = msg.get("id").and_then(Value::as_str) else { return Handled::Other };
                let answer = if msg.get("ok") == Some(&Value::Bool(true)) {
                    Ok(msg.get("result").cloned().unwrap_or(Value::Null))
                } else {
                    Err(msg.get("error").and_then(Value::as_str).unwrap_or("The browser could not do that.").to_string())
                };
                return Handled::Answer(id.to_string(), answer);
            }
        }
        Handled::Other
    }

    /// Takes in everything that waits.
    fn drain(&mut self) {
        loop {
            match self.socket.as_mut().map_or(Received::Nothing, |s| s.receive()) {
                Received::Message(m) => {
                    let _ = self.handle(&m);
                }
                Received::Nothing => return,
                Received::Closed => return self.socket = None,
            }
        }
    }
}

fn locked(link: &Mutex<Link>) -> MutexGuard<'_, Link> {
    link.lock().unwrap_or_else(PoisonError::into_inner)
}

const DISCONNECTED: &str = "The browser extension disconnected.";

/// Sends one command to the extension and waits for its answer, at most three minutes and while the call may go on.
fn send_ext(link: &Mutex<Link>, clock: &dyn Clock, watch: &Watch, action: &str, args: Value) -> Result<Value, String> {
    watch.check()?;
    let Some(id) = locked(link).command(action, args) else { return Err("The KesherAI browser extension disconnected.".into()) };
    let end = clock.now() + 180_000.0;
    loop {
        {
            let mut l = locked(link);
            match l.socket.as_mut().map_or(Received::Closed, |s| s.receive()) {
                Received::Message(m) => {
                    if let Handled::Answer(to, answer) = l.handle(&m) {
                        if to == id {
                            return answer;
                        }
                    }
                    // A cancelled debugging bar is Stop: the call ends at once.
                    if l.detached.iter().any(|(_, by_user)| *by_user) {
                        return Err(STOPPED_RUNNING_MESSAGE.into());
                    }
                    continue;
                }
                Received::Closed => {
                    l.socket = None;
                    return Err(DISCONNECTED.into());
                }
                Received::Nothing => {}
            }
        }
        watch.check()?;
        if clock.now() >= end {
            return Err(format!("The browser did not answer \"{action}\" in time."));
        }
        clock.sleep(10);
    }
}

/// A tab of the user's Chrome over the extension.
struct ExtensionTab {
    link: Arc<Mutex<Link>>,
    clock: Arc<dyn Clock>,
    watch: Arc<Watch>,
    tab: i64,
}

impl Cdp for ExtensionTab {
    fn send(&mut self, method: &str, params: Option<Value>) -> Result<Value, String> {
        let args = obj([("tabId", num(self.tab as f64)), ("method", text(method)), ("params", params.unwrap_or(Value::Obj(Vec::new())))]);
        send_ext(&self.link, &*self.clock, &self.watch, "cdp-send", args)
    }

    fn events(&mut self) -> Vec<(String, Value)> {
        locked(&self.link).events.get_mut(&self.tab).map(|q| q.drain(..).collect()).unwrap_or_default()
    }

    fn painted(&mut self) {
        let _ = send_ext(&self.link, &*self.clock, &self.watch, "front", obj([("tabId", num(self.tab as f64))]));
    }
}

/// Whether a connected extension can drive tabs over CDP: Chrome-family, 0.3.0 or later, and it said so.
pub fn extension_has_cdp(browser: Option<&str>, version: Option<&str>, features: Option<&str>) -> bool {
    if browser.unwrap_or_default().to_lowercase().contains("firefox") || !features.unwrap_or_default().split(',').any(|f| f == "cdp") {
        return false;
    }
    let mut parts = version.unwrap_or_default().split('.').map(|n| js_coerce::number(&Value::text(n)));
    let major = parts.next().unwrap_or(0.0);
    let minor = parts.next().unwrap_or(0.0);
    major > 0.0 || minor >= 3.0
}

/// The time limit of one pane command.
pub fn pane_limit(action: &str) -> f64 {
    if action == "hidden-read" || action.starts_with("reader-") {
        180_000.0
    } else {
        60_000.0
    }
}

/// What the model reads when it asks for the tab the owner drives from the phone.
pub const USER_DRIVING_MESSAGE: &str = "That tab is the user's: they are using it from their phone right now. Work in your own tab instead (browser_open opens a page in it); the user's tab stays theirs.";

/// A tab as the pane or the extension reports it.
#[derive(Debug, Clone)]
pub struct Tab {
    /// Its id.
    pub id: i64,
    /// Title.
    pub title: String,
    /// Address.
    pub url: String,
    /// In front.
    pub active: bool,
}

pub(crate) fn tabs_of(v: &Value) -> Vec<Tab> {
    let Value::Arr(list) = v else { return Vec::new() };
    list.iter()
        .map(|t| {
            let words = |k: &str| t.get(k).map(js_coerce::string).unwrap_or_default();
            Tab { id: t.get("id").and_then(Value::as_f64).unwrap_or(0.0) as i64, title: words("title"), url: words("url"), active: t.get("active") == Some(&Value::Bool(true)) }
        })
        .collect()
}

pub(crate) fn tab_id(input: &Value) -> Option<i64> {
    match input.get("tabId") {
        Some(Value::Num(n)) => n.parse::<f64>().ok().map(|n| n as i64),
        _ => None,
    }
}

fn wants_chrome(input: &Value) -> bool {
    input.get("browser").and_then(Value::as_str) == Some("chrome")
}

struct Info {
    hello: Vec<(String, Value)>,
}

/// Sends the agent's browser commands to KesherAI's own pane or to the user's browser.
pub struct Bridge {
    pane: Option<Box<dyn Pane>>,
    link: Arc<Mutex<Link>>,
    info: Info,
    ext_cdp: bool,
    chrome_tabs: Vec<(i64, Page)>,
    pane_tabs: Vec<(i64, Page)>,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) watch: Arc<Watch>,
    /// What the browser tools did.
    pub log: BrowserLog,
    /// The last page read per browser and tab: ref → what it is.
    pub(crate) labels: HashMap<String, Vec<(String, String)>>,
    /// The user's setting: `pane`, `chrome` or `auto`.
    pub preferred: String,
    driving: Option<i64>,
    last_chrome_tab: Option<i64>,
    /// How many Stops the tabs were already released for.
    released: u64,
}

impl Bridge {
    /// A bridge with nothing connected.
    pub fn new(clock: Arc<dyn Clock>, ids: CommandIds) -> Bridge {
        let watch = Arc::new(Watch::new(Arc::default(), clock.clone()));
        Bridge {
            pane: None,
            link: Arc::new(Mutex::new(Link { ids: Some(ids), ..Link::default() })),
            info: Info { hello: Vec::new() },
            ext_cdp: false,
            chrome_tabs: Vec::new(),
            pane_tabs: Vec::new(),
            clock,
            watch,
            log: BrowserLog::default(),
            labels: HashMap::new(),
            preferred: "auto".into(),
            driving: None,
            last_chrome_tab: None,
            released: 0,
        }
    }

    /// The user's switches, for another thread to press while a call runs.
    pub fn switches(&self) -> Arc<Switches> {
        self.watch.switches.clone()
    }

    pub(crate) fn note(&mut self, tool: &str, ok: bool, site: Option<String>, target: Option<String>, note: Option<String>) {
        let now = self.clock.now();
        self.log.add(BrowserAction { at: now, tool: tool.into(), site, target, ok, note }, now);
    }

    /// Stop: ends every browser command and refuses new ones for 10 seconds.
    pub fn stop(&mut self) {
        self.watch.switches.stop(self.clock.now());
        self.release();
    }

    /// Lets go of the user's Chrome after a Stop, so its "debugging" bar goes away too.
    fn release(&mut self) {
        let stops = self.watch.switches.stops();
        if stops == self.released {
            return;
        }
        self.released = stops;
        let mut link = locked(&self.link);
        if link.socket.is_some() && !self.chrome_tabs.is_empty() {
            link.command("cdp-detach-all", Value::Obj(Vec::new()));
            link.events.clear();
            self.chrome_tabs.clear();
        }
        drop(link);
        self.note("stop", true, None, None, Some("Stopped by the user".into()));
    }

    /// Pause or resume.
    pub fn set_paused(&mut self, on: bool) {
        if self.watch.switches.set_paused(on) {
            let (tool, note) = if on { ("pause", "Paused by the user") } else { ("resume", "Resumed by the user") };
            self.note(tool, true, None, None, Some(note.into()));
        }
    }

    /// Take over the pane, or give it back.
    pub fn set_take_over(&mut self, on: bool) {
        if self.watch.switches.set_taken(on) {
            let (tool, note) = if on { ("takeover", "The user took over") } else { ("giveback", "The user gave back") };
            self.note(tool, true, None, None, Some(note.into()));
        }
    }

    /// Waits while the user has the pane; `true` when it had to wait.
    pub(crate) fn wait_for_give_back(&mut self, abort: Option<&Abort>) -> Result<bool, String> {
        if !self.watch.switches.taken() {
            return Ok(false);
        }
        let stops = self.watch.switches.stops();
        while self.watch.switches.taken() {
            if abort.is_some_and(|a| a.load(std::sync::atomic::Ordering::Relaxed)) {
                return Err("Stopped.".into());
            }
            self.clock.sleep(10);
        }
        // Given back through the shared switches while this waited (a Stop releases without a "gave back").
        if stops == self.watch.switches.stops() {
            self.note("giveback", true, None, None, Some("The user gave back".into()));
        }
        Ok(true)
    }

    /// The owner's phone started or ended driving a pane tab: that tab is refused to the model.
    pub fn set_driving(&mut self, tab: Option<i64>) {
        self.driving = tab;
    }

    /// A tab of the pane got its debugger.
    pub fn attach_cdp_tab(&mut self, tab: i64, t: Box<dyn Cdp>) {
        self.detach_cdp_tab(tab);
        let mut page = Page::new(t, self.clock.clone(), self.watch.clone());
        page.enable();
        self.pane_tabs.push((tab, page));
    }

    /// A tab closed, or its debugger was taken.
    pub fn detach_cdp_tab(&mut self, tab: i64) {
        self.pane_tabs.retain(|(id, _)| *id != tab);
    }

    /// The desktop app's pane; `None` removes it.
    pub fn attach_pane(&mut self, pane: Option<Box<dyn Pane>>) {
        self.pane = pane;
    }

    /// Takes a new connection from the extension, replacing an older one.
    pub fn attach(&mut self, socket: Box<dyn ExtensionSocket>, hello: &Value) {
        let field = |k: &str| hello.get(k).and_then(Value::as_str);
        self.ext_cdp = extension_has_cdp(field("browser"), field("version"), field("features"));
        let mut link = locked(&self.link);
        if let Some(mut old) = link.socket.replace(socket) {
            old.close();
        }
        link.events.clear();
        link.detached.clear();
        drop(link);
        self.chrome_tabs.clear();
        let mut info: Vec<(String, Value)> = match hello {
            Value::Obj(m) => m.iter().filter(|(k, _)| k != "features" && k != "since").cloned().collect(),
            _ => Vec::new(),
        };
        info.push(("since".into(), num(self.clock.now())));
        self.info.hello = info;
    }

    /// Reads what the extension sent; call it when data arrives.
    pub fn pump(&mut self) {
        locked(&self.link).drain();
        self.settle_link();
        for (_, page) in self.chrome_tabs.iter_mut().chain(self.pane_tabs.iter_mut()) {
            page.pump();
        }
    }

    /// Applies what the link noted: detached tabs and a closed socket.
    fn settle_link(&mut self) {
        let (closed, detached): (bool, Vec<(i64, bool)>) = {
            let mut link = locked(&self.link);
            (link.socket.is_none(), link.detached.drain(..).collect())
        };
        for (tab, by_user) in detached {
            self.chrome_tabs.retain(|(id, _)| *id != tab);
            if by_user {
                self.stop();
            }
        }
        if closed {
            self.info.hello.clear();
            self.ext_cdp = false;
            self.chrome_tabs.clear();
            locked(&self.link).events.clear();
        }
        self.release();
    }

    fn has_socket(&self) -> bool {
        locked(&self.link).socket.is_some()
    }

    /// Whether the pane, and an extension, are there.
    pub(crate) fn connected(&self) -> (bool, bool) {
        (self.pane.is_some(), self.has_socket())
    }

    /// Whether the extension can drive tabs over CDP.
    pub(crate) fn extension_cdp(&self) -> bool {
        self.ext_cdp && self.has_socket()
    }

    /// What is connected.
    pub fn status(&self) -> Value {
        let (pane, extension) = self.connected();
        let mut out = vec![("connected".to_string(), Value::Bool(pane || extension))];
        out.extend(self.info.hello.clone());
        out.extend([("pane".to_string(), Value::Bool(pane)), ("extension".into(), Value::Bool(extension)), ("extensionCdp".into(), Value::Bool(self.extension_cdp()))]);
        Value::Obj(out)
    }

    /// Which browser a call goes to: `pane` unless the user's own was asked for (or there is no pane).
    pub fn target(&self, input: &Value) -> &'static str {
        if self.pane.is_some() && (!wants_chrome(input) || !self.has_socket()) {
            "pane"
        } else {
            "chrome"
        }
    }

    pub(crate) fn can_cdp(&self, input: &Value) -> bool {
        if self.target(input) == "pane" {
            self.pane.is_some()
        } else {
            self.extension_cdp()
        }
    }

    /// A command for the pane itself (its tabs, a picture, a tap), for the phone's view of it: no Stop gate.
    pub fn pane_call(&mut self, action: &str, args: Value) -> Result<Value, String> {
        let pane = self.pane.as_mut().ok_or("KesherAI's browser is part of the desktop app: open KesherAI on the computer.")?;
        pane.call(action, args, pane_limit(action))
    }

    /// Runs one command for the model in the pane or in the user's browser.
    pub fn call(&mut self, action: &str, args: Value, abort: Option<&Abort>) -> Result<Value, String> {
        if self.target(&args) == "pane" {
            if self.driving.is_some() && tab_id(&args) == self.driving {
                return Err(USER_DRIVING_MESSAGE.into());
            }
            let rest = match args {
                Value::Obj(m) => Value::Obj(m.into_iter().filter(|(k, _)| k != "browser").collect()),
                other => other,
            };
            let limit = pane_limit(action);
            self.watch.begin(action, limit, abort.cloned())?;
            let result = match self.pane.as_mut() {
                Some(pane) => pane.call(action, rest, limit),
                None => Err(DISCONNECTED.into()),
            };
            let result = self.watch.finish(result);
            self.release();
            return result;
        }
        if !self.has_socket() {
            return Err("The KesherAI browser extension is not connected. Install it from Settings → Browser, and keep the browser open.".into());
        }
        self.guarded_ext(action, action, args, 60_000.0, abort)
    }

    fn guarded_ext(&mut self, label: &str, action: &str, args: Value, ms: f64, abort: Option<&Abort>) -> Result<Value, String> {
        self.watch.begin(label, ms, abort.cloned())?;
        let result = send_ext(&self.link, &*self.clock, &self.watch, action, args);
        let result = self.watch.finish(result);
        self.settle_link();
        result
    }

    /// The pane's tab a call means: its `tabId`, or the one in front.
    fn pane_tab_id(&mut self, input: &Value, abort: Option<&Abort>) -> Result<i64, String> {
        if let Some(id) = tab_id(input) {
            return Ok(id);
        }
        let tabs = tabs_of(&self.call("tabs", Value::Obj(Vec::new()), abort)?);
        tabs.iter().find(|t| t.active).map(|t| t.id).ok_or_else(|| "No tab is open in KesherAI's browser: open one with browser_open.".into())
    }

    /// The tab a CDP call means, in its browser.
    pub(crate) fn cdp_tab_id(&mut self, input: &Value, abort: Option<&Abort>) -> Result<i64, String> {
        if self.target(input) == "pane" {
            return self.pane_tab_id(input, abort);
        }
        if let Some(id) = tab_id(input) {
            return Ok(id);
        }
        let tabs = tabs_of(&self.call("tabs", obj([("browser", text("chrome"))]), abort)?);
        tabs.iter().find(|t| t.active).map(|t| t.id).ok_or_else(|| "No tab is open in the user's browser.".into())
    }

    /// Runs CDP steps on a tab, with the same time limit, abort and Stop as every browser command.
    pub fn with_cdp<T>(&mut self, input: &Value, abort: Option<&Abort>, f: impl FnOnce(&mut Page, i64) -> Result<T, Failed>) -> Result<T, Failed> {
        let chrome = self.target(input) == "chrome";
        let tab = if chrome {
            if !self.extension_cdp() {
                let firefox = self.info.hello.iter().any(|(k, v)| k == "browser" && v.as_str().is_some_and(|b| b.to_lowercase().contains("firefox")));
                return Err(if firefox {
                    "Firefox has no debugger for extensions: use browser_read, browser_click and browser_type (number refs) there."
                } else {
                    "The KesherAI extension in the user's browser is older than 0.3.0: ask the user to update it (Settings → Browser). Until then use browser_read, browser_click and browser_type there."
                }
                .into());
            }
            let tab = self.cdp_tab_id(input, abort)?;
            if !self.chrome_tabs.iter().any(|(id, _)| *id == tab) {
                // The first step on this tab: the extension may ask the user for the debugger and the site.
                self.guarded_ext("attach", "cdp-attach", obj([("tabId", num(tab as f64))]), 150_000.0, abort)?;
                locked(&self.link).events.insert(tab, VecDeque::new());
                let transport = ExtensionTab { link: self.link.clone(), clock: self.clock.clone(), watch: self.watch.clone(), tab };
                let mut page = Page::new(Box::new(transport), self.clock.clone(), self.watch.clone());
                self.watch.begin("cdp", 60_000.0, abort.cloned())?;
                page.enable();
                self.watch.finish(Ok(()))?;
                self.chrome_tabs.push((tab, page));
            }
            self.last_chrome_tab = Some(tab);
            tab
        } else {
            if self.pane.is_none() {
                return Err("This tool needs KesherAI's own browser, which runs in the desktop app.".into());
            }
            let tab = self.pane_tab_id(input, abort)?;
            if Some(tab) == self.driving {
                return Err(USER_DRIVING_MESSAGE.into());
            }
            if !self.pane_tabs.iter().any(|(id, _)| *id == tab) {
                return Err("KesherAI cannot inspect this tab now (are its developer tools open? close them and try again).".into());
            }
            tab
        };
        let tabs = if chrome { &mut self.chrome_tabs } else { &mut self.pane_tabs };
        let Some((_, page)) = tabs.iter_mut().find(|(id, _)| *id == tab) else { return Err("The browser extension disconnected.".into()) };
        self.watch.begin("cdp", 60_000.0, abort.cloned())?;
        page.pump();
        let result = f(page, tab);
        let checked = self.watch.finish(Ok(()));
        self.settle_link();
        checked?;
        result
    }

    /// Brings a tab to the front.
    pub fn front_tab(&mut self, input: &Value, abort: Option<&Abort>) -> Result<i64, String> {
        let id = self.cdp_tab_id(input, abort)?;
        if self.target(input) == "pane" {
            // Stricter than the TypeScript: not after Stop or while paused.
            self.watch.switches.gate(self.clock.now())?;
            self.pane_call("pane-select", obj([("id", num(id as f64))]))?;
        } else {
            self.guarded_ext("front", "front", obj([("tabId", num(id as f64))]), 60_000.0, abort)?;
        }
        Ok(id)
    }

    /// Closes a tab.
    pub fn close_tab(&mut self, input: &Value, abort: Option<&Abort>) -> Result<i64, String> {
        let id = self.cdp_tab_id(input, abort)?;
        if self.target(input) == "pane" {
            self.watch.switches.gate(self.clock.now())?;
            self.pane_call("pane-close", obj([("id", num(id as f64))]))?;
        } else {
            self.guarded_ext("close", "close", obj([("tabId", num(id as f64))]), 60_000.0, abort)?;
        }
        Ok(id)
    }

    /// What a ref of a tab is, from its last snapshot.
    pub fn cdp_label(&self, tab: i64, at: &str, browser: &str) -> Option<String> {
        let tabs = if browser == "chrome" { &self.chrome_tabs } else { &self.pane_tabs };
        tabs.iter().find(|(id, _)| *id == tab).and_then(|(_, p)| p.label(at)).map(str::to_string)
    }

    /// The site of the user's Chrome tab KesherAI drives now.
    pub fn chrome_driving(&self) -> Option<String> {
        let tab = self.last_chrome_tab?;
        self.chrome_tabs.iter().any(|(id, _)| *id == tab).then(|| "chrome".to_string())
    }

    /// A small picture of that tab, its address and title, for the phone's live view.
    pub fn chrome_peek(&mut self, max_width: f64) -> Option<(Vec<u8>, String, String)> {
        let tab = self.last_chrome_tab?;
        let (_, page) = self.chrome_tabs.iter_mut().find(|(id, _)| *id == tab)?;
        self.watch.begin("cdp", 4000.0, None).ok()?;
        let shot = page.peek(max_width.clamp(320.0, 1280.0)).and_then(|jpg| Ok((jpg, page.whereabouts()?)));
        let checked = self.watch.finish(Ok(()));
        self.settle_link();
        let (jpg, (url, title)) = shot.ok().filter(|_| checked.is_ok())?;
        Some((jpg, redact_url(&url), js::head(&title, 200).to_string()))
    }

    pub(crate) fn site_of(url: &str) -> Option<String> {
        host_of(url).map(|h| format!("site:{h}"))
    }
}
