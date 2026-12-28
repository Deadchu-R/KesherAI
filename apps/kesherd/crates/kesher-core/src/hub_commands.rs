//! What the owner may do from the paired phone or the hub page (packages/core/src/hub-commands.ts): Run, Cancel and the
//! queue of the task inbox, and naming an agent. And the shared board (hub-board.ts, with `fitBoard` of
//! hub-protocol.ts): the snapshot the hub page lists and the few changes it may make. The sender is checked by the
//! caller. Library only: the app still carries out every command.

use kesher_base::js::{head, len, one_space, pattern, trim};

use crate::engines::js::truthy;
use crate::json::Value;
use crate::local_time::{parse_date, Zone};

// HUB_LIMITS.
const TITLE_CHARS: usize = 200;
const BOARD_ACTIVE: usize = 60;
const BOARD_DONE: usize = 20;
const BOARD_CHARS: usize = 10_000;
const BOARD_NOTE_CHARS: usize = 1000;

/// A command's answer: whether it was done, and a line for the person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub ok: bool,
    pub text: String,
}

fn done(text: &str) -> Reply {
    Reply { ok: true, text: text.to_string() }
}

fn no(text: &str) -> Reply {
    Reply { ok: false, text: text.to_string() }
}

/// `HubCommandAction`. Anything else is refused by [`Action::parse`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Run,
    Cancel,
    Ask,
    Queue,
    Unqueue,
    AskNext,
    Built,
    AgentLabel,
    Assign,
    Board,
}

impl Action {
    /// Reads the action's name.
    pub fn parse(name: &str) -> Option<Action> {
        Some(match name {
            "inbox-run" => Action::Run,
            "inbox-cancel" => Action::Cancel,
            "inbox-ask" => Action::Ask,
            "inbox-queue" => Action::Queue,
            "inbox-unqueue" => Action::Unqueue,
            "inbox-asknext" => Action::AskNext,
            "inbox-built" => Action::Built,
            "agent-label" => Action::AgentLabel,
            "assign" => Action::Assign,
            "board" => Action::Board,
            _ => return None,
        })
    }
}

/// An inbox call's answer.
pub type Outcome<T = ()> = Result<T, String>;

/// What a command needs from the app. A method that answers `None` is one this computer does not have.
pub trait Inbox {
    fn ids(&mut self) -> Outcome<Vec<String>>;
    /// The inbox id of a task another device wrote to Google Drive.
    fn drive_id(&mut self, record: &str) -> Outcome<Option<String>>;
    /// Runs a task; the answer is the run's note, when it has one.
    fn run(&mut self, id: &str, approved_by: &str) -> Outcome<Option<String>>;
    fn running(&mut self, id: &str) -> Outcome<bool>;
    fn stop(&mut self, id: &str) -> Outcome<bool>;
    fn skip(&mut self, id: &str) -> Outcome;
    fn ask(&mut self, id: &str) -> Option<Outcome>;
    fn queue(&mut self, id: &str, approved_by: &str) -> Option<Outcome>;
    fn unqueue(&mut self, id: &str) -> Option<Outcome>;
    fn ask_next(&mut self, executor: &str, on: bool) -> Option<Outcome>;
    fn built(&mut self, id: &str, note: Option<&str>) -> Option<Outcome>;
}

/// `inboxCommand`: `from` is the verified device that pressed, `on` is for `inbox-asknext`, `note` for `inbox-built`.
///
/// # Errors
/// The inbox could not be listed or the setting not saved; a failed action itself is a `Reply` that is not ok.
pub fn inbox_command(inbox: &mut dyn Inbox, action: Action, task: &str, from: &str, on: bool, note: Option<&str>) -> Outcome<Reply> {
    if matches!(action, Action::AgentLabel | Action::Assign | Action::Board) {
        return Ok(no("Not a task command."));
    }
    if action == Action::AskNext {
        let cannot = || Ok(no("This PC cannot change that yet."));
        if task != "antigravity" && task != "local" {
            return cannot();
        }
        let Some(saved) = inbox.ask_next(task, on) else { return cannot() };
        saved?;
        return Ok(done(if on { "The PC will ask before the next task." } else { "The next task will start by itself." }));
    }
    let ids = inbox.ids()?;
    let id = if ids.iter().any(|i| i == task) { Some(task.to_string()) } else { inbox.drive_id(task)? };
    let Some(id) = id.filter(|id| ids.contains(id)) else { return Ok(no("This PC does not have that task.")) };
    Ok(on_task(inbox, action, &id, from, note).unwrap_or_else(|error| {
        let text = if error.is_empty() { "It did not work." } else { head(&error, 300) };
        no(text)
    }))
}

fn on_task(inbox: &mut dyn Inbox, action: Action, id: &str, from: &str, note: Option<&str>) -> Outcome<Reply> {
    let by = format!("hub:{from}");
    let (result, cannot, text) = match action {
        Action::Ask => (inbox.ask(id), "This PC cannot ask again yet.", "Asked again on the PC."),
        Action::Queue => (inbox.queue(id, &by), "This PC cannot queue yet.", "Added to the queue."),
        Action::Built => (inbox.built(id, note), "This PC cannot mark a task as built yet.", "Marked as already built."),
        Action::Unqueue => (Some(inbox.unqueue(id).unwrap_or(Ok(()))), "", "Taken out of the queue."),
        Action::Run => {
            let queued = inbox.run(id, &by)?.is_some_and(|note| note.starts_with("Queued"));
            return Ok(done(if queued { "Queued: it starts after the task now running." } else { "Started on the PC." }));
        }
        _ => {
            if inbox.running(id)? {
                return Ok(if inbox.stop(id)? { done("Stopped; the work so far is kept.") } else { no("It could not be stopped.") });
            }
            inbox.skip(id)?;
            return Ok(done("Cancelled."));
        }
    };
    match result {
        None => Ok(no(cannot)),
        Some(result) => result.map(|()| done(text)),
    }
}

/// What naming an agent needs from the app.
pub trait Agents {
    /// Whether this computer has the run.
    fn known(&mut self, run: &str) -> Outcome<bool>;
    /// Keeps the label (`{name?, note?}`) and answers with what was kept; nothing when there is no such run.
    fn set(&mut self, run: &str, label: &Value) -> Option<Value>;
}

/// `agentLabelCommand`.
pub fn agent_label_command(agents: &mut dyn Agents, run: &str, label: &Value) -> Reply {
    let gone = || no("This PC does not have that agent.");
    if !agents.known(run).unwrap_or(false) {
        return gone();
    }
    let given = ["name", "note"].iter().filter_map(|&key| label.get(key).filter(|v| truthy(v)).map(|v| (key.to_string(), v.clone())));
    let Some(kept) = agents.set(run, &Value::Obj(given.collect())) else { return gone() };
    let any = ["name", "note"].iter().any(|key| kept.get(key).is_some_and(truthy));
    done(if any { "Saved on the PC." } else { "Cleared on the PC." })
}

/// `^\s*\[(cool\s*down|fable)\]` (any case): the length of the mark with the space around it.
fn mark(title: &str, names: &str) -> Option<usize> {
    use grep_matcher::Matcher;
    let found = pattern(&format!(r"^{{S}}*\[(?:{names})\]{{S}}*"), true).find(title.as_bytes()).ok().flatten();
    found.map(|m| m.end())
}

/// `categoryOf` of a board task.
fn board_category(task: &Value) -> &str {
    let title = task.get("title").and_then(Value::as_str).unwrap_or("");
    match task.get("category").and_then(Value::as_str) {
        Some(own @ ("normal" | "cooldown" | "fable")) => own,
        _ if mark(title, "cool{S}*down").is_some() => "cooldown",
        _ if mark(title, "fable").is_some() => "fable",
        _ => "normal",
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// `num`: a whole number from zero up, else zero.
fn number(v: Option<&Value>) -> f64 {
    v.and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0).map_or(0.0, f64::floor)
}

/// One cleaned item of the board (`cleanBoardItem`).
#[derive(Clone)]
struct Item {
    id: String,
    title: String,
    status: &'static str,
    owner: Option<&'static str>,
    small: bool,
    fable: bool,
    priority: f64,
    for_kesher: bool,
    result: String,
    at: f64,
}

impl Item {
    /// `cut` is nothing for the cleaned item as it is; a cut one (title and result lengths) has its result after `at`.
    fn write(&self, cut: Option<(usize, usize)>) -> Value {
        let (title, result) = cut.unwrap_or((usize::MAX, usize::MAX));
        let mut members = Vec::new();
        let mut put = |key: &str, value: Value| members.push((key.to_string(), value));
        put("id", Value::text(self.id.as_str()));
        put("title", Value::text(head(&self.title, title)));
        put("status", Value::text(self.status));
        if let Some(owner) = self.owner {
            put("owner", Value::text(owner));
        }
        put("size", Value::text(if self.small { "small" } else { "big" }));
        if self.fable {
            put("fable", Value::Bool(true));
        }
        put("priority", Value::number(self.priority));
        if self.for_kesher {
            put("forKesher", Value::Bool(true));
        }
        let shown = (result > 0 && !self.result.is_empty()).then(|| Value::text(head(&self.result, result)));
        if cut.is_none() {
            if let Some(shown) = shown.clone() {
                put("result", shown);
            }
        }
        put("at", Value::number(self.at));
        if let (Some(_), Some(shown)) = (cut, shown) {
            put("result", shown);
        }
        Value::Obj(members)
    }
}

fn clean(x: &Value) -> Option<Item> {
    let status = *["open", "claimed", "blocked", "done"].iter().find(|s| text(x, "status") == **s)?;
    let title = trim(head(text(x, "title"), TITLE_CHARS)).to_string();
    let id = text(x, "id");
    let hub_id = (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if !hub_id || title.is_empty() {
        return None;
    }
    let priority = number(x.get("priority"));
    Some(Item {
        id: id.to_string(),
        title,
        status,
        owner: ["claude", "kesher", "roee"].into_iter().find(|o| text(x, "owner") == *o),
        small: text(x, "size") == "small",
        fable: x.get("fable") == Some(&Value::Bool(true)),
        priority: (if priority == 0.0 { 5.0 } else { priority }).min(99.0),
        for_kesher: x.get("forKesher") == Some(&Value::Bool(true)),
        result: trim(head(text(x, "result"), 300)).to_string(),
        at: number(x.get("at")),
    })
}

/// `fitBoard`: the active items (taken, blocked, then open by priority) and the newest done ones, shortened until they
/// fit one sealed message. Answers `{items, doneTotal}`.
pub fn fit_board(all: &[Value]) -> Value {
    let rank = |status: &str| ["claimed", "blocked", "open", "done"].iter().position(|s| *s == status);
    let (mut done, mut active): (Vec<Item>, Vec<Item>) = all.iter().filter_map(clean).partition(|i| i.status == "done");
    active.sort_by(|a, b| rank(a.status).cmp(&rank(b.status)).then(a.priority.total_cmp(&b.priority)).then(a.at.total_cmp(&b.at)));
    active.truncate(BOARD_ACTIVE);
    done.sort_by(|a, b| b.at.total_cmp(&a.at));
    let total = done.len();
    done.truncate(BOARD_DONE);
    let answer = |items: Vec<Value>| Value::Obj(vec![("items".into(), Value::Arr(items)), ("doneTotal".into(), Value::number(total as f64))]);
    let size = |items: &[Value]| len(&Value::Arr(items.to_vec()).write());
    let mut items = Vec::new();
    for (title, result) in [(200, 300), (120, 120), (80, 0)] {
        items = active.iter().chain(&done).map(|i| i.write(Some((title, result)))).collect();
        if size(&items) <= BOARD_CHARS {
            return answer(items);
        }
    }
    // Still too big: the oldest done items go first.
    while items.len() > active.len() && size(&items) > BOARD_CHARS {
        items.pop();
    }
    answer(items)
}

/// `hubBoardSnapshot`: every task of the board as metadata only, then capped.
pub fn hub_board_snapshot(tasks: &[Value], zone: &dyn Zone) -> Value {
    let items: Vec<Value> = tasks
        .iter()
        .map(|t| {
            let category = board_category(t);
            let title = text(t, "title");
            let bare = trim(&title[mark(title, "cool{S}*down|fable").unwrap_or(0)..]);
            let result = one_space(text(t, "result").split('\n').next().unwrap_or(""));
            let result = head(trim(&result), 300);
            let size = match text(t, "size") {
                size @ ("small" | "big") => size,
                _ if category == "cooldown" => "small",
                _ => "big",
            };
            let mut members = Vec::new();
            let mut put = |key: &str, value: Option<Value>| {
                if let Some(value) = value {
                    members.push((key.to_string(), value));
                }
            };
            put("id", t.get("id").cloned());
            put("title", Some(Value::text(if bare.is_empty() { text(t, "id") } else { bare })));
            put("status", t.get("status").cloned());
            put("owner", t.get("owner").filter(|o| truthy(o)).cloned());
            put("size", Some(Value::text(size)));
            put("fable", (category == "fable").then_some(Value::Bool(true)));
            put("priority", t.get("priority").cloned());
            put("forKesher", t.get("forKesher").is_some_and(truthy).then_some(Value::Bool(true)));
            put("result", (!result.is_empty()).then(|| Value::text(result)));
            let at = parse_date(text(t, "updatedAt"), zone).filter(|at| at.is_finite()).unwrap_or(0.0);
            put("at", Some(Value::number(at)));
            Value::Obj(members)
        })
        .collect();
    fit_board(&items)
}

/// The shared task board.
pub trait Board {
    fn tasks(&mut self) -> Outcome<Vec<Value>>;
    /// `TaskBoard.change(by, changes)`.
    fn change(&mut self, by: &str, changes: &[Value]) -> Outcome;
}

/// `boardCommand`: `command` is the checked `{op, on?, text?}`; applied as the owner.
///
/// # Errors
/// The board could not be read or written.
pub fn board_command(board: &mut dyn Board, id: &str, command: &Value) -> Outcome<Reply> {
    let tasks = board.tasks()?;
    let Some(task) = tasks.iter().find(|t| text(t, "id") == id) else { return Ok(no(&format!("No task {id} on the board."))) };
    let change = |op: &str, more: Vec<(&str, Value)>| {
        let members = std::iter::once(("op", Value::text(op))).chain(more);
        Value::Obj(members.map(|(k, v)| (k.to_string(), v)).collect())
    };
    let finished = text(task, "status") == "done";
    let (change, reply) = match text(command, "op") {
        "reopen" => {
            if text(task, "status") == "open" {
                return Ok(no("It is open already."));
            }
            (change("reopen", vec![("id", Value::text(id))]), "Reopened.".to_string())
        }
        "raise" => {
            if finished {
                return Ok(no("It is done."));
            }
            let priority = task.get("priority").and_then(Value::as_f64).unwrap_or(f64::NAN);
            if priority <= 1.0 {
                return Ok(no("It is the highest priority already."));
            }
            let higher = Value::number((priority - 1.0).max(1.0));
            let reply = format!("Priority p{}.", higher.write());
            (change("edit", vec![("id", Value::text(id)), ("priority", higher)]), reply)
        }
        "for-kesher" => {
            if finished {
                return Ok(no("It is done."));
            }
            let on = command.get("on").is_some_and(truthy);
            let reply = if on { "Handed to the local model." } else { "Not for the local model any more." };
            (change("edit", vec![("id", Value::text(id)), ("forKesher", Value::Bool(on))]), reply.to_string())
        }
        "note" => {
            let note = head(text(command, "text"), BOARD_NOTE_CHARS);
            (change("note", vec![("text", Value::text(note)), ("task", Value::text(id))]), "Note added.".to_string())
        }
        _ => return Ok(no("Unknown board command.")),
    };
    board.change("roee", &[change])?;
    Ok(Reply { ok: true, text: reply })
}
