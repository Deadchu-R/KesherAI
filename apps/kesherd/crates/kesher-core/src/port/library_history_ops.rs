//! K39: a chat's undo, run diffs, checkpoints, branch, context, goal, access and export, as routes/library.ts and the
//! session behind it answer them. A library only: no route is mounted, so the app answers all of them. Each one reads
//! or changes a session the app holds in memory, so it is wired when kesherd owns the live chats (docs/KESHERD.md,
//! "Moving the live-chat owner"); until then a second writer would lose work. The owner gives an [`OpenChat`]; the
//! files are changed by `agent::undo`. Change both sides together. A declined answer is left to the app.

#![allow(dead_code)]

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use crate::agent::api::{AgentMessage, Event, ModelRequest, ModelReply, ModelTurn, Role, ToolSpec};
use crate::agent::approvals::{grant, Push};
use crate::agent::budget::{prune_tool_outputs, KEEP_TURNS, PRUNED_MARK, SUPERSEDED_MARK};
use crate::agent::fit::{compact_now, Settings, Untrusted};
use crate::agent::js::{head, len, one_space, tail, trim};
use crate::agent::shape::{cut_point, shorten_old_tool_outputs};
use crate::agent::undo::{Changes, Told};
use crate::agent::usage::{pinned_outputs, size_of, CHARS_PER_TOKEN};
use crate::api::Response;
use crate::chat_export;
use crate::json::{Value, Wire};
use crate::store::api::{ChatRecord, ChatStore};

use super::Route;

/// Empty on purpose: see the module's note.
pub(super) static ROUTES: &[Route] = &[];

/// `pruneToolOutputs`' and `shortenOldToolOutputs`' own numbers (context.ts, budget.ts).
const KEEP_FULL: usize = 8;

/// An open session, as its owner holds it. The owner runs one operation on a chat at a time.
pub(crate) trait OpenChat {
    /// Working, or waiting for the user.
    fn busy(&self) -> bool;
    /// Its events, oldest first.
    fn events(&self) -> &[Event];
    /// What the model has been told.
    fn messages(&self) -> &[AgentMessage];
    /// Adds an event; the owner gives it its `seq` and time.
    fn push(&mut self, event: Push);
    /// Adds a message of the user's role for the model's next turn.
    fn say(&mut self, message: String);
    /// Writes the chat now.
    fn save(&mut self) -> Result<(), String>;
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn ok(members: Vec<(&str, Value)>) -> Response {
    Response::ok(&obj(members))
}

fn texts(list: &[String]) -> Value {
    Value::Arr(list.iter().map(Value::text).collect())
}

fn number(n: usize) -> Value {
    Value::number(n as f64)
}

fn str_of(value: Option<&Value>) -> &str {
    value.and_then(Value::as_str).unwrap_or_default()
}

/// The first `n` units, or `None` when that would split a character (the app keeps the half).
fn cut(s: &str, n: usize) -> Option<&str> {
    let out = head(s, n);
    (len(s) <= n || len(out) == n).then_some(out)
}

fn event(kind: &'static str, members: Vec<(&str, Value)>) -> Push {
    Push { kind, members: members.into_iter().map(|(k, v)| (k.to_string(), v)).collect(), persist: true }
}

fn note(chat: &mut dyn OpenChat, text: String) {
    chat.push(event("note", vec![("text", Value::text(text))]));
}

fn tell(chat: &mut dyn OpenChat, told: Told) {
    if let Some((kind, members)) = told.event {
        chat.push(Push { kind, members, persist: true });
    }
    if let Some(message) = told.message {
        chat.say(message);
    }
}

/// The answer for a chat the owner does not have.
pub(crate) fn not_found() -> Response {
    Response::error(404, "Conversation not found")
}

const STOP_FIRST: &str = "Stop the agent before undoing.";

/// `POST /api/conversations/:id/undo`.
pub(crate) fn undo(chat: &mut dyn OpenChat, changes: &mut Changes<'_>) -> Response {
    if chat.busy() {
        return Response::error(409, STOP_FIRST);
    }
    match changes.undo() {
        Ok(Some((path, told))) => {
            tell(chat, told);
            ok(vec![("ok", Value::Bool(true)), ("path", Value::text(path))])
        }
        Ok(None) => Response::error(409, "Nothing to undo"),
        // The system's own words for a failed write are not Node's.
        Err(e) => Response::error(409, &e),
    }
}

/// `GET /api/conversations/:id/runs/:run/diff`.
pub(crate) fn run_diff(changes: &Changes<'_>, run: &str) -> Response {
    match changes.run_diff(run) {
        Ok(files) => ok(vec![("files", Value::Arr(files))]),
        Err(e) => Response::error(409, &e),
    }
}

/// `POST /api/conversations/:id/runs/:run/undo`: one change of one file, one file, or every file.
pub(crate) fn run_undo(chat: &mut dyn OpenChat, changes: &mut Changes<'_>, run: &str, body: &Value) -> Response {
    if chat.busy() {
        return Response::error(409, STOP_FIRST);
    }
    let path = body.get("path").and_then(Value::as_str);
    let hunk = body.get("hunk").and_then(Value::as_f64);
    let done = match (path, hunk) {
        (Some(path), Some(hunk)) => {
            // Only a plain index means the same on both sides.
            if hunk.fract() != 0.0 || !(0.0..1e9).contains(&hunk) {
                return Response::declined();
            }
            changes.undo_run_hunk(run, path, hunk as usize)
        }
        _ => changes.undo_run(run, body.get("force") == Some(&Value::Bool(true)), path),
    };
    let done = match done {
        Ok(done) => done,
        Err(e) => return Response::error(409, &e),
    };
    tell(chat, done.told);
    let mut members = vec![("files", texts(&done.files))];
    if hunk.is_none() || path.is_none() {
        members.push(("conflicts", texts(&done.conflicts)));
    }
    ok(members)
}

/// The game checkpoints taken before a turn's engine writes.
pub(crate) trait GameCheckpoints {
    /// The chat a checkpoint belongs to, when there is one.
    fn chat_of(&self, id: &str) -> Result<Option<String>, String>;
    /// Puts its files back: how many, and how many could not be.
    fn restore(&mut self, id: &str) -> Result<(usize, usize), String>;
}

/// The saved states of a chat's project folders. `restore` saves the current state first.
pub(crate) trait FolderCheckpoints {
    /// Whether a folder's store has this commit.
    fn has(&self, key: &str, commit: &str) -> bool;
    /// Puts the folder back.
    fn restore(&mut self, key: &str, folder: &str, commit: &str) -> Result<(), String>;
}

/// What a restore may use.
pub(crate) struct Stores<'a> {
    /// Absent when the app has none.
    pub games: Option<&'a mut dyn GameCheckpoints>,
    /// Absent when the app has none.
    pub folders: Option<&'a mut dyn FolderCheckpoints>,
}

/// A folder checkpoint (a git id), or a game checkpoint (`g:` and its uuid).
fn checkpoint_id(id: &str) -> bool {
    let hex = |s: &str, dash: bool| s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f') || (dash && b == b'-'));
    (id.len() == 40 && hex(id, false)) || id.strip_prefix("g:").is_some_and(|u| u.len() == 36 && hex(u, true))
}

/// `POST /api/conversations/:id/checkpoints/:cp/restore`. `folders` are the chat's `(store key, folder)` pairs
/// (`checkpointFolders`); `chat` is `None` when there is no such chat.
pub(crate) fn restore_checkpoint(chat: Option<&mut dyn OpenChat>, chat_id: &str, checkpoint: &str, folders: &[(String, String)], stores: Stores<'_>) -> Response {
    if !checkpoint_id(checkpoint) {
        return Response::error(400, "Bad checkpoint");
    }
    let Some(chat) = chat else { return Response::error(400, "Conversation not found") };
    match restore(chat, chat_id, checkpoint, folders, stores) {
        Ok(said) => {
            note(chat, said);
            ok(vec![("ok", Value::Bool(true))])
        }
        Err(e) => Response::error(400, &e),
    }
}

fn restore(chat: &dyn OpenChat, chat_id: &str, checkpoint: &str, folders: &[(String, String)], stores: Stores<'_>) -> Result<String, String> {
    const NONE: &str = "No such checkpoint.";
    if chat.busy() {
        return Err("Stop the agent first.".into());
    }
    if let Some(id) = checkpoint.strip_prefix("g:") {
        let games = stores.games.ok_or(NONE)?;
        // Only this chat's own checkpoints.
        if games.chat_of(id)?.as_deref() != Some(chat_id) {
            return Err(NONE.into());
        }
        let (restored, skipped) = games.restore(id)?;
        let left = if skipped > 0 { format!(" {skipped} could not be restored.") } else { String::new() };
        return Ok(format!("Restored {restored} game project file(s) to this checkpoint.{left}"));
    }
    let store = stores.folders.filter(|_| !folders.is_empty()).ok_or("This conversation has no project folder.")?;
    // The route lets one commit through, so the app's "a+b" never gets here.
    let (key, folder) = folders.iter().find(|(key, _)| store.has(key, checkpoint)).ok_or(NONE)?;
    store.restore(key, folder, checkpoint)?;
    Ok("Restored the project folder to this checkpoint.".into())
}

/// What the context view needs besides the chat.
pub(crate) struct ContextInput<'a> {
    /// The full system prompt, as the model would get it (`basePrompt`).
    pub base_prompt: &'a str,
    /// The system prompt as given to the session.
    pub system_prompt: &'a str,
    /// The tools offered.
    pub specs: &'a [ToolSpec],
    /// The model's window in tokens.
    pub context_tokens: usize,
    /// Characters per token for the model.
    pub chars_per_token: f64,
}

fn tokens(chars: usize) -> usize {
    (chars as f64 / CHARS_PER_TOKEN).ceil() as usize
}

fn last_summary(events: &[Event]) -> Option<&str> {
    events.iter().rev().find(|e| e.kind() == "compacted").and_then(|e| e.get("summary")).and_then(Value::as_str)
}

/// `GET /api/conversations/:id/context`: what the model reads on its next turn, with sizes.
pub(crate) fn context_view(chat: &dyn OpenChat, input: &ContextInput<'_>) -> Response {
    let written = |t: &ToolSpec| len(&t.to_value().write());
    let tools: Vec<(&str, usize)> = input.specs.iter().map(|t| (t.name.as_str(), tokens(written(t)))).collect();
    let specs = len(&Value::Arr(input.specs.iter().map(Wire::to_value).collect()).write());
    let budget = input.context_tokens as f64 * input.chars_per_token - (len(input.system_prompt) + specs + 2000) as f64;
    let stored = chat.messages();
    let pruned = prune_tool_outputs(stored, KEEP_TURNS, &pinned_outputs(chat.events()));
    let msgs = shorten_old_tool_outputs(&pruned.messages, KEEP_FULL, 1);
    let mut from = 0;
    let mut summary = None;
    if size_of(&msgs) as f64 > budget {
        from = cut_point(&msgs, (budget * 0.6).floor().max(0.0) as usize);
        summary = last_summary(chat.events());
    }
    // Both only when the app would show a summary.
    let summary = summary.filter(|s| from > 0 && !s.is_empty());
    let mut sent = 0;
    let mut messages = Vec::new();
    for (i, m) in msgs.iter().enumerate() {
        let length = len(&m.content);
        let text = if length > 1200 {
            let (start, end) = (head(&m.content, 900), tail(&m.content, 250));
            if len(start) != 900 || len(end) != 250 {
                return Response::declined();
            }
            format!("{start}\n…\n{end}")
        } else {
            m.content.clone()
        };
        let size = tokens(size_of(std::slice::from_ref(m)));
        let mut one = vec![("role", m.role.to_value()), ("tokens", number(size)), ("text", Value::text(text))];
        if let Some(calls) = m.tool_calls.as_ref().filter(|c| !c.is_empty()) {
            one.push(("toolCalls", Value::Arr(calls.iter().map(|c| Value::text(&c.name)).collect())));
        }
        if let Some(name) = m.tool_name.as_ref().filter(|n| !n.is_empty()) {
            one.push(("toolName", Value::text(name)));
        }
        if let Some(images) = m.images.as_ref().filter(|i| !i.is_empty()) {
            one.push(("images", number(images.len())));
        }
        if length != stored.get(i).map_or(0, |s| len(&s.content)) {
            one.push(("shortened", Value::Bool(true)));
        }
        if m.role == Role::Tool && (m.content.starts_with(PRUNED_MARK) || m.content.starts_with(SUPERSEDED_MARK)) {
            one.push(("pruned", Value::Bool(true)));
        }
        if i < from {
            one.push(("summarized", Value::Bool(true)));
        } else {
            sent += size;
        }
        messages.push(obj(one));
    }
    let system = tokens(len(input.base_prompt) + summary.map_or(0, len));
    let total = system + tools.iter().map(|t| t.1).sum::<usize>() + sent;
    let tools = tools.into_iter().map(|(name, n)| obj(vec![("name", Value::text(name)), ("tokens", number(n))])).collect();
    let mut view = vec![
        ("windowTokens", number(input.context_tokens)),
        ("system", obj(vec![("tokens", number(system)), ("text", Value::text(input.base_prompt))])),
        ("tools", Value::Arr(tools)),
        ("messages", Value::Arr(messages)),
    ];
    if let Some(summary) = summary {
        view.push(("summary", Value::text(summary)));
    }
    view.push(("totalTokens", number(total)));
    ok(view)
}

/// Runs the `preCompact` hook just before the model is asked, so only when there is something to summarise.
struct Hooked<'a> {
    model: &'a mut dyn ModelTurn,
    hook: &'a mut dyn FnMut(),
}

impl ModelTurn for Hooked<'_> {
    fn turn(&mut self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        (self.hook)();
        self.model.turn(request, stop, on_text)
    }
}

/// `POST /api/conversations/:id/compact`. Only an event is added: the stored messages stay whole.
pub(crate) fn compact(chat: &mut dyn OpenChat, settings: &Settings<'_>, model: &mut dyn ModelTurn, pre_compact: &mut dyn FnMut(), stop: &AtomicBool) -> Response {
    if chat.busy() {
        return Response::error(409, "Wait until the agent is done, then compact.");
    }
    let mut hooked = Hooked { model, hook: pre_compact };
    let (up_to, summary) = match compact_now(settings, chat.messages(), chat.events(), &mut hooked, stop) {
        Ok(done) => done,
        Err(e) => return Response::error(409, &e),
    };
    chat.push(event("compacted", vec![("upTo", number(up_to)), ("summary", Value::text(&summary)), ("manual", Value::Bool(true))]));
    match chat.save() {
        Ok(()) => ok(vec![("summary", Value::text(summary))]),
        Err(e) => Response::error(409, &e),
    }
}

/// What a branch is made from and named with.
pub(crate) struct BranchInput<'a> {
    /// The chat as saved.
    pub chat: &'a Value,
    /// The session's events.
    pub events: &'a [Event],
    /// A new id (the owner's: random).
    pub new_id: &'a str,
    /// Now, ISO 8601.
    pub now: &'a str,
    /// Marks a guest's message (`guestUntrusted`).
    pub guest: Untrusted<'a>,
}

/// A made branch: the answer, and the edited message the owner sends in it.
pub(crate) struct Branched {
    /// The route's answer.
    pub response: Response,
    /// To send in the new chat.
    pub send: Option<String>,
}

impl From<Response> for Branched {
    fn from(response: Response) -> Self {
        Branched { response, send: None }
    }
}

/// `POST /api/conversations/:id/branch`: a new chat up to `seq`; the old one is only read, and no chat is written over.
/// `input` is `None` when there is no such chat.
pub(crate) fn branch(store: &mut dyn ChatStore, input: Option<BranchInput<'_>>, body: &Value) -> Branched {
    // `Number(…)` of anything but a number, and `String(…)` of anything but a string, are the app's.
    let seq = match body.get("seq") {
        Some(Value::Num(_)) => body.get("seq").and_then(Value::as_f64).unwrap_or_default(),
        None => return Response::error(400, "Say which message to branch at.").into(),
        Some(_) => return Response::declined().into(),
    };
    if seq.fract() != 0.0 || seq < 1.0 {
        return Response::error(400, "Say which message to branch at.").into();
    }
    let edit = match body.get("text") {
        None => None,
        Some(Value::Str(text)) if trim(text).is_empty() => return Response::error(400, "The edited message is empty.").into(),
        Some(Value::Str(text)) => Some(text.as_str()),
        Some(_) => return Response::declined().into(),
    };
    let Some(input) = input else { return not_found().into() };
    let Some(at) = input.events.iter().find(|e| e.seq() as f64 == seq) else {
        return Response::error(400, "That message is not in this conversation.").into();
    };
    if edit.is_some() && at.kind() != "user" {
        return Response::error(400, "Only your own messages can be edited.").into();
    }
    let keep: Vec<&Event> = input.events.iter().filter(|e| e.seq() > 0 && if edit.is_some() { (e.seq() as f64) < seq } else { e.seq() as f64 <= seq }).collect();
    let Some(messages) = branch_messages(&keep, input.guest) else { return Response::declined().into() };
    let chat = branch_chat(&input, seq, &keep, messages);
    match store.get(input.new_id) {
        Ok(None) => {}
        Ok(Some(_)) => return Response::error(400, "A chat with this id exists already.").into(),
        Err(e) => return Response::error(400, &e).into(),
    }
    let summary = match &chat {
        Value::Obj(members) => Value::Obj(members.iter().filter(|(k, _)| k != "messages" && k != "events").cloned().collect()),
        _ => return Response::declined().into(),
    };
    if let Err(e) = store.save(ChatRecord(chat)) {
        return Response::error(400, &e).into();
    }
    Branched { response: Response::ok(&summary), send: edit.map(|t| trim(t).to_string()) }
}

/// The model's side of the kept events: who said what, with each answer's tool results in short.
fn branch_messages(keep: &[&Event], guest: Untrusted<'_>) -> Option<Vec<Value>> {
    let mut messages: Vec<(&str, String)> = Vec::new();
    let mut say = |role: &'static str, content: String| match messages.last_mut() {
        Some((last, text)) if *last == role => {
            let _ = write!(text, "\n\n{content}");
        }
        _ => messages.push((role, content)),
    };
    let mut tools: Vec<String> = Vec::new();
    for e in keep {
        let text = |key| str_of(e.get(key));
        match e.kind() {
            "user" => {
                tools.clear();
                say("user", guest(text("text")).unwrap_or_else(|| text("text").to_string()));
            }
            "answer" => say("user", text("text").to_string()),
            "compacted" => say("user", format!("(Summary of the conversation so far: {})", text("summary"))),
            "tool_result" => {
                let short = one_space(text("output"));
                let how = if e.get("ok") == Some(&Value::Bool(true)) { "→" } else { "failed:" };
                tools.push(format!("[{} {how} {}]", text("name"), cut(&short, 300)?));
            }
            "assistant" if !trim(text("text")).is_empty() => {
                let body = if tools.is_empty() { text("text").to_string() } else { format!("{}\n\n{}", tools.join("\n"), text("text")) };
                say("assistant", body);
                tools.clear();
            }
            _ => {}
        }
    }
    Some(messages.into_iter().map(|(role, content)| obj(vec![("role", Value::text(role)), ("content", Value::text(content))])).collect())
}

/// `title.replace(/ ↳\d*$/, "")`.
fn unmarked(title: &str) -> &str {
    title.trim_end_matches(|c: char| c.is_ascii_digit()).strip_suffix(" ↳").unwrap_or(title)
}

/// The record of the branch, its members in the order JavaScript's spread leaves them.
fn branch_chat(input: &BranchInput<'_>, seq: f64, keep: &[&Event], messages: Vec<Value>) -> Value {
    let mut members: Vec<(String, Value)> = match input.chat {
        Value::Obj(members) => members.iter().filter(|(k, _)| !matches!(k.as_str(), "messages" | "events" | "branchOf")).cloned().collect(),
        _ => Vec::new(),
    };
    let title = str_of(input.chat.get("title"));
    let of = obj(vec![("id", Value::text(str_of(input.chat.get("id")))), ("seq", Value::number(seq)), ("title", Value::text(title))]);
    let now = Value::text(input.now);
    for (key, value) in [
        ("id", Value::text(input.new_id)),
        ("title", Value::text(format!("{} ↳", unmarked(title)))),
        ("branchOf", of),
        ("messages", Value::Arr(messages)),
        ("events", Value::Arr(keep.iter().map(|e| e.to_value()).collect())),
        ("createdAt", now.clone()),
        ("updatedAt", now),
    ] {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
    Value::Obj(members)
}

/// "Keep going until done": each open chat's goal and rounds. A goal is saved in its chat's `goal` member
/// (packages/core/src/chat-goals.ts: change both sides together).
#[derive(Debug, Default)]
pub(crate) struct Goals(pub BTreeMap<String, (String, u32)>);

/// A set or stopped goal: the answer, and the message the owner sends for a new one.
pub(crate) struct GoalSet {
    /// The route's answer (after the message, when there is one, was taken).
    pub response: Response,
    /// To send in the chat.
    pub send: Option<String>,
}

impl Goals {
    /// Takes the goal a chat's file holds, when the chat is opened.
    pub fn restore(&mut self, id: &str, chat: &Value) {
        let Some(saved) = chat.get("goal") else { return };
        if let (Some(goal), Some(rounds)) = (saved.get("goal").and_then(Value::as_str), saved.get("rounds").and_then(Value::as_f64)) {
            self.0.entry(id.to_string()).or_insert_with(|| (goal.to_string(), rounds as u32));
        }
    }

    /// The members of an open chat as it is saved: with its goal, or without one.
    pub fn mark(&self, id: &str, chat: &mut Vec<(String, Value)>) {
        let goal = self.0.get(id).map(|(goal, rounds)| Value::Obj(vec![("goal".into(), Value::text(goal)), ("rounds".into(), number(*rounds as usize))]));
        match (chat.iter().position(|(k, _)| k == "goal"), goal) {
            (Some(at), Some(goal)) => chat[at].1 = goal,
            (Some(at), None) => {
                chat.remove(at);
            }
            (None, goal) => chat.extend(goal.map(|g| ("goal".to_string(), g))),
        }
    }

    /// `GET /api/conversations/:id/goal`: the goal and its rounds, or `{}`.
    pub fn get(&self, id: &str) -> Response {
        match self.0.get(id) {
            Some((goal, rounds)) => ok(vec![("goal", Value::text(goal)), ("rounds", number(*rounds as usize))]),
            None => ok(vec![]),
        }
    }

    /// `POST /api/conversations/:id/goal`: an empty goal stops it.
    pub fn set(&mut self, chat: Option<&mut dyn OpenChat>, id: &str, body: &Value) -> GoalSet {
        let only = |response| GoalSet { response, send: None };
        let text = match body.get("goal") {
            None | Some(Value::Null) => "",
            Some(Value::Str(text)) => text,
            Some(_) => return only(Response::declined()),
        };
        let Some(chat) = chat else { return only(not_found()) };
        let goal = trim(text);
        if goal.is_empty() {
            if self.0.remove(id).is_some() {
                note(chat, "Goal stopped.".into());
            }
            return only(self.get(id));
        }
        let (Some(kept), Some(said)) = (cut(goal, 2000), cut(goal, 300)) else { return only(Response::declined()) };
        self.0.insert(id.to_string(), (kept.to_string(), 0));
        note(chat, format!("Goal: {said} (KesherAI checks it each time the agent stops, and sends it back until it is done.)"));
        let send = format!("Goal: {goal}\n\nWork until this goal is fully met. When you think it is done, say what you did and how you checked it.");
        GoalSet { response: self.get(id), send: Some(send) }
    }
}

/// `POST /api/conversations/:id/access`: only from this computer.
pub(crate) fn access(chat: Option<&mut dyn OpenChat>, local: bool, grants: &[PathBuf], body: &Value) -> Response {
    if !local {
        return Response::error(403, "Files can only be attached on this computer.");
    }
    let Some(chat) = chat else { return not_found() };
    // A relative or empty path is resolved against the app's working folder, which is not kesherd's.
    let Some(path) = body.get("path").and_then(Value::as_str).filter(|p| std::path::Path::new(p).is_absolute()) else {
        return Response::declined();
    };
    match grant(path, grants) {
        Ok((full, push)) => {
            if let Some(push) = push {
                chat.push(push);
            }
            ok(vec![("path", Value::text(full.to_string_lossy()))])
        }
        Err(e) => Response::error(400, &e),
    }
}

/// What the export route sends: [`Response`] carries no headers, so the server adds these.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Export {
    /// The HTTP status.
    pub status: u16,
    /// The headers, by lower-case name.
    pub headers: Vec<(&'static str, String)>,
    /// The file, or the error's JSON.
    pub body: String,
}

/// `encodeURIComponent`.
fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// `GET /api/conversations/:id/export?format=&print=&download=`. `None` is left to the app.
pub(crate) fn export(chat: Option<&Value>, format: Option<&str>, print: Option<&str>, download: Option<&str>, date: &dyn Fn(bool) -> String) -> Option<Export> {
    let Some(chat) = chat else {
        let no = not_found();
        return Some(Export { status: no.status, headers: vec![], body: no.body });
    };
    let html = format == Some("html");
    let print = print.is_some_and(|p| !p.is_empty());
    let ext = if html { "html" } else { "md" };
    let name = chat_export::file_name(chat, ext)?;
    let mut headers = Vec::new();
    if download.is_some_and(|d| !d.is_empty()) {
        headers.push(("content-disposition", format!("attachment; filename=\"chat.{ext}\"; filename*=UTF-8''{}", encode(&name))));
    }
    headers.push(("content-type", format!("text/{}; charset=utf-8", if html { "html" } else { "markdown" })));
    if html {
        let script = if print { "'unsafe-inline'" } else { "'none'" };
        headers.push(("content-security-policy", format!("default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src {script}; base-uri 'none'; form-action 'none'")));
    }
    let body = if html { chat_export::html(chat, print, date) } else { chat_export::markdown(chat, date) };
    Some(Export { status: 200, headers, body })
}

#[cfg(test)]
#[path = "../library_history_ops_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "../chat_undo_replay_tests.rs"]
mod chat_replay;
