//! What the task engine asks of the app (docs/KESHERD.md, "Host calls"; WORK_PARTS TR8): its table of calls ([`CALLS`])
//! on a [`HostLink`], which says how calls are held and answered. The app takes them with `POST /v1/task-engine`. An
//! answer here cannot answer an owner's ask: those come only by the routes that name who answered
//! (`port/task_engine.rs`).
//!
//! It also holds what the app hands over: the last settings copy and the GitHub sign-in token, both in memory only.

use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use crate::host_link::HostLink;
pub use crate::host_link::{Closed, Unanswered};
use crate::json::Value;

/// The longest GitHub token taken.
const MAX_TOKEN: usize = 1024;

/// Every host call by name. A name that is not here is refused.
pub const CALLS: &[(&str, Closed)] = &[
    ("notify", Closed::Keep),
    ("asksClosed", Closed::Keep),
    ("messageAnswered", Closed::Keep),
    ("saveReport", Closed::Keep),
    ("forClaude", Closed::Keep),
    ("onStuckStop", Closed::Keep),
    ("chatCodeChanged", Closed::Keep),
    ("progress", Closed::Drop),
    ("progressEnd", Closed::Drop),
    ("changed", Closed::Drop),
    ("cancel", Closed::Drop),
    ("board.read", Closed::Fail),
    ("board.change", Closed::Fail),
    ("chat.open", Closed::Fail),
    ("coder.ready", Closed::Fail),
    ("coder.models", Closed::Fail),
    ("coder.free", Closed::Fail),
    ("coder.run", Closed::Fail),
    ("research.ready", Closed::Fail),
    ("research.run", Closed::Fail),
    ("research.viaModel", Closed::Fail),
    ("batch.create", Closed::Fail),
    ("batch.poll", Closed::Fail),
    ("batch.results", Closed::Fail),
    ("helpers.ask", Closed::Fail),
    ("helpers.look", Closed::Fail),
    ("dispatchModel.ask", Closed::Fail),
    ("dispatchModel.peakRssMb", Closed::Fail),
    ("designProposals", Closed::Fail),
    ("busy", Closed::Fail),
    ("gameActive", Closed::Fail),
    ("heavy", Closed::Fail),
    ("localRuns", Closed::Fail),
    ("selfWorkDown", Closed::Fail),
    ("draining", Closed::Fail),
    ("lowSpace", Closed::Fail),
];

/// A secret held in memory: `Debug` never shows it, and nothing writes it.
#[derive(Clone, PartialEq)]
pub struct Secret(String);

impl Secret {
    /// The value, for the one place that hands it to git.
    pub fn reveal(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret")
    }
}

fn token(value: &Value) -> Option<Secret> {
    let text = value.as_str()?;
    (!text.is_empty() && text.len() <= MAX_TOKEN && text.bytes().all(|b| b.is_ascii_graphic())).then(|| Secret(text.to_string()))
}

#[derive(Default)]
struct Held {
    copy: Option<Value>,
    github: Option<Secret>,
}

/// The one channel between the engine and the app.
pub struct AppLink {
    link: HostLink,
    held: Mutex<Held>,
}

/// The server's channel: what `POST /v1/task-engine` and the engine share.
pub static APP: AppLink = AppLink::new();

impl Default for AppLink {
    fn default() -> Self {
        AppLink::new()
    }
}

impl AppLink {
    /// An empty channel with no app.
    pub const fn new() -> Self {
        AppLink { link: HostLink::new(CALLS), held: Mutex::new(Held { copy: None, github: None }) }
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Whether an app exchanged lately.
    pub fn connected(&self) -> bool {
        self.link.connected()
    }

    /// [`HostLink::tell`].
    pub fn tell(&self, name: &str, args: Value) -> bool {
        self.link.tell(name, args)
    }

    /// [`HostLink::ask`].
    pub fn ask(&self, name: &str, args: Value, wait: Duration) -> Result<Value, Unanswered> {
        self.link.ask(name, args, wait)
    }

    /// [`HostLink::ask_until`].
    pub fn ask_until(&self, name: &str, args: Value, wait: Duration, stop: Option<&AtomicBool>) -> Result<Value, Unanswered> {
        self.link.ask_until(name, args, wait, stop)
    }

    /// [`HostLink::exchange`], taking the `"github"?: string | null` of the body too. A new app (`hello`) hands the token
    /// over again.
    pub fn exchange(&self, body: &Value, wait: Duration) -> Vec<Value> {
        {
            let mut held = self.held();
            if matches!(body.get("hello"), Some(Value::Bool(true))) {
                held.github = None;
            }
            if let Some(value) = body.get("github") {
                held.github = token(value);
            }
        }
        self.link.exchange(body, wait)
    }

    /// Keeps the app's last copy of the settings (and `me`, `lang`, `worktreesRoot`).
    pub fn set_copy(&self, copy: Value) {
        self.held().copy = Some(copy);
    }

    /// The last copy; `None` until an app sent one.
    pub fn copy(&self) -> Option<Value> {
        self.held().copy.clone()
    }

    /// The GitHub sign-in token the app handed over; without one git uses its own sign-in.
    pub fn github_token(&self) -> Option<Secret> {
        self.held().github.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_link::MAX_QUEUED;
    use std::sync::Arc;

    const SOON: Duration = Duration::from_millis(20);
    const LONG: Duration = Duration::from_secs(5);

    fn json(text: &str) -> Value {
        Value::parse(text).expect("JSON")
    }

    fn names(calls: &[Value]) -> Vec<String> {
        calls.iter().filter_map(|c| c.get("name").and_then(Value::as_str).map(str::to_string)).collect()
    }

    #[test]
    fn with_no_app_a_note_is_kept_or_dropped_and_a_question_fails() {
        let link = AppLink::new();
        assert!(link.tell("notify", json("{}")));
        assert!(!link.tell("progress", json("{}")));
        assert_eq!(link.ask("board.read", json("{}"), LONG), Err(Unanswered::Closed));
        assert_eq!(link.ask("rm", json("{}"), LONG), Err(Unanswered::Refused));
        assert!(!link.tell("board.read", json("{}")));
        assert_eq!(names(&link.exchange(&json(r#"{"hello":true}"#), SOON)), ["notify"]);
    }

    #[test]
    fn a_note_of_the_moment_is_handed_out_once() {
        let link = AppLink::new();
        link.exchange(&json("{}"), Duration::ZERO);
        assert!(link.tell("progress", json("{}")));
        assert_eq!(names(&link.exchange(&json("{}"), SOON)), ["progress"]);
        assert!(link.exchange(&json(r#"{"hello":true}"#), SOON).is_empty());
    }

    #[test]
    fn a_kept_note_is_sent_again_to_a_new_app_until_it_is_acknowledged() {
        let link = AppLink::new();
        link.tell("notify", json("{}"));
        assert_eq!(link.exchange(&json("{}"), SOON).len(), 1);
        assert!(link.exchange(&json("{}"), SOON).is_empty());
        assert_eq!(link.exchange(&json(r#"{"hello":true}"#), SOON).len(), 1);
        assert!(link.exchange(&json(r#"{"done":[{"id":1}]}"#), SOON).is_empty());
        assert!(link.exchange(&json(r#"{"hello":true}"#), SOON).is_empty());
    }

    fn asked(link: &Arc<AppLink>, wait: Duration) -> (std::thread::JoinHandle<Result<Value, Unanswered>>, f64) {
        link.exchange(&json("{}"), Duration::ZERO);
        let engine = Arc::clone(link);
        let waiting = std::thread::spawn(move || engine.ask("board.read", json("{}"), wait));
        let calls = link.exchange(&json("{}"), LONG);
        let id = calls[0].get("id").and_then(Value::as_f64).expect("an id");
        (waiting, id)
    }

    #[test]
    fn a_question_gets_the_apps_answer_or_its_error() {
        let link = Arc::new(AppLink::new());
        let (waiting, id) = asked(&link, LONG);
        link.exchange(&json(&format!(r#"{{"done":[{{"id":{id},"result":[1]}}]}}"#)), Duration::ZERO);
        assert_eq!(waiting.join().unwrap(), Ok(json("[1]")));
        let (waiting, id) = asked(&link, LONG);
        link.exchange(&json(&format!(r#"{{"done":[{{"id":{id},"error":"no"}}]}}"#)), Duration::ZERO);
        assert_eq!(waiting.join().unwrap(), Err(Unanswered::Failed("no".into())));
    }

    #[test]
    fn no_answer_in_time_is_an_error_and_the_app_is_told_to_stop() {
        let link = Arc::new(AppLink::new());
        let (waiting, id) = asked(&link, Duration::from_millis(100));
        assert_eq!(waiting.join().unwrap(), Err(Unanswered::TimedOut));
        let calls = link.exchange(&json("{}"), SOON);
        assert_eq!(names(&calls), ["cancel"]);
        assert_eq!(calls[0].get("args").and_then(|a| a.get("id")).and_then(Value::as_f64), Some(id));
    }

    #[test]
    fn a_restarted_app_ends_the_questions_the_old_one_had() {
        let link = Arc::new(AppLink::new());
        let (waiting, _) = asked(&link, LONG);
        link.exchange(&json(r#"{"hello":true}"#), Duration::ZERO);
        assert_eq!(waiting.join().unwrap(), Err(Unanswered::Closed));
    }

    #[test]
    fn the_token_stays_in_memory_and_out_of_debug_text() {
        let link = AppLink::new();
        link.exchange(&json(r#"{"github":"gho_made-up"}"#), Duration::ZERO);
        let held = link.github_token().expect("held");
        assert_eq!(held.reveal(), "gho_made-up");
        assert_eq!(format!("{held:?}"), "Secret");
        link.exchange(&json("{}"), Duration::ZERO);
        assert!(link.github_token().is_some(), "an exchange without it changes nothing");
        link.exchange(&json(r#"{"github":null}"#), Duration::ZERO);
        assert!(link.github_token().is_none());
        link.exchange(&json(r#"{"github":"a b"}"#), Duration::ZERO);
        assert!(link.github_token().is_none());
        link.exchange(&json(r#"{"github":"x"}"#), Duration::ZERO);
        link.exchange(&json(r#"{"hello":true}"#), Duration::ZERO);
        assert!(link.github_token().is_none(), "a new app hands it over again");
    }

    #[test]
    fn a_full_queue_drops_notes_and_not_questions() {
        let link = AppLink::new();
        for _ in 0..MAX_QUEUED + 5 {
            link.tell("notify", Value::Null);
        }
        let calls = link.exchange(&json("{}"), Duration::ZERO);
        assert_eq!(calls.len(), MAX_QUEUED);
        assert_eq!(calls[0].get("id").and_then(Value::as_f64), Some(6.0));
    }
}
