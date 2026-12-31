//! R197: the watch against what the TypeScript did (packages/core/src/github-watch.identity.test.ts writes
//! `fixtures/github_watch.jsonl`), the timer and the model turns. GitHub and the model are made up.

use std::cell::RefCell;
use std::time::Duration;

use kesher_core::github_pr::{GitHubApi, Reply, Transport};
use kesher_core::github_watch::*;
use kesher_core::json::Value;

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

struct App<'a> {
    case: &'a Value,
    watch: RefCell<Option<Value>>,
    events: RefCell<Vec<Value>>,
}

impl Transport for App<'_> {
    fn send(&self, method: &str, url: &str, _headers: &[(&str, &str)], body: Option<&str>) -> Result<Reply, String> {
        let path = url.strip_prefix("https://api.github.com").expect("only GitHub");
        let mut event = vec![("request", Value::Str(format!("{method} {path}")))];
        event.extend(body.map(|b| ("body", Value::text(b))));
        self.events.borrow_mut().push(object(event));
        let route = path.split('?').next().unwrap();
        let (checks, pr) = (self.case.get("checks").and_then(Value::as_str), text(self.case, "pr"));
        let reply = |status: u16, body: String| Ok(Reply { status, reason: String::new(), body });
        if method == "PUT" {
            let status = self.case.get("merge").and_then(Value::as_f64).unwrap() as u16;
            return reply(status, r#"{"message":"made-up refusal"}"#.into());
        }
        if route.ends_with("/logs") {
            return reply(200, "2026-01-01T00:00:00.000Z made-up failure\n".into());
        }
        if route.ends_with("/jobs") {
            return reply(200, r#"{"jobs":[{"id":5,"name":"build","conclusion":"failure"}]}"#.into());
        }
        if route.ends_with("/actions/runs") {
            let run = checks.map_or_else(String::new, |c| format!(r#"{{"id":1,"name":"CI","status":"completed","conclusion":"{c}"}}"#));
            return reply(200, format!(r#"{{"workflow_runs":[{run}]}}"#));
        }
        if pr == "none" {
            return reply(200, "[]".into());
        }
        let state = if pr == "merged" { r#""closed","merged_at":"2026-01-01""#.to_string() } else { format!(r#""{pr}""#) };
        reply(200, format!(r#"[{{"number":7,"title":"made-up","html_url":"https://example.invalid/7","state":{state},"head":{{"ref":"work","sha":"{}"}},"base":{{"ref":"main"}}}}]"#, "0".repeat(40)))
    }
}

impl WatchHost for App<'_> {
    fn chats(&self) -> Vec<Value> {
        let kind = self.case.get("kind").cloned().unwrap_or(Value::text("code"));
        let mut chat = vec![("id", Value::text("c1")), ("kind", kind)];
        chat.extend(self.watch.borrow().clone().map(|w| ("prWatch", w)));
        vec![object(chat)]
    }
    fn active(&self, _id: &str) -> bool {
        self.case.get("active") == Some(&Value::Bool(true))
    }
    fn repo(&self, _chat: &Value) -> Option<Repo> {
        Some(Repo { key: "r".into(), github: Some("example/example".into()), branch: Some("work".into()) })
    }
    fn watch_of(&self, _id: &str) -> Option<Value> {
        self.watch.borrow().clone()
    }
    fn set_watch(&self, _id: &str, watch: Option<Value>) -> Result<(), String> {
        self.events.borrow_mut().push(object(vec![("watch", watch.clone().unwrap_or(Value::Null))]));
        *self.watch.borrow_mut() = watch;
        Ok(())
    }
    fn send(&self, _id: &str, message: &str) -> Result<(), String> {
        self.events.borrow_mut().push(object(vec![("send", Value::text(message))]));
        Ok(())
    }
    fn notify(&self, notice: Value) {
        self.events.borrow_mut().push(object(vec![("notify", notice)]));
    }
    fn lock(&self, _key: &str) -> bool {
        true
    }
    fn unlock(&self, _key: &str) {}
}

#[test]
fn the_same_as_the_typescript() {
    let mut seen = 0;
    for line in include_str!("fixtures/github_watch.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        seen += 1;
        let input = case.get("in").unwrap();
        let app = App { case: input, watch: RefCell::new(input.get("watch").cloned()), events: RefCell::default() };
        let api = GitHubApi { transport: &app, token: Some("made-up"), connected: true };
        // The title's language is the app's; the fixture holds what the TypeScript chose.
        let hebrew = line.contains(r#""title":"✅ ה"#) || line.contains(r#""title":"⚠️ המ"#);
        let passes: Vec<Value> = (0..2)
            .map(|_| {
                tick(&api, &app, hebrew);
                Value::Arr(app.events.take())
            })
            .collect();
        assert_eq!(Value::Arr(passes).write(), case.get("out").unwrap().write(), "{}", input.write());
    }
    assert!(seen > 10);
}

#[test]
fn the_timer_runs_until_dropped() {
    let (tx, rx) = std::sync::mpsc::channel();
    let timer = start(Duration::from_millis(5), move || {
        let _ = tx.send(());
    });
    rx.recv_timeout(Duration::from_secs(5)).unwrap();
    drop(timer);
    while rx.try_recv().is_ok() {}
    assert!(rx.recv_timeout(Duration::from_millis(30)).is_err());
}

#[test]
fn the_model_turns() {
    let ask = |prompt: &str| {
        assert!(!prompt.is_empty());
        Ok("A title\n\nThe body".to_string())
    };
    assert_eq!(pr_text(&ask, "- one", "1 file").unwrap().0, "A title");
    assert!(commit_message(&ask, "+x", &[], 4000).unwrap().starts_with("A title"));
    assert!(review(&ask, "  ", &[]).is_err());
    assert!(review(&ask, "+x", &["a".to_string()]).is_ok());
    assert!(pr_text(&|_| Ok(String::new()), "", "").is_err());
}
