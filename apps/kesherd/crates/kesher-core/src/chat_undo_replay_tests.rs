//! CP5.1: replays `tests/fixtures/chat-undo.jsonl` (CP1.4, tools/identity/fixtures/chat-undo.ts), the run diff, undo,
//! restore, branch and compact of the real server, through the library with fakes of the owner's parts and files in a
//! temporary folder. The recording's ids stand as they are; checkpoint ids become hex again.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use super::*;
use crate::agent::api::{FakeModelTurn, FakeUndoStore, ModelReply};
use crate::store::api::FakeChatStore;

const FIXTURE: &str = include_str!("../tests/fixtures/chat-undo.jsonl");
const FILE: &str = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n";
/// The events the operations here add.
const OURS: [&str; 4] = ["undo", "undo_run", "note", "compacted"];

struct Temp(PathBuf);

impl Temp {
    fn new() -> Temp {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("kesher-chat-undo-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Default)]
struct Chat {
    busy: bool,
    events: Vec<Event>,
    messages: Vec<AgentMessage>,
    /// What an operation pushed since the last look.
    pushed: Vec<Value>,
}

impl OpenChat for Chat {
    fn busy(&self) -> bool {
        self.busy
    }
    fn events(&self) -> &[Event] {
        &self.events
    }
    fn messages(&self) -> &[AgentMessage] {
        &self.messages
    }
    fn push(&mut self, push: Push) {
        let next = self.events.iter().map(Event::seq).max().unwrap_or(0) + 1;
        let event = Event::new(push.kind, push.members, next, "<time>");
        self.pushed.push(bare(&event.to_value()));
        self.events.push(event);
    }
    fn say(&mut self, _: String) {}
    fn save(&mut self) -> Result<(), String> {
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

/// An event without the owner's number and time.
fn bare(event: &Value) -> Value {
    Value::Obj(members(Some(event)).iter().filter(|(k, _)| k != "seq" && k != "at").cloned().collect())
}

fn part(name: &str) -> Value {
    let line = FIXTURE.lines().find(|l| l.starts_with(&format!("{{\"part\":\"{name}\""))).expect("the part");
    Value::parse(line).expect("JSON")
}

struct Steps(Vec<Value>);

impl Steps {
    fn of(part: &Value) -> Steps {
        Steps(list(part.get("steps")).iter().rev().cloned().collect())
    }

    /// The next recorded step must be `why`, and `answer` its status and reply.
    fn check(&mut self, why: &str, answer: Response) {
        let step = self.0.pop().expect("a step");
        assert_eq!(str_of(step.get("why")), why);
        assert_eq!(f64::from(answer.status), step.get("status").and_then(Value::as_f64).unwrap(), "{why}: {}", answer.body);
        assert_eq!(&Value::parse(&answer.body).expect("JSON"), step.get("reply").unwrap(), "{why}");
    }

    /// The body the next step sent.
    fn payload(&self) -> Value {
        self.0.last().and_then(|s| s.get("payload")).cloned().unwrap_or(Value::Obj(vec![]))
    }
}

struct Views(Vec<Value>);

impl Views {
    fn of(part: &Value) -> Views {
        Views(list(part.get("views")).iter().rev().cloned().collect())
    }

    /// The next look: the events it added by these operations are those pushed; the folder holds the recorded files.
    fn check(&mut self, why: &str, chat: &mut Chat, folder: Option<&Path>) -> Value {
        let view = self.0.pop().expect("a view");
        assert_eq!(str_of(view.get("why")), why);
        let ours: Vec<Value> = list(view.get("events")).iter().filter(|e| OURS.contains(&str_of(e.get("type")))).map(bare).collect();
        assert_eq!(std::mem::take(&mut chat.pushed), ours, "{why}");
        if let Some(folder) = folder {
            let mut have: Vec<(String, String)> = fs::read_dir(folder)
                .unwrap()
                .map(|e| e.unwrap())
                .map(|e| (e.file_name().to_string_lossy().into_owned(), fs::read_to_string(e.path()).unwrap()))
                .collect();
            have.sort();
            let want: Vec<(String, String)> = members(view.get("files")).iter().map(|(k, v)| (k.clone(), str_of(Some(v)).to_string())).collect();
            assert_eq!(have, want, "{why}");
        }
        view
    }
}

fn shown(folder: &Path) -> impl Fn(&str) -> String + '_ {
    move |p: &str| Path::new(p).strip_prefix(folder).map_or_else(|_| p.to_string(), |rest| rest.to_string_lossy().into_owned())
}

/// Writes a file as a run's tool would, remembering what was there.
fn tool_writes(changes: &mut Changes<'_>, path: PathBuf, text: &str) {
    changes.remember(path.clone(), fs::read_to_string(&path).ok());
    fs::write(path, text).unwrap();
}

#[test]
fn a_runs_diff_and_undo_go_as_recorded() {
    let part = part("runs");
    let (mut steps, mut views) = (Steps::of(&part), Views::of(&part));
    let temp = Temp::new();
    let folder = temp.0.as_path();
    let mut store = FakeUndoStore::default();
    let show = shown(folder);
    let mut changes = Changes::new(&mut store, &show);
    let mut chat = Chat::default();

    let run = "<run-1>";
    fs::write(folder.join("list.txt"), FILE).unwrap();
    tool_writes(&mut changes, folder.join("list.txt"), &FILE.replace("two", "TWO").replace("eleven", "ELEVEN"));
    tool_writes(&mut changes, folder.join("note.txt"), "a note\n");
    let (_, receipt) = changes.receipt(0, run).event.expect("a receipt");
    let after = views.check("after the run", &mut chat, Some(folder));
    let recorded = list(after.get("events")).iter().find(|e| str_of(e.get("type")) == "receipt").map(bare).unwrap();
    let mut made = vec![("type".to_string(), Value::text("receipt"))];
    made.extend(receipt);
    assert_eq!(Value::Obj(made), recorded);

    steps.check("the run's diff", run_diff(&changes, run));
    steps.check("an unknown run's diff", run_diff(&changes, "00000000"));
    steps.check("no such chat", not_found());
    let body = steps.payload();
    steps.check("undo one change", run_undo(&mut chat, &mut changes, run, &body));
    views.check("one change undone", &mut chat, Some(folder));
    let body = steps.payload();
    steps.check("a change that is not there", run_undo(&mut chat, &mut changes, run, &body));
    let body = steps.payload();
    steps.check("undo one file", run_undo(&mut chat, &mut changes, run, &body));
    views.check("one file undone", &mut chat, Some(folder));
    fs::write(folder.join("list.txt"), "changed by hand\n").unwrap();
    let body = steps.payload();
    steps.check("undo all after a change by hand", run_undo(&mut chat, &mut changes, run, &body));
    views.check("nothing was touched", &mut chat, Some(folder));
    let body = steps.payload();
    steps.check("undo all anyway", run_undo(&mut chat, &mut changes, run, &body));
    views.check("all undone", &mut chat, Some(folder));
    let body = steps.payload();
    steps.check("undo all again", run_undo(&mut chat, &mut changes, run, &body));
    steps.check("an unknown run", run_undo(&mut chat, &mut changes, "00000000", &body));
    steps.check("no such chat", not_found());
    assert!(steps.0.is_empty() && views.0.is_empty() && chat.pushed.is_empty());
}

#[test]
fn undoing_the_last_change_goes_as_recorded() {
    let part = part("undo");
    let (mut steps, mut views) = (Steps::of(&part), Views::of(&part));
    let temp = Temp::new();
    let folder = temp.0.as_path();
    let mut store = FakeUndoStore::default();
    let show = shown(folder);
    let mut changes = Changes::new(&mut store, &show);
    let mut chat = Chat::default();

    steps.check("nothing to undo", undo(&mut chat, &mut changes));
    fs::write(folder.join("old.txt"), "before\n").unwrap();
    tool_writes(&mut changes, folder.join("old.txt"), "after\n");
    tool_writes(&mut changes, folder.join("new.txt"), "new\n");
    views.check("written", &mut chat, Some(folder));
    steps.check("undo", undo(&mut chat, &mut changes));
    views.check("the new file is gone", &mut chat, Some(folder));
    steps.check("undo again", undo(&mut chat, &mut changes));
    views.check("the old file is back", &mut chat, Some(folder));
    steps.check("no more", undo(&mut chat, &mut changes));
    chat.busy = true;
    steps.check("while answering", undo(&mut chat, &mut changes));
    steps.check("no such chat", not_found());
    assert!(steps.0.is_empty() && views.0.is_empty() && chat.pushed.is_empty());
}

/// The recording's `<sha-N>` as a commit id again.
fn sha(marked: &str) -> String {
    let n: u32 = marked.trim_start_matches("<sha-").trim_end_matches('>').parse().expect("a marked id");
    format!("{n:040x}")
}

#[derive(Default)]
struct Saved {
    has: Vec<(String, String)>,
    restored: Vec<(String, String, String)>,
}

impl FolderCheckpoints for Saved {
    fn has(&self, key: &str, commit: &str) -> bool {
        self.has.iter().any(|(k, c)| k == key && c == commit)
    }
    fn restore(&mut self, key: &str, folder: &str, commit: &str) -> Result<(), String> {
        self.restored.push((key.to_string(), folder.to_string(), commit.to_string()));
        Ok(())
    }
}

struct NoGames;

impl GameCheckpoints for NoGames {
    fn chat_of(&self, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn restore(&mut self, _: &str) -> Result<(usize, usize), String> {
        panic!("no game checkpoint was recorded")
    }
}

#[test]
fn restoring_a_checkpoint_goes_as_recorded() {
    let part = part("restore");
    let (mut steps, mut views) = (Steps::of(&part), Views::of(&part));
    let calls = list(part.get("hostCalls"));
    let host = |name: &str| calls.iter().filter(|c| str_of(c.get("host")) == name).collect::<Vec<_>>();
    let taken = host("checkpoints.snapshot");
    let (id, folder) = (str_of(taken[0].get("key")), str_of(taken[0].get("folder")));
    let folders = [(id.to_string(), folder.to_string())];
    let mut saved = Saved { has: taken.iter().map(|c| (str_of(c.get("key")).to_string(), sha(str_of(c.get("id"))))).collect(), ..Saved::default() };
    let first = sha(str_of(taken[0].get("id")));
    let mut chat = Chat::default();
    let mut ask = |chat: Option<&mut Chat>, chat_id: &str, cp: &str, folders: &[(String, String)]| {
        let stores = Stores { games: Some(&mut NoGames), folders: Some(&mut saved) };
        restore_checkpoint(chat.map(|c| c as &mut dyn OpenChat), chat_id, cp, folders, stores)
    };

    steps.check("a bad id", ask(Some(&mut chat), id, "not-a-checkpoint", &folders));
    steps.check("an unknown checkpoint", ask(Some(&mut chat), id, &"f".repeat(40), &folders));
    steps.check("an unknown game checkpoint", ask(Some(&mut chat), id, "g:00000000-0000-0000-0000-000000000000", &folders));
    steps.check("the first message's checkpoint", ask(Some(&mut chat), id, &first, &folders));
    views.check("restored", &mut chat, None);
    chat.busy = true;
    steps.check("while answering", ask(Some(&mut chat), id, &first, &folders));
    chat.busy = false;
    steps.check("a chat with no project folder", ask(Some(&mut chat), "plain", &first, &[]));
    steps.check("no such chat", ask(None, "no-such-chat", &first, &[]));
    assert!(steps.0.is_empty() && views.0.is_empty());
    let want = host("checkpoints.restore");
    assert_eq!(want.len(), saved.restored.len());
    for (call, (key, folder, commit)) in want.iter().zip(&saved.restored) {
        assert_eq!((str_of(call.get("key")), str_of(call.get("folder")), sha(str_of(call.get("id")))), (key.as_str(), folder.as_str(), commit.clone()));
    }
}

fn event_of(value: &Value) -> Event {
    Event::from_value(value).expect("an event")
}

#[test]
fn branching_goes_as_recorded() {
    let part = part("branch");
    let mut steps = Steps::of(&part);
    let recorded: Vec<Value> = list(part.get("steps")).to_vec();
    let reply = |why: &str| recorded.iter().find(|s| str_of(s.get("why")) == why).and_then(|s| s.get("reply")).expect("a reply").clone();
    let events: Vec<Event> = list(list(part.get("views")).first().and_then(|v| v.get("events"))).iter().map(event_of).collect();
    // The source chat's record, from the first branch's answer: the same members without the branch's own.
    let first = reply("branch after the first answer");
    let of = first.get("branchOf").unwrap();
    let source = Value::Obj(
        members(Some(&first))
            .iter()
            .filter(|(k, _)| k != "branchOf")
            .map(|(k, v)| match k.as_str() {
                "id" => (k.clone(), of.get("id").unwrap().clone()),
                "title" => (k.clone(), of.get("title").unwrap().clone()),
                _ => (k.clone(), v.clone()),
            })
            .collect(),
    );
    let guest = |_: &str| None;
    let mut chats = FakeChatStore::default();
    let ask = |chats: &mut FakeChatStore, chat: Option<(&Value, &[Event])>, new_id: &str, body: &Value| {
        let input = chat.map(|(chat, events)| BranchInput { chat, events, new_id, now: "<time>", guest: &guest });
        branch(chats, input, body)
    };
    let src = Some((&source, events.as_slice()));

    for why in ["no message named", "a message that is not there", "an empty edit", "an edit of an answer"] {
        let body = steps.payload();
        steps.check(why, ask(&mut chats, src, "unused", &body).response);
    }
    let body = steps.payload();
    steps.check("no such chat", ask(&mut chats, None, "unused", &body).response);
    assert!(chats.0.is_empty());

    let at = str_of(first.get("id")).to_string();
    let body = steps.payload();
    let made = ask(&mut chats, src, &at, &body);
    assert_eq!(made.send, None);
    steps.check("branch after the first answer", made.response);
    let kept = list(chats.0[&at].0.get("events")).to_vec();
    assert_eq!(kept, list(reply("the branch").get("events")));
    // The GET of a branch is the owner's.
    steps.0.pop();

    let edited = str_of(reply("edit the second question").get("id")).to_string();
    let body = steps.payload();
    let made = ask(&mut chats, src, &edited, &body);
    assert_eq!(made.send.as_deref(), Some("second question, edited"));
    steps.check("edit the second question", made.response);
    let kept = list(chats.0[&edited].0.get("events")).to_vec();
    let then = reply("the edited branch");
    assert_eq!(kept.as_slice(), &list(then.get("events"))[..kept.len()]);
    steps.0.pop();
    steps.0.pop();

    // A branch of the edited branch, from its events as they are after the answer.
    let record = chats.0[&edited].0.clone();
    let now: Vec<Event> = list(then.get("events")).iter().map(event_of).collect();
    let again = str_of(reply("a branch of a branch").get("id")).to_string();
    let body = steps.payload();
    steps.check("a branch of a branch", ask(&mut chats, Some((&record, &now)), &again, &body).response);
    assert!(steps.0.is_empty());
}

fn said(role: &str, content: &str) -> AgentMessage {
    AgentMessage::from_value(&obj(vec![("role", Value::text(role)), ("content", Value::text(content))])).expect("a message")
}

#[test]
fn compacting_goes_as_recorded() {
    let part = part("compact");
    let (mut steps, mut views) = (Steps::of(&part), Views::of(&part));
    let summaries = list(part.get("summaries"));
    let untrusted = |_: &str| None;
    let settings = Settings { system_prompt: "", plan: false, shape: false, context_tokens: 32000.0, chars_per_token: 4.0, rewrite_step: false, masking: false, model_id: "scripted/m", stable_prefix: false, live_translate: false, untrusted: &untrusted };
    let mut model = FakeModelTurn::default();
    let mut chat = Chat::default();
    let mut answers = ["", "The user asked two example questions.", "Three example questions by now."].into_iter();
    let mut ask = |chat: &mut Chat, answer: Option<&str>| {
        if let Some(text) = answer {
            model.replies.push_back(ModelReply { text: text.into(), tool_calls: vec![], usage: None, truncated: None });
        }
        let asked = model.asked.len();
        let response = compact(chat, &settings, &mut model, &mut || {}, &AtomicBool::new(false));
        let prompts = model.asked[asked..].iter().filter_map(|r| r.messages.last().map(|m| m.content.clone())).collect::<Vec<_>>();
        (response, prompts)
    };
    let turn = |chat: &mut Chat, question: &str, answer: &str| {
        chat.messages.push(said("user", &format!("{question}\n\n[KesherAI] Now: <now>")));
        chat.messages.push(said("assistant", answer));
    };
    let mut prompts = Vec::new();

    steps.check("an empty chat", ask(&mut chat, None).0);
    turn(&mut chat, "first question", "First answer.");
    steps.check("one message only", ask(&mut chat, None).0);
    turn(&mut chat, "second question", "Second answer.");
    for why in ["the model gives nothing", "compact"] {
        let (response, asked) = ask(&mut chat, answers.next());
        prompts.extend(asked);
        steps.check(why, response);
    }
    steps.check("nothing new to sum up", ask(&mut chat, None).0);
    views.check("compacted", &mut chat, None);
    turn(&mut chat, "third question", "Third answer.");
    let (response, asked) = ask(&mut chat, answers.next());
    prompts.extend(asked);
    steps.check("compact again", response);
    views.check("compacted again", &mut chat, None);
    chat.busy = true;
    steps.check("while answering", ask(&mut chat, None).0);
    steps.check("no such chat", not_found());
    assert!(steps.0.is_empty() && views.0.is_empty());
    assert_eq!(prompts, summaries.iter().map(|s| str_of(Some(s)).to_string()).collect::<Vec<_>>());
}
