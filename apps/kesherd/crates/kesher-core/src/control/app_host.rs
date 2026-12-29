//! The real screen, input, UI Automation and take-over watch behind the traits of [`super::actions`], as calls to the
//! app (W-2, [`crate::host_link`]). The app side (`core/kesherd-computer.ts`) runs them with its own computer code and
//! refuses them while computer control is off, stopped, paused or taken over, whatever kesherd thinks. Every failure
//! here is an error, never a success: no app, no answer or an answer that cannot be read. Nothing builds a
//! [`super::actions::Computer`] over these yet.

use super::actions::{Extra, Foreground, InputSample, Person, Screen, Shot, Uia};
use super::computer::WindowRect;
use crate::host_link::{Closed, HostLink, Unanswered};
use crate::json::Value;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

/// Every call of the computer's channel.
pub const CALLS: &[(&str, Closed)] = &[
    ("screen.can", Closed::Fail),
    ("screen.screenshot", Closed::Fail),
    ("screen.zoom", Closed::Fail),
    ("screen.drag", Closed::Fail),
    ("screen.activate", Closed::Fail),
    ("screen.foreground", Closed::Fail),
    ("screen.foregroundRect", Closed::Fail),
    ("screen.cursor", Closed::Fail),
    ("screen.click", Closed::Fail),
    ("screen.move", Closed::Fail),
    ("screen.type", Closed::Fail),
    ("screen.key", Closed::Fail),
    ("screen.scroll", Closed::Fail),
    ("uia.call", Closed::Fail),
    ("uia.kill", Closed::Drop),
    ("person.active", Closed::Fail),
    ("person.resume", Closed::Fail),
];

/// The server's channel: what `POST /v1/computer` and the adapters share.
pub static COMPUTER: HostLink = HostLink::new(CALLS);

/// The longest wait for a picture or a window to be read.
const READ: Duration = Duration::from_secs(30);
/// The longest wait for an input to be made.
const INPUT: Duration = Duration::from_secs(30);
/// A UI Automation call that names no limit (`uia-worker.ts`), and what starting the worker may add.
const UIA_CALL_MS: u64 = 15_000;
const UIA_MARGIN_MS: u64 = 25_000;

/// Whether the app's `config.json` gives the machine group to kesherd. No file, a bad one or anything else there: no.
pub fn owned(data: Option<&Path>) -> bool {
    let read = || {
        let mut text = String::new();
        fs::File::open(data?.join("config.json")).ok()?.take(4 * 1024 * 1024).read_to_string(&mut text).ok()?;
        let config = Value::parse(&text)?;
        let kesherd = config.get("kesherd")?;
        Some(matches!(kesherd.get("enabled"), Some(Value::Bool(true))) && kesherd.get("owners")?.get("machine")?.as_str() == Some("kesherd"))
    };
    read() == Some(true)
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn point(x: f64, y: f64) -> Vec<(&'static str, Value)> {
    vec![("x", Value::number(x)), ("y", Value::number(y))]
}

/// One question to the app; why there is no answer, in words for the model.
fn ask(link: &HostLink, name: &str, args: Value, wait: Duration) -> Result<Value, String> {
    link.ask(name, args, wait).map_err(|why| match why {
        Unanswered::Closed => "KesherAI's app is not connected, so the computer cannot be used.".into(),
        Unanswered::TimedOut => "KesherAI's app did not answer in time, so it is not known whether this was done. Take a screenshot before going on.".into(),
        Unanswered::Failed(error) => error,
        Unanswered::Refused => "KesherAI's app cannot be asked this now.".into(),
    })
}

fn unread(name: &str) -> String {
    format!("KesherAI's app answered {name} with something that cannot be read.")
}

fn number(v: &Value, name: &str, key: &str) -> Result<f64, String> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite()).ok_or_else(|| unread(name))
}

fn above_zero(v: &Value, name: &str, key: &str) -> Result<f64, String> {
    number(v, name, key).and_then(|n| if n > 0.0 { Ok(n) } else { Err(unread(name)) })
}

fn png(v: &Value, name: &str) -> Result<Vec<u8>, String> {
    let bytes = crate::parts_manifest::base64(v.get("png").and_then(Value::as_str).unwrap_or_default());
    if bytes.starts_with(b"\x89PNG") {
        Ok(bytes)
    } else {
        Err(unread(name))
    }
}

/// The adapters over one channel. `Err` when the app does not say what its computer can do: then there are none.
pub fn adapters(link: &'static HostLink) -> Result<(AppScreen, Option<AppUia>, AppPerson), String> {
    let can = ask(link, "screen.can", obj(Vec::new()), READ)?;
    if !matches!(can, Value::Obj(_)) {
        return Err(unread("screen.can"));
    }
    let yes = |key: &str| can.get(key) == Some(&Value::Bool(true));
    let screen = AppScreen { link, zoom: yes("zoom"), drag: yes("drag"), activate: yes("activate"), cursor: yes("cursor") };
    Ok((screen, yes("uia").then_some(AppUia { link, running: false }), AppPerson { link }))
}

/// The app's screen, mouse and keyboard.
pub struct AppScreen {
    link: &'static HostLink,
    zoom: bool,
    drag: bool,
    activate: bool,
    cursor: bool,
}

impl AppScreen {
    fn input(&self, name: &str, fields: Vec<(&str, Value)>) -> Result<(), String> {
        ask(self.link, name, obj(fields), INPUT).map(|_| ())
    }
}

impl Screen for AppScreen {
    fn has(&self, extra: Extra) -> bool {
        match extra {
            Extra::Zoom => self.zoom,
            Extra::Drag => self.drag,
            Extra::Activate => self.activate,
            Extra::Cursor => self.cursor,
            // The app watches the person's input itself ([`AppPerson`]).
            Extra::InputState => false,
        }
    }

    fn screenshot(&mut self, max_width: f64) -> Result<Shot, String> {
        let name = "screen.screenshot";
        let v = ask(self.link, name, obj(vec![("maxWidth", Value::number(max_width))]), READ)?;
        Ok(Shot {
            png: png(&v, name)?,
            scale: above_zero(&v, name, "scale")?,
            width: above_zero(&v, name, "width")?,
            height: above_zero(&v, name, "height")?,
            left: number(&v, name, "left")?,
            top: number(&v, name, "top")?,
        })
    }

    fn zoom(&mut self, x: f64, y: f64, w: f64, h: f64, max_width: f64) -> Result<(Vec<u8>, f64, f64), String> {
        let name = "screen.zoom";
        let mut args = point(x, y);
        args.extend([("w", Value::number(w)), ("h", Value::number(h)), ("maxWidth", Value::number(max_width))]);
        let v = ask(self.link, name, obj(args), READ)?;
        Ok((png(&v, name)?, above_zero(&v, name, "width")?, above_zero(&v, name, "height")?))
    }

    fn drag(&mut self, from: (f64, f64), to: (f64, f64)) -> Result<(), String> {
        let mut args = point(from.0, from.1);
        args.extend([("toX", Value::number(to.0)), ("toY", Value::number(to.1))]);
        self.input("screen.drag", args)
    }

    fn activate(&mut self, app: &str) -> Result<bool, String> {
        match ask(self.link, "screen.activate", obj(vec![("app", Value::text(app))]), INPUT)? {
            Value::Bool(found) => Ok(found),
            _ => Err(unread("screen.activate")),
        }
    }

    fn foreground(&mut self) -> Result<Foreground, String> {
        let name = "screen.foreground";
        let v = ask(self.link, name, obj(Vec::new()), READ)?;
        let part = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_string).ok_or_else(|| unread(name));
        Ok(Foreground { app: part("app")?, title: part("title")? })
    }

    fn foreground_rect(&mut self) -> Result<Option<WindowRect>, String> {
        let name = "screen.foregroundRect";
        let v = ask(self.link, name, obj(Vec::new()), READ)?;
        if v == Value::Null {
            return Ok(None);
        }
        Ok(Some(WindowRect { x: number(&v, name, "x")?, y: number(&v, name, "y")?, width: above_zero(&v, name, "width")?, height: above_zero(&v, name, "height")? }))
    }

    fn cursor(&mut self) -> Result<Option<(f64, f64)>, String> {
        let name = "screen.cursor";
        match ask(self.link, name, obj(Vec::new()), READ)? {
            Value::Null => Ok(None),
            v => Ok(Some((number(&v, name, "x")?, number(&v, name, "y")?))),
        }
    }

    fn input_state(&mut self) -> Result<InputSample, String> {
        Err("The app watches the person's input itself.".into())
    }

    fn click(&mut self, x: f64, y: f64, right: bool, double: bool) -> Result<(), String> {
        let mut args = point(x, y);
        args.extend([("right", Value::Bool(right)), ("double", Value::Bool(double))]);
        self.input("screen.click", args)
    }

    fn move_to(&mut self, x: f64, y: f64) -> Result<(), String> {
        self.input("screen.move", point(x, y))
    }

    fn type_text(&mut self, text: &str) -> Result<(), String> {
        self.input("screen.type", vec![("text", Value::text(text))])
    }

    fn key(&mut self, combo: &str) -> Result<(), String> {
        self.input("screen.key", vec![("combo", Value::text(combo))])
    }

    fn scroll(&mut self, x: f64, y: f64, amount: f64) -> Result<(), String> {
        let mut args = point(x, y);
        args.push(("amount", Value::number(amount)));
        self.input("screen.scroll", args)
    }
}

/// The app's UI Automation worker.
pub struct AppUia {
    link: &'static HostLink,
    running: bool,
}

impl Uia for AppUia {
    fn call(&mut self, op: &str, args: Value, timeout_ms: Option<u64>) -> Result<Value, String> {
        let limit = timeout_ms.unwrap_or(UIA_CALL_MS);
        let args = obj(vec![("op", Value::text(op)), ("args", args), ("timeoutMs", Value::number(limit as f64))]);
        let answer = ask(self.link, "uia.call", args, Duration::from_millis(limit.saturating_add(UIA_MARGIN_MS)));
        self.running |= answer.is_ok();
        answer
    }

    fn kill(&mut self, reason: &str) {
        // With no app there is no worker of ours to end: the app's own Stop and exit end it.
        let _ = self.link.tell("uia.kill", obj(vec![("reason", Value::text(reason))]));
        self.running = false;
    }

    fn running(&self) -> bool {
        self.running
    }
}

/// The app's watch over the person's mouse and keyboard (`human-yield.ts`). The app makes the agent's input and so
/// records it there, and it lets its own Esc through there: only the question and the resume go over the channel.
pub struct AppPerson {
    link: &'static HostLink,
}

impl Person for AppPerson {
    fn agent_moved(&mut self, _x: f64, _y: f64, _now: f64) {}

    fn agent_keys(&mut self, _now: f64) {}

    fn has_esc(&self, _combo: &str) -> bool {
        false
    }

    fn esc_coming(&mut self, _now: f64) {}

    fn esc_lead_ms(&self) -> u64 {
        0
    }

    fn esc_pass(&self, _now: f64) -> bool {
        false
    }

    fn acting(&self, _now: f64) -> bool {
        true
    }

    fn resume(&mut self, _now: f64) {
        // Unheard, the app keeps waiting for the person.
        let _ = ask(self.link, "person.resume", obj(Vec::new()), READ);
    }

    /// Stricter than the TypeScript, which takes a read that fails for nobody there: here it is the person's hand.
    fn human_active(&mut self, _sample: InputSample, _at: f64, _now: f64) -> bool {
        !matches!(ask(self.link, "person.active", obj(Vec::new()), READ), Ok(Value::Bool(false)))
    }
}
