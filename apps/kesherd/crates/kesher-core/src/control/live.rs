//! The phone's live view of browser and computer control (`control-live.ts`, and `/api/control/live`, `…/seen` and
//! `…/pause` of `routes/browser.ts`; MC1.4): one merged action log, what is going on now, and which chats a screen
//! shows, so an approval goes to the phone as a notification only when none does. Change it with the TypeScript.
//! `tests/control_live.rs` replays the recording. Not wired into the server, whose sign-in check comes first.

use std::collections::HashMap;

use kesher_base::date::iso;

use super::actions::Entry;
use super::routes::view_value;
use super::task::View;
use crate::browser_safety::BrowserAction;
use crate::json::Value;

/// How many merged actions the live view shows.
pub const LOG_SHOWN: usize = 40;
/// How long a screen counts as watching after it last said so, in milliseconds.
pub const WATCH_MS: f64 = 12_000.0;
/// A browser Stop and a computer Stop this close are one press.
const ONE_STOP_MS: f64 = 2000.0;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The browser's and the computer's actions as one log, oldest first, the newest `n` of it.
pub fn merge_control_log(browser: &[BrowserAction], computer: &[Entry], n: usize) -> Vec<Value> {
    let row = |at: f64, kind: &str, action: &str, place: Option<&str>, target: Option<&str>, ok: bool, note: Option<&str>| {
        let mut m = vec![("at", Value::text(iso(at))), ("kind", Value::text(kind)), ("action", Value::text(action))];
        for (key, value) in [("where", place), ("target", target)] {
            if let Some(value) = value.filter(|v| !v.is_empty()) {
                m.push((key, Value::text(value)));
            }
        }
        m.push(("ok", Value::Bool(ok)));
        if let Some(note) = note.filter(|v| !v.is_empty()) {
            m.push(("note", Value::text(note)));
        }
        (at, object(m))
    };
    let stops: Vec<f64> = browser.iter().filter(|a| a.tool == "stop").map(|a| a.at).collect();
    // A Stop is logged by both (one Stop ends both): shown once.
    let twin = |a: &&Entry| a.action == "stop" && stops.iter().any(|t| (a.at - t).abs() < ONE_STOP_MS);
    let mut all: Vec<(f64, Value)> = browser
        .iter()
        .map(|a| row(a.at, "browser", &a.tool, a.site.as_deref(), a.target.as_deref(), a.ok, a.note.as_deref()))
        .chain(computer.iter().filter(|a| !twin(a)).map(|a| row(a.at, "computer", &a.action, Some(&a.app), None, a.ok, a.note.as_deref())))
        .collect();
    all.sort_by(|a, b| a.0.total_cmp(&b.0));
    all.drain(..all.len().saturating_sub(n));
    all.into_iter().map(|a| a.1).collect()
}

/// Browser or computer control: its approvals are "control" approvals.
pub fn is_control_tool(name: &str) -> bool {
    name.starts_with("browser_") || name.starts_with("computer_")
}

/// Seconds before a control approval's notification: at most ten, and never longer than the user's own setting.
pub fn control_note_delay(waiting_seconds: f64) -> f64 {
    waiting_seconds.clamp(0.0, 10.0)
}

/// Which chats a screen shows right now.
#[derive(Debug, Default)]
pub struct Watchers {
    seen: HashMap<String, f64>,
}

impl Watchers {
    /// A screen shows these chats now (`*`: the live view, which shows every chat's approvals).
    pub fn mark(&mut self, chats: &[&str], now: f64) {
        let id = |c: &str| (1..=80).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric() || b"_*-".contains(&b));
        for chat in chats.iter().take(50).filter(|c| id(c)) {
            self.seen.insert((*chat).to_string(), now);
        }
        if self.seen.len() > 500 {
            self.seen.retain(|_, at| now - *at <= WATCH_MS);
        }
    }

    /// Whether a screen showed the chat (or the live view was open) lately.
    pub fn watching(&self, chat: &str, now: f64) -> bool {
        [chat, "*"].iter().any(|k| self.seen.get(*k).is_some_and(|at| now - at < WATCH_MS))
    }
}

/// What the browser, the computer and the app say right now.
#[derive(Debug, Default)]
pub struct Now {
    /// The person paused agent control.
    pub paused: bool,
    /// The person took over the browser pane.
    pub taken_over: bool,
    /// The control mode: `manual`, `auto` or `skip`.
    pub mode: String,
    /// Skip is allowed.
    pub skip_allowed: bool,
    /// The browser acted lately.
    pub browser_active: bool,
    /// The browser pane is connected.
    pub pane: bool,
    /// The user's Chrome is being driven.
    pub chrome: bool,
    /// The browser's last actions.
    pub browser_log: Vec<BrowserAction>,
    /// Computer control is on.
    pub computer_enabled: bool,
    /// The computer acted lately.
    pub computer_active: bool,
    /// The app it last acted in.
    pub computer_app: String,
    /// The computer's last actions.
    pub computer_log: Vec<Entry>,
    /// The waiting browser and computer approvals, whole.
    pub approvals: Vec<Value>,
    /// The computer task, running or just ended.
    pub task: Option<View>,
}

/// The app around the live view.
pub trait Screens {
    /// What is going on.
    fn now_state(&self) -> Now;
    /// Pauses or resumes browser and computer control.
    fn set_paused(&mut self, on: bool);
    /// A screen showed a computer task's bubble.
    fn bubble_seen(&mut self, bubble: &str);
}

/// `GET /api/control/live`. `lite` (the banner on every page): only what is going on and the last action.
pub fn live_value(now: Now, lite: bool) -> Value {
    let task = now.task.map(|mut task| {
        if lite {
            task.last_shot = None;
            task.steps.drain(..task.steps.len().saturating_sub(1));
            task.steps.iter_mut().for_each(|s| s.shot = None);
        }
        view_value(&task)
    });
    let flag = Value::Bool;
    object(vec![
        ("paused", flag(now.paused)),
        ("takenOver", flag(now.taken_over)),
        ("mode", Value::text(now.mode.as_str())),
        ("skipAllowed", flag(now.skip_allowed)),
        ("browser", object(vec![("active", flag(now.browser_active)), ("pane", flag(now.pane)), ("chrome", flag(now.chrome))])),
        ("computer", object(vec![("enabled", flag(now.computer_enabled)), ("active", flag(now.computer_active)), ("app", Value::text(now.computer_app.as_str()))])),
        ("log", Value::Arr(merge_control_log(&now.browser_log, &now.computer_log, if lite { 1 } else { LOG_SHOWN }))),
        ("approvals", Value::Arr(if lite { Vec::new() } else { now.approvals })),
        ("task", task.unwrap_or(Value::Null)),
    ])
}

/// One request as the server saw it.
pub struct Asked<'a> {
    /// `GET` or `POST`.
    pub method: &'a str,
    /// The path.
    pub path: &'a str,
    /// A query value, decoded.
    pub query: &'a dyn Fn(&str) -> Option<String>,
    /// The body.
    pub body: &'a Value,
}

/// Answers one of the live view's routes, or none when it is not one.
pub fn handle(watchers: &mut Watchers, screens: &mut dyn Screens, asked: &Asked<'_>, now_ms: f64) -> Option<(u16, Value)> {
    let is = |name: &str| (asked.query)(name).as_deref() == Some("1");
    Some(match (asked.method, asked.path) {
        ("GET", "/api/control/live") => {
            if is("watch") {
                watchers.mark(&["*"], now_ms);
            }
            (200, live_value(screens.now_state(), is("lite")))
        }
        ("POST", "/api/control/seen") => {
            let chats: Vec<&str> = match asked.body.get("chats") {
                Some(Value::Arr(list)) => list.iter().filter_map(Value::as_str).collect(),
                _ => Vec::new(),
            };
            watchers.mark(&chats, now_ms);
            if let Some(bubble) = asked.body.get("bubbleId").and_then(Value::as_str) {
                screens.bubble_seen(bubble);
            }
            (200, object(vec![("ok", Value::Bool(true))]))
        }
        ("POST", "/api/control/pause") => match asked.body.get("on") {
            Some(Value::Bool(on)) => {
                screens.set_paused(*on);
                (200, object(vec![("paused", Value::Bool(screens.now_state().paused))]))
            }
            _ => (400, object(vec![("error", Value::text("Send { on: true | false }"))])),
        },
        _ => return None,
    })
}
