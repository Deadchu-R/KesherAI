//! Notifications: `core/notify.ts` (`Notifier`, `downloadNote`). Library only: nothing calls it, and every effect is a
//! host trait ([`host`]). Notes and chat events are JSON values shaped like the TypeScript's, so what goes out is
//! written byte for byte as it is there (`tests/notify_scenarios.rs`).
//!
//! Where it differs: the calls are synchronous and take `&mut self`, so a host whose answer raises a chat event hands
//! that event in afterwards; and an ask whose broker code cannot be made voids the ask's earlier buttons.
//!
//! No timer here answers anything: a wait that ends only sends a note, and a button's code that ends is dead.

mod category;
pub mod host;
mod text;

use std::collections::{HashMap, HashSet};

use kesher_base::js;

pub use category::*;
pub use host::Ports;
pub use text::*;

use crate::agent_rules::{RiskLevel, RiskVerdict};
use crate::approval_grants::{classify_approval, remote_may_approve};
use crate::approval_rules::{answer_record_of, AnswerRecord, AnswerSource, AskAction as LoggedAction, AskMeta as LoggedMeta};
use crate::ask_note::{ask_button_path, ask_label, ask_line, ask_question_line, AskAction, AskCodes, AskMeta, AskTake, ASK_CODE_MS, MAX_ASK_BUTTONS};
use crate::control::live::control_note_delay;
use crate::engines::js::{encode_component, truthy};
use crate::json::Value;
use crate::phone_push::phone_message;
use crate::update_guard::UiLang;
use crate::websocket::base64;
use host::NtfyPost;

const HISTORY_WAIT_MS: f64 = 1000.0;
/// A Stop button's code a watch may still hold is kept while it has this long left.
const KEEP_STOP_MS: f64 = 5.0 * 60_000.0;
const KEPT: usize = 50;

/// One ask notification (`AskSpec`).
#[derive(Debug, Clone, Default)]
pub struct AskSpec {
    /// `run`, `approve` or `choose`.
    pub kind: String,
    /// The notification's id on the phone.
    pub reference: String,
    /// The ask's id for its buttons (default `reference`).
    pub group: Option<String>,
    pub title: String,
    pub body: String,
    /// The raw question (made safe by [`Notifier::ask`]).
    pub question: String,
    pub path: String,
    pub buttons: Vec<Button>,
    /// How long the buttons work (at most 15 minutes).
    pub ms: Option<f64>,
    pub high_risk: bool,
    /// The watch test's id: always sent.
    pub probe: Option<String>,
    /// A chat's approval: its chat, step and risk verdict.
    pub approval: Option<(String, String, RiskVerdict)>,
}

/// What a button's code did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuickResult {
    Ok,
    /// Used before, or answered elsewhere.
    Answered,
    /// Unknown, too old, or not for this route or decision.
    Gone,
    /// The approval broker refused it: the card on the computer decides.
    Desktop,
}

impl QuickResult {
    pub fn name(self) -> &'static str {
        match self {
            QuickResult::Ok => "ok",
            QuickResult::Answered => "answered",
            QuickResult::Gone => "gone",
            QuickResult::Desktop => "desktop",
        }
    }
}

/// Hears every note.
pub type Listener = Box<dyn FnMut(&Value) + Send>;

enum Pending {
    /// A chat waits for the user: the note once the delay passed. `settings` are those of the event's time.
    Waiting { chat: String, event: Value, title: String, settings: Value },
    Helper { run: Value, chat_title: String },
    History,
}

enum HelperAsk {
    Timer(u64),
    Sent,
}

/// Sends notifications and decides when work is worth one.
pub struct Notifier {
    ports: Ports,
    started: HashMap<String, f64>,
    waiting: HashMap<String, u64>,
    timers: HashMap<u64, Pending>,
    next_timer: u64,
    codes: AskCodes,
    ask_refs: HashMap<String, String>,
    stop_refs: HashSet<String>,
    sent: Vec<Value>,
    listeners: Vec<Listener>,
    stopped_by: HashSet<String>,
    helper_asks: HashMap<String, HelperAsk>,
    asked_from_phone: HashSet<String>,
    scheduled_runs: HashSet<String>,
    saving: bool,
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn is(v: &Value, key: &str) -> bool {
    v.get(key).is_some_and(truthy)
}

fn no(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(false))
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

/// A member when it is there and not empty or false.
fn present(v: &Value, key: &str) -> Option<Value> {
    v.get(key).filter(|x| truthy(x)).cloned()
}

/// HTTP headers are plain text; ntfy reads other titles as RFC 2047.
fn ascii(s: &str) -> String {
    if s.bytes().all(|b| (0x20..=0x7e).contains(&b)) {
        s.to_string()
    } else {
        format!("=?UTF-8?B?{}?=", base64(s.as_bytes()))
    }
}

/// `{ ...n, body }` with the question line above it.
fn with_question(note: &Value) -> Value {
    let mut own = note.clone();
    if let Some(question) = note.get("question").and_then(Value::as_str).filter(|q| !q.is_empty()) {
        let body = word(note, "body");
        let both = if body.is_empty() { question.to_string() } else { format!("{question}\n{body}") };
        set(&mut own, "body", Value::Str(both));
    }
    own
}

/// A saved line of the history file, its members in one order.
fn history_line(n: &Value) -> Value {
    let mut out = vec![("title", Value::text(word(n, "title"))), ("body", n.get("body").cloned().unwrap_or_else(|| Value::text("")))];
    for key in ["path", "ref", "resolved"] {
        if let Some(text) = n.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()) {
            out.push((key, Value::text(text)));
        }
    }
    out.push(("at", n.get("at").cloned().unwrap_or(Value::Null)));
    out.push(("channels", n.get("channels").cloned().unwrap_or_else(|| Value::Arr(Vec::new()))));
    object(out)
}

/// What the file held: every line with a title and a time.
fn read_history(text: &str) -> Vec<Value> {
    let Some(Value::Arr(items)) = Value::parse(text) else { return Vec::new() };
    let mut kept: Vec<Value> = items
        .iter()
        .filter(|n| n.get("title").and_then(Value::as_str).is_some() && n.get("at").and_then(Value::as_f64).is_some())
        .map(|n| {
            let mut line = history_line(n);
            set(&mut line, "body", Value::text(word(n, "body")));
            let channels = match n.get("channels") {
                Some(Value::Arr(c)) => c.iter().filter(|c| c.as_str().is_some()).cloned().collect(),
                _ => Vec::new(),
            };
            set(&mut line, "channels", Value::Arr(channels));
            line
        })
        .collect();
    kept.drain(..kept.len().saturating_sub(KEPT));
    kept
}

impl Notifier {
    pub fn new(mut ports: Ports) -> Notifier {
        let sent = ports.history.as_mut().and_then(|h| h.read()).map_or_else(Vec::new, |t| read_history(&t));
        Notifier {
            ports,
            started: HashMap::new(),
            waiting: HashMap::new(),
            timers: HashMap::new(),
            next_timer: 0,
            codes: AskCodes::new(),
            ask_refs: HashMap::new(),
            stop_refs: HashSet::new(),
            sent,
            listeners: Vec::new(),
            stopped_by: HashSet::new(),
            helper_asks: HashMap::new(),
            asked_from_phone: HashSet::new(),
            scheduled_runs: HashSet::new(),
            saving: false,
        }
    }

    /// The last notifications, newest last.
    pub fn sent(&self) -> &[Value] {
        &self.sent
    }

    /// Hears every note, with its time (`onNote`).
    pub fn on_note(&mut self, listener: Listener) {
        self.listeners.push(listener);
    }

    /// `onScheduledEnd` is given after the notifier is made.
    pub fn set_scheduled_end(&mut self, hears: Box<dyn host::ScheduledEnd>) {
        self.ports.scheduled_end = Some(hears);
    }

    /// `stopTask` is given after the notifier is made.
    pub fn set_stop_task(&mut self, stop: Box<dyn host::TaskStops>) {
        self.ports.stop_task = Some(stop);
    }

    fn now(&self) -> f64 {
        self.ports.clock.now_ms()
    }

    fn settings(&self) -> Value {
        self.ports.settings.notifications()
    }

    fn ui_lang(&self) -> Option<UiLang> {
        self.ports.settings.ui_lang()
    }

    /// The language of button labels: the phone app's, else the interface's, else Hebrew.
    pub fn lang(&self) -> &'static str {
        let app = self.ports.settings.app_lang();
        let en = match app.as_deref() {
            Some(lang) => lang == "en",
            None => self.ui_lang() == Some(UiLang::En),
        };
        if en {
            "en"
        } else {
            "he"
        }
    }

    fn emit(&mut self, note: &Value) {
        let mut timed = note.clone();
        set(&mut timed, "at", Value::number(self.now()));
        for listener in &mut self.listeners {
            listener(&timed);
        }
    }

    fn timer(&mut self, what: Pending, ms: f64) -> u64 {
        self.next_timer += 1;
        self.timers.insert(self.next_timer, what);
        self.ports.timers.set(self.next_timer, ms);
        self.next_timer
    }

    fn cancel(&mut self, id: u64) {
        self.timers.remove(&id);
        self.ports.timers.clear(id);
    }

    /// A timer of [`host::Timers`] ended. One that was cleared does nothing.
    pub fn timer_fired(&mut self, id: u64) {
        match self.timers.remove(&id) {
            Some(Pending::Waiting { chat, event, title, settings }) => {
                self.waiting.remove(&chat);
                self.waiting_note(&chat, &event, &title, &settings);
            }
            Some(Pending::Helper { run, chat_title }) => self.helper_note(&run, &chat_title),
            Some(Pending::History) => {
                self.saving = false;
                let keep = Value::Arr(self.sent.iter().map(history_line).collect()).write();
                if let Some(history) = &mut self.ports.history {
                    history.write(&keep);
                }
            }
            None => {}
        }
    }

    fn save_history(&mut self) {
        if self.ports.history.is_some() && !self.saving {
            self.saving = true;
            self.timer(Pending::History, HISTORY_WAIT_MS);
        }
    }

    fn deliver(&mut self, message: &Value) -> bool {
        self.ports.app.as_mut().is_some_and(|app| app.deliver(message))
    }

    fn clear_on_phone(&mut self, id: &str) {
        self.deliver(&object(vec![("t", Value::text("clear")), ("id", Value::text(id))]));
    }

    fn has_receivers(&self) -> bool {
        self.ports.app.as_ref().is_some_and(|app| app.has_receivers())
    }

    /// `phone`: updates one notification in the phone app only.
    pub fn phone(&mut self, note: &Value) -> bool {
        self.emit(note);
        if !self.has_receivers() {
            return false;
        }
        let settings = self.settings();
        let mut as_phone = note.clone();
        set(&mut as_phone, "phone", Value::Bool(true));
        let now = self.now();
        if !phone_allowed(&as_phone, settings.get("categories")) || quiet_mutes_note(&as_phone, settings.get("quietHours"), now, &*self.ports.clock) {
            return false;
        }
        let note = self.with_stop(note);
        self.deliver(&phone_message(&note, now))
    }

    /// `sendStatus`: the watch's status line. Silent, so the quiet hours do not hold it.
    pub fn send_status(&mut self, status: &Value) -> bool {
        if !self.has_receivers() {
            return false;
        }
        self.deliver(&object(vec![("t", Value::text("status")), ("id", Value::text("watch-status")), ("status", status.clone())]))
    }

    /// Gives a running task's note its Stop button, or takes it away.
    fn with_stop(&mut self, note: &Value) -> Value {
        let reference = word(note, "ref").to_string();
        let task = word(note, "stopTask").to_string();
        if task.is_empty() || reference.is_empty() || self.ports.stop_task.is_none() {
            self.end_stop(&reference);
            return note.clone();
        }
        let group = format!("stop:{reference}");
        let action = AskAction::QuickStop { task_id: task };
        let now = self.now();
        let (code, left) = match self.codes.live(&group, KEEP_STOP_MS, now) {
            Some(kept) => kept,
            None => {
                let meta = AskMeta { title: Some(ask_question_line(word(note, "title"), &self.ports.settings.home())), ..AskMeta::default() };
                let Some(code) = self.codes.issue(&group, vec![action.clone()], ASK_CODE_MS, Some(meta), now).and_then(|c| c.into_iter().next()) else { return note.clone() };
                (code, ASK_CODE_MS)
            }
        };
        self.stop_refs.insert(reference);
        let label = ask_label("stop", Some(self.lang())).unwrap_or_default();
        let button = object(vec![("label", Value::text(label)), ("path", Value::Str(ask_button_path(&action, &code)))]);
        let mut out = note.clone();
        set(&mut out, "actions", Value::Arr(vec![button]));
        set(&mut out, "ttl", Value::number(left));
        out
    }

    /// `progressEnd`: clears a task's progress note that no later note replaced.
    pub fn progress_end(&mut self, reference: &str) {
        self.end_stop(reference);
    }

    fn end_stop(&mut self, reference: &str) {
        if reference.is_empty() || !self.stop_refs.remove(reference) {
            return;
        }
        self.codes.close(&format!("stop:{reference}"));
        self.clear_on_phone(reference);
    }

    /// `send`: to every channel that is on. `force` is the "send a test" button. Gives the channels it went to.
    ///
    /// # Errors
    /// ntfy answered with an error, or (with `force`) could not be reached; the note is then not kept.
    pub fn send(&mut self, note: &Value, force: bool) -> Result<Vec<&'static str>, String> {
        let settings = self.settings();
        if !is(note, "stopTask") {
            self.end_stop(word(note, "ref"));
        }
        let mut n = note.clone();
        if !force && !is(&n, "test") && !is(&n, "computerOnly") {
            let quiet = || quiet_mutes_note(&n, settings.get("quietHours"), self.now(), &*self.ports.clock);
            if !phone_allowed(&n, settings.get("categories")) || quiet() {
                set(&mut n, "computerOnly", Value::Bool(true));
            }
        }
        let computer_only = is(&n, "computerOnly");
        let own = with_question(&n);
        let mut channels = Vec::new();
        if is(&settings, "desktop") && self.ports.desktop.as_mut().is_some_and(|d| d.show(&own)) {
            channels.push("desktop");
        }
        let now = self.now();
        let in_app = !computer_only && self.ports.app.is_some() && self.deliver(&phone_message(&own, now));
        if in_app {
            channels.push("app");
        }
        let ntfy = settings.get("ntfy").cloned().unwrap_or(Value::Null);
        if is(&ntfy, "enabled") && is(&ntfy, "topic") && !in_app && !computer_only {
            let public = if is(&settings, "includeText") { &own } else { &n };
            let post = self.ntfy_post(&n, word(public, "body"), word(&ntfy, "server"), word(&ntfy, "topic"));
            match self.ports.ntfy.post(&post) {
                Ok(status) if (200..300).contains(&status) => channels.push("phone"),
                Ok(status) => return Err(format!("ntfy answered {status}")),
                Err(why) if force => return Err(why),
                Err(_) => {}
            }
        }
        let mut kept = n.clone();
        set(&mut kept, "at", Value::number(self.now()));
        set(&mut kept, "channels", strings(&channels));
        self.sent.push(kept);
        self.emit(&n);
        if self.sent.len() > KEPT {
            self.sent.remove(0);
        }
        self.save_history();
        Ok(channels)
    }

    /// The one POST of a note: plain headers, or ntfy's JSON form when there are buttons.
    fn ntfy_post(&self, n: &Value, body: &str, server: &str, topic: &str) -> NtfyPost {
        let base = self.ports.settings.public_url().filter(|u| !u.is_empty());
        let base = base.as_deref().map(|b| b.strip_suffix('/').unwrap_or(b));
        let under = |base: &str, path: &str| format!("{base}/{}", path.strip_prefix('/').unwrap_or(path));
        // A button that stays off a watch is left out: ntfy's buttons reach a watch as they are.
        let actions: Vec<&Value> = match n.get("actions") {
            Some(Value::Arr(a)) if !no(n, "ntfyButtons") => a.iter().filter(|a| !no(a, "watch")).collect(),
            _ => Vec::new(),
        };
        let priority = n.get("priority").and_then(Value::as_f64).unwrap_or(3.0);
        let tags = match n.get("tags") {
            Some(Value::Arr(t)) if !t.is_empty() => Some(t),
            _ => None,
        };
        let click = base.filter(|_| is(n, "path")).map(|b| under(b, word(n, "path")));
        let server = server.strip_suffix('/').unwrap_or(server);
        let header = |k: &str, v: String| (k.to_string(), v);
        if let (Some(base), false) = (base, actions.is_empty()) {
            let mut out = vec![("topic", Value::text(topic)), ("title", Value::text(word(n, "title"))), ("message", Value::text(body)), ("priority", Value::number(priority))];
            if let Some(tags) = tags {
                out.push(("tags", Value::Arr(tags.clone())));
            }
            if let Some(click) = click {
                out.push(("click", Value::Str(click)));
            }
            let buttons = actions.iter().map(|a| {
                let path = word(a, "path");
                let url = format!("{}{}via=ntfy", under(base, path), if path.contains('?') { "&" } else { "?" });
                object(vec![("action", Value::text("http")), ("label", Value::text(word(a, "label"))), ("url", Value::Str(url)), ("method", Value::text("POST")), ("clear", Value::Bool(true))])
            });
            out.push(("actions", Value::Arr(buttons.collect())));
            return NtfyPost { url: server.to_string(), headers: vec![header("content-type", "application/json".into())], body: object(out).write() };
        }
        let mut headers = vec![header("Title", ascii(word(n, "title"))), header("Priority", priority.to_string())];
        if let Some(tags) = tags {
            headers.push(header("Tags", tags.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(",")));
        }
        if let Some(click) = click {
            headers.push(header("Click", click));
        }
        NtfyPost { url: format!("{server}/{}", encode_component(topic)), headers, body: body.to_string() }
    }

    /// `onConversationEvent`: remembers when work starts, notifies when long work ends, and when the agent waits.
    /// `title` is the chat's title now (the waiting note uses it), `last_answer` the latest answer's text.
    pub fn on_conversation_event(&mut self, chat: &str, title: &str, event: &Value, last_answer: Option<&str>) {
        let settings = self.settings();
        let kind = word(event, "type");
        if kind == "note" && matches!(word(event, "text"), "Stopped" | "Stopped.") {
            self.stopped_by.insert(chat.to_string());
        }
        if kind == "status" {
            self.on_status(chat, title, event, last_answer, &settings);
        } else if matches!(kind, "approval_request" | "question") && is(&settings, "waiting") {
            self.clear_waiting(chat);
            let control = kind == "approval_request" && is(event, "control");
            let wait = number(&settings, "waitingSeconds");
            let seconds = if control { control_note_delay(wait) } else { wait };
            let pending = Pending::Waiting { chat: chat.to_string(), event: event.clone(), title: title.to_string(), settings };
            let id = self.timer(pending, seconds * 1000.0);
            self.waiting.insert(chat.to_string(), id);
        } else if matches!(kind, "approval_result" | "answer") {
            self.clear_waiting(chat);
            let how = match (kind, word(event, "decision")) {
                ("answer", _) => "answered",
                (_, "allow" | "always") => "approved",
                (_, "expired") => "expired",
                _ => "denied",
            };
            self.resolve(chat, how);
        }
    }

    fn on_status(&mut self, chat: &str, title: &str, event: &Value, last_answer: Option<&str>, settings: &Value) {
        let status = word(event, "status");
        let failed = status == "error";
        if status != "waiting" && status != "running" {
            let how = if failed { "ended with an error" } else if self.stopped_by.contains(chat) { "stopped" } else { "finished" };
            self.resolve(chat, how);
        }
        if status == "running" {
            let now = self.now();
            self.started.entry(chat.to_string()).or_insert(now);
            self.clear_waiting(chat);
            return;
        }
        if status == "waiting" {
            return;
        }
        let start = self.started.remove(chat);
        self.clear_waiting(chat);
        if start.is_none() && self.stopped_by.remove(chat) {
            return;
        }
        let from_phone = self.asked_from_phone.remove(chat);
        let scheduled = self.scheduled_runs.remove(chat);
        let home = self.ports.settings.home();
        let error = event.get("message").and_then(Value::as_str);
        let last = last_answer.unwrap_or("");
        if scheduled {
            let excerpt = result_excerpt(last, &home, 200);
            if let Some(hears) = &mut self.ports.scheduled_end {
                hears.ended(chat, &excerpt, failed.then(|| error.unwrap_or("error")));
            }
        }
        let Some(start) = start else { return };
        let took = self.now() - start;
        let text = if is(settings, "includeText") { result_excerpt(last, &home, if scheduled { SCHEDULED_EXCERPT_CHARS } else { 200 }) } else { String::new() };
        let heading = if failed { format!("Stopped with an error: {title}") } else { title.to_string() };
        let see = || error.unwrap_or("Open KesherAI to see what happened.").to_string();
        let path = Value::Str(format!("#/c/{chat}"));
        if took < number(settings, "minSeconds") * 1000.0 {
            // A short answer to a message written on the phone: the phone app alone gets it.
            if from_phone && !self.stopped_by.remove(chat) && self.ports.app.is_some() {
                let body = if !text.is_empty() { text } else if failed { see() } else { "The answer is ready.".to_string() };
                let note = object(vec![("title", Value::Str(heading)), ("body", Value::Str(body)), ("path", path)]);
                let message = phone_message(&note, self.now());
                self.deliver(&message);
            }
            return;
        }
        // Stopped by the user is not "Done"; a task-inbox run sends its own end notice.
        if (self.stopped_by.remove(chat) && !failed) || is_inbox_run_title(title) {
            return;
        }
        let body = if !text.is_empty() { text } else if failed { see() } else { format!("Finished after {}.", minutes(took, false)) };
        let note = object(vec![
            ("phone", Value::Bool(true)),
            ("category", Value::text("chats")),
            ("title", Value::Str(if failed { heading } else { format!("Done: {title}") })),
            ("body", Value::Str(body)),
            ("path", path),
            ("tags", strings(&[if failed { "warning" } else { "white_check_mark" }])),
        ]);
        let _ = self.send(&note, false);
    }

    /// The note of a chat that waited long enough. It only tells: nothing is answered.
    fn waiting_note(&mut self, chat: &str, event: &Value, title: &str, settings: &Value) {
        let approval = word(event, "type") == "approval_request";
        let control = event.get("control").filter(|c| approval && truthy(c));
        if control.is_some() && self.ports.watching.as_ref().is_some_and(|w| w.watching(chat)) {
            return;
        }
        let text = is(settings, "includeText");
        let high = ask_risk_high(event);
        // Only classifies the step's strings; nothing is run.
        let verdict = approval.then(|| classify_approval(event, high));
        let name = word(event, "name");
        let what = match event.get("preview").and_then(Value::as_str).filter(|p| text && !p.is_empty()) {
            Some(preview) => format!("{name}: {}", js::head(&js::one_space(preview), 160)),
            None => name.to_string(),
        };
        let place = control.map(|c| {
            if !text {
                return (if word(c, "kind") == "browser" { "the browser" } else { "the computer" }).to_string();
            }
            let site = c.get("site").and_then(Value::as_str).unwrap_or_else(|| word(c, "app"));
            let parts: Vec<&str> = [word(c, "verb"), word(c, "target"), site].into_iter().filter(|p| !p.is_empty()).collect();
            js::head(&parts.join(" · "), 160).to_string()
        });
        let lang = self.lang();
        let body = if approval {
            let what = place.clone().unwrap_or(what);
            let helper = event.get("helper").filter(|h| truthy(h)).map(|h| word(h, "title"));
            if lang == "en" {
                let who = helper.map_or_else(|| "The agent".to_string(), |t| format!("The sub-agent \"{t}\""));
                let limit = if control.is_some() { " No answer in 5 minutes counts as denied." } else { "" };
                format!("{who} needs your approval to go on ({what}).{limit}")
            } else {
                let who = helper.map_or_else(|| "הסוכן".to_string(), |t| format!("תת-הסוכן \"{t}\""));
                let limit = if control.is_some() { " בלי תשובה תוך 5 דקות זה נחשב סירוב." } else { "" };
                format!("{who} צריך את האישור שלך כדי להמשיך ({what}).{limit}")
            }
        } else {
            ask_line("questionBody", Some(lang)).unwrap_or_default().to_string()
        };
        let question = if approval {
            format!("{name}: {}", Some(word(event, "purpose")).filter(|p| !p.is_empty()).unwrap_or_else(|| word(event, "reason")))
        } else {
            word(event, "question").to_string()
        };
        let request = word(event, "requestId");
        let path = if approval && control.is_none() { format!("#/inbox?item={}", encode_component(request)) } else { format!("#/c/{chat}") };
        let home = self.ports.settings.home();
        let high_risk = high || verdict.as_ref().is_some_and(|v| v.level == RiskLevel::High);
        let ask = AskSpec {
            kind: (if approval { "approve" } else { "choose" }).to_string(),
            reference: chat.to_string(),
            title: format!("{}: {title}", ask_line("waitingTitle", Some(lang)).unwrap_or_default()),
            body,
            question,
            path,
            buttons: chat_ask_buttons(chat, event, Some(self.lang()), &home),
            approval: verdict.map(|v| (chat.to_string(), request.to_string(), v)),
            high_risk,
            ..AskSpec::default()
        };
        let _ = self.ask(&ask);
    }

    /// `onHelperEnd`: a background sub-agent finished or failed.
    pub fn on_helper_end(&mut self, run: &Value, chat_title: &str) {
        self.on_helper_answered(run);
        let settings = self.settings();
        let state = word(run, "state");
        if no(&settings, "agents") || !is(run, "background") || !matches!(state, "done" | "failed") {
            return;
        }
        let end = run.get("endedAt").and_then(Value::as_f64).unwrap_or_else(|| self.now());
        let took = end - run.get("startedAt").and_then(Value::as_f64).unwrap_or_else(|| number(run, "queuedAt"));
        if took < number(&settings, "minSeconds") * 1000.0 {
            return;
        }
        let title = word(run, "title");
        let he = self.hebrew(&format!("{chat_title} {title}"));
        let failed = state == "failed";
        let report = js::one_space(word(run, "report"));
        let text = if is(&settings, "includeText") && !failed { js::head(js::trim(&report), 200) } else { "" };
        let used = run.get("usage").map_or_else(String::new, |u| format!(" · {}{}", tokens(number(u, "input") + number(u, "output")), if he { " טוקנים" } else { " tokens" }));
        let heading = match (failed, he) {
            (true, true) => format!("סוכן משנה נכשל: {title}"),
            (true, false) => format!("Sub-agent failed: {title}"),
            (false, true) => format!("סוכן משנה סיים: {title}"),
            (false, false) => format!("Sub-agent done: {title}"),
        };
        let body = if failed {
            let why = run.get("error").and_then(Value::as_str).unwrap_or(if he { "פתחו את הצ׳אט כדי לראות מה קרה." } else { "Open the chat to see what happened." });
            format!("{chat_title} · {}", js::head(why, 160))
        } else if !text.is_empty() {
            text.to_string()
        } else {
            let after = if he { format!("אחרי {}", minutes(took, true)) } else { format!("after {}", minutes(took, false)) };
            format!("{chat_title} · {} · {after}{used}", word(run, "model"))
        };
        let note = object(vec![
            ("title", Value::Str(heading)),
            ("body", Value::Str(body)),
            ("path", Value::Str(helper_path(word(run, "chatId"), word(run, "id")))),
            ("category", Value::text("bigTasks")),
            ("phone", Value::Bool(true)),
            ("ref", Value::Str(format!("helper-{}", word(run, "id")))),
            ("tags", strings(&[if failed { "warning" } else { "white_check_mark" }])),
        ]);
        let _ = self.send(&note, false);
    }

    fn hebrew(&self, text: &str) -> bool {
        self.ui_lang().map_or_else(|| is_hebrew(text), |l| l == UiLang::He)
    }

    /// `onHelperAsk`: a sub-agent waits for the user.
    pub fn on_helper_ask(&mut self, run: &Value, chat_title: &str) {
        let settings = self.settings();
        let id = word(run, "id");
        // An approval of one of its steps is in its chat, and that chat's own note is sent for it.
        if no(&settings, "agents") || !is(&settings, "waiting") || self.helper_asks.contains_key(id) || present(run, "approval").is_some() {
            return;
        }
        let pending = Pending::Helper { run: run.clone(), chat_title: chat_title.to_string() };
        let timer = self.timer(pending, number(&settings, "waitingSeconds") * 1000.0);
        self.helper_asks.insert(id.to_string(), HelperAsk::Timer(timer));
    }

    fn helper_note(&mut self, run: &Value, chat_title: &str) {
        let id = word(run, "id");
        self.helper_asks.insert(id.to_string(), HelperAsk::Sent);
        let title = word(run, "title");
        let he = self.hebrew(&format!("{chat_title} {title}"));
        let note = object(vec![
            ("phone", Value::Bool(true)),
            ("category", Value::text("approvals")),
            ("title", Value::Str(if he { format!("סוכן משנה מחכה לך: {title}") } else { format!("A sub-agent waits for you: {title}") })),
            ("body", Value::Str(format!("{chat_title} · {}", if he { "ענו בכרטיס שלו בצ׳אט." } else { "Answer on its card in the chat." }))),
            ("path", Value::Str(helper_path(word(run, "chatId"), id))),
            ("ref", Value::Str(format!("helper-{id}"))),
            ("tags", strings(&["raised_hand"])),
            ("priority", Value::number(4.0)),
        ]);
        let _ = self.send(&note, false);
    }

    /// `onHelperAnswered`: no note if it was not sent yet, else it is marked answered.
    pub fn on_helper_answered(&mut self, run: &Value) {
        let id = word(run, "id");
        match self.helper_asks.remove(id) {
            Some(HelperAsk::Sent) => self.resolve(&format!("helper-{id}"), if word(run, "state") == "stopped" { "stopped" } else { "answered" }),
            Some(HelperAsk::Timer(timer)) => self.cancel(timer),
            None => {}
        }
    }

    /// A message was sent to a chat from a paired device.
    pub fn message_from_phone(&mut self, chat: &str) {
        self.asked_from_phone.insert(chat.to_string());
    }

    /// A scheduled task is about to run in a chat.
    pub fn scheduled_run(&mut self, chat: &str) {
        self.scheduled_runs.insert(chat.to_string());
        self.asked_from_phone.insert(chat.to_string());
    }

    /// Marks a chat's open waiting notes as ended; their buttons stop working.
    fn resolve(&mut self, chat: &str, how: &str) {
        self.codes.close(chat);
        let mut changed = false;
        for n in &mut self.sent {
            if n.get("ref").and_then(Value::as_str) == Some(chat) && !is(n, "resolved") {
                set(n, "resolved", Value::text(how));
                changed = true;
            }
        }
        if changed {
            self.clear_on_phone(chat);
            self.save_history();
        }
    }

    /// `onDownload`.
    pub fn on_download(&mut self, job: &Value) {
        if no(&self.settings(), "bigDownloads") {
            return;
        }
        if let Some(mut note) = download_note(job, self.ui_lang()) {
            set(&mut note, "phone", Value::Bool(true));
            let _ = self.send(&note, false);
        }
    }

    /// `ask`: the safe question line and up to 3 one-time buttons.
    ///
    /// # Errors
    /// As [`Notifier::send`], or the broker could not make its code (then nothing is sent).
    pub fn ask(&mut self, ask: &AskSpec) -> Result<Vec<&'static str>, String> {
        let settings = self.settings();
        let group = ask.group.as_deref().unwrap_or(&ask.reference);
        // The phone app sends its buttons to this computer itself, so it needs no internet link.
        let reach = self.ports.settings.public_url().is_some_and(|u| !u.is_empty()) || self.has_receivers();
        let allowed = reach && (ask.kind != "approve" || is(&settings, "approveButtons")) && ask.buttons.len() <= MAX_ASK_BUTTONS && ask.buttons.iter().all(|b| self.can_answer(&b.action));
        let brokered = ask.approval.as_ref().filter(|_| self.ports.broker.is_some());
        // A HIGH or blocked step may only be denied from another device.
        let computer_only = brokered.is_some_and(|(_, _, v)| !remote_may_approve(v.level, v.blocked));
        let buttons: Vec<&Button> = ask.buttons.iter().filter(|b| !(computer_only && says_yes(&b.action))).collect();
        let home = self.ports.settings.home();
        let mut actions = None;
        let mut ms = ask.ms;
        if allowed && !buttons.is_empty() {
            let now = self.now();
            let mut challenge = None;
            if let (Some((task, step, verdict)), Some(broker)) = (brokered, self.ports.broker.as_mut()) {
                let Some((token, ttl)) = broker.issue(task, step, verdict, now) else {
                    self.codes.close(group);
                    return Err("no approval code".to_string());
                };
                challenge = Some(token);
                ms = Some(ms.map_or(ttl, |ms| ms.min(ttl)));
            }
            let title = Some(ask_question_line(&ask.question, &home)).filter(|l| !l.is_empty()).unwrap_or_else(|| ask_question_line(&ask.title, &home));
            let meta = AskMeta { title: Some(title), high_risk: ask.high_risk, challenge };
            let each = buttons.iter().map(|b| b.action.clone()).collect();
            if let Some(codes) = self.codes.issue(group, each, ms.unwrap_or(ASK_CODE_MS), Some(meta), now) {
                let list = buttons.iter().zip(&codes).map(|(b, code)| {
                    let mut action = object(vec![("label", Value::text(&b.label)), ("path", Value::Str(ask_button_path(&b.action, code)))]);
                    // A high-risk yes is never one tap on a wrist.
                    if ask.high_risk && says_yes(&b.action) {
                        set(&mut action, "watch", Value::Bool(false));
                    }
                    action
                });
                actions = Some(Value::Arr(list.collect()));
            }
        } else {
            self.codes.close(group);
        }
        if group != ask.reference {
            self.ask_refs.insert(group.to_string(), ask.reference.clone());
        }
        let line = ask_question_line(&ask.question, &home);
        let question = brokered.map_or_else(|| line.clone(), |(_, _, v)| approval_summary(v, &line));
        let mut note = object(vec![
            ("phone", Value::Bool(true)),
            ("category", Value::text(if ask.kind == "run" { "tasks" } else { "approvals" })),
            ("title", Value::text(&ask.title)),
            ("body", Value::text(&ask.body)),
            ("path", Value::text(&ask.path)),
            ("ref", Value::text(&ask.reference)),
            ("tags", strings(&["raised_hand"])),
            ("priority", Value::number(4.0)),
        ]);
        if !question.is_empty() {
            set(&mut note, "question", Value::Str(question));
        }
        if let Some(actions) = actions {
            set(&mut note, "actions", actions);
            set(&mut note, "ntfyButtons", settings.get("approveButtons").cloned().unwrap_or(Value::Bool(false)));
            // Not `clamp`, which keeps a NaN.
            #[allow(clippy::manual_clamp)]
            let ttl = ms.unwrap_or(ASK_CODE_MS).min(ASK_CODE_MS).max(0.0);
            set(&mut note, "ttl", Value::number(ttl));
        }
        if ask.high_risk {
            set(&mut note, "risk", Value::text("high"));
        }
        let probe = ask.probe.as_deref().filter(|p| !p.is_empty());
        if let Some(probe) = probe {
            set(&mut note, "test", Value::Bool(true));
            set(&mut note, "probe", Value::text(probe));
        }
        self.send(&note, probe.is_some())
    }

    /// `askAnswered`: an ask was answered or ended elsewhere.
    pub fn ask_answered(&mut self, group: &str, how: &str) {
        self.codes.close(group);
        let reference = self.ask_refs.remove(group).unwrap_or_else(|| group.to_string());
        self.resolve(&reference, how);
    }

    fn can_answer(&self, action: &AskAction) -> bool {
        match action {
            AskAction::QuickApprove { .. } => self.ports.decide.is_some(),
            AskAction::QuickAnswer { .. } => self.ports.answer.is_some(),
            AskAction::QuickStop { .. } => self.ports.stop_task.is_some(),
            AskAction::QuickCancel { request_id } if request_id.starts_with(WATCH_TEST_PREFIX) => true,
            _ => self.ports.run_answer.is_some(),
        }
    }

    /// `quickAsk`: a button was pressed. Its code is used once, on its own route, within its time.
    /// The caller has already checked who pressed.
    pub fn quick_ask(&mut self, route: &str, code: &str, decision: Option<&str>, from: &AnswerSource) -> QuickResult {
        let now = self.now();
        let (action, meta) = match self.codes.take(code, route, decision, now) {
            AskTake::Action { action, meta } => (action, meta),
            AskTake::Answered => return QuickResult::Answered,
            AskTake::Gone => return QuickResult::Gone,
        };
        if let AskAction::QuickCancel { request_id } = &action {
            if request_id.starts_with(WATCH_TEST_PREFIX) {
                self.ask_answered(request_id, "answered");
                return QuickResult::Ok;
            }
        }
        // A brokered approval counts only when its signed code checks out.
        if let (AskAction::QuickApprove { conv_id, request_id, allow }, Some(token)) = (&action, meta.as_ref().and_then(|m| m.challenge.as_deref())) {
            if !self.ports.broker.as_mut().is_some_and(|b| b.verify(token, *allow, conv_id, request_id, now)) {
                self.log_answer(&action, meta.as_ref(), from, false);
                return QuickResult::Desktop;
            }
        }
        let done = self.carry_out(&action);
        self.log_answer(&action, meta.as_ref(), from, done);
        if done {
            QuickResult::Ok
        } else {
            QuickResult::Answered
        }
    }

    fn log_answer(&mut self, action: &AskAction, meta: Option<&AskMeta>, from: &AnswerSource, ok: bool) {
        let kind = match action {
            AskAction::QuickApprove { allow, .. } => LoggedAction::QuickApprove { allow: *allow },
            AskAction::QuickRun { .. } => LoggedAction::QuickRun,
            AskAction::QuickCancel { .. } => LoggedAction::QuickCancel,
            AskAction::QuickStop { .. } => LoggedAction::QuickStop,
            AskAction::QuickAnswer { .. } => LoggedAction::QuickAnswer,
        };
        let meta = meta.map(|m| LoggedMeta { title: m.title.clone(), high_risk: m.high_risk });
        if let Some(log) = &mut self.ports.answers {
            log.record(answer_record_of(kind, meta.as_ref(), from, ok));
        }
    }

    /// `answersRecent`: newest first.
    pub fn answers_recent(&mut self) -> Vec<AnswerRecord> {
        self.ports.answers.as_mut().map_or_else(Vec::new, |log| log.recent())
    }

    /// The same path as the card on screen. False: nothing waited any more.
    fn carry_out(&mut self, action: &AskAction) -> bool {
        let p = &mut self.ports;
        match action {
            AskAction::QuickApprove { conv_id, request_id, allow } => p.decide.as_mut().is_some_and(|d| d.decide(conv_id, request_id, *allow)),
            AskAction::QuickAnswer { conv_id, question_id, text } => p.answer.as_mut().is_some_and(|a| a.answer(conv_id, question_id, text)),
            AskAction::QuickStop { task_id } => p.stop_task.as_mut().is_some_and(|s| s.stop(task_id)),
            AskAction::QuickRun { request_id } => p.run_answer.as_mut().is_some_and(|r| r.run_answer(request_id, true, "notification")),
            AskAction::QuickCancel { request_id } => p.run_answer.as_mut().is_some_and(|r| r.run_answer(request_id, false, "notification")),
        }
    }

    /// `quickDecide`.
    pub fn quick_decide(&mut self, code: &str, allow: bool) -> bool {
        let from = AnswerSource { via: "other".to_string(), device: None };
        self.quick_ask("quick-approve", code, Some(if allow { "allow" } else { "deny" }), &from) == QuickResult::Ok
    }

    fn clear_waiting(&mut self, chat: &str) {
        if let Some(timer) = self.waiting.remove(chat) {
            self.cancel(timer);
        }
    }

    /// Stops the waiting timers.
    pub fn close(&mut self) {
        let all: Vec<u64> = self.waiting.drain().map(|(_, id)| id).collect();
        all.into_iter().for_each(|id| self.cancel(id));
    }
}
