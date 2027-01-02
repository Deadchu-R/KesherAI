//! The [`Host`] over the app link: the engine reads the app's settings copy, sends its notes and asks for the task
//! board and the coding connection as host calls (docs/KESHERD.md, "Host calls"). Claude Code, Codex and Antigravity
//! are this PC's own programs ([`Installed`]).

use std::any::Any;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::Tenure;
use super::runs::object;
use super::{Helpers, word, Agents, Board, ClaudeTool, CodexTool, Coder, Host, NoReport, Researcher};
use crate::tasks::acp::Handlers;
use crate::tasks::agy_run::Chat;
use super::programs::Installed;
use crate::detach::Detached;
use crate::json::Value;
use crate::tasks::app_link::{AppLink, Unanswered};

/// The setting that hands the task inbox to kesherd (`taskInbox.engine`); `app`, the default, keeps it in the app.
pub const ENGINE_SETTING: (&str, &str) = ("engine", "kesherd");

/// A quick question of the app.
const ASK: Duration = Duration::from_secs(30);
/// The longest a review is waited for.
const REVIEW: Duration = Duration::from_secs(90);
/// The longest coding run waited for.
const RUN: Duration = Duration::from_secs(8 * 3_600);

/// Whether the app's copy hands the inbox to kesherd.
pub(crate) fn chosen(app: &AppLink) -> bool {
    app.copy().is_some_and(|c| c.get("settings").and_then(|s| s.get(ENGINE_SETTING.0)).and_then(Value::as_str) == Some(ENGINE_SETTING.1))
}

struct AppBoard(&'static AppLink);

impl Board for AppBoard {
    fn change(&self, by: &str, ops: Value) -> Result<Value, String> {
        let args = object(vec![("by", Value::text(by)), ("changes", ops)]);
        self.0.ask("board.change", args, ASK).map_err(|e| format!("the app did not answer: {e:?}"))
    }

    fn read(&self) -> Result<Value, String> {
        self.0.ask("board.read", object(Vec::new()), ASK).map_err(|e| format!("the app did not answer: {e:?}"))
    }
}

struct AppHelpers(&'static AppLink);

impl Helpers for AppHelpers {
    fn ask(&self, system: &str, prompt: &str, can_train: bool) -> Result<(String, String), String> {
        let args = object(vec![("system", Value::text(system)), ("prompt", Value::text(prompt)), ("canTrain", Value::Bool(can_train))]);
        let answer = self.0.ask("helpers.ask", args, REVIEW).map_err(|e| format!("the app did not answer: {e:?}"))?;
        let text = word(&answer, "text");
        if text.is_empty() {
            return Err("no model answered".into());
        }
        Ok((text.to_string(), word(&answer, "model").to_string()))
    }

    fn look(&self, system: &str, prompt: &str) -> Option<String> {
        let args = object(vec![("system", Value::text(system)), ("prompt", Value::text(prompt))]);
        let answer = self.0.ask("helpers.look", args, REVIEW).ok()?;
        answer.as_str().or_else(|| answer.get("text").and_then(Value::as_str)).map(str::to_string)
    }
}

fn unknown_busy() -> Value {
    object(vec![("free", Value::Bool(false)), ("reasons", Value::Arr(vec![Value::text("the computer could not be checked")]))])
}

struct AppResearcher(&'static AppLink);

impl Researcher for AppResearcher {
    fn ready(&self) -> bool {
        matches!(self.0.ask("research.ready", object(Vec::new()), ASK), Ok(Value::Bool(true)))
    }

    fn write(&self, question: &str, model: Option<&str>, wait: Duration, stop: &AtomicBool) -> Result<String, NoReport> {
        let mut args = vec![("question", Value::text(question))];
        args.extend(model.map(|m| ("model", Value::text(m))));
        let name = if model.is_some() { "research.viaModel" } else { "research.run" };
        match self.0.ask_until(name, object(args), wait, Some(stop)) {
            Ok(answer) => Ok(answer.as_str().unwrap_or_default().to_string()),
            Err(Unanswered::Failed(why)) => Err(NoReport::Failed(why)),
            Err(Unanswered::TimedOut) => Err(NoReport::Timeout),
            Err(Unanswered::Closed | Unanswered::Refused) => Err(NoReport::Gone),
        }
    }
}

struct AppCoder(&'static AppLink);

impl Coder for AppCoder {
    fn plan(&self, ask: &Value) -> Result<Value, String> {
        self.0.ask("agent.plan", ask.clone(), ASK).map_err(|e| format!("{e:?}"))
    }

    fn relay(&self, call: &'static str, ask: &Value) -> Result<Value, String> {
        // A check tries each model of the relay, so it may take minutes.
        self.0.ask(call, ask.clone(), RUN).map_err(|e| format!("{e:?}"))
    }

    fn has_key(&self, connection: &str) -> bool {
        let args = object(vec![("id", Value::text(connection)), ("do", Value::text("ready"))]);
        matches!(self.0.ask("coder.free", args, ASK), Ok(Value::Bool(true)))
    }

    fn usage_of(&self, connection: &str) -> Option<(f64, f64)> {
        let args = object(vec![("id", Value::text(connection)), ("do", Value::text("usage"))]);
        let answer = self.0.ask("coder.free", args, ASK).ok()?;
        Some((answer.get("used")?.as_f64()?, answer.get("limit")?.as_f64()?))
    }

    fn models_of(&self, connection: &str) -> Vec<String> {
        let args = object(vec![("id", Value::text(connection)), ("do", Value::text("models"))]);
        match self.0.ask("coder.free", args, ASK) {
            Ok(Value::Arr(a)) => a.iter().filter_map(|m| m.as_str().map(str::to_string)).collect(),
            _ => Vec::new(),
        }
    }

    fn models(&self) -> Vec<String> {
        match self.0.ask("coder.models", object(Vec::new()), ASK) {
            Ok(Value::Arr(a)) => a.iter().filter_map(|m| m.as_str().map(str::to_string)).collect(),
            _ => Vec::new(),
        }
    }

    fn ready(&self) -> bool {
        matches!(self.0.ask("coder.ready", object(Vec::new()), ASK), Ok(Value::Bool(true)))
    }

    fn run(&self, ask: &Value, stop: &AtomicBool) -> Result<String, String> {
        match self.0.ask_until("coder.run", ask.clone(), RUN, Some(stop)) {
            Ok(answer) => Ok(word(&answer, "text").to_string()),
            Err(Unanswered::Failed(why)) => Err(why),
            Err(e) => Err(format!("the app did not finish the run: {e:?}")),
        }
    }
}

/// The app, seen through its link.
pub struct AppHost {
    app: &'static AppLink,
    /// The background mode, whose drain must wait for the runs; `None` when kesherd ends with the app.
    background: Option<Arc<Detached>>,
    /// This PC's programs; `None`: no agents.
    installed: Option<Installed>,
    /// The settings count only while they choose kesherd.
    gated: bool,
    /// The owner lock of a seated engine's data folder.
    tenure: Option<Arc<Tenure>>,
}

impl AppHost {
    /// The host over `app`.
    pub fn new(app: &'static AppLink, background: Option<Arc<Detached>>) -> Self {
        AppHost { app, background, installed: None, gated: false, tenure: None }
    }

    /// The host of a seated engine: it has this PC's agents, keeps Claude Code's files under `data`, and reads no
    /// settings (so nothing runs) until they hand the inbox to kesherd.
    pub fn seated(app: &'static AppLink, background: Option<Arc<Detached>>, data: &Path) -> Self {
        AppHost { app, background, installed: Some(Installed::new(data)), gated: true, tenure: Some(Tenure::new(data)) }
    }

    fn copied(&self, key: &str) -> Option<Value> {
        self.app.copy().and_then(|copy| copy.get(key).cloned())
    }

    /// This computer's clock minus UTC in minutes, as the app sent it; 0 without it.
    fn zone(&self) -> f64 {
        self.copied("zone").and_then(|z| z.as_f64()).filter(|z| z.abs() <= 900.0).unwrap_or(0.0)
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
    fn recheck(&self) {
        if let Some(installed) = &self.installed {
            installed.forget();
        }
    }

    fn free_bytes(&self, folder: &std::path::Path) -> Option<u64> {
        crate::drive_guard::free_bytes_of(folder).map(|free| free as u64)
    }

    fn temp_dir(&self) -> Option<std::path::PathBuf> {
        Some(std::env::temp_dir())
    }

    fn codex(&self) -> Option<CodexTool> {
        let zone = self.zone();
        self.installed.as_ref()?.codex().map(|tool| CodexTool { zone, ..tool })
    }

    fn claude(&self) -> Option<ClaudeTool> {
        self.installed.as_ref()?.claude()
    }

    fn board(&self) -> Option<Arc<dyn Board>> {
        self.app.connected().then(|| Arc::new(AppBoard(self.app)) as Arc<dyn Board>)
    }

    fn helpers(&self) -> Option<Arc<dyn Helpers>> {
        self.app.connected().then(|| Arc::new(AppHelpers(self.app)) as Arc<dyn Helpers>)
    }

    fn coder(&self) -> Option<Arc<dyn Coder>> {
        self.app.connected().then(|| Arc::new(AppCoder(self.app)) as Arc<dyn Coder>)
    }

    fn has_agy(&self) -> bool {
        self.installed.as_ref().is_some_and(Installed::has_agy)
    }

    fn agy(&self, cwd: &str, handlers: &mut dyn Handlers) -> Result<Box<dyn Chat>, String> {
        match &self.installed {
            Some(installed) => installed.agy(cwd, handlers),
            None => Err("Antigravity is not available in this KesherAI.".into()),
        }
    }

    fn begin_run(&self) -> Option<Box<dyn Any + Send>> {
        // Under an owner lock nothing starts once the app has the inbox again, or without the lock.
        let held = match &self.tenure {
            Some(tenure) if chosen(self.app) => Some(tenure.begin()?),
            Some(_) => return None,
            None => None,
        };
        let drain = match &self.background {
            Some(background) => Some(background.begin_run()?),
            None => None,
        };
        Some(Box::new((held, drain)))
    }
}

impl Host for AppHost {
    fn burst_ms(&self) -> f64 {
        90_000.0
    }

    fn tenure(&self) -> Option<Arc<Tenure>> {
        self.tenure.clone()
    }

    fn claim_holder(&self) -> Option<String> {
        self.copied("claimHolder").and_then(|h| h.as_str().map(str::to_string)).filter(|h| !h.is_empty())
    }

    fn self_work_down(&self) -> bool {
        matches!(self.app.ask("selfWorkDown", object(Vec::new()), ASK), Ok(Value::Bool(true)))
    }

    fn pc_busy(&self) -> bool {
        // No answer is not "free".
        let answer = self.app.ask("busy", object(Vec::new()), ASK);
        !answer.is_ok_and(|a| a.get("free") == Some(&Value::Bool(true)))
    }

    fn busy_view(&self) -> Value {
        let args = object(vec![("view", Value::Bool(true))]);
        match self.app.ask("busy", args, ASK) {
            Ok(answer @ Value::Obj(_)) => answer,
            _ => unknown_busy(),
        }
    }

    fn open_chat(&self, id: &str) -> Result<String, String> {
        match self.app.ask("chat.open", object(vec![("id", Value::text(id))]), RUN) {
            Ok(answer) => Ok(word(&answer, "title").to_string()),
            Err(Unanswered::Failed(why)) => Err(why),
            Err(e) => Err(format!("The chat was not opened: {e:?}")),
        }
    }

    fn game_running(&self) -> bool {
        matches!(self.app.ask("gameActive", object(Vec::new()), ASK), Ok(Value::Bool(true)))
    }

    fn zone(&self) -> f64 {
        AppHost::zone(self)
    }

    fn settings(&self) -> Value {
        // Without a copy the inbox is not enabled, so the engine does nothing.
        if self.gated && !chosen(self.app) {
            return object(Vec::new());
        }
        self.copied("settings").unwrap_or_else(|| object(Vec::new()))
    }

    fn worktrees_root(&self) -> Option<std::path::PathBuf> {
        self.copied("worktreesRoot").and_then(|v| v.as_str().map(std::path::PathBuf::from))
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

    fn researcher(&self) -> Option<Arc<dyn Researcher>> {
        self.app.connected().then(|| Arc::new(AppResearcher(self.app)) as Arc<dyn Researcher>)
    }

    fn save_report(&self, name: &str, text: &str) {
        self.send("saveReport", vec![("name", Value::text(name)), ("text", Value::text(text))]);
    }

    fn for_claude(&self, kind: &str, text: &str) {
        self.send("forClaude", vec![("kind", Value::text(kind)), ("text", Value::text(text))]);
    }

    fn changed(&self, task: &Value) {
        // Only what the phone's progress note is made of; the page reads the state for the rest.
        let kept = |key: &str| matches!(key, "id" | "title" | "status" | "plan" | "steps" | "startedAt" | "endedAt" | "maxMinutes" | "kind" | "acceptance" | "runBy" | "maxFiles" | "goal" | "check" | "label" | "modelUsed");
        let note = match task {
            Value::Obj(members) => Value::Obj(members.iter().filter(|(key, _)| kept(key)).cloned().collect()),
            _ => Value::Null,
        };
        self.send("changed", vec![("task", note)]);
    }

    fn chat_code_changed(&self) {
        self.send("chatCodeChanged", Vec::new());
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

    fn design_proposals(&self) -> Vec<Value> {
        match self.app.ask("designProposals", object(Vec::new()), ASK) {
            Ok(Value::Arr(all)) => all,
            _ => Vec::new(),
        }
    }

    fn me(&self) -> (Option<String>, Option<String>) {
        let me = self.copied("me");
        let part = |key: &str| me.as_ref().and_then(|m| m.get(key)).and_then(Value::as_str).map(str::to_string);
        (part("username"), part("home"))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::Ordering;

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
        assert_eq!(host.zone(), 0.0);
        app.set_copy(Value::parse(r#"{"zone":-180}"#).unwrap());
        assert_eq!(host.zone(), -180.0);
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
    fn the_board_and_the_coder_are_the_apps_and_a_stop_cancels_the_run() {
        let app = link();
        let host = AppHost::new(app, None);
        assert!(host.board().is_none() && host.coder().is_none() && host.codex().is_none() && host.claude().is_none() && !host.has_agy());
        app.exchange(&Value::parse(r#"{"hello":true}"#).unwrap(), Duration::ZERO);
        let (board, coder) = (host.board().unwrap(), host.coder().unwrap());
        let stop = AtomicBool::new(false);
        std::thread::scope(|scope| {
            let next = || app.exchange(&object(Vec::new()), Duration::from_secs(10)).remove(0);
            let answer = |call: &Value, result: &str| {
                let id = call.get("id").cloned().unwrap();
                let done = object(vec![("id", id), ("result", Value::parse(result).unwrap())]);
                app.exchange(&object(vec![("done", Value::Arr(vec![done]))]), Duration::ZERO);
            };
            let added = scope.spawn(|| board.change("claude", Value::Arr(Vec::new())));
            let call = next();
            assert_eq!((word(&call, "name"), call.get("args").unwrap().write().as_str()), ("board.change", r#"{"by":"claude","changes":[]}"#));
            answer(&call, r#"{"added":[{"id":"b1"}]}"#);
            assert_eq!(added.join().unwrap().unwrap().write(), r#"{"added":[{"id":"b1"}]}"#);

            let run = scope.spawn(|| coder.run(&object(Vec::new()), &stop));
            let call = next();
            answer(&call, r#"{"text":"done"}"#);
            assert_eq!(run.join().unwrap(), Ok("done".to_string()));

            let run = scope.spawn(|| coder.run(&object(Vec::new()), &stop));
            let call = next();
            stop.store(true, Ordering::SeqCst);
            assert_eq!(run.join().unwrap(), Err("stopped".to_string()));
            let cancel = next();
            assert_eq!(word(&cancel, "name"), "cancel");
            assert_eq!(cancel.get("args").and_then(|a| a.get("id")), call.get("id"));
        });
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
