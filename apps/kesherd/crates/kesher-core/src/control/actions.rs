//! The computer tools (`computer.ts`, MC3.5): what the model may do on the screen, with every check in
//! front of each input. The screen, the UI Automation worker and the app around them are traits; nothing here touches a
//! real mouse or keyboard, and nothing calls this yet. Change it with the TypeScript.
//! `tests/computer_actions.rs` replays the recording.
//!
//! Stricter than the TypeScript: a Stop, a pause or the switch going off is looked at again before each pointer step and
//! before each input; a batch takes no closing picture when the gate is closed; `computer_use_app` needs the switch on;
//! `computer_find` answers only from a window the tree tool would read.

use super::computer::{eased_path, WindowRect};
use super::gate;
use super::specs::SPECS;
use super::trail::Trail;
use crate::browser::Clock;
use crate::browser_safety::PAUSED_MESSAGE;
use crate::computer_safety::{
    app_kind, deletes_files, is_own_app, is_secure_window, is_sensitive_window, is_system_settings, uia_verdict, Action, AppKind, Target, Verdict,
};
use crate::displays::{monitor_of_window, DisplayInfo, Rect};
use crate::engines::vision::best_name_match;
use crate::js_coerce;
use crate::takeover::{is_final_title, is_sensitive_title};
use crate::websocket::base64;
use kesher_base::js;
use kesher_base::json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};

/// The actions in a row after which the model must ask before going on.
pub const MAX_ACTIONS_PER_TURN: u32 = 15;
const STOP_MS: f64 = 10_000.0;
const OFF: &str = "Computer control is off. The user can turn it on in Settings → Computer control.";
const STOPPED: &str = "The user pressed Stop. Do not continue controlling the computer; tell the user what you were doing.";
const ASK_APP: &str = "First ask the user which app you may use: call computer_use_app with its name.";

/// A picture of the screen.
#[derive(Debug, Clone, Default)]
pub struct Shot {
    /// The PNG.
    pub png: Vec<u8>,
    /// Picture pixels per desktop pixel.
    pub scale: f64,
    /// The picture's width.
    pub width: f64,
    /// The picture's height.
    pub height: f64,
    /// The desktop's left edge.
    pub left: f64,
    /// The desktop's top edge.
    pub top: f64,
}

/// A point of the desktop.
pub type Point = (f64, f64);
/// Where the pointer is, and the milliseconds since the last input, when they can be read.
pub type InputSample = (Option<Point>, Option<f64>);
/// Ways the pointer went: each its kind and points.
pub type Ways = Vec<(&'static str, Vec<Point>)>;

/// The window in front.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Foreground {
    /// Its process name.
    pub app: String,
    /// Its title.
    pub title: String,
}

/// What not every computer can do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Extra {
    /// A part of the screen, larger.
    Zoom,
    /// Dragging.
    Drag,
    /// Bringing an app to the front.
    Activate,
    /// Reading where the pointer is.
    Cursor,
    /// Reading the pointer and the time since the last input.
    InputState,
}

/// The operating system's screen, mouse and keyboard.
pub trait Screen: Send {
    /// Whether it can do this.
    fn has(&self, extra: Extra) -> bool;
    /// The whole desktop, at most this wide.
    fn screenshot(&mut self, max_width: f64) -> Result<Shot, String>;
    /// A part of the desktop: the PNG and its size.
    fn zoom(&mut self, x: f64, y: f64, w: f64, h: f64, max_width: f64) -> Result<(Vec<u8>, f64, f64), String>;
    /// Press at one point, let go at another.
    fn drag(&mut self, from: (f64, f64), to: (f64, f64)) -> Result<(), String>;
    /// Brings an app to the front or starts it; false when it could not.
    fn activate(&mut self, app: &str) -> Result<bool, String>;
    /// The window in front.
    fn foreground(&mut self) -> Result<Foreground, String>;
    /// Where the window in front is.
    fn foreground_rect(&mut self) -> Result<Option<WindowRect>, String>;
    /// Where the pointer is.
    fn cursor(&mut self) -> Result<Option<(f64, f64)>, String>;
    /// The pointer, and the milliseconds since the last input.
    fn input_state(&mut self) -> Result<InputSample, String>;
    /// Click at a point.
    fn click(&mut self, x: f64, y: f64, right: bool, double: bool) -> Result<(), String>;
    /// Move the pointer.
    fn move_to(&mut self, x: f64, y: f64) -> Result<(), String>;
    /// Type text.
    fn type_text(&mut self, text: &str) -> Result<(), String>;
    /// Press a combination.
    fn key(&mut self, combo: &str) -> Result<(), String>;
    /// Scroll at a point, positive down.
    fn scroll(&mut self, x: f64, y: f64, amount: f64) -> Result<(), String>;
}

/// The UI Automation worker.
pub trait Uia: Send {
    /// Runs one operation. The adapter bounds a call that names no limit.
    fn call(&mut self, op: &str, args: Value, timeout_ms: Option<u64>) -> Result<Value, String>;
    /// Ends the worker.
    fn kill(&mut self, reason: &str);
    /// Whether it runs.
    fn running(&self) -> bool;
}

/// A vision model's look at a picture.
#[derive(Debug, Clone)]
pub struct Grounded {
    /// The words for the model.
    pub output: String,
    /// Whether it found the thing.
    pub found: bool,
    /// The model's name.
    pub model: String,
    /// Why not.
    pub why: Option<String>,
}

/// What to install when there is no vision model.
#[derive(Debug, Clone)]
pub struct MissingModel {
    /// The button's id.
    pub install_id: String,
    /// Its name.
    pub name: String,
    /// Its download size.
    pub size_gb: f64,
    /// Where it is saved.
    pub place: String,
}

/// What tells the person's input from the agent's own (`human-yield.ts`; its port is a task of its own, so only what
/// the tools need of it is here). All times are in milliseconds.
pub trait Person: Send {
    /// The agent put the pointer here.
    fn agent_moved(&mut self, x: f64, y: f64, now: f64);
    /// The agent typed or pressed.
    fn agent_keys(&mut self, now: f64);
    /// Whether a key combination holds Esc.
    fn has_esc(&self, combo: &str) -> bool;
    /// The agent is about to press Esc.
    fn esc_coming(&mut self, now: f64);
    /// How long to wait after that, so the desktop's shortcut lets it through.
    fn esc_lead_ms(&self) -> u64;
    /// Whether an Esc seen now is the agent's own.
    fn esc_pass(&self, now: f64) -> bool;
    /// Whether the agent acted lately.
    fn acting(&self, now: f64) -> bool;
    /// The person gave the computer back.
    fn resume(&mut self, now: f64);
    /// Whether a sample taken at `at` shows the person's hand.
    fn human_active(&mut self, sample: InputSample, at: f64, now: f64) -> bool;
}

/// The app around the computer tools.
pub trait Host: Send {
    /// Whether computer control is switched on.
    fn enabled(&self) -> bool;
    /// Stop these chats.
    fn on_stop(&mut self, chats: &[String]);
    /// When the browser's Stop was pressed (0: never).
    fn peer_stopped_at(&self) -> f64 {
        0.0
    }
    /// Stop the browser too.
    fn peer_stop(&mut self) {}
    /// Whether the person paused agent control.
    fn paused(&self) -> bool {
        false
    }
    /// The monitors.
    fn monitors(&self) -> Vec<DisplayInfo> {
        Vec::new()
    }
    /// Whether a vision model can be asked.
    fn has_vision(&self) -> bool {
        false
    }
    /// What to install when none can.
    fn missing_model(&self) -> Option<MissingModel> {
        None
    }
    /// Asks the vision model where a thing is.
    fn ground(&mut self, _picture: &Shot, _query: &str) -> Result<Grounded, String> {
        Err("No vision model.".into())
    }
}

/// Stop from another thread: the shortcut or the button, while a tool runs.
#[derive(Debug, Clone, Default)]
pub struct Halt(Arc<Mutex<f64>>);

impl Halt {
    /// Stop was pressed at this time.
    pub fn stop(&self, now: f64) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = now;
    }

    /// When Stop was last pressed (0: never).
    pub fn stopped_at(&self) -> f64 {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// One thing that was done.
#[derive(Debug, Clone)]
pub struct Entry {
    /// When, in milliseconds.
    pub at: f64,
    /// The chat.
    pub chat: String,
    /// What.
    pub action: String,
    /// In which app.
    pub app: String,
    /// Whether it worked.
    pub ok: bool,
    /// Why not.
    pub note: Option<String>,
}

#[derive(Debug, Clone, Copy)]
struct Step {
    n: u32,
    at: f64,
    last: Option<(f64, f64)>,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct View {
    pub(super) scale: f64,
    pub(super) left: f64,
    pub(super) top: f64,
    pub(super) width: f64,
    pub(super) height: f64,
}

enum Input {
    Click { at: (f64, f64), right: bool, double: bool },
    Type(String),
    Key(String),
    Scroll { at: (f64, f64), amount: f64 },
    Drag { from: (f64, f64), to: (f64, f64) },
}

#[derive(Clone, Copy, PartialEq)]
enum Need {
    Click,
    Type,
}

/// The computer tools of every chat.
pub struct Computer {
    pub(super) host: Box<dyn Host>,
    pub(super) screen: Box<dyn Screen>,
    pub(super) uia: Option<Box<dyn Uia>>,
    pub(super) clock: Arc<dyn Clock>,
    halt: Halt,
    human: Box<dyn Person>,
    trail: Trail,
    steps: HashMap<String, Step>,
    allowed: HashMap<String, HashSet<String>>,
    pub(super) views: HashMap<String, View>,
    log: Vec<Entry>,
    last_action_at: f64,
    last_app: String,
    pub(super) front: HashMap<String, Foreground>,
    /// By chat, then ref: the control and its window.
    pub(super) refs: HashMap<String, HashMap<String, (Value, Value)>>,
    last_watch: f64,
    last_shot: Option<Vec<u8>>,
}

/// `Math.round`: halves go up.
pub(super) fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `String(input.key ?? "")`.
pub(super) fn text_of(input: &Value, key: &str) -> String {
    match input.get(key) {
        None | Some(Value::Null) => String::new(),
        Some(v) => js_coerce::string(v),
    }
}

/// `${input.key}` in a template.
pub(super) fn shown(input: &Value, key: &str) -> String {
    input.get(key).map_or_else(|| "undefined".into(), js_coerce::string)
}

/// `Number(input.key)`.
pub(super) fn number_of(input: &Value, key: &str) -> f64 {
    input.get(key).map_or(f64::NAN, js_coerce::number)
}

/// `Number(input.key) || other`.
pub(super) fn number_or(input: &Value, key: &str, other: f64) -> f64 {
    let n = number_of(input, key);
    if n == 0.0 || n.is_nan() {
        other
    } else {
        n
    }
}

/// A number in a sentence.
pub(super) fn say(x: f64) -> String {
    Value::number(x).write()
}

pub(super) fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

pub(super) fn str_value(s: impl Into<String>) -> Value {
    Value::Str(s.into())
}

pub(super) fn output(text: impl Into<String>) -> Value {
    obj(vec![("output", str_value(text))])
}

pub(super) fn images(png: &[u8]) -> Value {
    Value::Arr(vec![obj(vec![("mimeType", str_value("image/png")), ("data", str_value(base64(png)))])])
}

/// An app's name as it is kept in the allowed list.
pub(super) fn app_key(name: &str) -> String {
    bare(name).to_lowercase()
}

fn bare(name: &str) -> &str {
    let cut = name.len().checked_sub(4).filter(|at| name.get(*at..).is_some_and(|end| end.eq_ignore_ascii_case(".exe")));
    cut.map_or(name, |at| &name[..at])
}

fn kind_word(kind: AppKind) -> &'static str {
    match kind {
        AppKind::Full => "full",
        AppKind::ViewOnly => "view-only",
        AppKind::ClickOnly => "click-only",
    }
}

fn need_of_keys(keys: &str) -> Need {
    let moves = ["up", "down", "left", "right", "tab", "esc", "escape", "pageup", "pagedown", "home", "end"];
    if moves.iter().any(|m| keys.eq_ignore_ascii_case(m)) {
        Need::Click
    } else {
        Need::Type
    }
}

/// The facts of one call for the card (`control-gate.ts`). `monitor`, `peek`, `present`, `human` and `crop` are asked
/// for only when needed.
#[derive(Debug, Clone, Default)]
pub struct Facts {
    /// The app.
    pub app: Option<String>,
    /// Its window.
    pub window: Option<String>,
    /// The control, e.g. `Button "Save"`.
    pub target: Option<String>,
    /// The user already let this chat use the app.
    pub granted: bool,
    /// For typing: how many characters.
    pub typed_chars: Option<u64>,
    /// Whether the control can be looked for again.
    pub can_check_present: bool,
    /// Whether there is a picture of the target.
    pub can_crop: bool,
    start_app: String,
    present: Option<(Value, String, String)>,
    crop: Option<[f64; 4]>,
}

impl Facts {
    /// What the gate reads.
    pub fn gate_target(&self) -> gate::Target {
        gate::Target {
            app: self.app.clone(),
            window: self.window.clone(),
            target: self.target.clone(),
            granted: self.granted,
            typed_chars: self.typed_chars,
            ..gate::Target::default()
        }
    }
}

impl Computer {
    /// The tools over this screen. Without a UI Automation worker, its tools are not offered.
    pub fn new(host: Box<dyn Host>, screen: Box<dyn Screen>, uia: Option<Box<dyn Uia>>, person: Box<dyn Person>, clock: Arc<dyn Clock>) -> Self {
        Self {
            host,
            screen,
            uia,
            clock,
            halt: Halt::default(),
            human: person,
            trail: Trail::default(),
            steps: HashMap::new(),
            allowed: HashMap::new(),
            views: HashMap::new(),
            log: Vec::new(),
            last_action_at: 0.0,
            last_app: String::new(),
            front: HashMap::new(),
            refs: HashMap::new(),
            last_watch: 0.0,
            last_shot: None,
        }
    }

    /// The handle that stops a running tool from another thread.
    pub fn halt(&self) -> Halt {
        self.halt.clone()
    }

    /// The tools offered now: name, risk, description and input shape. None while control is off.
    pub fn tools(&self) -> Vec<Value> {
        if !self.host.enabled() {
            return Vec::new();
        }
        let base = ["computer_use_app", "computer_screenshot", "computer_click", "computer_type", "computer_key", "computer_scroll", "computer_open_app", "computer_zoom", "computer_batch", "computer_find"];
        SPECS
            .iter()
            .filter_map(|s| Value::parse(s))
            .filter(|s| self.uia.is_some() || s.get("name").and_then(Value::as_str).is_some_and(|n| base.contains(&n)))
            .collect()
    }

    /// The person wrote again: the count of actions in a row starts over.
    pub fn user_spoke(&mut self, chat: &str) {
        if let Some(step) = self.steps.get_mut(chat) {
            step.n = 0;
        }
    }

    /// The person let this chat use an app.
    pub fn allow(&mut self, chat: &str, app: &str) {
        self.allowed.entry(chat.to_string()).or_default().insert(app_key(app));
    }

    pub(super) fn allows(&self, chat: &str, app: &str) -> bool {
        self.allowed.get(chat).is_some_and(|set| set.contains(&app_key(app)))
    }

    pub(super) fn record(&mut self, chat: &str, action: impl Into<String>, app: &str, ok: bool, note: Option<String>) {
        let at = self.clock.now();
        self.log.push(Entry { at, chat: chat.to_string(), action: action.into(), app: app.to_string(), ok, note });
        if self.log.len() > 300 {
            self.log.drain(..self.log.len() - 300);
        }
        self.last_action_at = at;
        if !app.is_empty() {
            self.last_app = app.to_string();
        }
    }

    /// The last actions, newest last.
    pub fn log(&self) -> &[Entry] {
        &self.log[self.log.len().saturating_sub(30)..]
    }

    /// The switch, whether it acted just now, the last app, the log and the worker.
    pub fn status(&self) -> Value {
        let log = self
            .log()
            .iter()
            .map(|e| {
                let mut fields = vec![
                    ("at", Value::number(e.at)),
                    ("conversationId", str_value(&*e.chat)),
                    ("action", str_value(&*e.action)),
                    ("app", str_value(&*e.app)),
                    ("ok", Value::Bool(e.ok)),
                ];
                if let Some(note) = &e.note {
                    fields.push(("note", str_value(&**note)));
                }
                obj(fields)
            })
            .collect();
        let uia = self.uia.as_ref().map_or("none", |u| if u.running() { "running" } else { "idle" });
        obj(vec![
            ("enabled", Value::Bool(self.host.enabled())),
            ("active", Value::Bool(self.clock.now() - self.last_action_at < 15_000.0)),
            ("app", str_value(&*self.last_app)),
            ("log", Value::Arr(log)),
            ("uia", str_value(uia)),
        ])
    }

    fn stopped_at(&self) -> f64 {
        self.halt.stopped_at()
    }

    /// Whether the desktop's Esc should be listened for, and whether one seen now is the agent's own.
    pub fn esc_state(&self) -> (bool, bool) {
        let now = self.clock.now();
        let acted = now - self.last_action_at < 15_000.0 && self.last_action_at - self.stopped_at() > 1000.0;
        (acted, self.human.esc_pass(now))
    }

    /// Esc was pressed on the desktop: stops, unless the agent pressed it.
    pub fn esc_stop(&mut self) -> bool {
        if self.human.esc_pass(self.clock.now()) {
            return false;
        }
        self.stop(true);
        true
    }

    /// Stop: ends the worker, stops the browser too when `shared`, and stops the chats that acted in the last 10 minutes.
    pub fn stop(&mut self, shared: bool) {
        let now = self.clock.now();
        self.halt.stop(now);
        if let Some(uia) = &mut self.uia {
            uia.kill("The user pressed Stop.");
        }
        if shared {
            self.host.peer_stop();
        }
        let mut chats: Vec<String> = Vec::new();
        for e in self.log.iter().filter(|e| now - e.at < 600_000.0) {
            if !chats.contains(&e.chat) {
                chats.push(e.chat.clone());
            }
        }
        self.host.on_stop(&chats);
        self.record("-", "stop", "", true, Some("Stopped by the user".into()));
    }

    /// The person gave the computer back.
    pub fn human_resume(&mut self) {
        let now = self.clock.now();
        self.human.resume(now);
    }

    /// Whether the person used the mouse or keyboard since the agent's last input.
    pub fn human_active(&mut self) -> bool {
        let at = self.clock.now();
        if !self.human.acting(at) {
            return false;
        }
        let (cursor, idle) = if self.screen.has(Extra::InputState) {
            match self.screen.input_state() {
                Ok(sample) => sample,
                Err(_) => return false,
            }
        } else {
            (self.read_cursor(), None)
        };
        let now = self.clock.now();
        self.human.human_active((cursor, idle), at, now)
    }

    fn read_cursor(&mut self) -> Option<(f64, f64)> {
        if !self.screen.has(Extra::Cursor) {
            return None;
        }
        self.screen.cursor().ok().flatten()
    }

    /// The ways the pointer went after `after`, for the app to draw: the last number, then kind and points.
    pub fn trail(&self, after: u64) -> (u64, Ways) {
        let (seq, paths) = self.trail.since(after, self.clock.now());
        (seq, paths.into_iter().map(|p| (p.kind, p.points.clone())).collect())
    }

    /// A picture for the person watching; one taken at most each 400 ms.
    pub fn watch(&mut self, max_width: f64) -> Result<Vec<u8>, String> {
        if !self.host.enabled() {
            return Err("Computer control is off.".into());
        }
        let now = self.clock.now();
        if now - self.last_watch < 400.0 {
            return match &self.last_shot {
                Some(png) => Ok(png.clone()),
                None => Ok(self.screen.screenshot(max_width)?.png),
            };
        }
        self.last_watch = now;
        let png = self.screen.screenshot(max_width.clamp(320.0, 1600.0))?.png;
        self.last_shot = Some(png.clone());
        Ok(png)
    }

    /// The window in front; empty when it cannot be read.
    pub fn foreground_now(&mut self) -> Foreground {
        self.screen.foreground().unwrap_or_default()
    }

    /// The switch, Stop and pause, with no side effect.
    fn still_open(&self) -> Result<(), String> {
        if !self.host.enabled() {
            return Err(OFF.into());
        }
        if self.clock.now() - self.stopped_at().max(self.host.peer_stopped_at()) < STOP_MS {
            return Err(STOPPED.into());
        }
        if self.host.paused() {
            return Err(PAUSED_MESSAGE.into());
        }
        Ok(())
    }

    pub(super) fn gate(&mut self, chat: &str) -> Result<(), String> {
        if let Err(why) = self.still_open() {
            // The browser's Stop reaches the worker here.
            if why == STOPPED && self.host.peer_stopped_at() > self.stopped_at() {
                if let Some(uia) = &mut self.uia {
                    uia.kill("The user pressed Stop.");
                }
            }
            return Err(why);
        }
        if self.allowed.get(chat).is_none_or(HashSet::is_empty) {
            return Err(ASK_APP.into());
        }
        Ok(())
    }

    /// The gate, then what may be done in the window in front.
    pub(super) fn check(&mut self, chat: &str, typing: bool) -> Result<Foreground, String> {
        self.gate(chat)?;
        let fg = self.screen.foreground()?;
        self.front.insert(chat.to_string(), fg.clone());
        let Foreground { app, title } = &fg;
        let kind = app_kind(app);
        if is_secure_window(app, title) {
            let what = if title.is_empty() { app } else { title };
            return Err(format!("\"{what}\" is a Windows security or sign-in window. KesherAI never touches it: ask the user to answer it."));
        }
        if is_system_settings(app, title) {
            return Err(format!("{app} (\"{title}\") holds system or security settings. KesherAI never changes them: tell the user what to change."));
        }
        if is_own_app(app) {
            return Err("KesherAI itself is in front: the model never clicks or types in it (its approvals are the user's). Bring the app you work in to the front.".into());
        }
        if kind == AppKind::ViewOnly {
            return Err(format!("{app} is a web browser: KesherAI only looks at browsers, it does not click or type in them. Use the web tools (web_fetch, web_search), or ask the user."));
        }
        if typing && kind == AppKind::ClickOnly {
            return Err(format!("{app} is a terminal or file manager: typing there is not allowed. Run commands with run_command (the user sees and approves them)."));
        }
        if typing && is_sensitive_window(title) {
            return Err(format!("The window \"{title}\" looks like a password, sign-in or payment screen. KesherAI never types there: ask the user to do this part."));
        }
        if !self.allows(chat, app) {
            let name = if app.is_empty() { "unknown" } else { app };
            return Err(format!("The app in front is {name} (\"{title}\"), which the user has not allowed. Call computer_use_app for it, or bring an allowed app to the front."));
        }
        Ok(fg)
    }

    pub(super) fn view(&self, chat: &str) -> View {
        self.views.get(chat).copied().unwrap_or(View { scale: 1.0, left: 0.0, top: 0.0, width: 0.0, height: 0.0 })
    }

    /// A point of the last picture as a point of the desktop.
    pub(super) fn to_screen(&self, chat: &str, input: &Value, x: &str, y: &str) -> Result<(f64, f64), String> {
        let (x, y) = (number_of(input, x), number_of(input, y));
        if !x.is_finite() || !y.is_finite() {
            return Err("Give x and y in screenshot pixels (from the last computer_screenshot).".into());
        }
        let v = self.view(chat);
        if v.width == 0.0 || v.height == 0.0 {
            return Ok((round(x), round(y)));
        }
        if x < 0.0 || y < 0.0 || x > v.width || y > v.height {
            return Err(format!("({},{}) is outside the last screenshot ({}×{}).", say(x), say(y), say(v.width), say(v.height)));
        }
        let desk = |at: f64, from: f64, size: f64| round(from.max((from + size / v.scale).min(at / v.scale + from)));
        Ok((desk(x, v.left, v.width), desk(y, v.top, v.height)))
    }

    /// A point of the desktop in the last picture.
    pub(super) fn to_shot(&self, chat: &str, x: f64, y: f64) -> Option<(f64, f64)> {
        let v = self.view(chat);
        (v.width != 0.0).then_some(((x - v.left) * v.scale, (y - v.top) * v.scale))
    }

    fn shoot(&mut self, chat: &str) -> Result<(Shot, Foreground), String> {
        let shot = self.screen.screenshot(1280.0)?;
        self.views.insert(chat.to_string(), View { scale: shot.scale, left: shot.left, top: shot.top, width: shot.width, height: shot.height });
        let fg = self.screen.foreground().unwrap_or_default();
        if !fg.app.is_empty() {
            self.front.insert(chat.to_string(), fg.clone());
        }
        Ok((shot, fg))
    }

    fn move_pointer(&mut self, x: f64, y: f64) -> Result<(), String> {
        self.screen.move_to(x, y)?;
        let now = self.clock.now();
        self.human.agent_moved(x, y, now);
        Ok(())
    }

    fn send(&mut self, input: &Input) -> Result<(), String> {
        self.still_open()?;
        let moved = match input {
            Input::Click { at, right, double } => {
                self.screen.click(at.0, at.1, *right, *double)?;
                Some(*at)
            }
            Input::Scroll { at, amount } => {
                self.screen.scroll(at.0, at.1, *amount)?;
                Some(*at)
            }
            Input::Drag { from, to } => {
                self.screen.drag(*from, *to)?;
                Some(*to)
            }
            Input::Type(text) => {
                self.screen.type_text(text)?;
                None
            }
            Input::Key(combo) => {
                if self.human.has_esc(combo) {
                    let now = self.clock.now();
                    self.human.esc_coming(now);
                    self.clock.sleep(self.human.esc_lead_ms());
                    self.still_open()?;
                }
                self.screen.key(combo)?;
                None
            }
        };
        let now = self.clock.now();
        match moved {
            Some((x, y)) => self.human.agent_moved(x, y, now),
            None => self.human.agent_keys(now),
        }
        Ok(())
    }

    /// One action: checked, counted, the pointer drawn on its way, recorded.
    fn act(&mut self, chat: &str, name: &str, need: Need, in_batch: bool, describe: String, input: Input) -> Result<Value, String> {
        let mut app = String::new();
        let done = self.act_inner(chat, name, need, in_batch, &input, &mut app);
        match done {
            Ok(()) => {
                self.record(chat, &*describe, &app, true, None);
                self.clock.sleep(350);
                Ok(output(format!("Done: {describe} in {app}. Take a screenshot to see the result.")))
            }
            Err(why) => {
                self.record(chat, describe, &app, false, Some(why.clone()));
                Err(why)
            }
        }
    }

    fn act_inner(&mut self, chat: &str, name: &str, need: Need, in_batch: bool, input: &Input, app: &mut String) -> Result<(), String> {
        let fg = self.check(chat, need == Need::Type)?;
        app.clone_from(&fg.app);
        let presses = name != "scroll" && !(name == "key" && need == Need::Click);
        if in_batch && presses && (is_sensitive_title(Some(&fg.title)) || is_final_title(Some(&fg.title))) {
            return Err(format!(
                "The window \"{}\" looks like a sign-in, payment or final-step (confirm, delete, buy, submit) screen. A batch never clicks or presses keys there: ask the user to do this part, or use single computer_click steps.",
                fg.title
            ));
        }
        let now = self.clock.now();
        let step = self.steps.entry(chat.to_string()).or_insert(Step { n: 0, at: now, last: None });
        if now - step.at > 60_000.0 {
            step.n = 0;
        }
        if step.n >= MAX_ACTIONS_PER_TURN {
            step.n = 0;
            step.at = now;
            return Err(format!(
                "{MAX_ACTIONS_PER_TURN} actions in a row: stop and ask the user whether to continue. / בוצעו {MAX_ACTIONS_PER_TURN} פעולות ברצף: עצור ושאל את המשתמש אם להמשיך."
            ));
        }
        step.n += 1;
        step.at = now;
        let last = step.last;
        let to = match input {
            Input::Click { at, .. } => Some(*at),
            Input::Drag { from, .. } => Some(*from),
            _ => None,
        };
        if let Some(to) = to {
            if let Some(from) = self.read_cursor().or(last) {
                let mut way = vec![from];
                for (x, y) in eased_path(from, to, 5.0) {
                    self.still_open()?;
                    self.move_pointer(x, y)?;
                    way.push((x, y));
                    self.clock.sleep(16);
                }
                let now = self.clock.now();
                self.trail.add("move", way, now);
            }
            self.set_last(chat, to);
        }
        self.send(input)?;
        if let Input::Drag { from, to } = input {
            let now = self.clock.now();
            self.trail.add("drag", vec![*from, *to], now);
            self.set_last(chat, *to);
        }
        Ok(())
    }

    fn set_last(&mut self, chat: &str, at: (f64, f64)) {
        if let Some(step) = self.steps.get_mut(chat) {
            step.last = Some(at);
        }
    }

    /// One step of `computer_click`, `_type`, `_key`, `_scroll` or a batch.
    fn step(&mut self, chat: &str, kind: &str, input: &Value, in_batch: bool) -> Result<Value, String> {
        let double = input.get("double") == Some(&Value::Bool(true));
        let right = input.get("button").and_then(Value::as_str) == Some("right");
        let at = |me: &Self| me.to_screen(chat, input, "x", "y");
        let place = format!("{},{}", shown(input, "x"), shown(input, "y"));
        match kind {
            "click" => {
                let point = at(self)?;
                // A batch's description names no button.
                let which = if right && !in_batch { "right-" } else { "" };
                let describe = format!("{}{which}click at {place}", if double { "double-" } else { "" });
                self.act(chat, kind, Need::Click, in_batch, describe, Input::Click { at: point, right, double })
            }
            "type" => {
                let text = text_of(input, "text");
                let describe = format!("typed {} characters", js::len(&text));
                self.act(chat, kind, Need::Type, in_batch, describe, Input::Type(text))
            }
            "key" => {
                let keys = text_of(input, "keys");
                self.act(chat, kind, need_of_keys(&keys), in_batch, format!("pressed {keys}"), Input::Key(keys))
            }
            "scroll" => {
                let point = at(self)?;
                let amount = match input.get("amount") {
                    None | Some(Value::Null) => 3.0,
                    Some(v) => js_coerce::number(v),
                };
                let describe = format!("scrolled {} at {place}", shown(input, "amount"));
                self.act(chat, kind, Need::Click, in_batch, describe, Input::Scroll { at: point, amount })
            }
            "drag" => {
                let from = at(self)?;
                let to = self.to_screen(chat, input, "to_x", "to_y")?;
                if !self.screen.has(Extra::Drag) {
                    return Err("Dragging is not supported on this computer.".into());
                }
                let describe = format!("dragged {place} → {},{}", shown(input, "to_x"), shown(input, "to_y"));
                self.act(chat, kind, Need::Type, in_batch, describe, Input::Drag { from, to })
            }
            "wait" => {
                self.gate(chat)?;
                self.clock.sleep((number_or(input, "seconds", 1.0).clamp(0.1, 10.0) * 1000.0) as u64);
                Ok(Value::Null)
            }
            _ => Err(format!("Unknown action \"{kind}\".")),
        }
    }

    fn batch(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        let list: Vec<&Value> = match input.get("actions") {
            Some(Value::Arr(a)) => a.iter().take(20).collect(),
            _ => Vec::new(),
        };
        if list.is_empty() {
            return Err("Give the actions.".into());
        }
        let mut done = 0;
        let mut failed = String::new();
        for a in &list {
            if let Err(why) = self.step(chat, &text_of(a, "action"), a, true) {
                failed = format!("Action {} ({}) failed: {why}", done + 1, shown(a, "action"));
                break;
            }
            done += 1;
        }
        let count = format!("{done} of {} actions done.", list.len());
        let closed = self.still_open().is_err() || self.allowed.get(chat).is_none_or(HashSet::is_empty);
        if closed && !failed.is_empty() {
            return Ok(obj(vec![("output", str_value(format!("{count} {failed}"))), ("isError", Value::Bool(true))]));
        }
        self.still_open()?;
        let (shot, fg) = self.shoot(chat)?;
        let why = if failed.is_empty() { String::new() } else { format!(" {failed}") };
        let text = format!("{count}{why} Screenshot {}×{}. In front: {} \"{}\".", say(shot.width), say(shot.height), fg.app, fg.title);
        Ok(obj(vec![("output", str_value(text)), ("isError", Value::Bool(!failed.is_empty())), ("images", images(&shot.png))]))
    }

    /// The tool's always-ask reason for this call.
    pub fn ask_first(&self, chat: &str, tool: &str, input: &Value) -> Option<String> {
        if tool == "computer_key" {
            let app = self.front.get(chat).map_or("", |f| f.app.as_str());
            return deletes_files(&text_of(input, "keys"), app).then(|| "These keys delete files, so they are asked every time.".to_string());
        }
        self.uia_ask_first(chat, tool, input)
    }

    /// The words of the approval card; `None` for a tool with none of its own.
    pub fn preview(&self, chat: &str, tool: &str, input: &Value) -> Option<Result<String, String>> {
        if tool == "computer_use_app" {
            let why = text_of(input, "why");
            let why = if why.is_empty() { why } else { format!("\n{why}") };
            return Some(Ok(format!(
                "Let the model see your screen and control {}.{why}\n\nStop at any time with the Stop button or Ctrl+Alt+Esc. It never types passwords or payment details.",
                shown(input, "app")
            )));
        }
        self.uia_preview(chat, tool, input)
    }

    /// Runs one tool call of a chat.
    pub fn run(&mut self, chat: &str, tool: &str, input: &Value) -> Result<Value, String> {
        match tool {
            "computer_use_app" => {
                let app = text_of(input, "app");
                let app = js::trim(&app);
                if app.is_empty() {
                    return Err("Name the app.".into());
                }
                if is_own_app(app) {
                    return Err("KesherAI itself cannot be controlled (its approvals are the user's).".into());
                }
                if !self.host.enabled() {
                    return Err(OFF.into());
                }
                self.allow(chat, app);
                self.record(chat, format!("allowed {app}"), app, true, None);
                Ok(output(format!("The user allowed {app}. Bring it to the front if needed (it must be the active window), take a screenshot, then act.")))
            }
            "computer_screenshot" => {
                self.gate(chat)?;
                let (shot, fg) = self.shoot(chat)?;
                self.record(chat, "screenshot", &fg.app, true, None);
                let text = format!("Screenshot {}×{}. In front: {} \"{}\" ({}).", say(shot.width), say(shot.height), fg.app, fg.title, kind_word(app_kind(&fg.app)));
                Ok(obj(vec![("output", str_value(text)), ("images", images(&shot.png))]))
            }
            "computer_click" => self.step(chat, "click", input, false),
            "computer_type" => self.step(chat, "type", input, false),
            "computer_key" => self.step(chat, "key", input, false),
            "computer_scroll" => self.step(chat, "scroll", input, false),
            "computer_batch" => self.batch(chat, input),
            "computer_open_app" => self.open_app(chat, input),
            "computer_zoom" => self.zoom(chat, input),
            "computer_find" => self.find(chat, input),
            _ => self.run_uia(chat, tool, input),
        }
    }

    fn open_app(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        self.gate(chat)?;
        let named = text_of(input, "app");
        let app = bare(js::trim(&named));
        if app.is_empty() || app.len() > 60 || !app.chars().all(|c| c.is_ascii_alphanumeric() || " ._-".contains(c)) {
            return Err("Give the app's name (letters, digits, spaces, . _ -).".into());
        }
        if !self.allowed.get(chat).is_some_and(|set| set.contains(&app.to_lowercase())) {
            return Err(format!("{app} is not allowed yet: call computer_use_app for it first."));
        }
        if app_kind(app) == AppKind::ViewOnly {
            return Err(format!("{app} is a web browser: use the browser tools for websites."));
        }
        if !self.screen.has(Extra::Activate) {
            return Err("Bringing apps to the front is not supported on this computer: ask the user to.".into());
        }
        let ok = self.screen.activate(app)?;
        self.record(chat, format!("opened {app}"), app, ok, None);
        Ok(output(if ok { format!("{app} is in front (or starting). Take a screenshot.") } else { format!("Could not find or start {app}. Ask the user to open it.") }))
    }

    fn zoom(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        self.gate(chat)?;
        if !self.screen.has(Extra::Zoom) {
            return Err("Zoom is not supported on this computer; take a screenshot instead.".into());
        }
        let (x, y) = self.to_screen(chat, input, "x", "y")?;
        let scale = self.view(chat).scale;
        let (w, h) = (number_of(input, "width") / scale, number_of(input, "height") / scale);
        if !w.is_finite() || !h.is_finite() {
            return Err("Give width and height.".into());
        }
        let (png, zw, zh) = self.screen.zoom(x, y, w.max(8.0), h.max(8.0), 1280.0)?;
        let [x, y, w, h] = ["x", "y", "width", "height"].map(|k| shown(input, k));
        self.record(chat, format!("zoom {x},{y} {w}×{h}"), "", true, None);
        let text = format!("Zoomed {w}×{h} at {x},{y} → {}×{}.", say(zw), say(zh));
        Ok(obj(vec![("output", str_value(text)), ("images", images(&png))]))
    }

    fn find(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        self.gate(chat)?;
        let asked = text_of(input, "query");
        let query = js::trim(&asked);
        if query.is_empty() {
            return Err("Say what to find, e.g. 'the blue Save button'.".into());
        }
        if let Some((label, id, x, y)) = self.find_control(chat, query).ok().flatten() {
            self.gate(chat)?;
            let app = self.front.get(chat).map(|f| f.app.clone()).unwrap_or_default();
            self.record(chat, format!("found \"{}\" in the controls", js::head(query, 60)), &app, true, None);
            return Ok(output(format!(
                "Found in the window's controls: {label} (ref {id}), at x={}, y={} in the screenshot's pixels. Prefer computer_invoke with ref {id}; or computer_click at that point.",
                say(x),
                say(y)
            )));
        }
        self.gate(chat)?;
        if !self.host.has_vision() {
            let m = self.host.missing_model().unwrap_or_else(|| MissingModel {
                install_id: "vision-model".into(),
                name: "Qwen3-VL 8B".into(),
                size_gb: 6.2,
                place: "the heavy-data folder".into(),
            });
            return Ok(output(format!(
                "Nothing named like that in the accessibility tree, and no vision model is installed to look at the screen. The chat now shows an Install button for {} ({} GB, saved in {}). Tell the user in one short sentence and stop; after it is installed the chat continues by itself. [offer_install:{}]",
                m.name,
                say(m.size_gb),
                m.place,
                m.install_id
            )));
        }
        let (shot, _) = self.shoot(chat)?;
        let seen = self.host.ground(&shot, query)?;
        let app = self.front.get(chat).map(|f| f.app.clone()).unwrap_or_default();
        let why = if seen.found { None } else { seen.why };
        self.record(chat, format!("looked for \"{}\" with {}", js::head(query, 60), seen.model), &app, seen.found, why);
        Ok(output(seen.output))
    }

    /// A control of the window in front named like the description: its label, ref and centre in a fresh picture.
    fn find_control(&mut self, chat: &str, query: &str) -> Result<Option<(String, String, f64, f64)>, String> {
        let Some(uia) = &mut self.uia else { return Ok(None) };
        let args = obj(vec![("scope", str_value(js::head(chat, 64))), ("depth", Value::number(10.0)), ("max", Value::number(400.0))]);
        let tree = uia.call("tree", args, Some(25_000))?;
        let Some(window) = tree.get("window").cloned() else { return Ok(None) };
        let (app, title) = (text_of(&window, "app"), text_of(&window, "title"));
        let never = matches!(uia_verdict(Action::Read, &Target { app: &app, title: &title, ..Target::default() }), Verdict::Never(_));
        if never || !self.allows(chat, &app) || is_secure_window(&app, &title) {
            return Ok(None);
        }
        let Some(Value::Arr(nodes)) = tree.get("nodes") else { return Ok(None) };
        let shown_nodes: Vec<&Value> = nodes
            .iter()
            .filter(|n| rect_of(n).is_some_and(|r| r.width > 1.0 && r.height > 1.0) && n.get("offscreen") != Some(&Value::Bool(true)))
            .collect();
        let names: Vec<String> = shown_nodes.iter().map(|n| text_of(n, "name")).collect();
        let Some(node) = best_name_match(query, &names).map(|i| shown_nodes[i].clone()) else { return Ok(None) };
        let Some(rect) = rect_of(&node) else { return Ok(None) };
        self.shoot(chat)?;
        let v = self.view(chat);
        let (id, name, kind) = (text_of(&node, "ref"), text_of(&node, "name"), text_of(&node, "type"));
        self.refs.entry(chat.to_string()).or_default().insert(id.clone(), (node, window));
        let x = round((rect.x + rect.width / 2.0 - v.left) * v.scale);
        let y = round((rect.y + rect.height / 2.0 - v.top) * v.scale);
        Ok(Some((format!("{kind} \"{}\"", js::head(&name, 80)), id, x, y)))
    }

    /// The facts of a call, before it runs, for the card.
    pub fn facts(&mut self, chat: &str, tool: &str, input: &Value) -> Facts {
        let fg = self.front.get(chat).cloned();
        let action = input.get("action").and_then(Value::as_str);
        let presses = (tool == "computer_click" && input.get("button").and_then(Value::as_str) != Some("right"))
            || (tool == "computer_mouse" && matches!(action, Some("down" | "triple_click")));
        let under = if presses { self.control_under(chat, input) } else { None };
        let by_ref = input.get("ref").and_then(|r| self.refs.get(chat)?.get(js::trim(&js_coerce::string(r))).cloned());
        let had_ref = by_ref.is_some();
        let found = by_ref.or(under);
        let named = input.get("app").and_then(Value::as_str).map(js::trim).filter(|a| !a.is_empty());
        let of_window = |w: &Value, k: &str| w.get(k).and_then(Value::as_str).map(str::to_string);
        let app = named
            .map(str::to_string)
            .or_else(|| found.as_ref().and_then(|(_, w)| of_window(w, "app")))
            .or_else(|| fg.as_ref().map(|f| f.app.clone()))
            .unwrap_or_default();
        let app = bare(&app).to_string();
        let live = if matches!(input.get("actions"), Some(Value::Arr(_))) { self.screen.foreground().ok() } else { None };
        let start_app = app_key(
            &found
                .as_ref()
                .and_then(|(_, w)| of_window(w, "app"))
                .or_else(|| live.as_ref().map(|f| f.app.clone()))
                .or_else(|| fg.as_ref().map(|f| f.app.clone()))
                .unwrap_or_default(),
        );
        let title = |f: &Option<Foreground>| f.as_ref().map(|f| f.title.clone()).filter(|t| !t.is_empty());
        let window = match &found {
            Some((_, w)) => Some(text_of(w, "title")),
            None => title(&live).or_else(|| title(&fg)),
        };
        let target = found.as_ref().map(|(n, _)| format!("{} \"{}\"", text_of(n, "type"), js::head(&text_of(n, "name"), 80)));
        let typed = ["text", "value"].iter().find_map(|k| input.get(k).and_then(Value::as_str));
        let present = found.as_ref().filter(|_| self.uia.is_some()).and_then(|(n, w)| {
            let name = text_of(n, "name");
            (!name.is_empty()).then(|| (w.get("handle").cloned().unwrap_or(Value::Null), name, text_of(n, "type")))
        });
        let crop = if !self.screen.has(Extra::Zoom) {
            None
        } else if let Some(r) = found.as_ref().filter(|_| had_ref).and_then(|(n, _)| rect_of(n)).filter(|r| r.width > 2.0 && r.height > 2.0) {
            Some([(r.x - 8.0).max(0.0), (r.y - 8.0).max(0.0), r.width + 16.0, r.height + 16.0])
        } else if !had_ref && matches!(input.get("x"), Some(Value::Num(_))) && matches!(input.get("y"), Some(Value::Num(_))) {
            // A click at a point: the area around it, so the card shows what is hit.
            self.to_screen(chat, input, "x", "y").ok().map(|(x, y)| [(x - 120.0).max(0.0), (y - 75.0).max(0.0), 240.0, 150.0])
        } else {
            None
        };
        Facts {
            granted: !app.is_empty() && self.allows(chat, &app),
            app: Some(app).filter(|a| !a.is_empty()),
            window,
            target,
            typed_chars: typed.map(|t| js::len(t) as u64),
            can_check_present: present.is_some(),
            can_crop: crop.is_some(),
            start_app,
            present,
            crop,
        }
    }

    /// The named control under a press, in an allowed app.
    fn control_under(&mut self, chat: &str, input: &Value) -> Option<(Value, Value)> {
        self.uia.as_ref()?;
        self.gate(chat).ok()?;
        let (x, y) = self.to_screen(chat, input, "x", "y").ok()?;
        let hit = self.uia.as_mut()?.call("at", obj(vec![("x", Value::number(x)), ("y", Value::number(y))]), None).ok()?;
        let (node, window) = (hit.get("node")?.clone(), hit.get("window")?.clone());
        let named = !text_of(&node, "name").is_empty();
        (named && self.allows(chat, &text_of(&window, "app"))).then_some((node, window))
    }

    /// The number of the monitor in front, with more than one.
    pub fn monitor(&mut self) -> Option<u32> {
        let list = self.host.monitors();
        if list.len() < 2 {
            return None;
        }
        let r = self.screen.foreground_rect().ok().flatten()?;
        let on = monitor_of_window(&list, Rect { x: r.x, y: r.y, width: r.width, height: r.height })?;
        list.iter().position(|m| std::ptr::eq(m, on)).map(|i| i as u32 + 1)
    }

    /// The title in front, while the call's app is still there.
    pub fn peek(&mut self, facts: &Facts) -> Option<String> {
        let now = self.screen.foreground().ok()?;
        (app_key(&now.app) == facts.start_app).then_some(now.title)
    }

    /// Whether the control is still there.
    pub fn present(&mut self, facts: &Facts) -> Option<Result<bool, String>> {
        let (handle, name, kind) = facts.present.clone()?;
        let args = obj(vec![
            ("scope", str_value("takeover-watch")),
            ("window", handle),
            ("name", str_value(name)),
            ("type", str_value(kind)),
            ("gone", Value::Bool(false)),
            ("timeoutMs", Value::number(100.0)),
        ]);
        let answer = self.uia.as_mut()?.call("wait", args, Some(10_000));
        Some(answer.map(|a| a.get("met") == Some(&Value::Bool(true))))
    }

    /// A picture of the target, for the card.
    pub fn crop(&mut self, facts: &Facts) -> Option<Result<Vec<u8>, String>> {
        let [x, y, w, h] = facts.crop?;
        Some(self.screen.zoom(x, y, w, h, 320.0).map(|z| z.0))
    }
}

/// A control's `rect`: left, top, width, height.
pub(super) fn rect_of(node: &Value) -> Option<Rect> {
    match node.get("rect") {
        Some(Value::Arr(r)) if r.len() == 4 => {
            let n = |i: usize| js_coerce::number(&r[i]);
            Some(Rect { x: n(0), y: n(1), width: n(2), height: n(3) })
        }
        _ => None,
    }
}
