use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;

use super::chat::Held;
use super::*;
use crate::approval_grants::SavedRules;
use crate::port::OpenChat;
use crate::store::chats::FileChatStore;
use crate::store::owner::ChatOwner;

struct At;

impl Clock for At {
    fn now_iso(&self) -> String {
        "2026-12-26T00:00:00.000Z".to_string()
    }
}

#[derive(Default)]
struct Files {
    text: Mutex<BTreeMap<String, String>>,
    fails: AtomicBool,
    /// Another writer has the file.
    taken: AtomicBool,
}

impl SessionStore for Arc<Files> {
    fn load(&self, chat: &str) -> Result<Option<String>, String> {
        Ok(locked(&self.text).get(chat).cloned())
    }
    fn save(&self, chat: &str, text: &str, was: &str) -> Result<Stamped, String> {
        let _ = was;
        if self.taken.load(Ordering::Relaxed) {
            return Err(CONFLICT.to_string());
        }
        if self.fails.load(Ordering::Relaxed) {
            return Err("the disk is full".to_string());
        }
        locked(&self.text).insert(chat.to_string(), text.to_string());
        Ok(Stamped { updated_at: "saved-at".to_string(), copy_error: None })
    }
}

/// Hands out the batches it was given; the last one ends it.
#[derive(Default)]
struct Script {
    batches: Mutex<VecDeque<Vec<Value>>>,
    answers: Mutex<Vec<Value>>,
    cancelled: AtomicBool,
}

impl TurnRun for Script {
    fn next(&self, _wait: Duration) -> (Vec<Value>, bool) {
        let mut batches = locked(&self.batches);
        match batches.pop_front() {
            Some(batch) => (batch, batches.is_empty()),
            None => (Vec::new(), true),
        }
    }
    fn answer(&self, answer: Value) {
        locked(&self.answers).push(answer);
    }
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }
}

struct Starter(Arc<Script>);

impl TurnStarter for Starter {
    fn start(&self, body: &Value) -> Result<Arc<dyn TurnRun>, String> {
        if body.get("refuse").is_some() {
            return Err("not here".to_string());
        }
        Ok(self.0.clone())
    }
}

fn parse(text: &str) -> Value {
    Value::parse(text).expect("JSON")
}

fn ids() -> Box<dyn Fn() -> String + Send + Sync> {
    let n = AtomicUsize::new(0);
    Box::new(move || format!("q{}", n.fetch_add(1, Ordering::Relaxed) + 1))
}

fn host_with(files: &Arc<Files>, script: &Arc<Script>) -> SessionHost {
    SessionHost::new(Box::new(files.clone()), Box::new(Starter(script.clone())), Box::new(At), ids())
}

const EMPTY: &str = r#"{"id":"c","title":"t","modelId":"local/m","updatedAt":"old","messages":[],"events":[]}"#;

/// A host with the chat `c` of `file` open.
fn opened(file: &str) -> (SessionHost, Arc<Files>) {
    let files = Arc::new(Files::default());
    locked(&files.text).insert("c".into(), file.into());
    let host = host_with(&files, &Arc::default());
    assert_eq!(host.open("c").0, 200);
    (host, files)
}

/// The command's status, body and items.
fn run(host: &SessionHost, command: &str) -> (u16, Value, Vec<Value>) {
    let (http, answer) = host.command("c", &parse(command));
    assert_eq!(http, 200, "{command}");
    let Some(Value::Arr(items)) = answer.get("items") else { panic!("items") };
    let status = answer.get("status").and_then(Value::as_f64).unwrap() as u16;
    (status, answer.get("body").cloned().unwrap(), items.clone())
}

/// The values of the items of one kind.
fn of(items: &[Value], kind: &str) -> Vec<String> {
    items.iter().filter_map(|i| i.get(kind)).map(Value::write).collect()
}

fn next_items(host: &SessionHost) -> Vec<Value> {
    let (status, answer) = host.next("c", Duration::from_secs(2), None);
    let Some(Value::Arr(items)) = answer.get("items") else { panic!("{status}") };
    items.clone()
}

#[test]
fn a_run_and_a_queue_go_through_the_file_the_app_reads() {
    let (host, files) = opened(EMPTY);
    let (_, body, items) = run(&host, r#"{"cmd":"send","body":{"text":" hi ","web":true},"options":{"bigFor":3}}"#);
    assert_eq!(body.write(), r#"{"ok":true}"#);
    assert_eq!(of(&items, "run"), [r#"{"text":"hi","options":{"web":true,"bigFor":3}}"#]);
    let (_, body, items) = run(&host, r#"{"cmd":"send","body":{"text":"next"},"prepared":"seen next","options":{"guest":"A"}}"#);
    assert_eq!(body.write(), r#"{"ok":true,"queued":1}"#);
    assert!(of(&items, "run").is_empty());
    assert_eq!(of(&items, "queue"), [r#"{"list":[{"id":"q1","text":"seen next","steer":false,"data":{"web":false,"guest":"A"}}],"paused":false}"#]);
    let (_, body, items) = run(&host, r#"{"cmd":"append","events":[{"type":"user","text":"hi","seq":99},{"type":"status","status":"running","persist":false}],"messages":[{"role":"user","content":"hi"}]}"#);
    assert_eq!(
        body.write(),
        r#"{"events":[{"type":"user","text":"hi","seq":1,"at":"2026-12-26T00:00:00.000Z"},{"type":"status","status":"running","seq":0,"at":"2026-12-26T00:00:00.000Z"}]}"#
    );
    assert!(of(&items, "event").is_empty() && of(&items, "message").is_empty(), "what the app added is not told back");
    let (_, _, items) = run(&host, r#"{"cmd":"done"}"#);
    assert_eq!(of(&items, "run"), [r#"{"text":"seen next","options":{"web":false,"guest":"A"}}"#]);
    let numbers: Vec<f64> = items.iter().map(|i| i.get("n").and_then(Value::as_f64).unwrap()).collect();
    assert!(numbers.windows(2).all(|w| w[1] == w[0] + 1.0) && numbers[0] > 1.0, "{numbers:?}");
    assert_eq!(host.close("c", false).0, 200);
    assert_eq!(
        locked(&files.text)["c"],
        r#"{"id":"c","title":"t","modelId":"local/m","updatedAt":"old","messages":[{"role":"user","content":"hi"}],"events":[{"type":"user","text":"hi","seq":1,"at":"2026-12-26T00:00:00.000Z"}]}"#
    );
    assert_eq!(host.command("c", &parse(r#"{"cmd":"done"}"#)).0, 404);
    let again = host.open("c").1;
    assert_eq!(again.get("record").and_then(|r| r.get("updatedAt")).and_then(Value::as_str), Some("old"));
}

#[test]
fn the_real_store_stamps_the_file_and_keeps_every_other_byte() {
    let dir = std::env::temp_dir().join(format!("kesher-host-{}", std::process::id()));
    let folder = dir.join("conversations");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("c.json"), EMPTY).unwrap();
    let files = FileChatStore::new(&dir);
    let synced = FileChatStore::new(&dir.join("sync"));
    let copy = synced.clone();
    let store = OwnedStore::new(Arc::new(ChatOwner::new(At)), files.clone(), files.clone(), Box::new(move || Some(Box::new(copy.clone()) as _)), "host-test".into());
    let host = SessionHost::new(Box::new(store), Box::new(LocalTurns), Box::new(At), Box::new(SessionHost::random_id));
    assert_eq!(host.open("c").0, 200);
    assert_eq!(host.open("missing").0, 404);
    for title in ["שלום 😀", "again"] {
        run(&host, &format!(r#"{{"cmd":"set","members":{{"title":"{title}","pinned":true}}}}"#));
        assert_eq!(host.close("c", false).0, 200);
        let want = format!(r#"{{"id":"c","title":"{title}","modelId":"local/m","updatedAt":"2026-12-26T00:00:00.000Z","messages":[],"events":[],"pinned":true}}"#);
        assert_eq!(files.text("c").unwrap().unwrap(), want);
        assert_eq!(synced.text("c").unwrap().unwrap(), want);
        assert_eq!(host.open("c").0, 200);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn what_cannot_be_kept_byte_for_byte_is_left_to_the_app() {
    for bad in [
        r#"{"id":"c","updatedAt":"u","messages":[],"events":[], "title":"spaced"}"#,
        r#"{"id":"c","updatedAt":"u","title":"\ud800","messages":[],"events":[]}"#,
        r#"{"id":"other","updatedAt":"u","messages":[],"events":[]}"#,
        r#"{"id":"c","updatedAt":"u","messages":[{"content":"no role"}],"events":[]}"#,
        r#"{"id":"c","updatedAt":"u","messages":[]}"#,
        r#"{"id":"c","messages":[],"events":[]}"#,
    ] {
        let files = Arc::new(Files::default());
        locked(&files.text).insert("c".into(), bad.into());
        assert_eq!(host_with(&files, &Arc::default()).open("c").0, 503, "{bad}");
    }
}

#[test]
fn opening_closes_the_cards_a_restart_left() {
    let (host, _) = opened(r#"{"id":"c","updatedAt":"u","messages":[],"events":[{"type":"approval_request","requestId":"r","seq":1,"at":"t"}]}"#);
    let record = host.open("c").1.get("record").unwrap().write();
    assert!(record.contains(r#"{"type":"approval_result","requestId":"r","decision":"expired","seq":2,"#), "{record}");
    assert_eq!(host.open("c").1.get("busy"), Some(&Value::Bool(false)));
}

#[test]
fn a_card_waits_until_the_user_answers_and_the_app_saves_what_is_kept() {
    let (host, _) = opened(EMPTY);
    run(&host, r#"{"cmd":"append","events":[{"type":"approval_request","requestId":"r","name":"write_file"},{"type":"question","questionId":"q"}]}"#);
    let (_, body, _) = run(&host, r#"{"cmd":"send","body":{"text":"while waiting"}}"#);
    assert_eq!(body.write(), r#"{"ok":true,"queued":1}"#, "a waiting card keeps the chat busy");
    let edit = r#"{"cmd":"approval","request":"r","local":true,"body":{"decision":"allow","edit":"x"}}"#;
    assert_eq!(run(&host, edit).0, 400, "an edit the app did not check allows nothing");
    let blocked = r#"{"cmd":"approval","request":"r","local":false,"facts":{"phoneBlocked":true},"body":{"decision":"allow"}}"#;
    assert_eq!(run(&host, blocked).0, 403);
    let (status, body, items) = run(&host, r#"{"cmd":"approval","request":"r","local":true,"body":{"decision":"always","scope":"all"}}"#);
    assert_eq!(status, 200);
    assert!(body.get("keep").unwrap().write().starts_with(r#"[{"rule":{"tool":"write_file","scope":"all","createdAt":"#), "{}", body.write());
    assert_eq!(of(&items, "answered"), [r#"{"requestId":"r","decision":"always"}"#]);
    let (_, body, items) = run(&host, r#"{"cmd":"approval","request":"r","local":true,"body":{"decision":"deny"}}"#);
    assert_eq!((body.write().as_str(), items.len()), (r#"{"ok":true,"duplicate":true,"decision":"always"}"#, 1), "only touched");
    let (status, _, items) = run(&host, r#"{"cmd":"answer","question":"q","body":{"text":"yes"}}"#);
    assert_eq!((status, of(&items, "answered")), (200, vec![r#"{"questionId":"q","text":"yes"}"#.to_string()]));
    // The last card closed with no run going: the queued message goes.
    assert_eq!(of(&items, "run").len(), 1);
    assert_eq!(run(&host, r#"{"cmd":"answer","question":"q","body":{"text":"no"}}"#).0, 404);
}

#[test]
fn another_device_cannot_allow_a_high_risk_step_when_the_app_says_nothing() {
    let (host, _) = opened(EMPTY);
    run(&host, r#"{"cmd":"append","events":[{"type":"approval_request","requestId":"r","name":"run_command","input":{"command":"rm -rf /"},"reason":"This command deletes files, so it always needs your approval."},{"type":"approval_request","requestId":"w","name":"write_file","input":{"path":"notes.txt"},"reason":""}]}"#);
    let ask = |request: &str, more: &str| run(&host, &format!(r#"{{"cmd":"approval","request":"{request}",{more}}}"#));
    // No `local`, no `facts`: another device, both settings on.
    for more in [r#""body":{"decision":"allow"}"#, r#""body":{"decision":"always"}"#, r#""facts":{"numberMatch":false},"body":{"decision":"allow"}"#] {
        let (status, body, _) = ask("r", more);
        assert_eq!((status, body.get("desktopOnly")), (403, Some(&Value::Bool(true))), "{more}");
    }
    // The block turned off by name: the number is still asked for.
    let (status, body, _) = ask("r", r#""facts":{"blockHighRiskPhone":false},"body":{"decision":"allow"}"#);
    assert_eq!((status, body.get("needsMatch")), (428, Some(&Value::Bool(true))));
    // A step that is not high risk, and a Deny of one that is, go through.
    assert_eq!(ask("w", r#""body":{"decision":"allow"}"#).0, 200);
    assert_eq!(ask("r", r#""body":{"decision":"deny"}"#).0, 200);
}

#[test]
fn options_stay_with_their_own_message() {
    let (host, _) = opened(EMPTY);
    run(&host, r#"{"cmd":"begin"}"#);
    run(&host, r#"{"cmd":"send","body":{"text":"first"}}"#);
    run(&host, r#"{"cmd":"stop","body":{}}"#);
    // Stopped: the queue is paused. A new message unpauses it and the first one goes, not the new one.
    run(&host, r#"{"cmd":"done"}"#);
    let (_, _, items) = run(&host, r#"{"cmd":"send","body":{"text":"second"},"options":{"guest":"B"}}"#);
    assert_eq!(of(&items, "run"), [r#"{"text":"first","options":{"web":false}}"#]);
    assert!(of(&items, "queue").last().unwrap().contains(r#""text":"second","steer":false,"data":{"web":false,"guest":"B"}"#));
}

#[test]
fn an_edit_the_app_checked_is_told_back_with_the_answer() {
    let (host, _) = opened(EMPTY);
    run(&host, r#"{"cmd":"append","events":[{"type":"approval_request","requestId":"r","name":"run"}]}"#);
    let (status, _, items) = run(&host, r#"{"cmd":"approval","request":"r","local":true,"facts":{"edit":{"ok":true}},"body":{"decision":"allow","edit":{"command":"ls"}}}"#);
    assert_eq!((status, of(&items, "answered")), (200, vec![r#"{"requestId":"r","decision":"allow","edit":{"command":"ls"}}"#.to_string()]));
}

#[test]
fn retry_waits_for_done_and_then_answers_again() {
    let (host, _) = opened(r#"{"id":"c","updatedAt":"u","messages":[{"role":"user","content":"ask"},{"role":"assistant","content":"a"}],"events":[{"type":"user","text":"ask","seq":1,"at":"t"}]}"#);
    run(&host, r#"{"cmd":"begin"}"#);
    thread::scope(|scope| {
        let retry = scope.spawn(|| run(&host, r#"{"cmd":"retry"}"#));
        // The app hears `stop` while the retry waits, and says it is done.
        let mut seen = Vec::new();
        while of(&seen, "stop").is_empty() {
            seen = next_items(&host);
        }
        run(&host, r#"{"cmd":"done"}"#);
        let (status, _, items) = retry.join().unwrap();
        assert_eq!(status, 200);
        assert_eq!(of(&items, "run"), [r#"{"again":true,"ofUser":1}"#]);
        assert!(of(&items, "event")[0].starts_with(r#"{"type":"regenerated","ofUser":1,"seq":2,"#));
    });
    let record = host.open("c").1.get("record").unwrap().write();
    assert!(record.contains(r#""messages":[{"role":"user","content":"ask"}]"#), "{record}");
}

#[test]
fn steering_is_taken_by_the_running_turn_and_kept_members_stay() {
    let (host, _) = opened(EMPTY);
    run(&host, r#"{"cmd":"begin"}"#);
    assert_eq!(run(&host, r#"{"cmd":"begin"}"#).0, 409);
    run(&host, r#"{"cmd":"send","body":{"text":"later"}}"#);
    run(&host, r#"{"cmd":"send","body":{"text":"now","steer":true}}"#);
    let (_, body, items) = run(&host, r#"{"cmd":"steer.take"}"#);
    assert_eq!(body.write(), r#"{"messages":[{"id":"q2","text":"now","data":{"web":false}}]}"#);
    assert!(of(&items, "queue")[0].contains("later") && !of(&items, "queue")[0].contains("now"));
    for bad in [r#"{"cmd":"set","members":{"events":[]}}"#, r#"{"cmd":"set"}"#, r#"{"cmd":"append","messages":[{}]}"#, r#"{"cmd":"append","events":[{}]}"#, r#"{"cmd":"other"}"#] {
        assert_eq!(run(&host, bad).0, 400, "{bad}");
    }
}

#[test]
fn a_turns_messages_are_kept_and_the_rest_is_the_apps() {
    let files = Arc::new(Files::default());
    locked(&files.text).insert("c".into(), EMPTY.into());
    let script = Arc::new(Script::default());
    locked(&script.batches).extend([
        vec![parse(r#"{"ask":{"kind":"step","last":false}}"#)],
        vec![parse(r#"{"delta":"he"}"#), parse(r#"{"event":{"type":"assistant","text":"hello","seq":1,"at":"t"}}"#), parse(r#"{"message":{"role":"assistant","content":"hello"}}"#), parse(r#"{"end":{"ok":true}}"#)],
    ]);
    let host = host_with(&files, &script);
    host.open("c");
    assert_eq!(run(&host, r#"{"cmd":"turn","start":{}}"#).0, 409, "no run waits");
    run(&host, r#"{"cmd":"begin"}"#);
    assert_eq!(run(&host, r#"{"cmd":"turn","start":{"refuse":true}}"#).0, 409);
    let (status, _, mut seen) = run(&host, r#"{"cmd":"turn","start":{}}"#);
    assert_eq!(status, 200);
    while of(&seen, "end").is_empty() {
        seen.extend(next_items(&host));
    }
    assert_eq!(of(&seen, "ask"), [r#"{"kind":"step","last":false}"#]);
    assert_eq!(of(&seen, "delta"), [r#""he""#]);
    assert_eq!(of(&seen, "turnEvent"), [r#"{"type":"assistant","text":"hello","seq":1,"at":"t"}"#]);
    assert_eq!(of(&seen, "message"), [r#"{"role":"assistant","content":"hello"}"#]);
    assert_eq!(run(&host, r#"{"cmd":"reply","answer":{}}"#).0, 409, "the turn has ended");
    let record = host.open("c").1.get("record").unwrap().write();
    assert!(record.contains(r#""messages":[{"role":"assistant","content":"hello"}],"events":[]"#), "{record}");
}

#[test]
fn a_reply_reaches_the_turn_and_stop_cancels_it() {
    let files = Arc::new(Files::default());
    locked(&files.text).insert("c".into(), EMPTY.into());
    // Never ends by itself.
    let script = Arc::new(Script::default());
    locked(&script.batches).extend((0..10_000).map(|_| Vec::new()));
    let host = host_with(&files, &script);
    host.open("c");
    run(&host, r#"{"cmd":"begin"}"#);
    run(&host, r#"{"cmd":"turn","start":{}}"#);
    assert_eq!(run(&host, r#"{"cmd":"reply","answer":{"ok":true}}"#).0, 200);
    assert_eq!(locked(&script.answers)[0].write(), r#"{"ok":true}"#);
    let (_, _, items) = run(&host, r#"{"cmd":"stop","body":{}}"#);
    assert_eq!(of(&items, "stop"), ["{}"]);
    assert!(script.cancelled.load(Ordering::Relaxed));
    assert_eq!(host.close("c", true).0, 200);
}

/// kesherd's own turn: it asks the app for the step's request and runs nothing without an answer.
#[test]
fn kesherds_own_turn_asks_the_app() {
    let files = Arc::new(Files::default());
    locked(&files.text).insert("c".into(), EMPTY.into());
    let host = SessionHost::new(Box::new(files), Box::new(LocalTurns), Box::new(At), ids());
    host.open("c");
    run(&host, r#"{"cmd":"begin"}"#);
    assert_eq!(run(&host, r#"{"cmd":"turn","start":{"cloud":"x","maxSteps":1}}"#).0, 409);
    let (status, _, mut seen) = run(&host, r#"{"cmd":"turn","start":{"port":9,"maxSteps":1}}"#);
    assert_eq!(status, 200);
    while of(&seen, "ask").is_empty() {
        seen.extend(next_items(&host));
    }
    assert_eq!(of(&seen, "ask"), [r#"{"kind":"step","last":false}"#]);
    run(&host, r#"{"cmd":"stop","body":{}}"#);
    let mut seen = Vec::new();
    while of(&seen, "end").is_empty() {
        seen.extend(next_items(&host));
    }
    assert!(of(&seen, "end")[0].starts_with(r#"{"ok":false"#));
}

#[test]
fn a_failed_save_is_told_once_and_a_closed_chat_is_not_written() {
    let (host, files) = opened(EMPTY);
    files.fails.store(true, Ordering::Relaxed);
    let (_, _, mut seen) = run(&host, r#"{"cmd":"set","members":{"title":"new"}}"#);
    assert_eq!(host.close("c", false).0, 500, "a chat that cannot be written stays open");
    seen.extend(next_items(&host));
    assert_eq!(of(&seen, "saveFailed").len(), 1);
    files.fails.store(false, Ordering::Relaxed);
    assert_eq!(host.close("c", false).0, 200);
    assert!(locked(&files.text)["c"].contains(r#""title":"new""#));
    host.open("c");
    run(&host, r#"{"cmd":"set","members":{"title":"gone"}}"#);
    let chat = host.get("c").unwrap();
    assert_eq!(host.close("c", true).0, 200);
    // A request that held the chat before it was closed writes nothing.
    chat.lock().flush("c", &host.given, true).unwrap();
    assert!(!locked(&files.text)["c"].contains("gone"), "a deleted chat is not written again");
}

#[test]
fn the_history_rules_write_through_the_host() {
    let (host, files) = opened(EMPTY);
    let chat = host.get("c").unwrap();
    let mut held = Held::new("c", &chat, &host.given);
    let open: &mut dyn OpenChat = &mut held;
    open.push(crate::agent::approvals::Push { kind: "note", members: vec![("text".into(), Value::text("undone"))], persist: true });
    open.say("(undone)".to_string());
    open.save().unwrap();
    assert!(locked(&files.text)["c"].contains(r#""messages":[{"role":"user","content":"(undone)"}],"events":[{"type":"note","text":"undone","seq":1,"#));
}

/// The app's own answers to the same requests (tools/identity/fixtures/chat-turns.ts), through the host's commands.
#[test]
fn answers_the_apps_recorded_steps_as_the_app_does() {
    let mut hosts: BTreeMap<String, SessionHost> = BTreeMap::new();
    let mut kept = Vec::new();
    let mut steps = 0;
    for line in include_str!("../../tests/fixtures/chat-turns.jsonl").lines() {
        let case = parse(line);
        let word = |key: &str| case.get(key).and_then(Value::as_str).unwrap_or_default();
        let scenario = word("scenario");
        let open = |events: Value, model: &str| {
            let record = object(vec![("id", Value::text("c")), ("modelId", Value::text(model)), ("updatedAt", Value::text("u")), ("messages", Value::Arr(vec![])), ("events", events)]);
            let host = host_with(&Arc::default(), &Arc::default());
            // Not `open`: the recorded chats have cards that still wait.
            let mut state = State::open("c", &record.write()).expect("a chat");
            for event in state.events.clone() {
                let id = |key: &str| event.get(key).and_then(Value::as_str).unwrap_or_default();
                match event.kind() {
                    "approval_request" => state.cards.wait_for_approval(id("requestId")),
                    "approval_result" => drop(state.cards.approve(id("requestId"), id("decision"), "")),
                    _ => {}
                }
            }
            state.running = true;
            locked(&host.chats).insert("c".into(), Arc::new(Chat { state: Mutex::new(state), ..Chat::default() }));
            host
        };
        match word("kind") {
            "chat" => {
                hosts.insert(scenario.into(), open(case.get("events").cloned().unwrap(), word("model")));
            }
            // What the app saves, after the step that made it. Times and the chat's name are this run's own.
            "rule" => {
                let got: Value = kept.pop().expect("a kept rule");
                let fixed = |rule: &Value| {
                    let Value::Obj(mut members) = rule.clone() else { panic!("a rule") };
                    members.iter_mut().filter(|(k, _)| matches!(k.as_str(), "createdAt" | "until" | "conversationId")).for_each(|(_, v)| *v = Value::Null);
                    Value::Obj(members).write()
                };
                assert_eq!(fixed(&got), fixed(case.get("rule").unwrap()));
            }
            "step" => {
                let host = hosts.entry(scenario.into()).or_insert_with(|| open(Value::Arr(vec![]), ""));
                let path = word("path").replace(['{', '}'], "");
                let parts: Vec<&str> = path.split('/').skip(1).collect();
                let (cmd, id) = match (word("method"), parts.as_slice()) {
                    ("POST", ["messages"]) => ("send", ""),
                    ("POST", ["queue", "resume"]) => ("queue.resume", ""),
                    ("DELETE", ["queue"]) => ("queue.clear", ""),
                    ("PATCH", ["queue", id]) => ("queue.edit", *id),
                    ("POST", ["queue", id, "move"]) => ("queue.move", *id),
                    ("POST", ["queue", id, "now"]) => ("queue.now", *id),
                    ("DELETE", ["queue", id]) => ("queue.remove", *id),
                    ("POST", ["regenerate"]) => ("regenerate", ""),
                    ("POST", ["stop"]) => ("stop", ""),
                    ("POST", ["approvals", id]) => ("approval", *id),
                    ("POST", ["answers", id]) => ("answer", *id),
                    other => panic!("{other:?}"),
                };
                let command = object(vec![("cmd", Value::text(cmd)), ("id", Value::text(id)), ("request", Value::text(id)), ("question", Value::text(id)), ("local", Value::Bool(true)), ("body", case.get("body").cloned().unwrap())]);
                let (status, mut body, items) = run(host, &command.write());
                let at = format!("{scenario} {path} {}", case.get("body").unwrap().write());
                if let Value::Obj(members) = &mut body {
                    if let Some(i) = members.iter().position(|(k, _)| k == "keep") {
                        let Value::Arr(keep) = members.remove(i).1 else { panic!("keep") };
                        kept.extend(keep.iter().filter_map(|k| k.get("rule").cloned()));
                    }
                }
                assert_eq!(f64::from(status), case.get("status").and_then(Value::as_f64).unwrap(), "{at}");
                assert_eq!(body.write(), word("response"), "{at}");
                // The app's `queue` and `approval_result` events are the host's `queue` and `answered` items.
                let told: Vec<Value> = items
                    .iter()
                    .filter_map(|item| {
                        if item.get("queue").is_some() {
                            return Some(object(vec![("type", Value::text("queue"))]));
                        }
                        let Value::Obj(mut members) = item.get("answered")?.clone() else { return None };
                        members.insert(0, ("type".into(), Value::text("approval_result")));
                        Some(Value::Obj(members))
                    })
                    .collect();
                assert_eq!(Value::Arr(told).write(), case.get("events").unwrap().write(), "{at}");
                let state = host.get("c").unwrap();
                let state = state.lock();
                let queued = state.waiting.list.iter().map(|q| {
                    let mut members = vec![("id", Value::text(&q.id)), ("text", Value::text(&q.text))];
                    if q.steer {
                        members.push(("steer", Value::Bool(true)));
                    }
                    object(members)
                });
                assert_eq!(Value::Arr(queued.collect()).write(), case.get("queued").unwrap().write(), "{at}");
                assert_eq!(state.waiting.paused, case.get("paused") == Some(&Value::Bool(true)), "{at}");
                steps += 1;
            }
            _ => {}
        }
    }
    assert_eq!(steps, 48);
}

#[test]
fn a_command_sent_again_is_done_once() {
    let (host, _) = opened(EMPTY);
    let command = parse(r#"{"cmd":"append","commandId":"a1","events":[{"type":"user","text":"hi"}]}"#);
    let first = host.command("c", &command).1.write();
    assert_eq!(host.command("c", &command).1.write(), first);
    let record = host.open("c").1.get("record").map(Value::write).unwrap();
    assert_eq!(record.matches(r#""text":"hi""#).count(), 1);
}

#[test]
fn items_stay_until_the_app_says_it_has_them() {
    let (host, _) = opened(EMPTY);
    // The answer that carried the run is lost: `next` gives it again.
    run(&host, r#"{"cmd":"send","body":{"text":"hi"}}"#);
    let items = |after| match host.next("c", Duration::ZERO, after).1.get("items") {
        Some(Value::Arr(items)) => of(items, "run").len(),
        _ => panic!("items"),
    };
    assert_eq!((items(Some(0)), items(Some(0))), (1, 1));
    // Said to be had: not given again.
    assert_eq!((items(Some(1000)), items(Some(0))), (0, 0));
}

#[test]
fn a_chat_another_writer_changed_is_dropped_and_never_written() {
    let (host, files) = opened(EMPTY);
    files.taken.store(true, Ordering::Relaxed);
    run(&host, r#"{"cmd":"append","events":[{"type":"user","text":"old"}]}"#);
    assert_eq!(host.close("c", false).0, 200);
    assert_eq!(locked(&files.text)["c"], EMPTY);
    assert_eq!(host.command("c", &parse(r#"{"cmd":"done"}"#)).0, 404);
}

#[test]
fn the_real_store_writes_only_the_file_it_still_owns() {
    let dir = std::env::temp_dir().join(format!("kesher-fence-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("conversations")).unwrap();
    let path = dir.join("conversations").join("c.json");
    std::fs::write(&path, EMPTY).unwrap();
    let store = OwnedStore::new(Arc::new(ChatOwner::new(At)), FileChatStore::new(&dir), FileChatStore::new(&dir), Box::new(|| None), "host".into());
    assert!(store.save("c", EMPTY, "old").is_ok());
    let kept = std::fs::read_to_string(&path).unwrap();
    assert_eq!(store.save("c", EMPTY, "old").err().as_deref(), Some(CONFLICT));
    std::fs::remove_file(&path).unwrap();
    assert_eq!(store.save("c", EMPTY, "old").err().as_deref(), Some(CONFLICT), "a deleted chat does not come back");
    assert!(!path.exists() && !kept.is_empty());
    std::fs::remove_dir_all(&dir).unwrap();
}

/// Rules in memory; `full` refuses every save.
#[derive(Default)]
struct Kept {
    rules: Mutex<Vec<Value>>,
    full: AtomicBool,
}

impl SavedRules for Kept {
    fn list(&self) -> Vec<Value> {
        locked(&self.rules).clone()
    }
    fn change(&self, change: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        if self.full.load(Ordering::Relaxed) {
            return Err("the disk is full".to_string());
        }
        let mut rules = locked(&self.rules);
        *rules = change(&rules);
        Ok(())
    }
}

/// A host that saves rules itself, with the chat `c` open and the card of `ask` waiting.
fn saving(ask: &Value, kept: &Arc<Kept>) -> SessionHost {
    let files = Arc::new(Files::default());
    locked(&files.text).insert("c".into(), EMPTY.into());
    let host = host_with(&files, &Arc::default()).saving_rules(kept.clone());
    assert_eq!(host.open("c").0, 200);
    run(&host, &object(vec![("cmd", Value::text("append")), ("events", Value::Arr(vec![ask.clone()]))]).write());
    host
}

fn answering(body: &Value) -> String {
    object(vec![("cmd", Value::text("approval")), ("request", Value::text("ask-00000001")), ("local", Value::Bool(true)), ("body", body.clone())]).write()
}

/// What the chat card's route saved for a grant or "Always" (tools/identity/fixtures/approval-answers.ts).
#[test]
fn a_saving_host_keeps_what_the_app_keeps() {
    // The recording's chat is `chat-1`, its new rules' times read `*`.
    let fixed = |rules: &[Value], chat: &str| {
        let mut out = Value::Arr(rules.to_vec());
        if let Value::Arr(rules) = &mut out {
            for rule in rules {
                let old = rule.get("createdAt").and_then(Value::as_str).is_some_and(|t| t.starts_with("2020"));
                let Value::Obj(members) = rule else { panic!("a rule") };
                for (key, value) in members {
                    match key.as_str() {
                        "createdAt" | "until" if !old => *value = Value::text("*"),
                        "conversationId" if value.as_str() == Some(chat) => *value = Value::text("c"),
                        _ => {}
                    }
                }
            }
        }
        out.write()
    };
    let mut cases = 0;
    for line in include_str!("../../tests/fixtures/approval-answers.jsonl").lines() {
        let case = parse(line);
        if case.get("part").and_then(Value::as_str) != Some("route") {
            continue;
        }
        let Some(Value::Arr(old)) = case.get("old") else { panic!("old") };
        let Some(Value::Arr(want)) = case.get("rules") else { panic!("rules") };
        let old: Vec<Value> = old.iter().map(|rule| parse(&rule.write().replace("\"chat-1\"", "\"c\""))).collect();
        let kept = Arc::new(Kept { rules: Mutex::new(old), ..Kept::default() });
        let host = saving(case.get("ask").unwrap(), &kept);
        let (status, _, items) = run(&host, &answering(case.get("body").unwrap()));
        assert_eq!(f64::from(status), case.get("status").and_then(Value::as_f64).unwrap(), "{line}");
        let answered = items.iter().find_map(|i| i.get("answered")?.get("decision")).cloned().unwrap_or(Value::Null);
        assert_eq!(Some(&answered), case.get("answered"), "{line}");
        assert_eq!(fixed(&kept.list(), "c"), fixed(want, "chat-1"), "{line}");
        cases += 1;
    }
    assert_eq!(cases, 18);
}

#[test]
fn a_rule_that_cannot_be_saved_leaves_the_card_waiting() {
    let ask = parse(r#"{"type":"approval_request","requestId":"ask-00000001","name":"write_file","reason":"write"}"#);
    for body in [r#"{"decision":"always"}"#, r#"{"decision":"allow","grant":"chat"}"#] {
        let kept = Arc::new(Kept { full: AtomicBool::new(true), ..Kept::default() });
        let host = saving(&ask, &kept);
        let (status, _, items) = run(&host, &answering(&parse(body)));
        assert_eq!((status, of(&items, "answered").len()), (500, 0), "{body}");
        let (status, _, items) = run(&host, &answering(&parse(r#"{"decision":"deny"}"#)));
        assert_eq!((status, of(&items, "answered").len()), (200, 1), "still waiting");
    }
}
