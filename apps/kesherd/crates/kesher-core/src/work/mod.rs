//! Unattended agents in kesherd (UA, docs/RUST_SPLIT.md "UA"): who runs the loops ([`owner`]), the clock they run on
//! ([`loops`]) and the real hosts of the UA libraries: [`night`], [`watchdog`], [`list_store`], [`claims`] (UA-03),
//! [`feeder`] (UA-04, UA-05), [`autonomy`] (UA-06, UA-07), [`assign`] (UA-02), [`stuck`] (UA-09), [`routines`] with
//! [`folder_watch`] (UA-11, UA-12), [`batch`] (UA-13), [`receipts`] (UA-15), [`lead`], [`lead_desk`], [`morning`],
//! [`outside`] and [`resume`] (UA-16 to UA-24); what they ask of the app is in [`app_calls`] and [`lead_calls`].
//! Only [`seated`] starts anything, and only the night self-check: the other hosts wait for what their loops ask of the
//! engine or the app (docs/RUST_SPLIT.md "UA"). With no lease from the app every loop stays the app's, and nothing here
//! starts an agent, pushes, merges or releases by itself. Where the app has not said, a host answers the strict way.

pub mod app_calls;
pub mod assign;
pub mod autonomy;
pub mod batch;
pub mod claims;
#[cfg(test)]
mod fakes;
pub mod feeder;
pub mod folder_watch;
pub mod lead;
pub mod lead_calls;
pub mod lead_desk;
#[cfg(test)]
mod lead_hosts_tests;
pub mod list_store;
pub mod loops;
pub mod morning;
pub mod night;
pub mod outside;
pub mod owner;
pub mod receipts;
pub mod resume;
pub mod routines;
pub mod seated;
pub mod shared;
pub mod stuck;
pub mod watchdog;

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::json::Value;
use crate::local_time::Zone;
use crate::tasks::app_link::{AppLink, Secret, Unanswered};

/// How long a question to the app is waited for.
pub const ASK: Duration = Duration::from_secs(30);

/// What the hosts ask of the app: the part of [`AppLink`] they use, so that the lead's host link for any group (W-2)
/// or a test's fake can stand in. A call name the link does not know is refused.
pub trait AppPort: Send + Sync {
    /// The app's last settings copy.
    fn copy(&self) -> Option<Value>;
    /// A note.
    fn tell(&self, name: &str, args: Value) -> bool;
    /// A question.
    ///
    /// # Errors
    /// No app, no answer, or a name the link does not know.
    fn ask(&self, name: &str, args: Value) -> Result<Value, Unanswered>;

    /// A question that may take longer (a model's answer).
    ///
    /// # Errors
    /// As [`AppPort::ask`].
    fn ask_within(&self, name: &str, args: Value, _wait: Duration) -> Result<Value, Unanswered> {
        self.ask(name, args)
    }

    /// The GitHub sign-in token the app handed over, in memory only.
    fn github_token(&self) -> Option<Secret> {
        None
    }
}

impl AppPort for &'static AppLink {
    fn copy(&self) -> Option<Value> {
        AppLink::copy(self)
    }

    fn tell(&self, name: &str, args: Value) -> bool {
        AppLink::tell(self, name, args)
    }

    fn ask(&self, name: &str, args: Value) -> Result<Value, Unanswered> {
        AppLink::ask(self, name, args, ASK)
    }

    fn ask_within(&self, name: &str, args: Value, wait: Duration) -> Result<Value, Unanswered> {
        AppLink::ask(self, name, args, wait)
    }

    fn github_token(&self) -> Option<Secret> {
        AppLink::github_token(self)
    }
}

/// The time now, ms since 1970.
pub fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

/// The computer's time zone as the app's copy gives it (`zone`, minutes ahead of UTC); UTC without it.
#[derive(Debug, Clone, Copy, Default)]
pub struct CopyZone(pub f64);

impl CopyZone {
    /// The zone of a settings copy.
    pub fn of(copy: Option<&Value>) -> CopyZone {
        CopyZone(copy.and_then(|c| c.get("zone")).and_then(Value::as_f64).filter(|z| z.abs() <= 900.0).unwrap_or(0.0))
    }
}

impl Zone for CopyZone {
    fn offset_minutes(&self, _utc_ms: f64) -> f64 {
        self.0
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}
