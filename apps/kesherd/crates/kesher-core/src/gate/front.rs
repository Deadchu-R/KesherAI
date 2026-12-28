//! The front of `gate/chat-gate.ts`: whether the gate is on, how each message was sorted and answered, the translators,
//! and the lines shown while a message is read or a model loads. The plans are [`super::plans`].

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

use kesher_base::js;

use super::turn::{model_turn, Answer, ToolSpec};
use super::{has_hebrew, lock, translate_in::translate_input};
use crate::gate_plan::{classify_message, light_tools, AskJson, ClassifyDeps, GateDecision, GateText};
use crate::json::Value;

/// How many recent decisions are kept.
pub const RECENT_DECISIONS: usize = 20;

/// Its model's state.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ModelState {
    /// Loaded and free.
    Ready,
    /// Loaded, another job on it.
    Busy,
    /// Not loaded, or still loading.
    Unloaded,
}

/// What the app gives the gate (`ChatGateDeps` without the plans).
pub trait GateHost: Send + Sync {
    /// `gate.on`.
    fn on(&self) -> bool;
    /// `gate.translate`.
    fn translate_on(&self) -> bool;
    /// The model's JSON call; `force`: the chat is in gate mode.
    fn ask(&self, force: bool) -> Option<Arc<dyn AskJson>>;
    /// Its short name for the picker.
    fn model_name(&self) -> Option<String>;
    /// Its id.
    fn model_id(&self) -> String;
    /// Whether the gate may not run now.
    fn paused(&self) -> bool;
    /// Its model's state.
    fn model_state(&self) -> ModelState;
    /// Starts loading its model in the background; `needed`: a message waits for it. `done` is told how it went
    /// (`Ok(false)`: a warm-up that was skipped).
    fn warm(&self, needed: bool, done: Box<dyn FnOnce(Result<bool, String>) + Send>);
    /// Translates one sentence into Hebrew; `None` without a translator.
    fn translate(&self, sentence: &str) -> Option<Result<String, String>>;
    /// The time as `Date.toString` writes it.
    fn now_text(&self) -> String;
    /// Milliseconds, as base 36, for a call's id.
    fn stamp(&self) -> String;
    /// A line for the log.
    fn log(&self, line: &str);
}

/// One message as the gate handled it: never the message itself, only its length.
#[derive(Debug, Clone)]
pub struct Record {
    /// `quick`, `big` or `plan`.
    pub route: &'static str,
    /// Why it did not take the small model's route.
    pub reason: Option<String>,
    /// How long the sort took.
    pub ms: u64,
    /// The message's length.
    pub chars: usize,
    /// `answered`, `tool`, `handed over` or `failed`.
    pub answer: Option<&'static str>,
}

impl Record {
    /// The record as `GET /api/gate` shows it, without its time of day.
    pub fn to_value(&self) -> Value {
        let mut out = vec![("route".to_string(), Value::text(self.route))];
        out.extend(self.reason.as_ref().map(|r| ("reason".to_string(), Value::text(r))));
        out.push(("ms".to_string(), Value::number(self.ms as f64)));
        out.push(("chars".to_string(), Value::number(self.chars as f64)));
        out.extend(self.answer.map(|a| ("answer".to_string(), Value::text(a))));
        Value::Obj(out)
    }
}

/// The gate's front.
pub struct Gate {
    host: Arc<dyn GateHost>,
    recent: Mutex<VecDeque<Record>>,
    calls: AtomicU32,
}

impl Gate {
    /// A gate over its host.
    pub fn new(host: Arc<dyn GateHost>) -> Self {
        Gate { host, recent: Mutex::default(), calls: AtomicU32::new(0) }
    }

    /// Whether it is on (the setting, or `force`) and has a model to ask.
    pub fn on(&self, force: bool) -> bool {
        (force || self.host.on()) && self.host.ask(force).is_some()
    }

    /// The picker's entry: the model and its state (`none`, `paused`, `ready`, `busy`, `unloaded`).
    pub fn status(&self) -> Value {
        let state = if self.host.ask(true).is_none() {
            "none"
        } else if self.host.paused() {
            "paused"
        } else {
            match self.host.model_state() {
                ModelState::Ready => "ready",
                ModelState::Busy => "busy",
                ModelState::Unloaded => "unloaded",
            }
        };
        let mut out = vec![("state".to_string(), Value::text(state))];
        out.extend(self.host.model_name().map(|n| ("model".to_string(), Value::Str(n))));
        Value::Obj(out)
    }

    /// Sorts one message: big on any doubt or failure.
    pub fn decide(&self, text: &str, force: bool, travel: bool, stopped: Option<&AtomicBool>) -> GateDecision {
        let ask = self.host.ask(force);
        let held = |fell_back| GateDecision { route: "big", fell_back: Some(fell_back), why: None, ms: 0 };
        let decision = match ask.as_ref().map(|_| self.host.model_state()) {
            // The big model takes this message and the load starts for the next one.
            Some(ModelState::Unloaded) => {
                self.warm(force, true);
                held("unloaded")
            }
            Some(ModelState::Busy) => held("busy"),
            _ => {
                let host = self.host.clone();
                let deps = ClassifyDeps { ask, paused: Some(Box::new(move || Ok(host.paused()))), travel, budget: None };
                classify_message(text, &deps, stopped)
            }
        };
        let reason = match decision.fell_back {
            Some("failed") => Some(decision.why.unwrap_or("failed")),
            other => other,
        };
        self.note(decision.route, js::len(text), reason, decision.ms);
        decision
    }

    /// Records one message's route and why.
    pub fn note(&self, route: &'static str, chars: usize, reason: Option<&str>, ms: u64) {
        let mut recent = lock(&self.recent);
        recent.push_back(Record { route, reason: reason.map(str::to_string), ms, chars, answer: None });
        if recent.len() > RECENT_DECISIONS {
            recent.pop_front();
        }
        let why = reason.map(|r| format!(" ({r})")).unwrap_or_default();
        self.host.log(&format!("gate: {route}{why} in {ms} ms, {chars} chars"));
    }

    /// The last decisions, oldest first.
    pub fn recent(&self) -> Vec<Record> {
        lock(&self.recent).iter().cloned().collect()
    }

    /// Loads the gate's model while the gate is on.
    pub fn warm(&self, force: bool, needed: bool) {
        if !self.on(force) {
            return;
        }
        let host = self.host.clone();
        self.host.warm(
            needed,
            Box::new(move |loaded| match loaded {
                Ok(true) => host.log("gate: its model is loaded"),
                Ok(false) => {}
                Err(e) => host.log(&format!("gate: its model did not load: {e}")),
            }),
        );
    }

    /// The light tools of the chat's own answer now; `None` while the gate has no model.
    pub fn quick_tools(&self, chat_tools: &[&str], force: bool) -> Option<Vec<&'static str>> {
        (self.host.ask(force).is_some() && !self.host.paused()).then(|| light_tools(chat_tools))
    }

    /// The quick turn: the answer's outcome goes on the last message's record.
    pub fn quick_answer(&self, force: bool, messages: &[Value], tools: &[ToolSpec], stop: &AtomicBool) -> Result<Answer, String> {
        let ask = self.host.ask(force).ok_or("The gate has no model.")?;
        let id = || format!("gate-{}-{}", self.host.stamp(), self.calls.fetch_add(1, SeqCst));
        let got = model_turn(ask.as_ref(), &self.host.now_text(), messages, tools, stop, id);
        let outcome = match &got {
            Ok(a) if a.tool_call.is_some() => "tool",
            Ok(a) if !js::trim(&a.text).is_empty() => "answered",
            Ok(_) => "handed over",
            Err(_) => "failed",
        };
        if let Some(last) = lock(&self.recent).back_mut() {
            last.answer = Some(outcome);
        }
        match &got {
            Ok(_) if outcome == "handed over" => self.host.log("gate: the quick answer was empty; the big model answers"),
            Err(e) => self.host.log(&format!("gate: the quick answer failed ({e}); the big model answers")),
            Ok(_) => {}
        }
        got
    }

    /// Whether an answer to this message is translated, sentence by sentence, by [`GateHost::translate`].
    pub fn translates_answer(&self, user_text: &str, force: bool) -> bool {
        (self.host.on() || force) && self.host.translate_on() && has_hebrew(user_text)
    }

    /// Whether this message is put into English for the big model.
    pub fn translates_input(&self, user_text: &str, force: bool) -> bool {
        self.translates_answer(user_text, force) && self.host.ask(force).is_some() && !self.host.paused()
    }

    /// The English of a message, when [`Gate::translates_input`]; `None`: send it as written.
    pub fn input_in_english(&self, user_text: &str, force: bool, stopped: Option<&AtomicBool>) -> Option<String> {
        self.translates_input(user_text, force).then(|| self.host.ask(force)).flatten().and_then(|ask| translate_input(ask, user_text, None, stopped))
    }
}

fn line(he: String, en: String) -> GateText {
    GateText { he, en }
}

/// `readingSeconds`: about how long the engine takes to read a prompt; `None` when its speed is unknown.
pub fn reading_seconds(tokens: f64, tps: Option<f64>) -> Option<f64> {
    tps.filter(|t| *t > 0.0).map(|t| (tokens / t + 0.5).floor())
}

/// `ackReading`.
pub fn ack_reading(tokens: u64, sec: u64) -> GateText {
    let k = if tokens >= 1000 { format!("{}K", (tokens + 500) / 1000) } else { tokens.to_string() };
    line(format!("קורא את ההודעה ואת השיחה (כ-{k} טוקנים, כ-{sec} שנ׳)"), format!("Reading the message and the chat (~{k} tokens, ~{sec} s)"))
}

/// `ackLoading`.
pub fn ack_loading(model: &str, load_sec: u64) -> GateText {
    line(format!("קיבלתי — טוען את {model} (כ-{load_sec} שנ׳)"), format!("Got it — loading {model} (~{load_sec} s)"))
}

/// `ackProgress`.
pub fn ack_progress(model: &str, elapsed: u64, load_sec: u64) -> GateText {
    match load_sec.saturating_sub(elapsed) {
        0 => line(format!("טוען את {model}… לוקח יותר מהרגיל"), format!("Loading {model}… taking longer than usual")),
        left => line(format!("טוען את {model}… עוד כ-{left} שנ׳"), format!("Loading {model}… about {left} s left")),
    }
}
