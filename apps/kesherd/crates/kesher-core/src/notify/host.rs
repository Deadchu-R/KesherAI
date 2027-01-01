//! Every effect of the notifier: the host gives each one, and the tests give fakes. A missing one (`None` in
//! [`Ports`]) is a missing channel or answer path, as in the TypeScript.

use crate::agent_rules::RiskVerdict;
use crate::approval_broker::Broker;
use crate::approval_rules::{AnswerRecord, AskAnswers};
use crate::json::Value;
use crate::local_time::Zone;
use crate::update_guard::UiLang;

/// The time, and the computer's time zone (for the quiet hours).
pub trait Clock: Zone + Send {
    /// Ms since 1970.
    fn now_ms(&self) -> f64;
}

/// One-shot timers. When one ends the host calls `Notifier::timer_fired` with its number.
pub trait Timers: Send {
    fn set(&mut self, id: u64, ms: f64);
    fn clear(&mut self, id: u64);
}

/// What the user chose, read each time.
pub trait Settings: Send {
    /// `config.notifications`.
    fn notifications(&self) -> Value;
    /// The address of KesherAI from anywhere, when the tunnel runs.
    fn public_url(&self) -> Option<String>;
    /// The phone app's language, as it told this computer.
    fn app_lang(&self) -> Option<String>;
    /// The interface's chosen language.
    fn ui_lang(&self) -> Option<UiLang>;
    /// The home folder, which is taken out of every text shown.
    fn home(&self) -> String;
}

/// This computer's own notifications.
pub trait Computer: Send {
    /// False when the window is in front (nothing is shown).
    fn show(&mut self, note: &Value) -> bool;
}

/// The KesherAI phone app.
pub trait PhoneApp: Send {
    fn has_receivers(&self) -> bool;
    /// True when a phone got it.
    fn deliver(&mut self, message: &Value) -> bool;
}

/// One POST to the ntfy server, with at most [`NTFY_TIMEOUT_MS`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtfyPost {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

/// The longest one POST may take.
pub const NTFY_TIMEOUT_MS: u64 = 15_000;

pub trait Ntfy: Send {
    /// The status, or why it did not get there.
    fn post(&mut self, post: &NtfyPost) -> Result<u16, String>;
}

/// The file of the last notifications.
pub trait History: Send {
    fn read(&mut self) -> Option<String>;
    fn write(&mut self, text: &str);
}

/// Answers an approval card. False: nothing waited, or it failed.
pub trait Approvals: Send {
    fn decide(&mut self, chat: &str, request: &str, allow: bool) -> bool;
}

/// Answers a chat's question.
pub trait Questions: Send {
    fn answer(&mut self, chat: &str, question: &str, text: &str) -> bool;
}

/// Answers an inbox ask (Run / Not now). `by` names who answered.
pub trait InboxRuns: Send {
    fn run_answer(&mut self, request: &str, allow: bool, by: &str) -> bool;
}

/// Stops a running task. False: it is not running any more.
pub trait TaskStops: Send {
    fn stop(&mut self, task: &str) -> bool;
}

/// Whether a screen shows this chat's browser or computer approval now.
pub trait Watching: Send {
    fn watching(&self, chat: &str) -> bool;
}

/// Hears that a scheduled run's turn ended.
pub trait ScheduledEnd: Send {
    fn ended(&mut self, chat: &str, excerpt: &str, error: Option<&str>);
}

/// The answers log.
pub trait AnswersLog: Send {
    fn record(&mut self, answer: AnswerRecord);
    fn recent(&mut self) -> Vec<AnswerRecord>;
}

impl AnswersLog for AskAnswers {
    fn record(&mut self, answer: AnswerRecord) {
        AskAnswers::record(self, answer);
    }
    fn recent(&mut self) -> Vec<AnswerRecord> {
        AskAnswers::recent(self)
    }
}

/// The approval broker: signed, single-use codes with a short life.
pub trait RemoteApprovals: Send {
    /// A code for one step, and how long it works (ms). `None`: no code could be made.
    fn issue(&mut self, task: &str, step: &str, verdict: &RiskVerdict, now: f64) -> Option<(String, f64)>;
    /// Spends a remote answer's code. True only when everything checks out.
    fn verify(&mut self, token: &str, allow: bool, task: &str, step: &str, now: f64) -> bool;
}

impl RemoteApprovals for Broker {
    fn issue(&mut self, task: &str, step: &str, verdict: &RiskVerdict, now: f64) -> Option<(String, f64)> {
        let (token, claims) = Broker::issue(self, task, step, (verdict.level, verdict.blocked), now as u64).ok()?;
        Some((token, claims.expires as f64 - (now as u64) as f64))
    }
    fn verify(&mut self, token: &str, allow: bool, task: &str, step: &str, now: f64) -> bool {
        let decision = if allow { "allow" } else { "deny" };
        Broker::verify(self, token, decision, true, Some((task, step)), now as u64) == "ok"
    }
}

/// Everything a notifier works through.
pub struct Ports {
    pub clock: Box<dyn Clock>,
    pub timers: Box<dyn Timers>,
    pub settings: Box<dyn Settings>,
    pub ntfy: Box<dyn Ntfy>,
    pub desktop: Option<Box<dyn Computer>>,
    pub app: Option<Box<dyn PhoneApp>>,
    pub history: Option<Box<dyn History>>,
    pub decide: Option<Box<dyn Approvals>>,
    pub answer: Option<Box<dyn Questions>>,
    pub run_answer: Option<Box<dyn InboxRuns>>,
    pub stop_task: Option<Box<dyn TaskStops>>,
    pub watching: Option<Box<dyn Watching>>,
    pub scheduled_end: Option<Box<dyn ScheduledEnd>>,
    pub answers: Option<Box<dyn AnswersLog>>,
    pub broker: Option<Box<dyn RemoteApprovals>>,
}
