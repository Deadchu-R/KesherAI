//! One run of a hosted chat: the agent loop ([`crate::agent::run`]) over ports. The model and the tools are given; the
//! events and the answers to cards go through [`RunPort`], so this knows nothing of where a chat is kept.

use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::agent::api::{AgentMessage, Event, EventSink, ModelReply, ModelRequest, ModelTurn, ToolCall, ToolOutput, ToolRunner, ToolSpec};
use crate::agent::execute::{Asker, CallInfo, Chat, Mode};
use crate::agent::run::{run_with, Limits, Options};
use crate::agent::safety::Taint;
use crate::agent::usage::Meter;
use crate::json::Value;

/// The model of a hosted chat, asked from any run.
pub trait ChatModel: Send + Sync {
    /// One model call: the messages and tools in, text and tool calls out; it ends with an error once `stop` is set.
    fn turn(&self, request: &ModelRequest, stop: &AtomicBool) -> Result<ModelReply, String>;
    /// [`ChatModel::turn`] with the text handed over as it is written. A model that does not stream hands it over
    /// when the answer is whole.
    fn turn_streaming(&self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let reply = self.turn(request, stop)?;
        on_text(&reply.text);
        Ok(reply)
    }
    /// The model of one chat, from its record (`modelId`, `thinking` and the rest); `None` when this one serves every
    /// chat.
    fn for_chat(&self, _record: &Value) -> Option<std::sync::Arc<dyn ChatModel>> {
        None
    }
}

/// The tools of one run.
pub trait RunTools: Send {
    /// The tools offered.
    fn specs(&self) -> Vec<ToolSpec>;
    /// What is known about a call; `None` when there is no such tool.
    fn info(&self, call: &ToolCall) -> Option<CallInfo>;
    /// Runs a call that was allowed.
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String>;
    /// The `receipt` members for the files this run changed; `None` when it changed none.
    fn receipt(&mut self) -> Option<Vec<(String, Value)>>;
    /// Whether a change, a command or a web request runs without a card only once [`RunPort::cleared`] says so, even
    /// where the chat's mode or a saved rule allows it. No default: each set of tools says.
    fn asks_every_change(&self) -> bool;
}

/// The chat as a run sees it.
pub trait RunPort {
    /// Takes an event of the run.
    fn event(&self, event: Event, persist: bool);
    /// Waits for the answer to the card of this `approval_request`: the decision and the note.
    fn approval(&self, request: &str) -> (String, String);
    /// Waits for the answer to a `question`.
    fn answer(&self, question: &str) -> String;
    /// Takes the queued steering messages, between two steps.
    fn steers(&self) -> Vec<String>;
    /// Whether a saved rule allows this call without a card. A dangerous or insisted-on step is asked anyway.
    fn allowed(&self, _call: &ToolCall, _scope: Option<&str>) -> bool {
        false
    }
    /// Whether a call the mode or a rule allows may run without a card right now: who can run the checks kesherd
    /// cannot (plugin hooks, a task's limits) ran them again for it. `false` keeps the card.
    fn cleared(&self, _call: &ToolCall) -> bool {
        false
    }
    /// The chat's permission mode now, as its record names it.
    fn mode(&self) -> Option<String> {
        None
    }
}

/// What a run starts from.
pub struct RunStart {
    /// The permission mode, as the chat's record names it.
    pub mode: String,
    /// The conversation, ending with the message to answer.
    pub messages: Vec<AgentMessage>,
    /// The chat's saved events.
    pub events: Vec<Event>,
    /// The model turns the chat had before this run.
    pub turns: u32,
    /// The time of an event (ISO).
    pub now: fn() -> String,
    /// The chat's folder.
    pub workspace: Option<PathBuf>,
    /// What the chat has read so far.
    pub taint: Taint,
}

/// What a run leaves.
pub struct RunEnd {
    /// The conversation as the model now holds it.
    pub messages: Vec<AgentMessage>,
    /// The model turns the chat has had.
    pub turns: u32,
    /// What the chat has read by now.
    pub taint: Taint,
}

/// Anything not named asks before each change, the most careful mode that can still do one.
fn mode_of(name: &str) -> Mode {
    match name {
        "plan" => Mode::Plan,
        "auto-edit" => Mode::AutoEdit,
        "auto" => Mode::Auto,
        _ => Mode::Ask,
    }
}

struct Model<'a>(&'a dyn ChatModel);

impl ModelTurn for Model<'_> {
    fn turn(&mut self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let reply = self.0.turn_streaming(request, stop, &mut |text| {
            if !stop.load(Ordering::Relaxed) {
                on_text(text);
            }
        });
        // An answer that arrives after Stop is not used, nor are its tool calls.
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped.".to_string());
        }
        reply
    }
}

struct Tools<'a>(&'a RefCell<Box<dyn RunTools>>);

impl ToolRunner for Tools<'_> {
    fn specs(&self) -> Vec<ToolSpec> {
        self.0.borrow().specs()
    }
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped.".to_string());
        }
        self.0.borrow_mut().run(call, stop)
    }
}

struct Cards<'a>(&'a RefCell<Box<dyn RunTools>>, &'a dyn RunPort);

impl Asker for Cards<'_> {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        self.0.borrow().info(call)
    }
    fn approve(&mut self, request: &Event) -> (String, String) {
        self.1.approval(request.get("requestId").and_then(Value::as_str).unwrap_or_default())
    }
    fn stored_always(&self, call: &ToolCall, scope: Option<&str>) -> bool {
        self.1.allowed(call, scope)
    }
    fn answer(&mut self, question: &Event) -> String {
        self.1.answer(question.get("questionId").and_then(Value::as_str).unwrap_or_default())
    }
    fn mode_now(&self) -> Option<Mode> {
        self.1.mode().map(|name| mode_of(&name))
    }
    fn hold(&mut self, call: &ToolCall, risk: &str) -> Option<String> {
        if !self.0.borrow().asks_every_change() {
            return None;
        }
        let why = match risk {
            "write" => "The agent wants to change a file.",
            "exec" => "The agent wants to run a command on your computer.",
            _ if matches!(call.name.as_str(), "web_search" | "web_fetch") => "The agent wants to read from the web.",
            _ => return None,
        };
        (!self.1.cleared(call)).then(|| why.to_string())
    }
}

struct Sink<'a>(&'a dyn RunPort);

impl EventSink for Sink<'_> {
    fn push(&mut self, event: Event, persist: bool) {
        self.0.event(event, persist);
    }
}

/// Runs the loop until the model has answered, failed or was stopped.
pub fn run_chat(start: RunStart, model: &dyn ChatModel, tools: Box<dyn RunTools>, port: &dyn RunPort, stop: &AtomicBool) -> RunEnd {
    let mode = mode_of(&start.mode);
    let tools = RefCell::new(tools);
    let registry: Vec<String> = tools.borrow().specs().into_iter().map(|s| s.name).collect();
    let registry: Vec<&str> = registry.iter().map(String::as_str).collect();
    let (mut runner, mut cards, mut sink) = (Tools(&tools), Cards(&tools, port), Sink(port));
    let now = start.now;
    let mut chat = Chat::new(mode, &mut runner, &mut cards, &mut sink, &now);
    (chat.messages, chat.events) = (start.messages, start.events);
    // A call that would pass is asked after the chat read what others wrote.
    (chat.guards.taint_guard, chat.guards.taint, chat.guards.roots.workspace) = (true, start.taint, start.workspace);
    // With a meter each model call saves a `usage` event, as session.ts does.
    let mut meter = Meter::default();
    let mut turns = start.turns;
    let options = Options { meter: Some(&mut meter), turns: Some(&mut turns), ..Options::default() };
    run_with(&mut chat, &mut Model(model), &registry, Limits::default(), options, &mut || port.steers(), stop);
    let (messages, taint) = (std::mem::take(&mut chat.messages), chat.guards.taint);
    if let Some(receipt) = tools.borrow_mut().receipt() {
        port.event(Event::new("receipt", receipt, 0, &now()), true);
    }
    RunEnd { messages, turns, taint }
}
