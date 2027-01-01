//! DH6.2: what the Telegram bot says, asks of KesherAI and saves, as the TypeScript recorded it against stand-ins
//! (tools/identity/fixtures/bots.ts writes `bots.jsonl`; made-up names). Pairing codes and button ids are random: each
//! is named in the order it first appears.

mod golden;
mod same;

use kesher_core::json::Value;
use kesher_core::telegram::{acts_on_computer, split_text, Api, App, Host, Telegram};
use same::{object, s, text};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

const T0: u64 = 1_798_459_200_000;

#[derive(Default)]
struct World {
    of: Option<Value>,
    now: u64,
    log: Vec<Value>,
    allowed: bool,
    /// Scripted `getUpdates` answers (the polling part), and every call with its time.
    script: VecDeque<Value>,
    polls: Option<Vec<Value>>,
}

type Shared = Rc<RefCell<World>>;

fn num(n: f64) -> Value {
    Value::number(n)
}

fn array(items: Vec<Value>) -> Value {
    Value::Arr(items)
}

impl World {
    fn setting(&self, key: &str) -> Option<&Value> {
        self.of.as_ref().and_then(|w| w.get(key))
    }
    fn push(&mut self, what: &str, value: Value) {
        self.log.push(object(vec![(what, value)]));
    }
    /// What Telegram answers a method.
    fn answer(&mut self, method: &str, body: &Value) -> Result<(u16, Option<Value>), String> {
        let mut scripted = None;
        if let Some(polls) = &mut self.polls {
            let mut call = vec![("at", num((self.now - T0) as f64)), ("post", s(method))];
            let mut hung = false;
            if method == "getUpdates" {
                let answer = self.script.pop_front().unwrap_or_else(|| s("hang"));
                call.push(("body", body.clone()));
                call.push(("answer", answer.clone()));
                // A hung call was noted when it began.
                hung = answer.as_str() == Some("hang");
                scripted = Some(answer);
            }
            if !hung {
                polls.push(object(call));
            }
        }
        let result = match method {
            "getMe" => object(vec![("username", s("example_bot"))]),
            "getFile" => object(vec![("file_path", s("voice/file_1.oga"))]),
            _ => Value::Bool(true),
        };
        let usual = object(vec![("ok", Value::Bool(true)), ("result", result)]);
        let answer = match scripted {
            Some(Value::Str(_)) => object(vec![("ok", Value::Bool(true)), ("result", array(vec![]))]),
            Some(answer) => answer,
            None => self.setting("answers").and_then(|a| a.get(method)).cloned().unwrap_or(usual),
        };
        if let Some(thrown) = answer.get("throws").and_then(Value::as_str) {
            return Err(thrown.into());
        }
        let status = answer.get("status").and_then(Value::as_f64).unwrap_or(200.0) as u16;
        Ok((status, Some(answer)))
    }
}

struct FakeApi(Shared);

impl Api for FakeApi {
    fn post(&mut self, _: &str, method: &str, body: &Value) -> Result<(u16, Option<Value>), String> {
        let mut w = self.0.borrow_mut();
        w.log.push(object(vec![("post", s(method)), ("body", body.clone())]));
        w.answer(method, body)
    }
    fn post_photo(&mut self, _: &str, chat: i64, name: &str, mime: &str, data: &[u8]) -> Result<(u16, Option<Value>), String> {
        let file = object(vec![("name", s(name)), ("type", s(mime)), ("bytes", num(data.len() as f64))]);
        let form = array(vec![array(vec![s("chat_id"), s(&chat.to_string())]), array(vec![s("photo"), file])]);
        let mut w = self.0.borrow_mut();
        w.log.push(object(vec![("post", s("sendPhoto")), ("body", object(vec![("form", form)]))]));
        w.answer("sendPhoto", &Value::Null)
    }
    fn get_file(&mut self, _: &str, path: &str) -> Result<(u16, Vec<u8>), String> {
        let mut w = self.0.borrow_mut();
        w.push("get", s(&format!("/file/bot<token>/{path}")));
        let file = |key| w.setting("file").and_then(|f| f.get(key)).and_then(Value::as_f64);
        Ok((file("status").unwrap_or(200.0) as u16, vec![0; file("bytes").unwrap_or(3.0) as usize]))
    }
}

struct FakeApp {
    world: Shared,
    conversations: u32,
}

impl App for FakeApp {
    fn now(&self) -> u64 {
        self.world.borrow().now
    }
    fn save(&mut self, config: &Value) {
        let Value::Obj(mut members) = config.clone() else { panic!("settings") };
        let token = if config.get("token").and_then(Value::as_str).is_some() { s("<token>") } else { Value::Null };
        match members.iter_mut().find(|(k, _)| k == "token") {
            Some((_, v)) => *v = token,
            None => members.push(("token".into(), token)),
        }
        self.world.borrow_mut().push("save", Value::Obj(members));
    }
    fn new_conversation(&mut self, title: &str) -> Result<String, String> {
        self.world.borrow_mut().push("newConversation", s(title));
        self.conversations += 1;
        Ok(format!("conv-{}", self.conversations))
    }
    fn send(&mut self, conversation: &str, message: &str) -> Result<(), String> {
        let mut w = self.world.borrow_mut();
        w.push("send", array(vec![s(conversation), s(message)]));
        match w.setting("send").and_then(Value::as_str) {
            Some(failure) => Err(failure.into()),
            None => Ok(()),
        }
    }
    fn decide(&mut self, conversation: &str, request: &str, allow: bool) -> bool {
        self.world.borrow_mut().push("decide", array(vec![s(conversation), s(request), s(if allow { "allow" } else { "deny" })]));
        request != "gone"
    }
    fn answer(&mut self, conversation: &str, question: &str, answer: &str) -> bool {
        self.world.borrow_mut().push("answer", array(vec![s(conversation), s(question), s(answer)]));
        true
    }
    fn image(&mut self, asset: &str) -> Option<(Vec<u8>, String)> {
        self.world.borrow_mut().push("image", s(asset));
        (asset != "missing").then(|| (vec![1, 2, 3, 4], "image/png".into()))
    }
    fn alert(&mut self, title: &str, body: &str) {
        self.world.borrow_mut().push("alert", array(vec![s(title), s(body)]));
    }
    fn allowed(&self) -> bool {
        self.world.borrow().allowed
    }
    fn saves_files(&self) -> bool {
        self.world.borrow().setting("noSave").is_none()
    }
    fn save_file(&mut self, conversation: &str, name: &str, data: &[u8]) -> Result<String, String> {
        self.world.borrow_mut().push("saveFile", array(vec![s(conversation), s(name), num(data.len() as f64)]));
        Ok(format!("uploads/{name}"))
    }
    fn transcribes(&self) -> bool {
        self.world.borrow().setting("noTranscribe").is_none()
    }
    fn transcribe(&mut self, data: &[u8], extension: &str) -> Result<String, String> {
        let mut w = self.world.borrow_mut();
        w.push("transcribe", array(vec![num(data.len() as f64), s(extension)]));
        Ok(w.setting("heard").and_then(Value::as_str).unwrap_or("  heard example words  ").into())
    }
}

/// The names of the random button ids and pairing codes, in the order they appear.
#[derive(Default)]
struct Names {
    buttons: Vec<String>,
    codes: Vec<String>,
}

impl Names {
    fn named(&mut self, v: &Value, key: &str) -> Value {
        let (list, kind) = match v {
            Value::Arr(items) => return Value::Arr(items.iter().map(|i| self.named(i, "")).collect()),
            Value::Obj(members) => return Value::Obj(members.iter().map(|(k, x)| (k.clone(), self.named(x, k))).collect()),
            Value::Str(t) if key == "callback_data" && t.len() == 16 => (&mut self.buttons, "button"),
            Value::Str(t) if key == "code" && t.len() == 8 => (&mut self.codes, "code"),
            _ => return v.clone(),
        };
        let real = v.as_str().expect("text");
        let at = list.iter().position(|x| x == real).unwrap_or_else(|| {
            list.push(real.into());
            list.len() - 1
        });
        s(&format!("<{kind}{}>", at + 1))
    }
}

struct Bot {
    bot: Telegram,
    api: FakeApi,
    app: FakeApp,
    world: Shared,
}

fn bot(of: Option<Value>) -> Bot {
    let mut config = vec![("enabled", Value::Bool(true)), ("token", s(&format!("123456789:{:x<35}", "example-made-up-token-"))), ("chats", array(vec![])), ("conversations", object(vec![]))];
    if let Some(Value::Obj(more)) = of.as_ref().and_then(|w| w.get("config")) {
        for (k, v) in more {
            match config.iter_mut().find(|(have, _)| *have == k.as_str()) {
                Some((_, old)) => *old = v.clone(),
                None => config.push((Box::leak(k.clone().into_boxed_str()), v.clone())),
            }
        }
    }
    // The story with no token has the member there with nothing in it, so it keeps its place.
    if of.as_ref().and_then(|w| w.get("config")).is_some_and(|c| c.get("enabled") == Some(&Value::Bool(false))) {
        config[1].1 = Value::Null;
    }
    let allowed = of.as_ref().and_then(|w| w.get("allowed")) != Some(&Value::Bool(false));
    let world: Shared = Rc::new(RefCell::new(World { of, now: T0, allowed, ..World::default() }));
    Bot { bot: Telegram::new(object(config)), api: FakeApi(world.clone()), app: FakeApp { world: world.clone(), conversations: 0 }, world }
}

impl Bot {
    fn with<T>(&mut self, call: impl FnOnce(&mut Telegram, &mut Host) -> T) -> T {
        call(&mut self.bot, &mut Host { api: &mut self.api, app: &mut self.app })
    }
}

fn message(id: u32, words: &str, chat: f64) -> Value {
    let person = object(vec![("first_name", s("Example")), ("last_name", s("Person")), ("username", s("example_person"))]);
    let chat = object(vec![("id", num(chat)), ("type", s("private"))]);
    object(vec![("update_id", num(f64::from(id))), ("message", object(vec![("chat", chat), ("from", person), ("text", s(words))]))])
}

fn story(case: &Value) {
    let name = text(case, "name");
    let mut b = bot(case.get("world").cloned());
    let (mut names, mut code, mut updates, mut polled) = (Names::default(), String::new(), 0u32, 0u64);
    let Some(Value::Arr(steps)) = case.get("steps") else { panic!("steps") };
    for (at, step) in steps.iter().enumerate() {
        let Some(Value::Arr(args)) = step.get("step") else { panic!("a step") };
        let op = args[0].as_str().expect("an operation").to_string();
        let a = args.get(1).cloned().unwrap_or(Value::Null);
        let word = a.as_str().unwrap_or("").to_string();
        let number = a.as_f64().unwrap_or(0.0);
        let on = a == Value::Bool(true);
        b.world.borrow_mut().log.clear();
        let done = |r: Result<(), String>| r.err().map(|e| object(vec![("error", s(&e))]));
        let result: Option<Value> = match op.as_str() {
            "update" => done(b.with(|t, h| t.handle(&a, h))),
            "pairing" => {
                let opened = b.with(|t, h| t.start_pairing(h));
                code = text(&opened, "code").into();
                Some(opened)
            }
            "code" => {
                updates += 1;
                let sent = match word.as_str() {
                    "right" => code.clone(),
                    "lower" => code.to_lowercase(),
                    _ if code == "AAAAAAAA" => "BBBBBBBB".into(),
                    _ => "AAAAAAAA".into(),
                };
                let chat = args.get(2).and_then(Value::as_f64).unwrap_or(1001.0);
                done(b.with(|t, h| t.handle(&message(updates, &format!("/start {sent}"), chat), h)))
            }
            "press" => {
                updates += 1;
                let data = names.buttons.get(a.get("button").and_then(Value::as_f64).expect("a button") as usize).cloned().unwrap_or_else(|| "nothing".into());
                let chat = object(vec![("id", a.get("chat").expect("chat").clone())]);
                let mut query = vec![("id".to_string(), s(&format!("q{updates}"))), ("data".to_string(), s(&data)), ("from".to_string(), object(vec![])), ("message".to_string(), object(vec![("chat", chat), ("message_id", num(50.0))]))];
                if let Some(Value::Obj(more)) = a.get("more") {
                    for (k, v) in more {
                        query.retain(|(have, _)| have != k);
                        query.push((k.clone(), v.clone()));
                    }
                }
                let update = object(vec![("update_id", num(f64::from(updates))), ("callback_query", Value::Obj(query))]);
                done(b.with(|t, h| t.handle(&update, h)))
            }
            "event" => {
                b.with(|t, h| t.event(&word, &args[2], h));
                None
            }
            "time" => {
                b.world.borrow_mut().now += number as u64;
                None
            }
            "start" => {
                b.with(|t, h| t.start(h));
                None
            }
            "stop" => {
                b.bot.stop();
                None
            }
            "status" => Some(b.with(|t, h| t.status(h))),
            "unpair" => Some(Value::Bool(b.with(|t, h| t.unpair(number as i64, h)))),
            "stopPairing" => {
                b.bot.stop_pairing();
                None
            }
            "setToken" => Some(b.with(|t, h| t.set_token(&word, h)).map_or_else(|e| object(vec![("error", s(&e))]), |bot| s(&bot))),
            "setEnabled" => {
                b.with(|t, h| t.set_enabled(on, h));
                None
            }
            "setApproveCommands" => {
                b.with(|t, h| t.set_approve_commands(on, h));
                None
            }
            "forget" => {
                b.with(|t, h| t.forget(h));
                None
            }
            "broadcast" => {
                b.with(|t, h| t.broadcast(&word, h));
                None
            }
            other => panic!("unknown: {other}"),
        };
        // One poll for each start, as the recording's stand-in answers at once and then waits.
        if b.bot.running() && b.bot.generation() != polled {
            polled = b.bot.generation();
            b.with(|t, h| t.poll(h));
        }
        let seen: Vec<Value> = b.world.borrow().log.iter().filter(|l| op == "setToken" || !matches!(l.get("post").and_then(Value::as_str), Some("getUpdates" | "getMe"))).cloned().collect();
        let mut made = vec![("step", step.get("step").expect("step").clone())];
        if let Some(result) = result {
            made.push(("result", names.named(&result, "")));
        }
        if !seen.is_empty() {
            made.push(("log", names.named(&array(seen), "")));
        }
        assert_eq!(object(made).write(), step.write(), "{name}, step {at}");
    }
}

#[test]
fn each_story_goes_as_recorded() {
    let mut stories = 0;
    for (_, case) in golden::cases("bots") {
        if text(&case, "part") == "telegram" {
            story(&case);
            stories += 1;
        }
    }
    assert_eq!(stories, 24);
}

#[test]
fn long_texts_split_and_command_tools_are_known_as_recorded() {
    let (_, case) = golden::cases("bots").into_iter().find(|(_, c)| text(c, "part") == "split").expect("the split part");
    let Some(Value::Arr(cases)) = case.get("cases") else { panic!("cases") };
    for one in cases {
        let parts = split_text(text(one, "text"), one.get("limit").and_then(Value::as_f64).expect("limit") as usize);
        assert_eq!(array(parts.iter().map(|p| s(p)).collect()).write(), one.get("out").expect("out").write(), "{}", one.write());
    }
    let Some(Value::Arr(tools)) = case.get("commandTools") else { panic!("tools") };
    for tool in tools {
        let Value::Arr(pair) = tool else { panic!("a pair") };
        assert_eq!(Value::Bool(acts_on_computer(pair[0].as_str().expect("a name"))), pair[1], "{}", tool.write());
    }
    // A cut never falls inside one character.
    assert_eq!(split_text("ab😀cd", 3), ["ab", "😀c", "d"]);
}

#[test]
fn the_polling_waits_longer_after_each_failure_and_stops_when_not_allowed() {
    let (_, case) = golden::cases("bots").into_iter().find(|(_, c)| text(c, "part") == "poll").expect("the poll part");
    let Some(Value::Arr(recorded)) = case.get("polls") else { panic!("polls") };
    let mut b = bot(Some(object(vec![("config", object(vec![("chats", array(vec![num(1001.0)]))]))])));
    {
        let mut w = b.world.borrow_mut();
        w.polls = Some(Vec::new());
        w.script = recorded.iter().filter_map(|p| p.get("answer").cloned()).collect();
    }
    b.with(|t, h| {
        t.start(h);
        t.start(h);
    });
    assert_eq!(b.bot.generation(), 1);
    let (mut due, mut hung, mut states) = (T0, false, Vec::new());
    for second in 0..12 {
        b.world.borrow_mut().now = T0 + second * 1000;
        while !hung && due <= b.world.borrow().now {
            if b.world.borrow().script.front().and_then(Value::as_str) == Some("hang") {
                hung = true;
                let mut w = b.world.borrow_mut();
                let last = recorded.last().expect("the hung call").clone();
                assert_eq!(last.get("at"), Some(&num((w.now - T0) as f64)));
                w.polls.as_mut().expect("polls").push(last);
                break;
            }
            let wait = b.with(|t, h| t.poll(h)).expect("running");
            due = b.world.borrow().now + wait;
        }
        let status = b.with(|t, h| t.status(h));
        states.push(object(vec![("second", num(second as f64)), ("running", status.get("running").expect("running").clone()), ("error", status.get("error").cloned().unwrap_or(Value::Null))]));
    }
    assert_eq!(array(states).write(), case.get("states").expect("states").write());
    assert_eq!(array(b.world.borrow().polls.clone().expect("polls")).write(), array(recorded.clone()).write());
    // The hung call answers, and the next turn finds Telegram not allowed.
    b.with(|t, h| t.poll(h));
    {
        let mut w = b.world.borrow_mut();
        (w.allowed, w.now) = (false, T0 + 12_000);
    }
    assert_eq!(b.with(|t, h| t.poll(h)), None);
    let end = b.with(|t, h| t.status(h));
    let stopped = object(vec![("running", end.get("running").expect("running").clone()), ("log", end.get("log").expect("log").clone())]);
    assert_eq!(stopped.write(), case.get("stopped").expect("stopped").write());
}

fn paired() -> Value {
    let info = object(vec![("name", s("Example Person")), ("pairedAt", s("2026-12-01T10:00:00.000Z"))]);
    let config = object(vec![("chats", array(vec![num(1001.0)])), ("conversations", object(vec![("1001", s("conv-a"))])), ("chatInfo", object(vec![("1001", info)]))]);
    object(vec![("config", config)])
}

fn call(b: &mut Bot, method: &str, path: &str, body: &Value, local: bool) -> (u16, Value) {
    b.with(|t, h| t.route(method, path, body, local, h)).unwrap_or_else(|| panic!("a route: {method} {path}"))
}

#[test]
fn the_settings_routes_answer_as_recorded() {
    let (_, case) = golden::cases("bots").into_iter().find(|(_, c)| text(c, "part") == "routes").expect("the routes part");
    let mut b = bot(Some(paired()));
    let mut names = Names::default();
    let calls = same::list(&case, "calls");
    assert_eq!(calls.len(), 13);
    for one in calls {
        let (method, url) = (text(one, "method"), text(one, "url"));
        let (status, answer) = call(&mut b, method, url, one.get("body").expect("body"), text(one, "from") == "127.0.0.1");
        assert_eq!(f64::from(status), same::num(one, "status"), "{method} {url}");
        assert_eq!(names.named(&answer, "").write(), one.get("answer").expect("answer").write(), "{method} {url}");
    }
}

#[test]
fn another_computer_gets_no_code_and_changes_nothing() {
    let mut b = bot(Some(paired()));
    call(&mut b, "POST", "/api/telegram/pair", &Value::Null, true);
    let before = call(&mut b, "GET", "/api/telegram", &Value::Null, true).1;
    assert!(before.get("pairing").is_some());
    let seen = call(&mut b, "GET", "/api/telegram", &Value::Null, false).1;
    assert!(seen.get("pairing").is_none() && !seen.write().contains("example-made-up"), "{}", seen.write());
    for (method, path) in [("PUT", "/api/telegram"), ("DELETE", "/api/telegram"), ("POST", "/api/telegram/pair"), ("DELETE", "/api/telegram/pair"), ("DELETE", "/api/telegram/chats/1001")] {
        let body = object(vec![("approveCommands", Value::Bool(true)), ("enabled", Value::Bool(false))]);
        assert_eq!(call(&mut b, method, path, &body, false).0, 403, "{method} {path}");
    }
    assert_eq!(call(&mut b, "GET", "/api/telegram", &Value::Null, true).1.write(), before.write());
    assert_eq!(b.with(|t, h| t.route("PATCH", "/api/telegram", &Value::Null, true, h)), None);
    assert_eq!(b.with(|t, h| t.route("GET", "/api/telegrams", &Value::Null, true, h)), None);
}

/// What a step asked of KesherAI or did for it.
fn asked(b: &Bot) -> Vec<String> {
    let of = |l: &Value| ["send", "decide", "answer", "newConversation", "saveFile", "transcribe", "save", "get"].into_iter().find(|k| l.get(k).is_some()).map(str::to_string);
    b.world.borrow().log.iter().filter_map(of).collect()
}

fn press(data: &str, chat: f64) -> Value {
    let chat = object(vec![("id", num(chat))]);
    let query = object(vec![("id", s("q")), ("data", s(data)), ("from", object(vec![])), ("message", object(vec![("chat", chat), ("message_id", num(5.0))]))]);
    object(vec![("callback_query", query)])
}

/// A running bot with one paired chat and an approval waiting in it; the two buttons' data.
fn asking() -> (Bot, Vec<String>) {
    let mut b = bot(Some(paired()));
    b.with(|t, h| t.start(h));
    let event = object(vec![("type", s("approval_request")), ("name", s("write_file")), ("requestId", s("r1")), ("reason", s("Write a file"))]);
    b.with(|t, h| t.event("conv-a", &event, h));
    let sent = b.world.borrow().log.last().expect("a message").clone();
    let keys = sent.get("body").and_then(|m| m.get("reply_markup")).map(|m| same::list(m, "inline_keyboard")).expect("buttons");
    let Value::Arr(row) = &keys[0] else { panic!("a row") };
    let data = row.iter().map(|k| text(k, "callback_data").to_string()).collect();
    b.world.borrow_mut().log.clear();
    (b, data)
}

#[test]
fn another_chat_is_never_obeyed_and_cannot_approve() {
    let (mut b, buttons) = asking();
    for words in ["hello", "/lock", "/new", "/help", "/start", "/start AAAAAAAA"] {
        b.with(|t, h| t.handle(&message(1, words, 2002.0), h)).expect("handled");
    }
    assert!(b.world.borrow().log.is_empty(), "no answer and nothing done");
    b.with(|t, h| t.handle(&press(&buttons[0], 2002.0), h)).expect("handled");
    assert!(asked(&b).is_empty() && b.bot.running());
    // The owner's button still works, once.
    b.with(|t, h| t.handle(&press(&buttons[0], 1001.0), h)).expect("handled");
    b.with(|t, h| t.handle(&press(&buttons[1], 1001.0), h)).expect("handled");
    assert_eq!(asked(&b), ["decide"]);
}

#[test]
fn no_answer_approves_nothing() {
    let (mut b, buttons) = asking();
    b.world.borrow_mut().now += 15 * 60_000 + 1;
    b.with(|t, h| t.handle(&press(&buttons[0], 1001.0), h)).expect("handled");
    assert!(asked(&b).is_empty(), "a late press is not an answer");
}

#[test]
fn a_pairing_code_works_once_and_not_after_it_expires() {
    let mut b = bot(None);
    let code = text(&b.with(|t, h| t.start_pairing(h)), "code").to_string();
    b.with(|t, h| t.handle(&message(1, &format!("/start {code}"), 1001.0), h)).expect("paired");
    b.world.borrow_mut().log.clear();
    b.with(|t, h| t.handle(&message(2, &format!("/start {code}"), 2002.0), h)).expect("handled");
    assert!(b.world.borrow().log.is_empty(), "the code was used up");
    let code = text(&b.with(|t, h| t.start_pairing(h)), "code").to_string();
    b.world.borrow_mut().now += 10 * 60_000 + 1;
    b.world.borrow_mut().log.clear();
    b.with(|t, h| t.handle(&message(3, &format!("/start {code}"), 2002.0), h)).expect("handled");
    assert!(b.world.borrow().log.is_empty(), "the code ran out");
}

#[test]
fn after_a_lock_nothing_more_is_obeyed_until_the_computer_starts_it_again() {
    let (mut b, buttons) = asking();
    b.with(|t, h| t.handle(&message(1, "/lock", 1001.0), h)).expect("locked");
    b.world.borrow_mut().log.clear();
    b.with(|t, h| t.handle(&message(2, "do it", 1001.0), h)).expect("handled");
    b.with(|t, h| t.handle(&press(&buttons[0], 1001.0), h)).expect("handled");
    assert!(b.world.borrow().log.is_empty());
    b.with(|t, h| t.set_enabled(true, h));
    b.world.borrow_mut().log.clear();
    b.with(|t, h| t.handle(&message(3, "do it", 1001.0), h)).expect("handled");
    assert_eq!(asked(&b), ["send"]);
}

/// A host that leaves the whole address, token and all, in its failures.
struct Loud;

impl Api for Loud {
    fn post(&mut self, token: &str, method: &str, _: &Value) -> Result<(u16, Option<Value>), String> {
        Err(format!("could not reach /bot{token}/{method}"))
    }
    fn post_photo(&mut self, token: &str, _: i64, _: &str, _: &str, _: &[u8]) -> Result<(u16, Option<Value>), String> {
        Err(token.into())
    }
    fn get_file(&mut self, token: &str, _: &str) -> Result<(u16, Vec<u8>), String> {
        Err(token.into())
    }
}

#[test]
fn the_token_is_never_shown_or_logged() {
    let mut b = bot(None);
    let (mut api, token) = (Loud, format!("123456789:{:y<35}", "another-made-up-token-"));
    let mut host = Host { api: &mut api, app: &mut b.app };
    let said = b.bot.set_token(&token, &mut host).expect_err("not reached");
    assert!(said.contains("<token>") && !said.contains("made-up-token"), "{said}");
    b.bot.start(&host);
    b.bot.poll(&mut host);
    let shown = b.bot.status(&host).write();
    assert!(shown.contains("<token>") && !shown.contains("made-up-token"), "{shown}");
}
