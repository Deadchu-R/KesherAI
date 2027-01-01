//! DH5.5: the notifications go as the TypeScript recorded them (tools/identity/fixtures/notify.ts writes
//! `notify.jsonl`; made-up data only). Every effect is a fake of this file; nothing is sent.

mod golden;
mod same;

use std::sync::{Arc, Mutex, MutexGuard};

use kesher_core::approval_broker::Broker;
use kesher_core::approval_rules::{AnswerRecord, AnswerSource};
use kesher_core::ask_note::AskAction;
use kesher_core::json::Value;
use kesher_core::local_time::Zone;
use kesher_core::notify::host::*;
use kesher_core::notify::{self as n, AskSpec, Button, Notifier};
use kesher_core::phone_push::phone_message;
use kesher_core::update_guard::UiLang;
use same::{flag, list, object, s, text};

const T0: f64 = 1_798_459_200_000.0;

#[derive(Default)]
struct World {
    now: f64,
    world: Option<Value>,
    log: Vec<Value>,
    timers: Vec<(u64, f64)>,
    /// Real button codes, in the order first seen: the fixture's `<codeN>`.
    codes: Vec<String>,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<World>>);

impl Fake {
    fn get(&self) -> MutexGuard<'_, World> {
        self.0.lock().expect("the world")
    }

    fn word(&self, key: &str) -> Option<String> {
        self.get().world.as_ref()?.get(key)?.as_str().map(str::to_string)
    }

    fn flag(&self, key: &str) -> bool {
        self.get().world.as_ref().is_some_and(|w| flag(w, key))
    }

    fn log(&self, entry: Vec<Value>) {
        let mut world = self.get();
        let named = name_codes(&mut world.codes, &Value::Arr(entry));
        world.log.push(named);
    }
}

/// Every button code is named by its order.
fn name_codes(codes: &mut Vec<String>, value: &Value) -> Value {
    let written = value.write();
    let mut out = String::new();
    let mut rest = written.as_str();
    while let Some(at) = rest.find("api/quick-") {
        let route = at + "api/".len();
        let start = route + rest[route..].find('/').expect("a route") + 1;
        let code: String = rest[start..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
        out.push_str(&rest[..start]);
        if code.len() == 32 {
            let number = codes.iter().position(|c| *c == code).unwrap_or_else(|| {
                codes.push(code.clone());
                codes.len() - 1
            });
            out.push_str(&format!("<code{}>", number + 1));
        } else {
            out.push_str(&code);
        }
        rest = &rest[start + code.len()..];
    }
    out.push_str(rest);
    Value::parse(&out).expect("json")
}

impl Zone for Fake {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

impl Clock for Fake {
    fn now_ms(&self) -> f64 {
        self.get().now
    }
}

impl Timers for Fake {
    fn set(&mut self, id: u64, ms: f64) {
        let mut world = self.get();
        let due = world.now + ms;
        world.timers.push((id, due));
    }
    fn clear(&mut self, id: u64) {
        self.get().timers.retain(|(t, _)| *t != id);
    }
}

impl Settings for Fake {
    fn notifications(&self) -> Value {
        let mut all = vec![
            ("desktop", Value::Bool(true)),
            ("waiting", Value::Bool(true)),
            ("waitingSeconds", Value::number(60.0)),
            ("minSeconds", Value::number(30.0)),
            ("includeText", Value::Bool(false)),
            ("approveButtons", Value::Bool(true)),
            ("ntfy", object(vec![("enabled", Value::Bool(false)), ("topic", s("made-up-topic")), ("server", s("http://ntfy.test/"))])),
        ];
        let world = self.get().world.clone();
        if let Some(Value::Obj(own)) = world.as_ref().and_then(|w| w.get("settings")) {
            for (key, value) in own {
                match all.iter_mut().find(|(k, _)| k == key) {
                    Some(member) => member.1 = value.clone(),
                    None => all.push((Box::leak(key.clone().into_boxed_str()), value.clone())),
                }
            }
        }
        object(all)
    }
    fn public_url(&self) -> Option<String> {
        self.word("url")
    }
    fn app_lang(&self) -> Option<String> {
        self.word("lang")
    }
    fn ui_lang(&self) -> Option<UiLang> {
        None
    }
    fn home(&self) -> String {
        "/made-up-home".to_string()
    }
}

impl Computer for Fake {
    fn show(&mut self, note: &Value) -> bool {
        self.log(vec![s("desktop"), note.clone()]);
        self.word("desktop").as_deref() != Some("front")
    }
}

impl PhoneApp for Fake {
    fn has_receivers(&self) -> bool {
        self.word("app").as_deref() != Some("nobody")
    }
    fn deliver(&mut self, message: &Value) -> bool {
        self.log(vec![s("app"), message.clone()]);
        matches!(self.word("app").as_deref(), None | Some("takes"))
    }
}

impl Ntfy for Fake {
    fn post(&mut self, post: &NtfyPost) -> Result<u16, String> {
        let headers = Value::Obj(post.headers.iter().map(|(k, v)| (k.clone(), s(v))).collect());
        self.log(vec![s("ntfy"), object(vec![("url", s(&post.url)), ("method", s("POST")), ("headers", headers), ("body", s(&post.body))])]);
        let status = self.get().world.as_ref().and_then(|w| w.get("ntfy").cloned());
        match status {
            Some(Value::Str(_)) => Err("offline".to_string()),
            status => Ok(status.and_then(|v| v.as_f64()).map_or(200, |v| v as u16)),
        }
    }
}

impl Approvals for Fake {
    fn decide(&mut self, chat: &str, request: &str, allow: bool) -> bool {
        self.log(vec![s("decide"), s(chat), s(request), s(if allow { "allow" } else { "deny" })]);
        true
    }
}

impl Questions for Fake {
    fn answer(&mut self, chat: &str, question: &str, answer: &str) -> bool {
        self.log(vec![s("answer"), s(chat), s(question), s(answer)]);
        answer != "Two"
    }
}

impl TaskStops for Fake {
    fn stop(&mut self, task: &str) -> bool {
        self.log(vec![s("stop"), s(task)]);
        true
    }
}

impl Watching for Fake {
    fn watching(&self, chat: &str) -> bool {
        chat == "watched"
    }
}

impl ScheduledEnd for Fake {
    fn ended(&mut self, chat: &str, excerpt: &str, error: Option<&str>) {
        self.log(vec![s("scheduledEnd"), s(chat), s(excerpt), error.map_or(Value::Null, s)]);
    }
}

fn notifier(fake: &Fake) -> Notifier {
    let app = fake.word("app").as_deref() != Some("none");
    let desktop = fake.word("desktop").as_deref() != Some("none");
    Notifier::new(Ports {
        clock: Box::new(fake.clone()),
        timers: Box::new(fake.clone()),
        settings: Box::new(fake.clone()),
        ntfy: Box::new(fake.clone()),
        desktop: desktop.then(|| Box::new(fake.clone()) as Box<dyn Computer>),
        app: app.then(|| Box::new(fake.clone()) as Box<dyn PhoneApp>),
        history: None,
        decide: Some(Box::new(fake.clone())),
        answer: Some(Box::new(fake.clone())),
        run_answer: None,
        stop_task: None,
        watching: Some(Box::new(fake.clone())),
        scheduled_end: None,
        answers: None,
        broker: fake.flag("broker").then(|| Box::new(Broker::open(None, 120_000, fake.now_ms() as u64).expect("a broker")) as Box<dyn RemoteApprovals>),
    })
}

fn sorted_log(mut log: Vec<Value>) -> Value {
    let channel = |v: &Value| match v {
        Value::Arr(items) => items[0].as_str().unwrap_or("").to_string(),
        _ => String::new(),
    };
    log.sort_by_key(channel);
    Value::Arr(log)
}

fn channels(result: Result<Vec<&'static str>, String>) -> Value {
    match result {
        Ok(list) => Value::Arr(list.into_iter().map(s).collect()),
        Err(error) => object(vec![("error", s(&error))]),
    }
}

fn kept(fake: &Fake, notifier: &Notifier) -> Value {
    name_codes(&mut fake.get().codes, &Value::Arr(notifier.sent().to_vec()))
}

fn lines(part: &str) -> Vec<Value> {
    let found: Vec<Value> = golden::cases("notify").into_iter().map(|(_, v)| v).filter(|v| text(v, "part") == part).collect();
    assert!(!found.is_empty(), "{part}");
    found
}

#[test]
fn categories() {
    for line in lines("categories") {
        let all = Value::Arr(
            n::NOTIFY_CATEGORIES
                .iter()
                .map(|c| object(vec![("id", s(c.id)), ("he", s(c.he)), ("en", s(c.en)), ("hintHe", s(c.hint_he)), ("hintEn", s(c.hint_en)), ("phone", Value::Bool(c.phone)), ("channel", s(c.channel))]))
                .collect(),
        );
        assert_eq!(all.write(), line.get("all").expect("all").write());
        let switches = list(&line, "switches");
        for case in list(&line, "notes") {
            let note = case.get("note").expect("note");
            assert_eq!(n::category_of_note(note).map_or(Value::Null, s), case.get("category").cloned().expect("category"), "{}", note.write());
            assert_eq!(n::phone_worthy(note), flag(case, "worthy"), "{}", note.write());
            let allowed: Vec<Value> = switches.iter().map(|sw| Value::Bool(n::phone_allowed(note, sw.get("in")))).collect();
            assert_eq!(Value::Arr(allowed).write(), case.get("allowed").expect("allowed").write(), "{}", note.write());
        }
        for case in switches {
            let input = case.get("in").filter(|v| **v != Value::Null);
            assert_eq!(n::category_switches(input).write(), case.get("out").expect("out").write());
            // The generator cleans the switches with two members added.
            let mut body = match input {
                Some(Value::Obj(m)) => m.clone(),
                _ => Vec::new(),
            };
            body.push(("other".to_string(), Value::Bool(true)));
            match body.iter_mut().find(|(k, _)| k == "chats") {
                Some(member) => member.1 = s("no"),
                None => body.push(("chats".to_string(), s("no"))),
            }
            assert_eq!(n::clean_category_switches(&Value::Obj(body)).write(), case.get("clean").expect("clean").write());
        }
    }
}

struct Table(Vec<(f64, f64)>);

impl Zone for Table {
    fn offset_minutes(&self, utc: f64) -> f64 {
        self.0.iter().rev().find(|(from, _)| *from <= utc).unwrap_or(&self.0[0]).1
    }
}

#[test]
fn quiet_hours() {
    for line in lines("quiet") {
        let pair = |p: &Value| match p {
            Value::Arr(p) => (p[0].as_f64().expect("from"), p[1].as_f64().expect("offset")),
            _ => panic!("a pair"),
        };
        let zone = Table(list(&line, "offsets").iter().map(pair).collect());
        let moments: Vec<f64> = list(&line, "moments").iter().map(|m| m.as_f64().expect("a time")).collect();
        for (schedule, muted) in list(&line, "schedules").iter().zip(strings_rows(&line)) {
            for (at, expect) in moments.iter().zip(muted) {
                let got: String = list(&line, "notes").iter().map(|note| if n::quiet_mutes_note(note, Some(schedule), *at, &zone) { '1' } else { '0' }).collect();
                assert_eq!(got, expect, "{} {} {at}", text(&line, "zone"), schedule.write());
            }
        }
    }
}

fn strings_rows(line: &Value) -> Vec<Vec<String>> {
    list(line, "muted").iter().map(|row| match row {
        Value::Arr(items) => items.iter().map(|x| x.as_str().expect("bits").to_string()).collect(),
        _ => panic!("a row"),
    }).collect()
}

fn action_value(button: &Button) -> Value {
    object(vec![("label", s(&button.label)), ("action", button.action.value())])
}

fn buttons(list: &[Button]) -> Value {
    Value::Arr(list.iter().map(action_value).collect())
}

#[test]
fn payloads() {
    for line in lines("payload") {
        for case in list(&line, "messages") {
            let note = case.get("note").expect("note");
            assert_eq!(phone_message(note, T0).write(), case.get("message").expect("message").write());
        }
        for case in list(&line, "downloads") {
            let job = case.get("job").expect("job");
            assert_eq!(n::download_note(job, None).unwrap_or(Value::Null).write(), case.get("note").expect("note").write(), "{}", job.write());
        }
        for case in list(&line, "asks") {
            let event = case.get("event").expect("event");
            let risk = if n::ask_risk_high(event) { s("high") } else { Value::Null };
            assert_eq!(risk, case.get("risk").cloned().expect("risk"), "{}", event.write());
            for lang in ["he", "en"] {
                assert_eq!(buttons(&n::chat_ask_buttons("c1", event, Some(lang), "/made-up-home")).write(), case.get(lang).expect("buttons").write(), "{}", event.write());
            }
        }
        let inbox = line.get("inbox").expect("inbox");
        assert_eq!(buttons(&n::inbox_ask_buttons("i1", None)).write(), inbox.get("he").expect("he").write());
        assert_eq!(buttons(&n::inbox_ask_buttons("i1", Some("en"))).write(), inbox.get("en").expect("en").write());
        for pair in list(&line, "tokens") {
            let Value::Arr(p) = pair else { panic!("a pair") };
            assert_eq!(n::tokens(p[0].as_f64().expect("a number")), p[1].as_str().expect("a text"));
        }
        assert_eq!(n::helper_path("c1", "h1"), text(&line, "path"));
        for pair in list(&line, "titles") {
            let Value::Arr(p) = pair else { panic!("a pair") };
            assert_eq!(Value::Bool(n::is_inbox_run_title(p[0].as_str().expect("a title"))), p[1]);
        }
    }
}

#[test]
fn sending() {
    for (i, line) in lines("send").iter().enumerate() {
        let fake = Fake::default();
        let world = line.get("world").expect("world").clone();
        fake.get().now = world.get("at").and_then(Value::as_f64).unwrap_or(T0);
        let force = flag(&world, "force");
        fake.get().world = Some(world);
        let mut it = notifier(&fake);
        let got = channels(it.send(line.get("note").expect("note"), force));
        assert_eq!(got.write(), line.get("channels").expect("channels").write(), "send {i}");
        let log = sorted_log(std::mem::take(&mut fake.get().log));
        assert_eq!(log.write(), line.get("log").expect("log").write(), "send {i}");
        assert_eq!(kept(&fake, &it).write(), line.get("kept").expect("kept").write(), "send {i}");
    }
}

fn button_action(v: &Value) -> AskAction {
    let get = |key: &str| text(v, key).to_string();
    match text(v, "route") {
        "quick-approve" => AskAction::QuickApprove { conv_id: get("convId"), request_id: get("requestId"), allow: text(v, "decision") == "allow" },
        "quick-answer" => AskAction::QuickAnswer { conv_id: get("convId"), question_id: get("questionId"), text: get("text") },
        "quick-run" => AskAction::QuickRun { request_id: get("requestId") },
        "quick-cancel" => AskAction::QuickCancel { request_id: get("requestId") },
        "quick-stop" => AskAction::QuickStop { task_id: get("taskId") },
        other => panic!("route {other}"),
    }
}

fn spec(v: &Value) -> AskSpec {
    AskSpec {
        kind: text(v, "kind").into(),
        reference: text(v, "ref").into(),
        group: v.get("group").and_then(Value::as_str).map(str::to_string),
        title: text(v, "title").into(),
        body: text(v, "body").into(),
        question: text(v, "question").into(),
        path: text(v, "path").into(),
        buttons: list(v, "buttons").iter().map(|b| Button { label: text(b, "label").into(), action: button_action(b.get("action").expect("action")) }).collect(),
        ..AskSpec::default()
    }
}

/// A button the world was shown, by its real code.
struct Pressable {
    route: String,
    code: String,
    decision: Option<String>,
}

fn collect(codes: &[String], log: &[Value], seen: &mut Vec<Pressable>) {
    for entry in log {
        let Value::Arr(e) = entry else { continue };
        if !matches!(e[0].as_str(), Some("app" | "desktop")) {
            continue;
        }
        let Some(Value::Arr(actions)) = e[1].get("actions") else { continue };
        for action in actions {
            let path = text(action, "path");
            let (route, rest) = path.strip_prefix("api/").and_then(|p| p.split_once('/')).expect("a route");
            let (name, query) = rest.split_once('?').map_or((rest, None), |(n, q)| (n, q.strip_prefix("d=")));
            let number: usize = name.trim_start_matches("<code").trim_end_matches('>').parse().expect("a number");
            let code = codes[number - 1].clone();
            if !seen.iter().any(|p| p.code == code) {
                seen.push(Pressable { route: route.into(), code, decision: query.map(str::to_string) });
            }
        }
    }
}

fn tick(fake: &Fake, notifier: &mut Notifier, ms: f64) {
    let end = fake.get().now + ms;
    loop {
        let next = {
            let mut world = fake.get();
            let next = world.timers.iter().copied().filter(|(_, due)| *due <= end).min_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0)));
            if let Some((id, due)) = next {
                world.timers.retain(|(t, _)| *t != id);
                world.now = due;
            }
            next
        };
        let Some((id, _)) = next else { break };
        notifier.timer_fired(id);
    }
    fake.get().now = end;
}

#[test]
fn flows() {
    let shared = Fake::default();
    for line in lines("flow") {
        let name = text(&line, "name");
        let world = line.get("world").expect("world").clone();
        let fake = Fake::default();
        {
            let mut w = fake.get();
            w.codes = shared.get().codes.clone();
            w.now = world.get("at").and_then(Value::as_f64).unwrap_or(T0);
            w.world = Some(world);
        }
        let mut it = notifier(&fake);
        let mut pressable = Vec::new();
        for (index, step) in list(&line, "steps").iter().enumerate() {
            let parts = list(step, "step");
            let arg = |i: usize| parts.get(i).unwrap_or_else(|| panic!("{name}: argument {i}"));
            let word = |i: usize| arg(i).as_str().expect("a text");
            let out = match word(0) {
                "event" => {
                    it.on_conversation_event(word(1), word(2), arg(3), parts.get(4).and_then(Value::as_str));
                    Value::Null
                }
                "tick" => {
                    tick(&fake, &mut it, arg(1).as_f64().expect("ms"));
                    Value::Null
                }
                "fromPhone" => {
                    it.message_from_phone(word(1));
                    Value::Null
                }
                "scheduled" => {
                    it.scheduled_run(word(1));
                    // The generator gives the hearer at this step.
                    it.set_scheduled_end(Box::new(fake.clone()));
                    Value::Null
                }
                "press" => match pressable.get(arg(1).as_f64().expect("a button") as usize) {
                    Some(Pressable { route, code, decision }) => s(it.quick_ask(route, code, decision.as_deref(), &AnswerSource { via: "other".into(), device: None }).name()),
                    None => s("no button"),
                },
                "ask" => channels(it.ask(&spec(arg(1)))),
                "answered" => {
                    it.ask_answered(word(1), "answered");
                    Value::Null
                }
                "canStop" => {
                    it.set_stop_task(Box::new(fake.clone()));
                    Value::Null
                }
                "phone" => Value::Bool(it.phone(arg(1))),
                "progressEnd" => {
                    it.progress_end(word(1));
                    Value::Null
                }
                "status" => Value::Bool(it.send_status(arg(1))),
                "send" => channels(it.send(arg(1), false)),
                "download" => {
                    it.on_download(arg(1));
                    Value::Null
                }
                "helperEnd" => {
                    it.on_helper_end(arg(1), word(2));
                    Value::Null
                }
                "helperAsk" => {
                    it.on_helper_ask(arg(1), word(2));
                    Value::Null
                }
                "helperAnswered" => {
                    it.on_helper_answered(arg(1));
                    Value::Null
                }
                other => panic!("unknown step {other}"),
            };
            let log = std::mem::take(&mut fake.get().log);
            collect(&fake.get().codes, &log, &mut pressable);
            assert_eq!(sorted_log(log).write(), step.get("log").expect("log").write(), "{name}, step {index}");
            assert_eq!(out.write(), step.get("out").expect("out").write(), "{name}, step {index}");
        }
        assert_eq!(kept(&fake, &it).write(), line.get("kept").expect("kept").write(), "{name}");
        shared.get().codes = fake.get().codes.clone();
        it.close();
    }
}

// ---------- who may answer, and that no answer is a refusal ----------

fn world(members: Vec<(&str, Value)>) -> (Fake, Notifier) {
    let fake = Fake::default();
    fake.get().now = T0;
    fake.get().world = Some(object(members));
    let it = notifier(&fake);
    (fake, it)
}

/// The real codes of the buttons in what was shown to the phone app, with their routes.
fn shown(fake: &Fake) -> Vec<Pressable> {
    let mut seen = Vec::new();
    let (codes, log) = {
        let mut w = fake.get();
        (w.codes.clone(), std::mem::take(&mut w.log))
    };
    collect(&codes, &log, &mut seen);
    seen
}

fn press(it: &mut Notifier, route: &str, code: &str, decision: Option<&str>) -> &'static str {
    it.quick_ask(route, code, decision, &AnswerSource { via: "other".into(), device: None }).name()
}

fn approval(id: &str, name: &str, reason: &str) -> Value {
    object(vec![("type", s("approval_request")), ("requestId", s(id)), ("name", s(name)), ("reason", s(reason))])
}

fn wait_for(fake: &Fake, it: &mut Notifier, chat: &str, event: &Value) -> Vec<Pressable> {
    it.on_conversation_event(chat, "Build", event, None);
    tick(fake, it, 60_000.0);
    shown(fake)
}

fn carried_out(fake: &Fake) -> Vec<String> {
    fake.get().log.iter().map(Value::write).filter(|e| ["[\"decide\"", "[\"answer\"", "[\"stop\""].iter().any(|p| e.starts_with(p))).collect()
}

#[test]
fn a_code_answers_only_its_own_request_route_and_decision_once() {
    let (fake, mut it) = world(vec![]);
    let first = wait_for(&fake, &mut it, "c1", &approval("r1", "run_command", "r"));
    let second = wait_for(&fake, &mut it, "c2", &approval("r2", "run_command", "r"));
    let (allow, deny) = (&first[0], &first[1]);
    for route in ["quick-answer", "quick-run", "quick-cancel", "quick-stop"] {
        assert_eq!(press(&mut it, route, &allow.code, None), "gone");
    }
    assert_eq!(press(&mut it, "quick-approve", &allow.code, Some("deny")), "gone");
    assert_eq!(press(&mut it, "quick-approve", &deny.code, Some("allow")), "gone");
    assert_eq!(press(&mut it, "quick-approve", "made-up-code", Some("allow")), "gone");
    assert!(carried_out(&fake).is_empty());
    assert_eq!(press(&mut it, "quick-approve", &second[1].code, Some("deny")), "ok");
    assert_eq!(carried_out(&fake), ["[\"decide\",\"c2\",\"r2\",\"deny\"]"]);
    fake.get().log.clear();
    assert_eq!(press(&mut it, "quick-approve", &allow.code, Some("allow")), "ok");
    assert_eq!(carried_out(&fake), ["[\"decide\",\"c1\",\"r1\",\"allow\"]"]);
    fake.get().log.clear();
    for button in [allow, deny, &second[0]] {
        assert_eq!(press(&mut it, "quick-approve", &button.code, button.decision.as_deref()), "answered");
    }
    assert!(carried_out(&fake).is_empty());
}

#[test]
fn no_answer_approves_nothing_and_an_old_code_is_dead() {
    let (fake, mut it) = world(vec![]);
    let buttons = wait_for(&fake, &mut it, "c1", &approval("r1", "run_command", "r"));
    tick(&fake, &mut it, 24.0 * 3_600_000.0);
    assert!(carried_out(&fake).is_empty());
    assert_eq!(press(&mut it, "quick-approve", &buttons[0].code, Some("allow")), "gone");
    assert!(carried_out(&fake).is_empty());
}

#[test]
fn a_newer_ask_and_an_answer_elsewhere_void_the_buttons() {
    let (fake, mut it) = world(vec![]);
    let old = wait_for(&fake, &mut it, "c1", &approval("r1", "run_command", "r"));
    let new = wait_for(&fake, &mut it, "c1", &approval("r2", "run_command", "r"));
    assert_eq!(press(&mut it, "quick-approve", &old[0].code, Some("allow")), "answered");
    it.on_conversation_event("c1", "Build", &object(vec![("type", s("approval_result")), ("requestId", s("r2")), ("decision", s("deny"))]), None);
    assert_eq!(press(&mut it, "quick-approve", &new[0].code, Some("allow")), "answered");
    assert!(carried_out(&fake).is_empty());
}

#[test]
fn with_a_broker_only_deny_leaves_the_computer_for_a_high_or_blocked_step() {
    let steps = [
        approval("r1", "run_command", "This deletes files, so it always needs your approval."),
        object(vec![("type", s("approval_request")), ("requestId", s("r2")), ("name", s("edit_file")), ("input", object(vec![("path", s("a.ts"))])), ("reason", s("This changes KesherAI's own safety rules."))]),
        object(vec![("type", s("approval_request")), ("requestId", s("r3")), ("name", s("browser_click")), ("reason", s("x")), ("control", object(vec![("kind", s("browser"))]))]),
    ];
    for step in steps {
        let (fake, mut it) = world(vec![("broker", Value::Bool(true))]);
        let buttons = wait_for(&fake, &mut it, "c1", &step);
        assert_eq!(buttons.len(), 1, "{}", step.write());
        assert_eq!(buttons[0].decision.as_deref(), Some("deny"));
    }
}

/// A broker that refuses every answer, or cannot make a code.
struct Refusing(bool);

impl RemoteApprovals for Refusing {
    fn issue(&mut self, _: &str, _: &str, _: &kesher_core::agent_rules::RiskVerdict, _: f64) -> Option<(String, f64)> {
        self.0.then(|| ("token".to_string(), 120_000.0))
    }
    fn verify(&mut self, _: &str, _: bool, _: &str, _: &str, _: f64) -> bool {
        false
    }
}

fn refusing(makes_codes: bool) -> (Fake, Notifier) {
    let fake = Fake::default();
    fake.get().now = T0;
    let it = Notifier::new(Ports { broker: Some(Box::new(Refusing(makes_codes))), ..ports_of(&fake) });
    (fake, it)
}

#[test]
fn a_refusing_broker_carries_out_nothing_and_without_a_code_nothing_is_sent() {
    let (fake, mut it) = refusing(true);
    let buttons = wait_for(&fake, &mut it, "c1", &approval("r1", "run_command", "r"));
    assert_eq!(press(&mut it, "quick-approve", &buttons[0].code, Some("allow")), "desktop");
    assert_eq!(press(&mut it, "quick-approve", &buttons[0].code, Some("allow")), "answered");
    assert!(carried_out(&fake).is_empty());

    let (fake, mut it) = refusing(false);
    assert!(wait_for(&fake, &mut it, "c1", &approval("r1", "run_command", "r")).is_empty());
    assert!(it.sent().is_empty());
}

#[derive(Clone, Default)]
struct File(Arc<Mutex<String>>);

impl History for File {
    fn read(&mut self) -> Option<String> {
        Some(self.0.lock().expect("the file").clone())
    }
    fn write(&mut self, text: &str) {
        *self.0.lock().expect("the file") = text.to_string();
    }
}

#[test]
fn the_history_file_keeps_no_buttons_and_is_read_back() {
    let file = File::default();
    let make = |fake: &Fake| {
        Notifier::new(Ports { history: Some(Box::new(file.clone())), ..ports_of(fake) })
    };
    let (fake, _) = world(vec![]);
    let mut it = make(&fake);
    let buttons = wait_for(&fake, &mut it, "c1", &approval("r1", "run_command", "r"));
    tick(&fake, &mut it, 1000.0);
    let saved = file.0.lock().expect("the file").clone();
    assert!(!saved.contains("api/quick-") && !saved.contains(&buttons[0].code) && !saved.contains("\"question\""), "{saved}");
    assert!(saved.starts_with("[{\"title\":"), "{saved}");
    let again = make(&fake);
    assert_eq!(Value::Arr(again.sent().to_vec()).write(), saved);
}

fn ports_of(fake: &Fake) -> Ports {
    Ports {
        clock: Box::new(fake.clone()),
        timers: Box::new(fake.clone()),
        settings: Box::new(fake.clone()),
        ntfy: Box::new(fake.clone()),
        desktop: None,
        app: Some(Box::new(fake.clone())),
        history: None,
        decide: Some(Box::new(fake.clone())),
        answer: None,
        run_answer: None,
        stop_task: None,
        watching: None,
        scheduled_end: None,
        answers: None,
        broker: None,
    }
}

impl InboxRuns for Fake {
    fn run_answer(&mut self, request: &str, allow: bool, by: &str) -> bool {
        self.log(vec![s("run"), s(request), Value::Bool(allow), s(by)]);
        true
    }
}

#[derive(Clone, Default)]
struct Answers(Arc<Mutex<Vec<AnswerRecord>>>);

impl AnswersLog for Answers {
    fn record(&mut self, answer: AnswerRecord) {
        self.0.lock().expect("the log").push(answer);
    }
    fn recent(&mut self) -> Vec<AnswerRecord> {
        self.0.lock().expect("the log").clone()
    }
}

#[test]
fn run_not_now_stop_and_the_watch_test_go_their_own_way_and_are_logged() {
    let (fake, _) = world(vec![]);
    let log = Answers::default();
    let mut it = Notifier::new(Ports { run_answer: Some(Box::new(fake.clone())), stop_task: Some(Box::new(fake.clone())), answers: Some(Box::new(log.clone())), ..ports_of(&fake) });
    let ask = |reference: &str, buttons| AskSpec { kind: "run".into(), reference: reference.into(), title: "Run?".into(), question: "task".into(), path: "#/inbox".into(), buttons, ..AskSpec::default() };
    for (id, button, expect) in [("i1", 0, "[\"run\",\"i1\",true,\"notification\"]"), ("i2", 1, "[\"run\",\"i2\",false,\"notification\"]")] {
        it.ask(&ask(id, n::inbox_ask_buttons(id, None))).expect("sent");
        let buttons = shown(&fake);
        assert_eq!(press(&mut it, &buttons[button].route, &buttons[button].code, None), "ok");
        assert_eq!(fake.get().log.iter().map(Value::write).collect::<Vec<_>>(), [expect]);
        fake.get().log.clear();
    }
    it.phone(&object(vec![("title", s("Task")), ("body", s("")), ("ref", s("t1")), ("stopTask", s("t1"))]));
    let stop = shown(&fake);
    assert_eq!(press(&mut it, "quick-stop", &stop[0].code, None), "ok");
    assert_eq!(carried_out(&fake), ["[\"stop\",\"t1\"]"]);
    fake.get().log.clear();
    let test = "watchtest-1";
    it.ask(&ask(test, vec![Button { label: "Got it".into(), action: AskAction::QuickCancel { request_id: test.into() } }])).expect("sent");
    let got = shown(&fake);
    assert_eq!(press(&mut it, "quick-cancel", &got[0].code, None), "ok");
    assert!(fake.get().log.iter().all(|e| !e.write().starts_with("[\"run\"")));
    let kinds: Vec<(String, bool)> = it.answers_recent().into_iter().map(|a| (a.kind, a.ok)).collect();
    assert_eq!(kinds, [("run".to_string(), true), ("not-now".to_string(), true), ("stop".to_string(), true)]);
}
