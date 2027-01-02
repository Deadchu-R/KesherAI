//! CP2.2: hosted chats with their runs here give the events the TypeScript recorded (tools/identity/fixtures/
//! chat-open.ts and chat-queue.ts write the `.jsonl`; made-up data only). Their scripts are played again with a
//! scripted model and fake tools, checkpoints and files. What is new in every run (times and ids) is compared by kind.
//! Of `open`, only the refusals are played: making a chat is the library's (CP1.5). The stream (`stream`) is played
//! through `Sessions::watch`.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::agent::api::{ModelReply, ModelRequest, Role, ToolCall, ToolOutput, ToolSpec};
use kesher_core::agent::execute::CallInfo;
use kesher_core::folder_checkpoints::FolderStore;
use kesher_core::json::Value;
use kesher_core::session_host::drive::{Checkpoints, FileLists, FolderAttachments, FolderCheckpoints, NoDocuments, Ports, QueueChange, RunLists, SavedRules, Sessions, ToolSource, Watch};
use kesher_core::session_host::{Answer, SessionStore, Stamped, CONFLICT};
use kesher_core::turns::chat_run::{ChatModel, RunTools};

const OPEN: &str = include_str!("fixtures/chat-open.jsonl");
const QUEUE: &str = include_str!("fixtures/chat-queue.jsonl");
const LIMIT: Duration = Duration::from_secs(30);
const FOLDER: &str = "<data>/example-project";

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn s(text: &str) -> Value {
    Value::text(text)
}

fn parse(text: &str) -> Value {
    Value::parse(text).expect("JSON")
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn part(fixture: &str, name: &str) -> Value {
    fixture.lines().map(parse).find(|line| text(line, "part") == name).expect("a recorded part")
}

fn until(what: &str, done: impl Fn() -> bool) {
    let end = Instant::now() + LIMIT;
    while !done() {
        assert!(Instant::now() < end, "timed out: {what}");
        thread::sleep(Duration::from_millis(5));
    }
}

#[derive(Default)]
struct Reply {
    text: Option<&'static str>,
    tool: Option<(&'static str, &'static str)>,
    error: Option<&'static str>,
    hold: bool,
}

fn say(text: &'static str) -> Reply {
    Reply { text: Some(text), ..Reply::default() }
}

fn hold() -> Reply {
    Reply { hold: true, ..Reply::default() }
}

/// The scripted model of chat-scripted.ts.
#[derive(Default)]
struct Script {
    queue: Mutex<VecDeque<Reply>>,
    heard: Mutex<Vec<Value>>,
    verdicts: Mutex<VecDeque<&'static str>>,
    checks: Mutex<Vec<String>>,
    released: AtomicU64,
    calls: AtomicU64,
}

impl Script {
    fn push(&self, replies: impl IntoIterator<Item = Reply>) {
        self.queue.lock().unwrap().extend(replies);
    }
    fn release(&self) {
        self.released.fetch_add(1, Ordering::SeqCst);
    }
    fn heard(&self) -> usize {
        self.heard.lock().unwrap().len()
    }
}

/// A message without what KesherAI puts around the user's words.
fn typed(content: &str) -> String {
    content.lines().filter(|l| !l.starts_with("[KesherAI]")).collect::<Vec<_>>().join("\n").trim().to_string()
}

impl ChatModel for Script {
    fn turn(&self, request: &ModelRequest, stop: &AtomicBool) -> Result<ModelReply, String> {
        let done = |text: &str| Ok(ModelReply { text: text.to_string(), tool_calls: Vec::new(), usage: None, truncated: None });
        let last = request.messages.last().expect("a message");
        if request.messages[0].content.starts_with("You check whether a goal is fully done") {
            self.checks.lock().unwrap().push(last.content.clone());
            let verdict = self.verdicts.lock().unwrap().pop_front().unwrap_or("{\"done\": false, \"missing\": \"the example is not finished\"}");
            return if verdict == "fail" { Err("The check's model is not available.".to_string()) } else { done(verdict) };
        }
        let role = match last.role {
            Role::User => "user",
            Role::Tool => "tool",
            Role::Assistant => "assistant",
            Role::System => "system",
        };
        let released = self.released.load(Ordering::SeqCst);
        // Taken before it is told as heard, as the script waits for that.
        let reply = self.queue.lock().unwrap().pop_front().unwrap_or_else(|| say("done"));
        self.heard.lock().unwrap().push(object(vec![("role", s(role)), ("content", s(&typed(&last.content)))]));
        if reply.hold {
            until("a held answer is let go", || stop.load(Ordering::Relaxed) || self.released.load(Ordering::SeqCst) != released);
            if stop.load(Ordering::Relaxed) {
                return Err("aborted".to_string());
            }
        }
        if let Some(error) = reply.error {
            return Err(error.to_string());
        }
        let tool_calls = reply.tool.map(|(path, content)| {
            let id = format!("call{}", self.calls.fetch_add(1, Ordering::SeqCst) + 1);
            ToolCall { id, name: "write_file".to_string(), arguments: object(vec![("path", s(path)), ("content", s(content))]) }
        });
        let said = reply.text.unwrap_or(if reply.hold && tool_calls.is_none() { "done" } else { "" });
        Ok(ModelReply { text: said.to_string(), tool_calls: tool_calls.into_iter().collect(), usage: None, truncated: None })
    }
}

fn diff(call: &ToolCall) -> String {
    let added: String = text(&call.arguments, "content").lines().map(|l| format!("+{l}\n")).collect();
    format!("--- /dev/null\n+++ b/{}\n@@ -0,0 +1,1 @@\n{added}", text(&call.arguments, "path"))
}

/// `write_file` that writes nothing.
#[derive(Default)]
struct Write(Vec<String>, Arc<AtomicU64>);

impl RunTools for Write {
    fn specs(&self) -> Vec<ToolSpec> {
        vec![ToolSpec { name: "write_file".into(), description: "Writes a file.".into(), input_schema: parse("{\"type\":\"object\"}"), defer_loading: None }]
    }
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        (call.name == "write_file").then(|| CallInfo { risk: "write".to_string(), preview: Some(Ok(diff(call))), ..CallInfo::default() })
    }
    fn run(&mut self, call: &ToolCall, _: &AtomicBool) -> Result<ToolOutput, String> {
        self.1.fetch_add(1, Ordering::SeqCst);
        let path = text(&call.arguments, "path").to_string();
        // What the TypeScript's tool said of the two files of the scripts.
        let size = if path == "example.txt" { "(2 lines).\nNow 4 B, sha256 2c8b08da." } else { "(2 lines).\nNow 2 B, sha256 4355a46b." };
        let output = format!("Created {path} {size}");
        self.0.push(path);
        Ok(ToolOutput { output, diff: Some(diff(call)), asset_ids: None, video_ids: None, prompt_used: None, audio_ids: None, files: None, cards: None, images: None })
    }
    fn receipt(&mut self) -> Option<Vec<(String, Value)>> {
        let files: Vec<Value> = self.0.iter().map(|p| object(vec![("path", s(p)), ("kind", s("new")), ("added", Value::number(1.0)), ("removed", Value::number(0.0))])).collect();
        (!files.is_empty()).then(|| vec![("run".to_string(), s("11111111")), ("files".to_string(), Value::Arr(files))])
    }
    fn asks_every_change(&self) -> bool {
        false
    }
}

/// How many writes ran.
struct Tools(Arc<AtomicU64>);

impl ToolSource for Tools {
    fn tools(&self, _: &str, _: Option<&str>) -> Box<dyn RunTools> {
        Box::new(Write(Vec::new(), self.0.clone()))
    }
}

#[derive(Default, Clone)]
struct Saved(Arc<Mutex<Vec<String>>>);

impl Checkpoints for Saved {
    fn snapshot(&self, _: &str, folder: &str, label: &str) -> Option<(String, u64)> {
        assert_eq!(folder, FOLDER);
        let mut saved = self.0.lock().unwrap();
        saved.push(label.to_string());
        Some((format!("{:040}", saved.len()), 1))
    }
}

#[derive(Default, Clone)]
struct Files(Arc<Mutex<HashMap<String, String>>>);

impl SessionStore for Files {
    fn load(&self, chat: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(chat).cloned())
    }
    fn save(&self, chat: &str, text_now: &str, was: &str) -> Result<Stamped, String> {
        let mut files = self.0.lock().unwrap();
        let had = files.get(chat).map(|f| parse(f)).ok_or(CONFLICT)?;
        if text(&had, "updatedAt") != was {
            return Err(CONFLICT.to_string());
        }
        let updated_at = format!("{was}+");
        let Value::Obj(mut members) = parse(text_now) else { return Err("not a chat".to_string()) };
        for (key, value) in &mut members {
            if key == "updatedAt" {
                *value = s(&updated_at);
            }
        }
        files.insert(chat.to_string(), Value::Obj(members).write());
        Ok(Stamped { updated_at, copy_error: None })
    }
}

#[derive(Default, Clone)]
struct Lists(Arc<Mutex<HashMap<String, String>>>);

impl RunLists for Lists {
    fn read(&self, name: &str) -> Option<String> {
        self.0.lock().unwrap().get(name).cloned()
    }
    fn write(&self, name: &str, text: &str) {
        self.0.lock().unwrap().insert(name.to_string(), text.to_string());
    }
}

#[derive(Default, Clone)]
struct Rules(Arc<Mutex<Vec<Value>>>);

impl SavedRules for Rules {
    fn list(&self) -> Vec<Value> {
        self.0.lock().unwrap().clone()
    }
    fn change(&self, change: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        let mut rules = self.0.lock().unwrap();
        *rules = change(&rules);
        Ok(())
    }
}

fn new_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("id-{}", NEXT.fetch_add(1, Ordering::SeqCst))
}

/// One part's world, as chat-scripted.ts makes it.
struct World {
    script: Arc<Script>,
    files: Files,
    lists: Lists,
    saved: Saved,
    wrote: Arc<AtomicU64>,
    rules: Rules,
    sessions: Sessions,
    chats: u32,
}

fn sessions(script: &Arc<Script>, files: &Files, lists: &Lists, saved: &Saved, wrote: &Arc<AtomicU64>, rules: &Rules) -> Sessions {
    let ports = Ports { store: Box::new(files.clone()), model: script.clone(), tools: Box::new(Tools(wrote.clone())), checkpoints: Box::new(saved.clone()), lists: Box::new(lists.clone()), rules: Arc::new(rules.clone()), attachments: Box::new(FolderAttachments(Box::new(NoDocuments))) };
    Sessions::new(ports, new_id)
}

impl World {
    fn new() -> World {
        let (script, files, lists, saved, wrote) = (Arc::new(Script::default()), Files::default(), Lists::default(), Saved::default(), Arc::new(AtomicU64::new(0)));
        let rules = Rules::default();
        let sessions = sessions(&script, &files, &lists, &saved, &wrote, &rules);
        World { script, files, lists, saved, wrote, rules, sessions, chats: 0 }
    }

    fn restart(&mut self) {
        self.sessions.close();
        self.sessions = sessions(&self.script, &self.files, &self.lists, &self.saved, &self.wrote, &self.rules);
    }

    fn chat(&mut self, kind: &str, mode: &str) -> Chat {
        self.chats += 1;
        let id = format!("chat-{}", self.chats);
        let mut members = vec![("id", s(&id)), ("title", s("Example")), ("kind", s(kind)), ("modelId", s("scripted/m")), ("mode", s(mode))];
        if kind == "code" {
            members.push(("workspace", s(FOLDER)));
        }
        members.extend([("createdAt", s("t")), ("updatedAt", s("t")), ("messages", Value::Arr(Vec::new())), ("events", Value::Arr(Vec::new()))]);
        self.files.0.lock().unwrap().insert(id.clone(), object(members).write());
        Chat { id, seen: 0.0 }
    }

    fn idle(&self, chat: &Chat) {
        assert!(self.sessions.wait(&chat.id, LIMIT), "the chat did not finish");
    }

    fn view(&self, chat: &Chat) -> Value {
        let (status, view) = self.sessions.view(&chat.id);
        assert_eq!(status, 200);
        view
    }

    /// The id of the queued message with this text.
    fn queued(&self, chat: &Chat, said: &str) -> String {
        text(list(&self.view(chat), "queued").iter().find(|q| text(q, "text") == said).expect("queued"), "id").to_string()
    }
}

struct Chat {
    id: String,
    /// The last event a view showed.
    seen: f64,
}

/// What differs from run to run, named by its kind alone.
fn same(value: &Value, key: &str) -> Value {
    match value {
        Value::Arr(items) => Value::Arr(items.iter().filter(|i| text(i, "type") != "usage").map(|i| same(i, key)).collect()),
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, v)| (k.clone(), same(v, k))).collect()),
        Value::Str(_) if key == "at" => s("<time>"),
        Value::Str(_) if key == "requestId" => s("<id>"),
        Value::Str(_) if key == "run" => s("<run>"),
        Value::Str(t) if key == "id" && (t.starts_with("<sha-") || t.len() == 40) => s("<sha>"),
        _ => value.clone(),
    }
}

/// A view as chat-scripted.ts `watcher` keeps it.
fn look(w: &World, chat: &mut Chat) -> Value {
    let view = w.view(chat);
    let events = list(&view, "events");
    let seq = |e: &Value| e.get("seq").and_then(Value::as_f64).unwrap_or_default();
    let new: Vec<Value> = events.iter().filter(|e| seq(e) > chat.seen).cloned().collect();
    chat.seen = events.iter().map(&seq).fold(chat.seen, f64::max);
    let queued = list(&view, "queued").iter().map(|q| {
        let mut members = vec![("text", s(text(q, "text")))];
        if q.get("steer") == Some(&Value::Bool(true)) {
            members.push(("steer", Value::Bool(true)));
        }
        object(members)
    });
    let mut members = vec![("status", s(text(&view, "status"))), ("queued", Value::Arr(queued.collect()))];
    for flag in ["queuePaused", "interrupted"] {
        if view.get(flag).is_some() {
            members.push((flag, Value::Bool(true)));
        }
    }
    members.push(("events", Value::Arr(new)));
    object(members)
}

/// The recorded view named `why` is what the chat shows now.
fn seen(w: &World, chat: &mut Chat, recorded: &Value, why: &str) {
    let want = list(recorded, "views").iter().find(|v| text(v, "why") == why).unwrap_or_else(|| panic!("no view {why}"));
    let Value::Obj(members) = want else { panic!("a view") };
    let want = Value::Obj(members.iter().filter(|(k, _)| k != "why").cloned().collect());
    assert_eq!(same(&look(w, chat), "").write(), same(&want, "").write(), "{why}");
}

/// The recorded step named `why` had this answer.
#[track_caller]
fn step(recorded: &Value, why: &str, got: Answer) {
    let want = list(recorded, "steps").iter().find(|v| text(v, "why") == why).unwrap_or_else(|| panic!("no step {why}"));
    let status = want.get("status").and_then(Value::as_f64).unwrap_or_default() as u16;
    assert_eq!((got.0, got.1.write()), (status, want.get("reply").expect("a reply").write()), "{why}");
}

fn heard(w: &World, recorded: &Value, from: usize) {
    assert_eq!(Value::Arr(w.script.heard.lock().unwrap()[from..].to_vec()).write(), Value::Arr(list(recorded, "heard").to_vec()).write(), "heard");
}

fn body(said: &str) -> Value {
    object(vec![("text", s(said))])
}

fn empty() -> Value {
    object(Vec::new())
}

#[test]
fn opening_and_stopping_refuse_what_there_is_not() {
    let w = World::new();
    step(&part(OPEN, "open"), "no such chat", w.sessions.view("no-such-chat"));
    step(&part(OPEN, "open"), "no events for no such chat", w.sessions.view("no-such-chat"));
    step(&part(OPEN, "stop"), "no such chat", w.sessions.stop("no-such-chat", &empty()));
    step(&part(OPEN, "send"), "no such chat", w.sessions.message("no-such-chat", &body("hello")));
}

#[test]
fn messages_are_answered_as_recorded() {
    let recorded = part(OPEN, "send");
    let mut w = World::new();
    let mut c = w.chat("code", "ask");
    step(&recorded, "no text", w.sessions.message(&c.id, &body("  ")));
    w.script.push([say("Hello.")]);
    step(&recorded, "a message", w.sessions.message(&c.id, &body("Say hello")));
    w.idle(&c);
    seen(&w, &mut c, &recorded, "answered");
    w.script.push([Reply { tool: Some(("example.txt", "one\n")), ..Reply::default() }, say("Written.")]);
    step(&recorded, "a message whose answer changes a file", w.sessions.message(&c.id, &body("Write the example file")));
    until("the card", || text(&w.view(&c), "status") == "waiting");
    assert_eq!(w.wrote.load(Ordering::SeqCst), 0, "nothing runs before the yes");
    let card = text(list(&w.view(&c), "events").iter().find(|e| text(e, "type") == "approval_request").expect("the card"), "requestId").to_string();
    seen(&w, &mut c, &recorded, "waits for a yes");
    step(&recorded, "yes", w.sessions.approval(&c.id, &card, &object(vec![("decision", s("allow"))]), true, &empty()));
    w.idle(&c);
    seen(&w, &mut c, &recorded, "written");
    w.script.push([Reply { error: Some("The example model is not available."), ..Reply::default() }]);
    step(&recorded, "a turn that fails", w.sessions.message(&c.id, &body("Once more")));
    w.idle(&c);
    seen(&w, &mut c, &recorded, "failed");
    heard(&w, &recorded, 0);
    let labels: Vec<&str> = list(&recorded, "hostCalls").iter().map(|h| text(h, "label")).collect();
    assert_eq!(*w.saved.0.lock().unwrap(), labels);
}

#[test]
fn stop_and_another_answer_as_recorded() {
    let recorded = part(OPEN, "stop");
    let mut w = World::new();
    let mut c = w.chat("chat", "auto-edit");
    step(&recorded, "stop an idle chat", w.sessions.stop(&c.id, &empty()));
    w.idle(&c);
    seen(&w, &mut c, &recorded, "nothing happened");
    step(&recorded, "another answer with none yet", w.sessions.regenerate(&c.id));
    step(&recorded, "try again with nothing sent", w.sessions.retry(&c.id));
    w.script.push([Reply { hold: true, text: Some("never"), ..Reply::default() }]);
    step(&recorded, "a message", w.sessions.message(&c.id, &body("a long question")));
    until("the model's turn", || w.script.heard() == 1);
    seen(&w, &mut c, &recorded, "answering");
    step(&recorded, "stop", w.sessions.stop(&c.id, &empty()));
    w.idle(&c);
    seen(&w, &mut c, &recorded, "stopped");
    w.script.push([say("The answer.")]);
    step(&recorded, "try again", w.sessions.retry(&c.id));
    w.idle(&c);
    seen(&w, &mut c, &recorded, "tried again");
    w.script.push([say("Another answer.")]);
    step(&recorded, "another answer", w.sessions.regenerate(&c.id));
    w.idle(&c);
    seen(&w, &mut c, &recorded, "answered again");
    heard(&w, &recorded, 0);
}

#[test]
fn a_turn_a_restart_cut_is_continued_as_recorded() {
    let recorded = part(OPEN, "resume");
    let mut w = World::new();
    let mut first = w.chat("chat", "auto-edit");
    let mut second = w.chat("chat", "auto-edit");
    for (n, (chat, said)) in [(&first, "the first long task"), (&second, "the second long task")].into_iter().enumerate() {
        w.script.push([hold()]);
        assert_eq!(w.sessions.message(&chat.id, &body(said)).0, 200);
        until("the model's turn", || w.script.heard() == n + 1);
    }
    look(&w, &mut Chat { id: first.id.clone(), seen: 0.0 });
    w.restart();
    w.script.release();
    seen(&w, &mut first, &recorded, "after a restart");
    seen(&w, &mut second, &recorded, "after a restart, the other");
    w.script.push([say("Went on.")]);
    step(&recorded, "continue", w.sessions.resume(&first.id, &empty()));
    w.idle(&first);
    seen(&w, &mut first, &recorded, "continued");
    step(&recorded, "continue again", w.sessions.resume(&first.id, &empty()));
    step(&recorded, "dismiss", w.sessions.resume(&second.id, &object(vec![("dismiss", Value::Bool(true))])));
    seen(&w, &mut second, &recorded, "dismissed");
    step(&recorded, "no such chat", w.sessions.resume("no-such-chat", &empty()));
    heard(&w, &recorded, 0);
}

#[test]
fn the_queue_goes_as_recorded() {
    let recorded = part(QUEUE, "queue");
    let mut w = World::new();
    let mut c = w.chat("chat", "auto-edit");
    let q = |w: &World, id: &str, change: QueueChange<'_>| w.sessions.queue(id, change);
    w.script.push([Reply { hold: true, text: Some("First answered."), ..Reply::default() }]);
    step(&recorded, "send first", w.sessions.message(&c.id, &body("first")));
    until("the model's turn", || w.script.heard() == 1);
    for said in ["a", "b", "c", "d"] {
        step(&recorded, &format!("send {said}"), w.sessions.message(&c.id, &body(said)));
    }
    seen(&w, &mut c, &recorded, "four wait");
    let [a, b, third, d] = ["a", "b", "c", "d"].map(|said| w.queued(&c, said));
    let id = c.id.clone();
    step(&recorded, "change a message", q(&w, &id, QueueChange::Edit(&b, &body("b, changed"))));
    step(&recorded, "an empty change", q(&w, &id, QueueChange::Edit(&b, &body(" "))));
    step(&recorded, "change what is not there", q(&w, &id, QueueChange::Edit("no-such", &body("x"))));
    step(&recorded, "move the third first", q(&w, &id, QueueChange::Move(&third, &parse("{\"to\":0}"))));
    step(&recorded, "a bad position", q(&w, &id, QueueChange::Move(&third, &parse("{\"to\":\"x\"}"))));
    step(&recorded, "move what is not there", q(&w, &id, QueueChange::Move("no-such", &parse("{\"to\":1}"))));
    step(&recorded, "remove one", q(&w, &id, QueueChange::Remove(&d)));
    step(&recorded, "remove it again", q(&w, &id, QueueChange::Remove(&d)));
    step(&recorded, "send now what is not there", q(&w, &id, QueueChange::Now("no-such")));
    seen(&w, &mut c, &recorded, "changed");
    step(&recorded, "send now", q(&w, &id, QueueChange::Now(&a)));
    seen(&w, &mut c, &recorded, "after send now");
    w.script.release();
    w.idle(&c);
    seen(&w, &mut c, &recorded, "all answered");
    w.script.push([Reply { hold: true, text: Some("Held."), ..Reply::default() }]);
    let before = w.script.heard();
    step(&recorded, "send again", w.sessions.message(&c.id, &body("again")));
    until("the model's turn", || w.script.heard() > before);
    step(&recorded, "send e", w.sessions.message(&c.id, &body("e")));
    step(&recorded, "send f", w.sessions.message(&c.id, &body("f")));
    step(&recorded, "empty the queue", q(&w, &id, QueueChange::Clear));
    step(&recorded, "empty it again", q(&w, &id, QueueChange::Clear));
    w.script.release();
    w.idle(&c);
    seen(&w, &mut c, &recorded, "emptied");
    heard(&w, &recorded, 0);
}

#[test]
fn stop_leaves_the_queue_as_recorded() {
    let all = part(QUEUE, "stop");
    let mut w = World::new();
    for (recorded, stop) in list(&all, "scenarios").iter().zip(["{}", "{\"after\":\"next\"}", "{\"after\":\"clear\"}"]) {
        let name = text(recorded, "name");
        let mut c = w.chat("chat", "auto-edit");
        let from = w.script.heard();
        w.script.push([hold(), say("Next answered."), say("And the last.")]);
        step(recorded, "send first", w.sessions.message(&c.id, &body("first")));
        until("the model's turn", || w.script.heard() == from + 1);
        step(recorded, "send g", w.sessions.message(&c.id, &body("g")));
        step(recorded, "send h", w.sessions.message(&c.id, &body("h")));
        step(recorded, name, w.sessions.stop(&c.id, &parse(stop)));
        w.idle(&c);
        seen(&w, &mut c, recorded, "after stop");
        step(recorded, "let the queue go on", w.sessions.queue(&c.id, QueueChange::Resume));
        w.idle(&c);
        seen(&w, &mut c, recorded, "went on");
        heard(&w, recorded, from);
        w.script.queue.lock().unwrap().clear();
    }
}

#[test]
fn a_note_joins_the_running_turn_as_recorded() {
    let recorded = part(QUEUE, "steer");
    let mut w = World::new();
    let mut c = w.chat("code", "auto-edit");
    let steer = |said: &str| object(vec![("text", s(said)), ("steer", Value::Bool(true))]);
    w.script.push([Reply { hold: true, tool: Some(("one.txt", "1\n")), ..Reply::default() }, say("Done, with the note.")]);
    step(&recorded, "send write the file", w.sessions.message(&c.id, &body("write the file")));
    until("the model's turn", || w.script.heard() == 1);
    step(&recorded, "send and keep it short", w.sessions.message(&c.id, &steer("and keep it short")));
    seen(&w, &mut c, &recorded, "the note waits for the next step");
    w.script.release();
    w.idle(&c);
    seen(&w, &mut c, &recorded, "joined the turn");
    w.script.push([say("Plain.")]);
    step(&recorded, "send a note while free", w.sessions.message(&c.id, &steer("a note while free")));
    w.idle(&c);
    seen(&w, &mut c, &recorded, "sent as a message");
}

#[test]
fn goals_are_checked_as_recorded() {
    let all = part(QUEUE, "goal");
    let mut w = World::new();
    let goal = |said: &str| object(vec![("goal", s(said))]);
    let runs: [(&[&'static str], usize); 3] = [(&["{\"done\": false, \"missing\": \"the list\"}", "{\"done\": true}"], 2), (&[], 7), (&["fail"], 1)];
    let scenarios = list(&all, "scenarios");
    for (recorded, (answers, rounds)) in scenarios.iter().zip(runs) {
        let mut c = w.chat("chat", "auto-edit");
        let (heard_from, checks_from) = (w.script.heard(), w.script.checks.lock().unwrap().len());
        *w.script.verdicts.lock().unwrap() = answers.iter().copied().collect();
        const ROUNDS: [&str; 7] = ["Round 1.", "Round 2.", "Round 3.", "Round 4.", "Round 5.", "Round 6.", "Round 7."];
        w.script.push(ROUNDS.into_iter().take(rounds).map(say));
        step(recorded, "no goal yet", w.sessions.goal(&c.id));
        step(recorded, "set the goal", w.sessions.set_goal(&c.id, &goal("  Make the example complete  ")));
        w.idle(&c);
        seen(&w, &mut c, recorded, "ended");
        step(recorded, "the goal after", w.sessions.goal(&c.id));
        heard(&w, recorded, heard_from);
        let checks: Vec<Value> = w.script.checks.lock().unwrap()[checks_from..].iter().map(|c| s(c)).collect();
        assert_eq!(Value::Arr(checks).write(), Value::Arr(list(recorded, "checks").to_vec()).write());
        w.script.queue.lock().unwrap().clear();
    }
    let recorded = &scenarios[3];
    let mut c = w.chat("chat", "auto-edit");
    w.script.push([hold()]);
    let before = w.script.heard();
    step(recorded, "set a goal", w.sessions.set_goal(&c.id, &goal("Another example")));
    until("the model's turn", || w.script.heard() > before);
    step(recorded, "take it off while working", w.sessions.set_goal(&c.id, &goal("")));
    step(recorded, "take it off again", w.sessions.set_goal(&c.id, &goal("")));
    w.script.release();
    w.idle(&c);
    seen(&w, &mut c, recorded, "no goal");
    step(recorded, "no such chat", w.sessions.set_goal("no-such-chat", &goal("x")));
}

#[test]
fn a_restart_keeps_the_goal_as_recorded() {
    let recorded = part(QUEUE, "restart");
    let (waiting_was, goal_was) = (recorded.get("waiting").expect("waiting"), recorded.get("goal").expect("goal"));
    let mut w = World::new();
    let mut waiting = w.chat("chat", "auto-edit");
    w.script.push([hold()]);
    step(waiting_was, "send first", w.sessions.message(&waiting.id, &body("first")));
    until("the model's turn", || w.script.heard() == 1);
    step(waiting_was, "send waiting one", w.sessions.message(&waiting.id, &body("waiting one")));
    step(waiting_was, "send waiting two", w.sessions.message(&waiting.id, &body("waiting two")));
    step(waiting_was, "stop", w.sessions.stop(&waiting.id, &empty()));
    w.idle(&waiting);
    seen(&w, &mut waiting, waiting_was, "stopped with two waiting");
    let mut chat = w.chat("chat", "auto-edit");
    w.script.push([hold()]);
    step(goal_was, "set a goal", w.sessions.set_goal(&chat.id, &object(vec![("goal", s("Outlive a restart"))])));
    until("the model's turn", || w.script.heard() == 2);
    seen(&w, &mut chat, goal_was, "working on the goal");
    w.restart();
    w.script.release();
    seen(&w, &mut waiting, waiting_was, "after the restart");
    step(waiting_was, "let the queue go on", w.sessions.queue(&waiting.id, QueueChange::Resume));
    w.idle(&waiting);
    seen(&w, &mut waiting, waiting_was, "after the queue's go on");
    seen(&w, &mut chat, goal_was, "after the restart");
    step(goal_was, "the goal is still there", w.sessions.goal(&chat.id));
    w.script.verdicts.lock().unwrap().push_back("{\"done\": true}");
    w.script.push([say("Finished.")]);
    step(goal_was, "continue", w.sessions.resume(&chat.id, &empty()));
    w.idle(&chat);
    seen(&w, &mut chat, goal_was, "the goal is checked after the restart");
    heard(&w, &recorded, 0);
}

/// Beyond the recordings: Stop on a card denies it, and nothing is written.
#[test]
fn stop_denies_a_waiting_card() {
    let mut w = World::new();
    let c = w.chat("code", "ask");
    w.script.push([Reply { tool: Some(("example.txt", "one\n")), ..Reply::default() }]);
    assert_eq!(w.sessions.message(&c.id, &body("Write the example file")).0, 200);
    until("the card", || text(&w.view(&c), "status") == "waiting");
    assert_eq!(w.sessions.stop(&c.id, &empty()).0, 200);
    w.idle(&c);
    let view = w.view(&c);
    let result = list(&view, "events").iter().find(|e| text(e, "type") == "approval_result").expect("closed");
    assert_eq!((text(result, "decision"), text(&view, "status")), ("deny", "idle"));
    assert_eq!(w.wrote.load(Ordering::SeqCst), 0);
}

/// Frames as the recording keeps them: no token counts, and an `info` frame by what the chat is doing. The recorded
/// model streams no text, so its recording has no `assistant_delta`.
fn kept(frames: Vec<Value>) -> String {
    let kept = frames.into_iter().filter(|f| !["usage", "context", "ping", "assistant_delta"].contains(&text(f, "type")));
    let kept = kept.map(|f| if text(&f, "type") == "info" { object(vec![("type", s("info")), ("status", s(text(&f, "status")))]) } else { f });
    same(&Value::Arr(kept.collect()), "").write()
}

#[test]
fn a_watcher_hears_what_was_recorded() {
    let recorded = part(OPEN, "stream");
    let mut w = World::new();
    let c = w.chat("chat", "auto-edit");
    let want = |name: &str| same(recorded.get(name).and_then(|r| r.get("frames")).expect("frames"), "").write();
    let watch = |after: u64| w.sessions.watch(&c.id, after).unwrap_or_else(|answer| panic!("{}", answer.0));
    assert_eq!(kept(watch(0).replay), want("empty"));
    let Watch { replay: mut frames, live } = watch(0);
    w.script.push([say("First.")]);
    assert_eq!(w.sessions.message(&c.id, &body("one")).0, 200);
    w.idle(&c);
    frames.extend(live.try_iter());
    assert_eq!(kept(frames), want("live"));
    assert_eq!(kept(watch(0).replay), want("replay"));
    let last = list(&w.view(&c), "events").iter().filter_map(|e| e.get("seq").and_then(Value::as_f64)).fold(0.0, f64::max) as u64;
    assert_eq!(kept(watch(last - 1).replay), want("fromLast"));
    assert_eq!(kept(watch(last).replay), want("fromEnd"));
    assert_eq!(w.sessions.watch("no-such-chat", 0).err().map(|a| a.0), Some(404));
}

#[test]
fn a_chat_is_read_with_its_session_and_events() {
    let mut w = World::new();
    let c = w.chat("code", "ask");
    w.script.push([Reply { tool: Some(("example.txt", "one\n")), ..Reply::default() }]);
    assert_eq!(w.sessions.message(&c.id, &body("Write the example file")).0, 200);
    until("the card", || text(&w.view(&c), "status") == "waiting");
    let (status, record) = w.sessions.record(&c.id);
    let session = record.get("session").expect("a session");
    assert_eq!((status, text(&record, "title"), text(session, "status"), text(session, "modelId"), text(session, "mode"), text(session, "workspace")), (200, "Example", "waiting", "scripted/m", "ask", FOLDER));
    assert_eq!((list(session, "pendingApprovals").len(), record.get("messages"), list(&record, "events").is_empty()), (1, None, false));
    assert_eq!(w.sessions.record("no-such-chat").0, 404);
    w.sessions.stop(&c.id, &empty());
    w.idle(&c);
}

fn write_it() -> Reply {
    Reply { tool: Some(("example.txt", "one\n")), ..Reply::default() }
}

/// Sends a message whose run writes a file, answers its card when one opens, and tells whether one did.
fn asked(w: &World, c: &Chat, answer: Vec<(&str, Value)>) -> bool {
    w.script.push([write_it(), say("Written.")]);
    let wrote = w.wrote.load(Ordering::SeqCst);
    assert_eq!(w.sessions.message(&c.id, &body("Write the example file")).0, 200);
    until("a card or the end", || text(&w.view(c), "status") == "waiting" || w.wrote.load(Ordering::SeqCst) > wrote && text(&w.view(c), "status") == "idle");
    let card = w.sessions.record(&c.id).1.get("session").map(|s| list(s, "pendingApprovals").to_vec()).unwrap_or_default();
    if let Some(card) = card.first().and_then(Value::as_str) {
        assert_eq!(w.sessions.approval(&c.id, card, &object(answer), true, &empty()).0, 200);
    }
    w.idle(c);
    !card.is_empty()
}

#[test]
fn a_kept_answer_is_not_asked_again() {
    for answer in [vec![("decision", s("always"))], vec![("decision", s("allow")), ("grant", s("chat"))]] {
        let mut w = World::new();
        let (first, other) = (w.chat("chat", "ask"), w.chat("chat", "ask"));
        assert!(asked(&w, &first, answer.clone()), "asked the first time");
        assert_eq!(w.rules.0.lock().unwrap().len(), 1, "kept");
        assert!(!asked(&w, &first, answer.clone()), "not asked again");
        assert!(asked(&w, &other, vec![("decision", s("allow"))]), "the rule is one chat's");
    }
}

#[test]
fn a_guest_gets_no_tools_and_no_rule_applies() {
    let mut w = World::new();
    let c = w.chat("code", "ask");
    assert!(asked(&w, &c, vec![("decision", s("always")), ("scope", s("everywhere"))]));
    let wrote = w.wrote.load(Ordering::SeqCst);
    for again in [false, true] {
        w.script.push([write_it(), say("I have no tools.")]);
        let from = w.script.heard();
        let got = if again { w.sessions.regenerate(&c.id) } else { w.sessions.message(&c.id, &object(vec![("text", s("[Guest: Dana] write it")), ("steer", Value::Bool(true))])) };
        assert_eq!(got.0, 200);
        w.idle(&c);
        assert_eq!(w.wrote.load(Ordering::SeqCst), wrote, "nothing is written");
        let first = w.script.heard.lock().unwrap()[from].clone();
        assert_eq!(text(&first, "content"), "[Guest: Dana] write it");
    }
    let file = parse(w.files.0.lock().unwrap().get(&c.id).expect("saved"));
    assert!(list(&file, "messages").iter().any(|m| text(m, "content") == "Written."), "the owner's history stays");
}

#[test]
fn a_stuck_turn_goes_on_with_its_own_words() {
    let mut w = World::new();
    let c = w.chat("chat", "auto-edit");
    w.lists.write("interrupted", &format!(r#"[{{"id":"{}","at":"t","why":"stuck","minutes":7}}]"#, c.id));
    w.script.push([say("Went on.")]);
    assert_eq!(w.sessions.resume(&c.id, &empty()).0, 200);
    w.idle(&c);
    assert!(text(&w.script.heard.lock().unwrap()[0], "content").starts_with("This turn was stopped by itself after 7 minutes"));
}

#[test]
fn the_real_lists_and_checkpoints_keep_to_their_folders() {
    let root = std::env::temp_dir().join(format!("kesher-turns-{}", std::process::id()));
    let (data, work) = (root.join("data"), root.join("work"));
    std::fs::create_dir_all(&work).unwrap();
    std::fs::create_dir_all(&data).unwrap();
    let lists = FileLists::new(&data);
    assert_eq!(lists.read("working"), None);
    lists.write("working", "[]");
    assert_eq!(std::fs::read_to_string(data.join("working.json")).unwrap(), "[]");
    std::fs::write(work.join("a.txt"), "a").unwrap();
    let mut store = FolderStore::new(data.join("checkpoints"));
    // The test does not depend on how full this computer's drive is.
    store.min_free_bytes = 0.0;
    let checkpoints = FolderCheckpoints::of(store);
    let saved = checkpoints.snapshot("chat-1", work.to_str().unwrap(), "before a turn");
    assert!(saved.is_some_and(|(id, _)| id.len() == 40));
    assert_eq!(checkpoints.snapshot("chat-1", root.join("missing").to_str().unwrap(), "x"), None);
    std::fs::remove_dir_all(&root).unwrap();
}
