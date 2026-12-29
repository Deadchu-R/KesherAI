//! MC1.4: the gate, the reviewer and the computer tasks replay what the TypeScript recorded
//! (tools/identity/fixtures/control-guard.ts writes the fixture; made-up data only).

mod golden;

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use kesher_core::agent::api::{ModelReply, ModelRequest, ModelTurn};
use kesher_core::agent::finish::Verdict;
use kesher_core::control::gate::{CallFacts, Chat, HandOver, Outcome, Place, Session, Target};
use kesher_core::control::handover::{self, Watch};
use kesher_core::control::reviewer::{self, Meta, Pick};
use kesher_core::control_policy::{Family, Log, Mode, Scripts, Settings};
use kesher_core::json::Value;

const OWN: &str = "example-pc";
const NOW: f64 = 1_000_000.0;

fn part(name: &str) -> Value {
    let lines = golden::cases("control-guard");
    lines.into_iter().map(|(_, v)| v).find(|v| text(v, "part") == Some(name)).expect("the part")
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn owned(v: &Value, key: &str) -> Option<String> {
    text(v, key).map(str::to_string)
}

fn yes(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    list(v).iter().map(|s| s.as_str().expect("text").to_string()).collect()
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn optional(members: Vec<(&str, Option<Value>)>) -> Value {
    object(members.into_iter().filter_map(|(k, v)| v.map(|v| (k, v))).collect())
}

fn sorted(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        other => other.clone(),
    }
}

fn settings(base: &Value, over: Option<&Value>) -> Settings {
    let at = |key: &str| over.and_then(|o| o.get(key)).or_else(|| base.get(key));
    let word = |key: &str| at(key).and_then(Value::as_str).unwrap_or_default();
    let flag = |key: &str| at(key) == Some(&Value::Bool(true));
    Settings {
        mode: Mode::from_word(word("mode")).expect("mode"),
        helper_mode: Mode::from_word(word("helperMode")).expect("helper mode"),
        skip_allowed: flag("skipAllowed"),
        skip_acts: flag("skipActs"),
        scripts: Scripts::from_word(word("js")).expect("js"),
        sensitive: strings(at("sensitive")),
        blocked: strings(at("blocked")),
        helper_always: flag("helperAlways"),
    }
}

/// The fixture's made-up tool.
struct Tool<'a> {
    case: &'a Value,
    calls: &'a RefCell<Vec<Value>>,
}

impl Place for Tool<'_> {
    fn target(&self, input: &Value) -> Target {
        let Some(w) = self.case.get("where") else { return Target::default() };
        let given = owned(input, "url");
        let host = given.as_deref().map(|u| u.split('/').nth(2).expect("a host").to_string());
        Target {
            site: host.or_else(|| owned(w, "site")),
            url: given.or_else(|| owned(w, "url")),
            app: owned(w, "app"),
            window: owned(w, "window"),
            target: owned(w, "target"),
            granted: yes(w, "granted"),
            typed_chars: w.get("typedChars").and_then(Value::as_f64).map(|n| n as u64),
            secret_field: yes(w, "secretField"),
            browser: owned(w, "browser"),
        }
    }
    fn ask_first(&self, _input: &Value) -> Option<String> {
        owned(self.case, "askFirst")
    }
    fn human_used(&self) -> bool {
        self.case.get("where").is_some_and(|w| yes(w, "humanUsed"))
    }
    fn human_resume(&self) {
        self.calls.borrow_mut().push(object(vec![("call", Value::text("humanResume"))]));
    }
    fn crop(&self) -> Option<Vec<u8>> {
        self.case.get("where").is_some_and(|w| yes(w, "picture")).then(|| b"png".to_vec())
    }
}

struct Fake<'a> {
    base: &'a Value,
    case: &'a Value,
    calls: &'a RefCell<Vec<Value>>,
}

fn meta_value(m: &Meta) -> Value {
    let some = |v: &Option<String>| v.as_ref().map(|v| Value::text(v.as_str()));
    optional(vec![
        ("asked", Some(Value::Arr(m.asked.iter().map(|a| Value::text(a.as_str())).collect()))),
        ("helper", some(&m.helper)),
        ("kind", Some(Value::text(if m.kind == Family::Browser { "browser" } else { "computer" }))),
        ("tool", Some(Value::text(m.tool.as_str()))),
        ("target", some(&m.target)),
        ("site", some(&m.site)),
        ("app", some(&m.app)),
        ("typedChars", m.typed_chars.map(|n| Value::number(n as f64))),
    ])
}

impl Chat for Fake<'_> {
    fn settings(&self) -> Settings {
        settings(self.base, self.case.get("settings"))
    }
    fn now(&self) -> f64 {
        NOW
    }
    fn review(&self, meta: &Meta) -> Option<Verdict> {
        let says = text(self.case, "reviewer").filter(|r| *r != "none")?;
        self.calls.borrow_mut().push(object(vec![("call", Value::text("reviewer")), ("saw", meta_value(meta))]));
        let allow = says == "allow";
        (says != "fails").then(|| Verdict { allow, reason: if allow { "asked for" } else { "unsure" }.to_string() })
    }
    fn save_crop(&self, _png: &[u8]) -> Option<String> {
        Some("asset-1".to_string())
    }
    fn hand_over(&self, question: &str, card: &HandOver, _watch: Option<Watch>) -> Option<String> {
        let answer = owned(self.case, "handOver")?;
        let info = optional(vec![
            ("wall", Some(Value::text("login"))),
            ("site", Some(Value::text(card.site.as_str()))),
            ("browser", Some(Value::text(card.browser.as_str()))),
            ("takeover", Some(Value::text(card.takeover.as_str()))),
            ("step", card.step.as_ref().map(|s| Value::text(s.as_str()))),
            ("app", card.app.as_ref().map(|s| Value::text(s.as_str()))),
            ("monitor", card.monitor.map(|n| Value::number(f64::from(n)))),
        ]);
        self.calls.borrow_mut().push(object(vec![("call", Value::text("handOver")), ("question", Value::text(question)), ("info", info)]));
        Some(answer)
    }
}

/// The card or answer as the fixture writes it; the expiry is checked and then marked.
fn shown(outcome: &Outcome) -> Value {
    match outcome {
        Outcome::Allow { reason, note } => optional(vec![
            ("action", Some(Value::text("allow"))),
            ("reason", Some(Value::text(reason.as_str()))),
            ("note", note.as_ref().map(|n| Value::text(n.as_str()))),
        ]),
        Outcome::Deny { reason } => object(vec![("action", Value::text("deny")), ("reason", Value::text(reason.as_str()))]),
        Outcome::Ask(card) => {
            let Value::Obj(mut control) = card.control.clone() else { panic!("a card") };
            for (k, v) in &mut control {
                if k == "expiresAt" {
                    assert_eq!(v.as_str(), Some("1970-01-01T00:21:40.000Z"));
                    *v = Value::text("<now+5m>");
                }
            }
            optional(vec![
                ("action", Some(Value::text("ask"))),
                ("reason", Some(Value::text(card.reason.as_str()))),
                ("noAlways", Some(Value::Bool(card.no_always))),
                ("control", Some(Value::Obj(control))),
                ("timeoutMs", Some(Value::number(300_000.0))),
                ("editable", card.edit_field.map(|_| Value::Bool(true))),
            ])
        }
    }
}

#[test]
fn the_gate_answers_as_the_typescript_does() {
    let gate = part("gate");
    let base = gate.get("settings").expect("settings");
    for recorded in list(gate.get("cases")) {
        let case = recorded.get("case").expect("case");
        let why = text(case, "why").expect("why");
        let calls = RefCell::new(Vec::new());
        let tool = Tool { case, calls: &calls };
        let chat = Fake { base, case, calls: &calls };
        let (mut log, mut sites) = (Log::default(), Vec::new());
        let mut session = Session { chat_id: "chat-1", own: OWN, chat: &chat, log: &mut log, sites: &mut sites };
        let info = case.get("info");
        let facts = CallFacts {
            always: info.is_some_and(|i| yes(i, "always")),
            asked: info.and_then(|i| i.get("asked")).map_or_else(|| vec!["buy shoes on shop.example".to_string()], |a| strings(Some(a))),
            plan: info.is_some_and(|i| yes(i, "plan")),
            helper: info.and_then(|i| owned(i, "helper")),
            scope: info.and_then(|i| owned(i, "scope")),
        };
        let name = text(case, "tool").expect("tool");
        let input = case.get("input").cloned().unwrap_or_else(|| object(vec![]));
        let first = session.gate(name, &tool, &input, &facts);
        assert_eq!(Value::Bool(first.is_some()), *recorded.get("gated").expect("gated"), "{why}");
        if let Some(first) = &first {
            let expected = recorded.get("result").expect("result");
            assert_eq!(sorted(&shown(first)), sorted(expected), "{why}");
            if let (Some(decided), Outcome::Ask(card)) = (case.get("decided"), first) {
                let word = |i: usize| match list(Some(decided))[i].as_str().expect("word") {
                    "allow" => "allow",
                    "deny" => "deny",
                    "always" => "always",
                    "expired" => "expired",
                    "user" => "user",
                    _ => "timeout",
                };
                session.decided(card, word(0), word(1));
            }
            if let Outcome::Ask(card) = first {
                for (edit, expected) in list(case.get("edits")).iter().zip(list(recorded.get("rechecks"))) {
                    let got = session.recheck(card, &tool, edit.get("input").expect("input"), "address changed", text(edit, "by") == Some("app"));
                    let (action, reason) = match got {
                        Ok(r) => ("allow", r),
                        Err(r) => ("deny", r),
                    };
                    assert_eq!(object(vec![("action", Value::text(action)), ("reason", Value::text(reason))]), *expected.get("result").expect("result"), "{why}");
                }
            }
            if yes(case, "again") {
                let again = session.gate(name, &tool, &input, &facts).expect("gated");
                assert_eq!(sorted(&shown(&again)), sorted(recorded.get("again").expect("again")), "{why}");
            }
        }
        assert_eq!(sorted(&Value::Arr(calls.borrow().clone())), sorted(recorded.get("calls").expect("calls")), "{why}");
        let logged: Vec<Value> = log
            .last(0, None)
            .into_iter()
            .map(|(_, e)| {
                let some = |v: &Option<String>| v.as_ref().map(|v| Value::text(v.as_str()));
                optional(vec![
                    ("chatId", some(&e.chat_id)),
                    ("helper", some(&e.helper)),
                    ("kind", Some(Value::text(e.kind))),
                    ("tool", Some(Value::text(e.tool.as_str()))),
                    ("site", some(&e.site)),
                    ("app", some(&e.app)),
                    ("target", some(&e.target)),
                    ("edited", some(&e.edited)),
                    ("decision", Some(Value::text(e.decision))),
                    ("by", Some(Value::text(e.by))),
                    ("reason", some(&e.reason)),
                ])
            })
            .collect();
        assert_eq!(sorted(&Value::Arr(logged)), sorted(recorded.get("log").expect("log")), "{why}");
        assert_eq!(sites, strings(recorded.get("sites")), "{why}");
    }
}

/// A model that answers with fixed text, fails, or waits until it is told to stop.
struct Scripted(Result<&'static str, bool>, Option<String>);

impl ModelTurn for Scripted {
    fn turn(&mut self, request: &ModelRequest, stop: &AtomicBool, _on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        self.1 = Some(request.messages[1].content.clone());
        match self.0 {
            Ok(text) => Ok(ModelReply { text: text.to_string(), tool_calls: vec![], usage: None, truncated: None }),
            Err(hangs) => {
                while hangs && !stop.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(2));
                }
                Err("made-up failure".to_string())
            }
        }
    }
}

#[test]
fn the_reviewer_reads_only_the_description_and_never_fails_open() {
    let recorded = part("reviewer");
    let m = recorded.get("meta").expect("meta");
    let meta = Meta {
        asked: strings(m.get("asked")),
        helper: None,
        kind: Family::Browser,
        tool: owned(m, "tool").expect("tool"),
        target: owned(m, "target"),
        site: owned(m, "site"),
        app: None,
        typed_chars: Some(3),
    };
    assert_eq!(reviewer::prompt(&meta), text(&recorded, "prompt").expect("prompt"));
    let stop = AtomicBool::new(false);
    for case in list(recorded.get("cases")) {
        let why = text(case, "why").expect("why");
        let (script, local, limit) = match why {
            "no model" => (None, true, reviewer::TIMEOUT),
            "a cloud model is not asked" => (Some(Ok("ALLOW: x")), false, reviewer::TIMEOUT),
            "allow" => (Some(Ok("ALLOW: a step of the request")), true, reviewer::TIMEOUT),
            "ask" => (Some(Ok("ASK: unsure")), true, reviewer::TIMEOUT),
            "unclear" => (Some(Ok("sure, go on")), true, reviewer::TIMEOUT),
            "an allow inside its thinking does not count" => (Some(Ok("<think>ALLOW: yes</think>ASK: no")), true, reviewer::TIMEOUT),
            "it fails" => (Some(Err(false)), true, reviewer::TIMEOUT),
            "it is too slow" => (Some(Err(true)), true, Duration::from_millis(10)),
            other => panic!("a new case: {other}"),
        };
        let mut model = script.map(|s| Scripted(s, None));
        let v = reviewer::review(model.as_mut().map(|model| Pick { model, local }), &meta, &stop, limit);
        let got = object(vec![("allow", Value::Bool(v.allow)), ("reason", Value::text(v.reason.as_str()))]);
        assert_eq!(got, *case.get("verdict").expect("verdict"), "{why}");
        assert!(local || model.is_none_or(|m| m.1.is_none()), "a cloud model was asked");
    }
    stop.store(true, Ordering::Relaxed);
    let mut model = Scripted(Ok("ALLOW: late"), None);
    assert!(!reviewer::review(Some(Pick { model: &mut model, local: true }), &meta, &stop, reviewer::TIMEOUT).allow, "Stop means ask");
}

#[test]
fn a_take_over_card_continues_only_on_a_clear_sign() {
    let mut page = Watch::new("https://shop.example/pay?x=1", OWN, false, false);
    assert!(!page.step(Some("https://shop.example/pay?x=2"), None));
    assert!(!page.step(Some("https://shop.example/login"), None));
    assert!(!page.step(None, None));
    assert!(page.step(Some("https://shop.example/thanks"), None));
    let mut button = Watch::new("Example shop", OWN, true, true);
    assert!(!button.step(Some("Example shop"), Some(false)), "never seen");
    assert!(!button.step(Some("Example shop"), Some(true)));
    assert!(!button.step(Some("Example shop"), Some(false)));
    assert!(!button.step(Some("Example shop"), None));
    assert!(!button.step(Some("Example shop"), Some(false)));
    assert!(button.step(Some("Example shop"), Some(false)));
    assert!(!Watch::new("Shop", OWN, true, false).step(Some("Sign in"), None));
    assert!(handover::result(handover::Why::Human, "x.", true, Some("continue:auto")).contains("gives the computer back"));
}

mod tasks {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    use kesher_core::control::routes::{self, Asked};
    use kesher_core::control::task::{Computer, Desk, Fail, Limits, Question, Status, Tasks};
    use kesher_core::control_task_rules::{Model, Picture, Request};

    #[derive(Default)]
    struct Said {
        calls: Vec<String>,
        prompts: Vec<String>,
        plans: usize,
        fronts: usize,
        humans: usize,
        paused: u32,
        log: usize,
        later: f64,
        ids: u32,
    }

    #[derive(Clone)]
    struct Fakes {
        case: Value,
        tree: String,
        said: Arc<Mutex<Said>>,
    }

    impl Fakes {
        fn said(&self) -> std::sync::MutexGuard<'_, Said> {
            self.said.lock().expect("lock")
        }
        fn plan_list(&self) -> Vec<String> {
            strings(self.case.get("plan"))
        }
    }

    impl Computer for Fakes {
        fn enabled(&self) -> bool {
            !yes(&self.case, "off")
        }
        fn uia(&self) -> bool {
            true
        }
        fn paused(&self) -> bool {
            let mut said = self.said();
            let paused = said.paused > 0;
            said.paused = said.paused.saturating_sub(1);
            paused
        }
        fn allow(&self, _conversation: &str, app: &str) {
            self.said().calls.push(format!("allow {app}"));
        }
        fn front(&self, _limit: Duration, _stop: &AtomicBool) -> Result<(String, String), Fail> {
            let fronts = list(self.case.get("front"));
            let mut said = self.said();
            let at = said.fronts.min(fronts.len().saturating_sub(1));
            said.fronts += 1;
            Ok(fronts.get(at).map_or_else(|| ("example".into(), "Example".into()), |f| (owned(f, "app").expect("app"), owned(f, "title").expect("title"))))
        }
        fn has(&self, _conversation: &str, tool: &str) -> bool {
            ["tree", "screenshot", "invoke", "set_value", "type", "key", "open_app"].iter().any(|t| tool.strip_prefix("computer_") == Some(*t))
        }
        fn ask_first(&self, _conversation: &str, tool: &str, input: &Value) -> Option<String> {
            let keys = text(input, "keys").unwrap_or_default();
            (tool == "computer_key" && keys.contains("delete")).then(|| "These keys delete files.".to_string())
        }
        fn run(&self, _conversation: &str, tool: &str, input: &Value, _limit: Duration, _stop: &AtomicBool) -> Result<String, Fail> {
            if tool == "computer_tree" {
                return if yes(&self.case, "treeHangs") { Err(Fail::Timeout) } else { Ok(self.tree.clone()) };
            }
            self.said().calls.push(format!("{tool} {}", input.write()));
            match text(&self.case, "toolFails") {
                Some(why) => Err(Fail::Failed(why.to_string())),
                None => Ok("Done".to_string()),
            }
        }
        fn screenshot(&self, _conversation: &str, _limit: Duration, _stop: &AtomicBool) -> Result<Option<Picture>, Fail> {
            Ok(Some(Picture { width: 64, height: 36, data: [100, 100, 100, 255].repeat(64 * 36) }))
        }
        fn jpeg(&self, _picture: &Picture, _width: usize, _quality: u8) -> String {
            "jpeg".to_string()
        }
        fn last_shot(&self) -> Option<String> {
            None
        }
        fn human_used(&self) -> bool {
            let used = list(self.case.get("human"));
            let mut said = self.said();
            said.humans += 1;
            used.get(said.humans - 1) == Some(&Value::Bool(true))
        }
        fn human_resume(&self) {
            if self.case.get("human").is_some() {
                self.said().calls.push("humanResume".to_string());
            }
        }
    }

    impl Desk for Fakes {
        fn planners(&self) -> (bool, bool) {
            (!yes(&self.case, "noPlanner"), false)
        }
        fn plan(&self, which: Model, question: &Question, _limit: Duration, stop: &AtomicBool) -> Result<String, Fail> {
            assert_eq!(which, Model::Gemini);
            let plan = self.plan_list();
            let answer = {
                let mut said = self.said();
                said.prompts.push(question.user.clone());
                said.later += self.case.get("minutes").and_then(Value::as_f64).unwrap_or(0.0) * 60_000.0;
                said.plans += 1;
                plan[(said.plans - 1).min(plan.len() - 1)].clone()
            };
            if answer != "hang" {
                return Ok(answer);
            }
            if text(&self.case, "stop") == Some("plan") {
                while !stop.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(2));
                }
                return Err(Fail::Failed("aborted".to_string()));
            }
            Err(Fail::Timeout)
        }
        fn log(&self, _line: &str) {
            self.said().log += 1;
        }
        fn now(&self) -> f64 {
            NOW + self.said().later
        }
        fn sleep(&self, _time: Duration, _stop: &AtomicBool) {}
        fn random_id(&self) -> String {
            let mut said = self.said();
            said.ids += 1;
            format!("{:08x}", said.ids)
        }
    }

    fn until(what: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(30);
        while !what() {
            assert!(Instant::now() < end, "the task did not get there");
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    fn request(over: Option<&Value>) -> Request {
        let number = |key: &str, or: f64| over.and_then(|o| o.get(key)).and_then(Value::as_f64).unwrap_or(or) as u32;
        Request { goal: "open the library".into(), apps: vec!["example".into()], max_steps: number("maxSteps", 8.0), max_minutes: number("maxMinutes", 15.0), model: Model::Auto }
    }

    #[test]
    fn computer_tasks_do_what_the_typescript_recorded() {
        let recorded = part("tasks");
        let tree = owned(&recorded, "tree").expect("tree");
        for expected in list(recorded.get("cases")) {
            let case = expected.get("case").expect("case").clone();
            let why = owned(&case, "why").expect("why");
            let fakes = Fakes { case: case.clone(), tree: tree.clone(), said: Arc::default() };
            fakes.said().paused = case.get("paused").and_then(Value::as_f64).unwrap_or(0.0) as u32;
            // As the recording: short limits only where a call hangs.
            let hang = yes(&case, "treeHangs") || fakes.plan_list().first().is_some_and(|p| p == "hang");
            let ms = Duration::from_millis(20);
            let limits = Limits {
                gemini: if text(&case, "stop") == Some("plan") { Duration::from_secs(30) } else { ms },
                local: ms,
                uia: if hang { ms } else { Duration::from_secs(30) },
                answer: if yes(&case, "unanswered") { ms } else { Duration::from_secs(30 * 60) },
                unseen: Duration::from_secs(10),
            };
            let tasks = Tasks::new(Box::new(fakes.clone()), Box::new(fakes.clone()), limits);
            let id = tasks.start(request(case.get("request")), "pc").expect("started");
            let mut asked = Vec::new();
            std::thread::scope(|scope| {
                scope.spawn(|| tasks.run(&id));
                let view = || tasks.get(&id).expect("the task");
                let stop = text(&case, "stop");
                let mut answers = strings(case.get("answers")).into_iter();
                loop {
                    until(|| view().ended_at.is_some() || view().status == Status::NeedsYou || (stop == Some("plan") && fakes.said().plans > 0));
                    if view().ended_at.is_some() {
                        break;
                    }
                    if stop.is_some() {
                        assert!(tasks.stop(&id));
                        until(|| view().ended_at.is_some());
                        break;
                    }
                    asked.push(view().question.expect("a question"));
                    if yes(&case, "unanswered") {
                        until(|| view().ended_at.is_some());
                        break;
                    }
                    assert!(tasks.answer(&id, &answers.next().unwrap_or_else(|| "no".to_string()), None));
                    until(|| view().ended_at.is_some() || view().question.is_none() || view().question.as_ref() != asked.last());
                }
            });
            let t = tasks.get(&id).expect("the task");
            assert_eq!(Some(t.status.as_str()), text(expected, "status"), "{why}: {}", t.summary);
            assert_eq!(Some(t.summary.as_str()), text(expected, "summary"), "{why}");
            let steps: Vec<Value> = t
                .steps
                .iter()
                .map(|s| {
                    let mut m = vec![("n", Value::number(f64::from(s.n))), ("action", Value::text(s.action.as_str())), ("note", Value::text(s.note.as_str())), ("ok", Value::Bool(s.ok))];
                    if s.shot.is_some() {
                        m.push(("picture", Value::Bool(true)));
                    }
                    object(m)
                })
                .collect();
            // The recording's limits were in milliseconds and read "0 s", as here.
            assert_eq!(sorted(&Value::Arr(steps)), sorted(expected.get("steps").expect("steps")), "{why}");
            assert_eq!(asked, strings(expected.get("asked")), "{why}");
            assert!(!tasks.stop(&id) && !tasks.answer(&id, "yes", None), "{why}");
            let said = fakes.said();
            assert_eq!(said.calls, strings(expected.get("calls")), "{why}");
            assert_eq!(Some(said.plans as f64), expected.get("plans").and_then(Value::as_f64), "{why}");
            assert_eq!(Some(said.log as f64), expected.get("log").and_then(Value::as_f64), "{why}");
            assert_eq!(said.prompts.last().map(String::as_str), text(expected, "lastPrompt"), "{why}");
        }
    }

    #[test]
    fn the_task_routes_refuse_and_answer_as_recorded() {
        let case = object(vec![("off", Value::Bool(true)), ("noPlanner", Value::Bool(true)), ("plan", Value::Arr(vec![Value::text(r#"{"do":"done","summary":"finished"}"#)]))]);
        let fakes = Fakes { case, tree: String::new(), said: Arc::default() };
        let mut tasks = Tasks::new(Box::new(fakes.clone()), Box::new(fakes.clone()), Limits::default());
        let mut id = "none".to_string();
        for step in list(part("routes").get("steps")) {
            let why = owned(step, "why").expect("why");
            // The recording switches computer control and then the planner on along the way.
            if why == "no planner" || why == "start" {
                let Value::Obj(mut members) = fakes.case.clone() else { unreachable!() };
                members.retain(|(k, _)| k != "off" && (k != "noPlanner" || why != "start"));
                let next = Fakes { case: Value::Obj(members), ..fakes.clone() };
                tasks = Tasks::new(Box::new(next.clone()), Box::new(next), Limits::default());
            }
            let path = text(step, "url").expect("url").replace("ID", &id);
            let body = step.get("body").cloned().unwrap_or(Value::Null);
            let verified_by = step.get("from").is_none().then_some("pc");
            let reply = routes::handle(&tasks, &Asked { method: text(step, "method").expect("method"), path: &path, verified_by, body: &body }, 40.0).expect("a route");
            if let Some(started) = &reply.run {
                id = started.clone();
            }
            assert_eq!(Some(f64::from(reply.status)), step.get("status").and_then(Value::as_f64), "{why}");
            assert_eq!(reply.body.write().replace(&id, "ct-ID"), step.get("reply").expect("reply").write(), "{why}");
        }
    }
}

/// The cases of `control-task.test.ts`.
#[test]
fn a_hebrew_yes_is_a_whole_word_and_a_negation_is_no() {
    use kesher_core::control::task::is_yes;
    for a in ["כן", " כן.", "כן, תמשיך", "אוקיי", "אוקי", "בסדר גמור", "מאשר", "מאושר", "סבבה!", "תמשיך", "yes", "OK, do it", "go on"] {
        assert!(is_yes(a), "{a}");
    }
    for a in ["כנראה שלא", "כנס להגדרות", "מאשרים", "בסדרה", "לא", "לא מאשר", "כן לא", "בסדר, אבל אל תלחץ", "סבבה ולא להתקין", "תמשיך בלי להתקין", "yesterday", "yesכן", "no"] {
        assert!(!is_yes(a), "{a}");
    }
}
