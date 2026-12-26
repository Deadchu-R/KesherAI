//! K39's identity: replays `tests/fixtures/library-history.jsonl`, which tools/identity/fixtures/library-history.ts
//! writes from the app's own route handlers. Each request is answered through fakes of the owner's parts.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use super::*;
use crate::agent::api::{FakeModelTurn, FakeUndoStore, ModelReply, RunFiles, UndoStore};
use crate::store::api::FakeChatStore;

const FIXTURE: &str = include_str!("../tests/fixtures/library-history.jsonl");
const NOW: &str = "2026-05-01T00:00:00.000Z";
const DIR: &str = "/tmp/kesher-k39-fixture";

#[derive(Default)]
struct FakeChat {
    busy: bool,
    events: Vec<Event>,
    messages: Vec<AgentMessage>,
    pushed: Vec<Value>,
    said: Vec<Value>,
    saved: Vec<Value>,
}

impl OpenChat for FakeChat {
    fn busy(&self) -> bool {
        self.busy
    }
    fn events(&self) -> &[Event] {
        &self.events
    }
    fn messages(&self) -> &[AgentMessage] {
        &self.messages
    }
    fn push(&mut self, event: Push) {
        let mut members = vec![("type".to_string(), Value::text(event.kind))];
        members.extend(event.members);
        self.pushed.push(Value::Obj(members));
    }
    fn say(&mut self, message: String) {
        self.said.push(Value::text(message));
    }
    fn save(&mut self) -> Result<(), String> {
        self.saved.push(Value::text("now"));
        Ok(())
    }
}

#[derive(Default)]
struct Games(Vec<(String, Value)>);

impl GameCheckpoints for Games {
    fn chat_of(&self, id: &str) -> Result<Option<String>, String> {
        Ok(self.0.iter().find(|g| g.0 == id).map(|g| str_of(g.1.get("chatId")).to_string()))
    }
    fn restore(&mut self, id: &str) -> Result<(usize, usize), String> {
        let game = &self.0.iter().find(|g| g.0 == id).ok_or("gone")?.1;
        let n = |key| game.get(key).and_then(Value::as_f64).unwrap() as usize;
        Ok((n("restored"), n("skipped")))
    }
}

struct Folders<'a> {
    commits: Option<&'a Value>,
    restored: Vec<Value>,
}

impl FolderCheckpoints for Folders<'_> {
    fn has(&self, key: &str, commit: &str) -> bool {
        list(self.commits.and_then(|c| c.get(key))).iter().any(|c| c.as_str() == Some(commit))
    }
    fn restore(&mut self, key: &str, folder: &str, commit: &str) -> Result<(), String> {
        self.restored.push(obj(vec![("key", Value::text(key)), ("folder", Value::text(folder)), ("part", Value::text(commit))]));
        Ok(())
    }
}

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn members(value: Option<&Value>) -> &[(String, Value)] {
    match value {
        Some(Value::Obj(members)) => members,
        _ => &[],
    }
}

fn wire<T: Wire>(value: Option<&Value>) -> Vec<T> {
    list(value).iter().map(|v| T::from_value(v).expect("a fixture value")).collect()
}

/// What the request answered and did, as the fixture writes it.
struct Got {
    status: u16,
    body: String,
    headers: Vec<(&'static str, String)>,
    pushed: Vec<Value>,
    said: Vec<Value>,
    saved: Vec<Value>,
    sent: Vec<Value>,
}

fn replay(case: &Value) -> Got {
    let op = str_of(case.get("op"));
    let state = case.get("state").unwrap();
    let request = case.get("request").unwrap();
    let body = request.get("body").cloned().unwrap_or(Value::Obj(vec![]));
    let params = request.get("params");
    let id = params.map_or("c", |p| str_of(p.get("id")));
    let flag = |key| state.get(key) == Some(&Value::Bool(true));
    let number = |key, or| state.get(key).and_then(Value::as_f64).unwrap_or(or);
    let mut chat = FakeChat { busy: flag("busy"), events: wire(state.get("events")), messages: wire(state.get("messages")), ..FakeChat::default() };
    let found = id == "c" && state.get("chat").is_some();
    let open: Option<&mut dyn OpenChat> = if found { Some(&mut chat) } else { None };

    let mut store = FakeUndoStore::default();
    for run in list(state.get("runs")) {
        let [name, files] = list(Some(run)) else { panic!("a run") };
        store.save(name.as_str().unwrap(), &RunFiles::from_value(files).unwrap()).unwrap();
    }
    let show = |p: &str| p.strip_prefix(DIR).map_or(p, |rest| rest.trim_start_matches('/')).to_string();
    let mut changes = Changes::new(&mut store, &show);
    for c in list(state.get("changes")) {
        changes.remember(str_of(c.get("path")), c.get("before").and_then(Value::as_str).map(str::to_string));
    }

    let (mut sent, mut headers, mut made) = (Vec::new(), Vec::new(), Vec::new());
    let message = |id: &str, text: String| obj(vec![("id", Value::text(id)), ("text", Value::text(text))]);
    let response = match op {
        "export" => {
            let query = request.get("query").unwrap();
            let q = |key| query.get(key).and_then(Value::as_str);
            let date = |he: bool| str_of(case.get("date").unwrap().get(if he { "he" } else { "en" })).to_string();
            let out = export(state.get("chat"), q("format"), q("print"), q("download"), &date).expect("not declined");
            headers = out.headers;
            Response { status: out.status, body: out.body, file: None, bytes: None }
        }
        "branch" => {
            let guest = |_: &str| None;
            let record = state.get("chat").filter(|_| found);
            let events: Vec<Event> = wire(state.get("events"));
            let mut chats = FakeChatStore::default();
            let input = record.map(|chat| BranchInput { chat, events: &events, new_id: "new-id", now: NOW, guest: &guest });
            let out = branch(&mut chats, input, &body);
            made.extend(chats.0.into_values().map(|c| c.0));
            sent.extend(out.send.map(|text| message("new-id", text)));
            out.response
        }
        "context" => match open {
            Some(chat) => {
                let specs: Vec<ToolSpec> = wire(state.get("specs"));
                let input = ContextInput { base_prompt: str_of(state.get("basePrompt")), system_prompt: str_of(state.get("systemPrompt")), specs: &specs, context_tokens: number("contextTokens", 32000.0) as usize, chars_per_token: number("charsPerToken", 4.0) };
                context_view(chat, &input)
            }
            None => not_found(),
        },
        "compact" => {
            let mut model = FakeModelTurn::default();
            let reply = obj(vec![("text", Value::text(str_of(state.get("reply")))), ("toolCalls", Value::Arr(vec![]))]);
            model.replies.push_back(ModelReply::from_value(&reply).unwrap());
            let untrusted = |_: &str| None;
            let settings = Settings { system_prompt: "", plan: false, shape: false, context_tokens: 32000.0, chars_per_token: 4.0, rewrite_step: false, masking: false, model_id: "m", stable_prefix: false, live_translate: false, untrusted: &untrusted };
            compact(open.expect("a chat"), &settings, &mut model, &mut || {}, &AtomicBool::new(false))
        }
        "goal-set" | "goal-get" => {
            let mut goals = Goals::default();
            for goal in list(state.get("goals")) {
                let [chat, g] = list(Some(goal)) else { panic!("a goal") };
                goals.0.insert(chat.as_str().unwrap().into(), (str_of(g.get("goal")).into(), g.get("rounds").and_then(Value::as_f64).unwrap() as u32));
            }
            if op == "goal-get" {
                goals.get(id)
            } else {
                let out = goals.set(open, id, &body);
                sent.extend(out.send.map(|text| message(id, text)));
                out.response
            }
        }
        "access" => {
            let grants: Vec<PathBuf> = list(state.get("grants")).iter().filter_map(|g| g.as_str().map(PathBuf::from)).collect();
            access(open, request.get("local") == Some(&Value::Bool(true)), &grants, &body)
        }
        "restore" => {
            let folders: Vec<(String, String)> = list(state.get("folders")).iter().map(|f| (str_of(f.get("key")).into(), str_of(f.get("folder")).into())).collect();
            let mut games = Games(members(state.get("games")).to_vec());
            let mut stores = Folders { commits: state.get("commits"), restored: Vec::new() };
            let with = !flag("noStores");
            let use_stores = Stores { games: with.then_some(&mut games as &mut dyn GameCheckpoints), folders: with.then_some(&mut stores as &mut dyn FolderCheckpoints) };
            let out = restore_checkpoint(open, id, str_of(params.unwrap().get("cp")), &folders, use_stores);
            sent.append(&mut stores.restored);
            out
        }
        "undo" => open.map_or_else(not_found, |chat| undo(chat, &mut changes)),
        "run-diff" => open.map_or_else(not_found, |_| run_diff(&changes, str_of(params.unwrap().get("run")))),
        "run-undo" => open.map_or_else(not_found, |chat| run_undo(chat, &mut changes, str_of(params.unwrap().get("run")), &body)),
        other => panic!("{other}"),
    };
    let mut saved = chat.saved;
    saved.append(&mut made);
    Got { status: response.status, body: response.body, headers, pushed: chat.pushed, said: chat.said, saved, sent }
}

#[test]
fn answers_as_the_apps_routes_do() {
    let mut seen = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let name: &String = &line.chars().take(300).collect();
        // The files of a case live at the generator's fixed path, so these cases run here, one at a time.
        let files = members(case.get("files"));
        if !files.is_empty() {
            if cfg!(windows) {
                continue;
            }
            let _ = fs::remove_dir_all(DIR);
            fs::create_dir_all(format!("{DIR}/sub")).unwrap();
            for (file, text) in files {
                fs::write(format!("{DIR}/{file}"), text.as_str().unwrap()).unwrap();
            }
        }
        if str_of(case.get("op")) == "access" {
            if cfg!(windows) {
                continue;
            }
            fs::create_dir_all(format!("{DIR}/sub")).unwrap();
            fs::write(format!("{DIR}/a.txt"), "a").unwrap();
        }
        let got = replay(&case);
        assert_eq!(f64::from(got.status), case.get("status").and_then(Value::as_f64).unwrap(), "{name}: {}", got.body);
        assert_eq!(got.body, str_of(case.get("out")), "{name}");
        let headers = members(case.get("headers"));
        if str_of(case.get("op")) == "export" {
            let mut want: Vec<(&str, &str)> = headers.iter().map(|(k, v)| (k.as_str(), v.as_str().unwrap())).collect();
            let mut have: Vec<(&str, &str)> = got.headers.iter().map(|(k, v)| (*k, v.as_str())).collect();
            want.sort_unstable();
            have.sort_unstable();
            assert_eq!(have, want, "{name}");
        }
        let effects = case.get("effects").unwrap();
        for (key, have) in [("pushed", got.pushed), ("said", got.said), ("saved", got.saved), ("sent", got.sent)] {
            assert_eq!(Value::Arr(have).write(), effects.get(key).unwrap().write(), "{name}: {key}");
        }
        for (file, _) in files {
            let left = case.get("left").and_then(|l| l.get(file)).and_then(Value::as_str);
            assert_eq!(fs::read_to_string(format!("{DIR}/{file}")).ok().as_deref(), left, "{name}: {file}");
        }
        seen += 1;
    }
    let _ = fs::remove_dir_all(DIR);
    assert!(cfg!(windows) || seen == FIXTURE.lines().count(), "{seen}");
}

#[test]
fn a_branch_never_writes_over_a_chat() {
    let mut chats = FakeChatStore::default();
    chats.save(ChatRecord(Value::parse(r#"{"id":"new-id","title":"kept"}"#).unwrap())).unwrap();
    let chat = Value::parse(r#"{"id":"c","title":"T"}"#).unwrap();
    let events = [Event::new("user", vec![("text".into(), Value::text("hi"))], 1, NOW)];
    let guest = |_: &str| None;
    let input = BranchInput { chat: &chat, events: &events, new_id: "new-id", now: NOW, guest: &guest };
    let out = branch(&mut chats, Some(input), &Value::parse(r#"{"seq":1}"#).unwrap());
    assert_eq!((out.response.status, chats.0["new-id"].title()), (400, "kept"));
}

#[test]
fn leaves_to_the_app_what_it_would_read_otherwise() {
    let mut chat = FakeChat::default();
    for body in [r#"{}"#, r#"{"path":""}"#, r#"{"path":"a.txt"}"#] {
        assert_eq!(access(Some(&mut chat), true, &[], &Value::parse(body).unwrap()).status, 503, "{body}");
    }
    let goal = format!(r#"{{"goal":"{}😀"}}"#, "a".repeat(299));
    assert_eq!(Goals::default().set(Some(&mut chat), "c", &Value::parse(&goal).unwrap()).response.status, 503);
    let title = Value::parse(&format!(r#"{{"title":"{}😀"}}"#, "a".repeat(79))).unwrap();
    assert_eq!(export(Some(&title), None, None, None, &|_| String::new()), None);
    assert!(chat.pushed.is_empty());
}

#[test]
fn a_goal_is_saved_in_its_chat_and_read_back() {
    let saved = Value::parse(r#"{"id":"c","goal":{"goal":"sorted","rounds":2},"title":"a"}"#).unwrap();
    let mut goals = super::Goals::default();
    goals.restore("c", &saved);
    let Value::Obj(mut members) = saved.clone() else { panic!() };
    goals.mark("c", &mut members);
    assert_eq!(Value::Obj(members.clone()), saved);
    goals.0.clear();
    goals.mark("c", &mut members);
    assert_eq!(Value::Obj(members.clone()).write(), r#"{"id":"c","title":"a"}"#);
    goals.0.insert("c".into(), ("new".into(), 0));
    goals.mark("c", &mut members);
    assert_eq!(Value::Obj(members).write(), r#"{"id":"c","title":"a","goal":{"goal":"new","rounds":0}}"#);
}
