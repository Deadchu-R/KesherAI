//! The [`Host`] over the app link: the engine reads the app's settings copy and sends its notes as host calls
//! (docs/KESHERD.md, "Host calls"). Nothing seats it yet, and it has no agents: every run stays with the app.

use std::any::Any;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use super::runs::object;
use super::{word, Agents, Host};
use crate::detach::Detached;
use crate::json::Value;
use crate::tasks::app_link::AppLink;

/// The app, seen through its link.
pub struct AppHost {
    app: &'static AppLink,
    /// The background mode, whose drain must wait for the runs; `None` when kesherd ends with the app.
    background: Option<Arc<Detached>>,
}

impl AppHost {
    /// The host over `app`.
    pub fn new(app: &'static AppLink, background: Option<Arc<Detached>>) -> Self {
        AppHost { app, background }
    }

    fn copied(&self, key: &str) -> Option<Value> {
        self.app.copy().and_then(|copy| copy.get(key).cloned())
    }

    fn lang_is(&self, lang: &str) -> bool {
        self.copied("lang").is_some_and(|l| l.as_str() == Some(lang))
    }

    fn send(&self, name: &str, members: Vec<(&str, Value)>) {
        // A note the link does not take is one that is only of use now.
        self.app.tell(name, object(members));
    }
}

impl Agents for AppHost {
    fn begin_run(&self) -> Option<Box<dyn Any + Send>> {
        match &self.background {
            Some(background) => background.begin_run().map(|guard| Box::new(guard) as Box<dyn Any + Send>),
            None => Some(Box::new(())),
        }
    }
}

impl Host for AppHost {
    fn settings(&self) -> Value {
        // Without a copy the inbox is not enabled, so the engine does nothing.
        self.copied("settings").unwrap_or_else(|| object(Vec::new()))
    }

    fn now(&self) -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
    }

    fn notify(&self, title: &str, body: &str) {
        self.send("notify", vec![("title", Value::text(title)), ("body", Value::text(body)), ("opts", object(Vec::new()))]);
    }

    fn note(&self, note: &Value) {
        let opts = match note {
            Value::Obj(members) => members.iter().filter(|(k, _)| k != "notify" && k != "body").cloned().collect(),
            _ => Vec::new(),
        };
        self.send("notify", vec![("title", Value::text(word(note, "notify"))), ("body", Value::text(word(note, "body"))), ("opts", Value::Obj(opts))]);
    }

    fn changed(&self, _task: &Value) {
        self.send("changed", Vec::new());
    }

    fn asks_closed(&self, requests: &[String]) {
        self.send("asksClosed", vec![("ids", Value::Arr(requests.iter().map(Value::text).collect()))]);
    }

    fn message_answered(&self, request: &str, answer: &str) {
        self.send("messageAnswered", vec![("requestId", Value::text(request)), ("answer", Value::text(answer))]);
    }

    fn english(&self) -> bool {
        self.lang_is("en")
    }

    fn hebrew(&self) -> bool {
        self.lang_is("he")
    }

    fn me(&self) -> (Option<String>, Option<String>) {
        let me = self.copied("me");
        let part = |key: &str| me.as_ref().and_then(|m| m.get(key)).and_then(Value::as_str).map(str::to_string);
        (part("username"), part("home"))
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::protocol::Request;

    fn link() -> &'static AppLink {
        Box::leak(Box::default())
    }

    #[test]
    fn the_settings_are_the_apps_copy_and_the_notes_are_its_host_calls() {
        let app = link();
        let host = AppHost::new(app, None);
        assert_eq!(host.settings().write(), "{}");
        app.set_copy(Value::parse(r#"{"settings":{"enabled":true},"lang":"he","me":{"username":"someone"}}"#).unwrap());
        assert_eq!(host.settings().write(), r#"{"enabled":true}"#);
        assert!(host.hebrew() && !host.english());
        assert_eq!(host.me(), (Some("someone".to_string()), None));
        host.note(&Value::parse(r##"{"notify":"T","body":"B","path":"#/task-inbox","phone":true}"##).unwrap());
        host.message_answered("one", "allow");
        let calls = app.exchange(&Value::parse(r#"{"hello":true}"#).unwrap(), Duration::ZERO);
        let said: Vec<String> = calls.iter().map(|c| format!("{} {}", word(c, "name"), c.get("args").map_or_else(String::new, Value::write))).collect();
        assert_eq!(said, [r##"notify {"title":"T","body":"B","opts":{"path":"#/task-inbox","phone":true}}"##, r#"messageAnswered {"requestId":"one","answer":"allow"}"#]);
    }

    #[test]
    fn no_run_starts_while_the_background_kesherd_drains() {
        let background = Arc::new(Detached::new(&std::env::temp_dir(), "made-up-key-0123456789", 1, "test"));
        let host = AppHost::new(link(), Some(Arc::clone(&background)));
        assert!(host.begin_run().is_some());
        let stop = Request { method: "POST".into(), path: "/v1/detach/stop".into(), query: "mode=drain".into(), headers: vec![("authorization".into(), "Bearer made-up-key-0123456789".into())] };
        assert_eq!(background.answer(&stop).map(|a| a.0), Some(200));
        assert!(host.begin_run().is_none());
    }
}
