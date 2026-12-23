//! One tool call (session.ts `execute`, permissions.ts `decide`, `repairBrokenArguments`, `parallelStep`,
//! `failureKey`): the permission of the call, the approval card, the session's own tools, and the events.
//! The registry's tools run through [`ToolRunner`]; what needs the user or the registry's knowledge is [`Asker`].

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::api::{AgentMessage, Event, EventSink, ModelReply, ModelRequest, ModelTurn, Role, ToolCall, ToolOutput, ToolRunner};
use super::js::{found, head, len, pattern, tail, trim};
use super::routing::{Loaded, FIND_TOOLS_TOOL};
use super::budget::{open_tool_output, TOOL_OUTPUT_TOOL};
use super::shape::open_original;
use super::todo::{apply_todo, latest_todo, todo_reply};
use crate::json::{Value, Wire};

const MAX_OUTPUT: usize = 30_000;

/// How much the user is asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Before any change.
    Ask,
    /// Before commands.
    AutoEdit,
    /// Only before dangerous commands.
    Auto,
    /// Read only.
    Plan,
}

/// What the registry knows about one call.
#[derive(Debug, Clone, Default)]
pub struct CallInfo {
    /// `safe`, `read`, `write` or `exec`.
    pub risk: String,
    /// The command line it runs.
    pub command: Option<String>,
    /// Why that command is dangerous (safety.rs).
    pub danger: Option<String>,
    /// Why this call must be asked (the tool's `askFirst`, or a policy file).
    pub ask_first: Option<String>,
    /// Why it must be asked because of what the session has read (`taint_ask`); only for a call that would pass.
    pub taint: Option<String>,
    /// The card's preview; the arguments as JSON when absent. An error refuses the call.
    pub preview: Option<Result<String, String>>,
}

/// The user and the registry.
pub trait Asker {
    /// What is known about a call; `None` when there is no such tool.
    fn info(&self, call: &ToolCall) -> Option<CallInfo>;
    /// Waits for the answer to an `approval_request`: the decision (`allow`, `always`, `deny`, `expired`) and note.
    fn approve(&mut self, request: &Event) -> (String, String);
    /// Waits for the answer to a `question`.
    fn answer(&mut self, question: &Event) -> String;
}

/// Whether a call runs, is asked about, or is refused.
#[derive(Debug, Clone, PartialEq)]
pub enum Permission {
    /// Runs.
    Allow,
    /// Asked, with the reason.
    Ask(String),
    /// Refused, with the reason.
    Deny(String),
}

/// permissions.ts `decide`; `danger` is why the command is dangerous.
pub fn decide(mode: Mode, risk: &str, always_allowed: bool, danger: Option<&str>) -> Permission {
    if risk == "safe" || risk == "read" {
        return Permission::Allow;
    }
    if mode == Mode::Plan {
        return Permission::Deny("Plan mode: you may only read and look around. Put this step in your plan and finish with present_plan.".to_string());
    }
    if let Some(danger) = danger {
        return Permission::Ask(format!("This command {danger}, so it always needs your approval."));
    }
    if always_allowed {
        return Permission::Allow;
    }
    if risk == "write" {
        return if mode == Mode::Ask { Permission::Ask("The agent wants to change a file.".to_string()) } else { Permission::Allow };
    }
    if mode == Mode::Auto {
        Permission::Allow
    } else {
        Permission::Ask("The agent wants to run a command on your computer.".to_string())
    }
}

/// The start and end of a long output.
pub fn truncate(text: &str) -> String {
    let count = len(text);
    if count <= MAX_OUTPUT {
        return text.to_string();
    }
    let half = MAX_OUTPUT / 2;
    format!("{}\n\n… [{} characters cut] …\n\n{}", head(text, half), count - MAX_OUTPUT, tail(text, half))
}

/// `JSON.stringify(value, null, 2)`.
fn pretty(value: &Value, indent: usize) -> String {
    let pad = " ".repeat(indent + 2);
    let (open, close, items): (char, char, Vec<String>) = match value {
        Value::Arr(a) if !a.is_empty() => ('[', ']', a.iter().map(|v| pretty(v, indent + 2)).collect()),
        Value::Obj(o) if !o.is_empty() => ('{', '}', o.iter().map(|(k, v)| format!("{}: {}", Value::text(k).write(), pretty(v, indent + 2))).collect()),
        other => return other.write(),
    };
    format!("{open}\n{pad}{}\n{}{close}", items.join(&format!(",\n{pad}")), " ".repeat(indent))
}

/// The line that says a step failed, without what changes between tries.
pub fn failure_key(tool: &str, output: &str) -> Option<String> {
    static FAILED: OnceLock<RegexMatcher> = OnceLock::new();
    let failed = FAILED.get_or_init(|| pattern(r"{B}(error|failed|failure|cannot|could not|not found|no such|exception|denied|exit code [1-9]|exited with [1-9]|traceback){B}", true));
    let line = output.split('\n').map(trim).find(|l| !l.is_empty() && found(failed, l))?;
    // Quoted parts, places (`(1,2)`, `:3:4`) and numbers off.
    let mut unquoted = String::new();
    let mut rest = line;
    while let Some(c) = rest.chars().next() {
        let close = "\"'`".contains(c).then(|| rest[1..].find(c)).flatten();
        match close {
            Some(i) => {
                unquoted.push('…');
                rest = &rest[i + 2..];
            }
            None => {
                unquoted.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    let digits = |s: &str| s.bytes().take_while(u8::is_ascii_digit).count();
    let mut plain = String::new();
    let mut rest = unquoted.as_str();
    while let Some(c) = rest.chars().next() {
        let mut skip = 0;
        if c == '(' {
            let a = digits(&rest[1..]);
            if a > 0 && rest[1 + a..].starts_with(',') {
                let b = digits(&rest[2 + a..]);
                if b > 0 && rest[2 + a + b..].starts_with(')') {
                    skip = a + b + 3;
                }
            }
        } else if c == ':' && digits(&rest[1..]) > 0 {
            skip = 1 + digits(&rest[1..]);
            if rest[skip..].starts_with(':') && digits(&rest[skip + 1..]) > 0 {
                skip += 1 + digits(&rest[skip + 1..]);
            }
        }
        if skip > 0 {
            rest = &rest[skip..];
        } else if c.is_ascii_digit() {
            plain.push('#');
            rest = &rest[digits(rest)..];
        } else {
            plain.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    Some(format!("{tool}|{}", head(&plain, 160)))
}

/// How many of a step's calls may run side by side (0: one at a time). `plain` says a tool has no gate and no
/// `askFirst`.
pub fn parallel_step(calls: &[ToolCall], info: &dyn Fn(&ToolCall) -> Option<CallInfo>, limit: usize) -> usize {
    const READ_ONLY: &str = "read_file list_files search code_map find_symbol find_assets web_search web_fetch search_chats recent_chats read_chat";
    let read_only = |c: &ToolCall| {
        READ_ONLY.split(' ').any(|n| n == c.name)
            && c.arguments.get("_invalidJson").is_none()
            && info(c).is_some_and(|i| (i.risk == "read" || i.risk == "safe") && i.ask_first.is_none())
    };
    if calls.len() >= 2 && calls.iter().all(read_only) {
        limit.clamp(1, 8)
    } else {
        0
    }
}

/// A chat's state while it runs.
pub struct Chat<'a> {
    /// The mode.
    pub mode: Mode,
    /// Runs the registry's tools.
    pub tools: &'a mut dyn ToolRunner,
    /// The user and the registry.
    pub asker: &'a mut dyn Asker,
    /// Where events go.
    pub sink: &'a mut dyn EventSink,
    /// The time of an event (ISO).
    pub now: &'a dyn Fn() -> String,
    /// The saved events.
    pub events: Vec<Event>,
    /// The conversation.
    pub messages: Vec<AgentMessage>,
    /// Tools allowed for good.
    pub always_allowed: HashSet<String>,
    /// The loaded tools.
    pub loaded: Loaded,
    /// No one is there to answer.
    pub unattended: bool,
    /// The last thing the model said, shown with an approval.
    pub last_said: String,
    /// The same change or command for one message is refused the third time.
    pub repeats: HashMap<String, u32>,
    /// Pictures of the last tool result.
    pub images: Option<Vec<super::api::Image>>,
}

impl<'a> Chat<'a> {
    /// An empty chat.
    pub fn new(mode: Mode, tools: &'a mut dyn ToolRunner, asker: &'a mut dyn Asker, sink: &'a mut dyn EventSink, now: &'a dyn Fn() -> String) -> Chat<'a> {
        Chat { mode, tools, asker, sink, now, events: vec![], messages: vec![], always_allowed: HashSet::new(), loaded: Loaded::default(), unattended: false, last_said: String::new(), repeats: HashMap::new(), images: None }
    }

    /// Sends an event; a saved one gets the next number.
    pub fn push(&mut self, kind: &str, members: Vec<(&str, Value)>, persist: bool) -> Event {
        let seq = if persist { self.events.len() as u64 + 1 } else { 0 };
        let event = Event::new(kind, members.into_iter().map(|(k, v)| (k.to_string(), v)).collect(), seq, &(self.now)());
        if persist {
            self.events.push(event.clone());
        }
        self.sink.push(event.clone(), persist);
        event
    }

    /// A line in the chat.
    pub fn note(&mut self, text: &str) {
        self.push("note", vec![("text", Value::text(text))], true);
    }

    /// The status (only an error is saved).
    pub fn status(&mut self, status: &str, message: Option<&str>) {
        let mut members = vec![("status", Value::text(status))];
        members.extend(message.map(|m| ("message", Value::text(m))));
        self.push("status", members, status == "error");
    }

    fn result(&mut self, call: &ToolCall, ok: bool, output: &str, more: Vec<(&str, Value)>) {
        let mut members = vec![("callId", Value::text(&call.id)), ("name", Value::text(&call.name)), ("ok", Value::Bool(ok)), ("output", Value::text(output))];
        members.extend(more);
        self.push("tool_result", members, true);
    }

    fn fail(&mut self, call: &ToolCall, message: &str) -> String {
        self.result(call, false, message, vec![]);
        format!("Error: {message}")
    }

    fn done(&mut self, call: &ToolCall, ok: bool, output: &str) -> String {
        self.result(call, ok, output, vec![]);
        output.to_string()
    }

    /// Whether this file was already sent for this message.
    fn sent_already(&self, call: &ToolCall) -> bool {
        let since = self.events.iter().rev().find(|e| e.kind() == "user").map_or(0, Event::seq);
        let is = |e: &Event, key: &str, value: &str| e.get(key).and_then(Value::as_str) == Some(value);
        self.events.iter().any(|e| {
            e.kind() == "tool_call"
                && is(e, "name", "send_file")
                && !is(e, "callId", &call.id)
                && e.seq() > since
                && e.get("input") == Some(&call.arguments)
                && self.events.iter().any(|r| r.kind() == "tool_result" && r.get("callId") == e.get("callId") && r.get("ok") == Some(&Value::Bool(true)))
        })
    }

    fn question(&mut self, members: Vec<(&str, Value)>, id: &str) -> String {
        let asked = self.push("question", members, true);
        self.status("waiting", None);
        let answer = self.asker.answer(&asked);
        self.push("answer", vec![("questionId", Value::text(id)), ("text", Value::text(&answer))], true);
        self.status("running", None);
        answer
    }

    /// Runs one call and returns what the model is told.
    pub fn execute(&mut self, call: &ToolCall, registry: &[&str], stop: &AtomicBool) -> String {
        if call.name == "send_file" && self.sent_already(call) {
            return "Already sent to the chat in this message; nothing more to do for this file.".to_string();
        }
        self.push("tool_call", vec![("callId", Value::text(&call.id)), ("name", Value::text(&call.name)), ("input", call.arguments.clone())], true);
        if call.arguments.get("_invalidJson").and_then(Value::as_str).is_some() {
            return self.fail(call, "Your tool arguments were not valid JSON. Send them again as a JSON object.");
        }
        let text = |key: &str| call.arguments.get(key).and_then(Value::as_str).unwrap_or_default();
        match call.name.as_str() {
            "full_output" => {
                let number = |key: &str| call.arguments.get(key).and_then(Value::as_f64).unwrap_or(0.0);
                return match open_original(&self.messages, trim(text("id")), number("from"), number("tail_lines"), text("grep")) {
                    Ok(output) => {
                        self.result(call, true, &truncate(&output), vec![]);
                        output
                    }
                    Err(e) => self.fail(call, &e),
                };
            }
            TOOL_OUTPUT_TOOL => {
                let from = call.arguments.get("from").and_then(Value::as_f64).unwrap_or(0.0);
                return match open_tool_output(&self.messages, trim(text("id")), from) {
                    Ok(output) => {
                        self.result(call, true, &truncate(&output), vec![]);
                        output
                    }
                    Err(e) => self.fail(call, &e),
                };
            }
            "todo" => {
                return match apply_todo(&latest_todo(&self.events).unwrap_or_default(), &call.arguments) {
                    Ok(items) => {
                        self.push("todo", vec![("callId", Value::text(&call.id)), ("items", Value::Arr(items.clone()))], true);
                        let output = todo_reply(&items);
                        self.done(call, true, &output)
                    }
                    Err(e) => self.fail(call, &e),
                };
            }
            FIND_TOOLS_TOOL | "find_tools" => {
                let asked = match call.arguments.get("names") {
                    Some(Value::Arr(a)) => a.clone(),
                    other => other.cloned().into_iter().collect(),
                };
                let names: Vec<&str> = asked.iter().filter_map(Value::as_str).filter(|n| registry.contains(n)).collect();
                names.iter().for_each(|n| self.loaded.load(n));
                let output = if names.is_empty() { "None of those names is a tool; use names from the list.".to_string() } else { format!("Loaded: {}. Use them now.", names.join(", ")) };
                return self.done(call, !names.is_empty(), &output);
            }
            "ask_user" if self.unattended => return self.done(call, true, "No one is here to answer (this run is unattended): decide yourself, say what you chose and why, and go on."),
            "request_access" if self.unattended => return self.done(call, false, "Refused: this run is unattended, so only the project folder (and folders already shared with it) can be used. The repository's own copy of a file is inside the project folder: use that one."),
            "ask_user" => {
                // `questions` (several with options) is the caller's to check (`askItems`).
                let question = text("question").to_string();
                if trim(&question).is_empty() {
                    return self.fail(call, "ask_user needs a \"question\" (or \"questions\").");
                }
                let id = format!("q-{}", call.id);
                let mut members = vec![("questionId", Value::text(&id)), ("question", Value::text(&question))];
                if let Some(Value::Arr(options)) = call.arguments.get("options") {
                    let options: Vec<Value> = options.iter().filter(|o| o.as_str().is_some()).cloned().collect();
                    if !options.is_empty() {
                        members.push(("options", Value::Arr(options)));
                    }
                }
                let answer = self.question(members, &id);
                return self.done(call, true, &answer);
            }
            "present_plan" => {
                let plan = trim(text("plan")).to_string();
                if plan.is_empty() {
                    return self.fail(call, "present_plan needs a \"plan\".");
                }
                self.push("plan", vec![("callId", Value::text(&call.id)), ("text", Value::text(&plan))], true);
                self.result(call, true, "Shown to the user.", vec![]);
                return "The plan is shown to the user. Stop now: reply with one short sentence and wait. They will approve it (then you carry it out) or ask for changes.".to_string();
            }
            _ => {}
        }
        let Some(info) = self.asker.info(call) else {
            let why = format!("There is no tool called \"{}\". Do not call it again: use one of your tools, or answer in words.", call.name);
            return self.fail(call, &why);
        };
        if info.risk == "exec" || info.risk == "write" {
            let count = self.repeats.entry(format!("{} {}", call.name, call.arguments.write())).or_insert(0);
            *count += 1;
            if *count > 2 {
                let why = format!("You already ran {} with exactly these arguments twice for this message. Do not repeat it: tell the user what happened and what you need, or try something different.", call.name);
                return self.fail(call, &why);
            }
        }
        let always = self.always_allowed.contains(&call.name);
        let mut verdict = decide(self.mode, &info.risk, always, info.danger.as_deref());
        if let Some(why) = info.ask_first.as_ref().filter(|_| !matches!(verdict, Permission::Deny(_))) {
            verdict = Permission::Ask(why.clone());
        }
        let taint = info.taint.clone().filter(|_| verdict == Permission::Allow);
        if let Some(why) = &taint {
            verdict = Permission::Ask(why.clone());
        }
        match verdict {
            Permission::Deny(why) => return self.fail(call, &why),
            Permission::Ask(reason) => {
                let preview = match info.preview.clone().unwrap_or_else(|| Ok(pretty(&call.arguments, 0))) {
                    Ok(p) => p,
                    Err(e) => return self.fail(call, &e),
                };
                let no_always = info.ask_first.is_some() || taint.is_some() || info.danger.is_some();
                let given = trim(text("purpose"));
                let purpose = head(if given.is_empty() { &self.last_said } else { given }, 400).to_string();
                let id = format!("a-{}", call.id);
                let mut members = vec![("requestId", Value::text(&id)), ("callId", Value::text(&call.id)), ("name", Value::text(&call.name)), ("input", call.arguments.clone()), ("preview", Value::text(preview)), ("reason", Value::text(reason))];
                if !purpose.is_empty() {
                    members.push(("purpose", Value::text(purpose)));
                }
                if no_always {
                    members.push(("noAlways", Value::Bool(true)));
                }
                let request = self.push("approval_request", members, true);
                self.status("waiting", None);
                let (answered, feedback) = self.asker.approve(&request);
                let decision = if answered == "always" && no_always { "allow" } else { answered.as_str() };
                let mut members = vec![("requestId", Value::text(&id)), ("decision", Value::text(decision))];
                if !feedback.is_empty() {
                    members.push(("feedback", Value::text(&feedback)));
                }
                self.push("approval_result", members, true);
                if decision == "deny" || decision == "expired" {
                    let note = if feedback.is_empty() { String::new() } else { format!(" Their note: {feedback}") };
                    self.result(call, false, "Denied by you.", vec![]);
                    if !stop.load(Ordering::Relaxed) {
                        self.status("running", None);
                    }
                    return format!("The user denied this action.{note} Do not retry it unchanged; ask or try another way.");
                }
                if decision == "always" {
                    self.always_allowed.insert(call.name.clone());
                }
                self.status("running", None);
            }
            Permission::Allow => {}
        }
        match self.tools.run(call, stop) {
            Ok(out) => {
                let output = truncate(&out.output);
                let more = extras(&out);
                self.images = out.images.clone().filter(|i| !i.is_empty());
                self.result(call, true, &output, more);
                output
            }
            Err(e) => self.fail(call, &e),
        }
    }

    /// Asks again for calls whose arguments were not JSON, with the tool's schema.
    pub fn repair_arguments(&mut self, mut reply: ModelReply, conversation: &[AgentMessage], model: &mut dyn ModelTurn, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> ModelReply {
        let broken = |c: &ToolCall| c.arguments.get("_invalidJson").and_then(Value::as_str).is_some();
        for i in 0..reply.tool_calls.len() {
            if !broken(&reply.tool_calls[i]) || stop.load(Ordering::Relaxed) {
                continue;
            }
            let name = reply.tool_calls[i].name.clone();
            let specs = self.tools.specs();
            let spec = specs.iter().find(|s| s.name == name);
            let mut messages = conversation.to_vec();
            messages.push(user(format!("[KesherAI] Your last tool call ({name}) was not valid JSON. Send it again with valid JSON arguments.")));
            let schema = if spec.is_some() { " with the tool's JSON schema" } else { "" };
            self.note(&format!("The model's call to {name} had broken JSON arguments; KesherAI asked for it again{schema}."));
            let json_schema = spec.map(|s| super::api::JsonSchema { name: name.clone(), schema: s.input_schema.to_value() });
            let request = ModelRequest { messages, tools: specs.clone(), max_tokens: None, json_schema, thinking_budget: None, temperature: None };
            if let Ok(again) = model.turn(&request, stop, on_text) {
                if let Some(fixed) = again.tool_calls.into_iter().find(|c| c.name == name && !broken(c)) {
                    reply.tool_calls[i].arguments = fixed.arguments;
                }
            }
        }
        reply
    }
}

/// The members of a `tool_result` beyond the output.
fn extras(out: &ToolOutput) -> Vec<(&'static str, Value)> {
    let wire = out.to_value();
    ["diff", "assetIds", "videoIds", "audioIds", "promptUsed", "files", "cards"]
        .into_iter()
        .filter_map(|key| wire.get(key).filter(|v| !matches!(v, Value::Arr(a) if a.is_empty()) && v.as_str() != Some("")).map(|v| (key, v.clone())))
        .collect()
}

/// A message in the user's role.
pub(crate) fn user(content: String) -> AgentMessage {
    AgentMessage { role: Role::User, content, tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }
}
