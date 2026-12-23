//! The run loop (session.ts `run`, `recoverBrokenFormat`, `injectSteers`, `stop`): model turns, retries, broken
//! formats, steering, the follow-ups before stopping, tool calls and repeated failures.
//! Not here: plugin hooks, a team's planner and reviewer, the gate, translation and polish.

use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::api::{AgentMessage, ModelReply, ModelRequest, ModelTurn, Role, ToolSpec};
use super::execute::{failure_key, user, Chat};
use super::finish::{unfinished, verification_of_run};
use super::js::{found, pattern, trim};
use super::shape::shape_follow_up;
use super::text::without_notes;
use crate::json::Value;

const EMPTY_ANSWER_NUDGE: &str = "[KesherAI] Your last reply was empty: nothing visible and no tool call (only thinking, or nothing). Answer the user now in visible text, or make the tool call you need.";
const STEER_PREFIX: &str = "[KesherAI] The user wrote this while you were working. Take it into account from now on (it may change what to do next):\n";

/// The limits of one run.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Model turns at most (60).
    pub max_steps: usize,
    /// The last step has no tools: a helper's report.
    pub final_step_report: bool,
    /// Short answers on: the most lines of an answer.
    pub short_answers: Option<usize>,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits { max_steps: 60, final_step_report: false, short_answers: None }
    }
}

struct Turns<'m> {
    model: &'m mut dyn ModelTurn,
    tools_unsupported: bool,
    turn: u32,
}

fn request(messages: Vec<AgentMessage>, tools: Vec<ToolSpec>) -> ModelRequest {
    ModelRequest { messages, tools, max_tokens: None, json_schema: None, thinking_budget: None, temperature: None }
}

/// Whether a server's error says it could not read the model's tool call.
fn broken_format(error: &str) -> bool {
    static BROKEN: OnceLock<RegexMatcher> = OnceLock::new();
    found(BROKEN.get_or_init(|| pattern(r"does not match the expected [0-9A-Za-z_-]+ format|failed to parse (the )?(tool call|model output)", true)), error)
}

impl Turns<'_> {
    fn ask(&mut self, chat: &mut Chat, messages: Vec<AgentMessage>, tools: Vec<ToolSpec>, stop: &AtomicBool) -> Result<ModelReply, String> {
        let turn = self.turn;
        let mut said = Vec::new();
        let reply = self.model.turn(&request(messages, tools), stop, &mut |t| said.push(t.to_string()));
        // The sink is the chat's: the pieces go out when the turn ends (a live caller streams from its model).
        for text in said {
            chat.push("assistant_delta", vec![("turn", Value::number(f64::from(turn))), ("text", Value::text(text))], false);
        }
        reply
    }

    /// One step's answer, with the retries.
    fn step(&mut self, chat: &mut Chat, conversation: &[AgentMessage], last: bool, stop: &AtomicBool) -> Result<ModelReply, String> {
        let tools = if last || self.tools_unsupported { vec![] } else { chat.tools.specs() };
        let error = match self.ask(chat, conversation.to_vec(), tools, stop) {
            Ok(reply) => return Ok(reply),
            Err(e) => e,
        };
        if stop.load(Ordering::Relaxed) {
            return Err(error);
        }
        if broken_format(&error) {
            chat.note("The model wrote a step in a broken format; KesherAI asked it again.");
            let tools = chat.tools.specs();
            match self.ask(chat, conversation.to_vec(), tools, stop) {
                Ok(reply) => return Ok(reply),
                Err(again) if !broken_format(&again) || stop.load(Ordering::Relaxed) => return Err(again),
                Err(_) => {}
            }
            chat.note("It broke again, so it answers from what it already found, without more steps.");
            let mut plain = conversation.to_vec();
            plain.push(user("[KesherAI] Your last reply could not be read (a tool call in a broken format). Do not call tools now: answer the user in plain text from what you already found.".to_string()));
            return self.ask(chat, plain, vec![], stop);
        }
        let lower = error.to_lowercase();
        if !self.tools_unsupported && (lower.contains("tool") || lower.contains("function")) {
            self.tools_unsupported = true;
            chat.note("This model does not support tools, so it will answer without them (no files, commands or images).");
            return self.ask(chat, conversation.to_vec(), vec![], stop);
        }
        Err(error)
    }
}

/// Runs the chat until the model answers, the steps run out or it is stopped. The user's message is already in
/// `chat.messages` and its `user` event pushed; `steers` hands over what the user wrote meanwhile.
pub fn run(chat: &mut Chat, model: &mut dyn ModelTurn, registry: &[&str], limits: Limits, steers: &mut dyn FnMut() -> Vec<String>, stop: &AtomicBool) {
    chat.status("running", None);
    match steps(chat, model, registry, limits, steers, stop) {
        Ok(()) => chat.status("idle", None),
        Err(_) if stop.load(Ordering::Relaxed) => {
            chat.note("Stopped.");
            chat.status("idle", None);
        }
        Err(e) => chat.status("error", Some(&e)),
    }
}

fn last_asked(messages: &[AgentMessage]) -> String {
    let asked = messages.iter().rev().find(|m| m.role == Role::User && !m.content.starts_with("[KesherAI]"));
    asked.map_or_else(String::new, |m| without_notes(&m.content))
}

fn steps(chat: &mut Chat, model: &mut dyn ModelTurn, registry: &[&str], limits: Limits, steers: &mut dyn FnMut() -> Vec<String>, stop: &AtomicBool) -> Result<(), String> {
    let stopped = || stop.load(Ordering::Relaxed);
    let mut turns = Turns { model, tools_unsupported: false, turn: 0 };
    let (mut nudges, mut cut_nudged, mut reshaped, mut empty_asked) = (0, false, false, false);
    let mut nudged = BTreeSet::new();
    let mut failures: HashMap<String, u32> = HashMap::new();
    for step in 0..limits.max_steps {
        if stopped() {
            return Err("Stopped.".to_string());
        }
        turns.turn += 1;
        if step > 0 {
            let steered = steers();
            if !steered.is_empty() {
                for text in &steered {
                    chat.push("user", vec![("text", Value::text(text)), ("steered", Value::Bool(true))], true);
                }
                chat.messages.push(user(format!("{STEER_PREFIX}{}", steered.join("\n\n"))));
            }
        }
        let last_step = limits.final_step_report && step == limits.max_steps - 1;
        if last_step {
            chat.messages.push(user("[KesherAI] This is your last step: no more tools. Write your report now, from what you found.".to_string()));
        }
        let conversation = chat.messages.clone();
        let reply = turns.step(chat, &conversation, last_step, stop)?;
        let turn = turns.turn;
        let reply = chat.repair_arguments(reply, &conversation, turns.model, stop, &mut |_| {});
        if reply.truncated == Some(true) && !cut_nudged && !stopped() {
            cut_nudged = true;
            chat.note("The model ran out of room while thinking; it was asked to answer briefly.");
            if !trim(&reply.text).is_empty() {
                chat.messages.push(AgentMessage { role: Role::Assistant, ..user(reply.text.clone()) });
            }
            chat.messages.push(user("[KesherAI] You ran out of room while thinking. Do not think any more: answer briefly now, or make the next tool call with short arguments.".to_string()));
            continue;
        }
        let calls = reply.tool_calls.clone();
        if trim(&reply.text).is_empty() && calls.is_empty() && !stopped() {
            if !empty_asked {
                empty_asked = true;
                chat.note("The model returned an empty answer; it was asked again.");
                chat.messages.push(user(EMPTY_ANSWER_NUDGE.to_string()));
                continue;
            }
            chat.note("The model returned an empty answer — try again.");
            return Ok(());
        }
        if !reply.text.is_empty() {
            let mut members = vec![("turn", Value::number(f64::from(turn))), ("text", Value::text(&reply.text))];
            if let Some(check) = calls.is_empty().then(|| verification_of_run(&chat.events)).flatten() {
                members.push(("verification", Value::text(check.verification)));
                members.extend(check.tail.map(|t| ("tail", Value::text(t))));
            }
            chat.push("assistant", members, true);
        }
        chat.last_said = trim(&reply.text).to_string();
        chat.messages.push(AgentMessage { role: Role::Assistant, tool_calls: (!calls.is_empty()).then(|| calls.clone()), ..user(reply.text.clone()) });
        if calls.is_empty() {
            let has = |name: &str| registry.contains(&name);
            if let Some(nudge) = (nudges < 3).then(|| unfinished(&chat.events, &reply.text, turns.tools_unsupported, &has, &mut nudged)).flatten() {
                nudges += 1;
                chat.note(&nudge.note);
                chat.messages.push(user(nudge.message));
                continue;
            }
            if let Some(max) = limits.short_answers.filter(|_| !reshaped && !stopped()) {
                if let Some((kind, message)) = shape_follow_up(&reply.text, &last_asked(&chat.messages), max) {
                    reshaped = true;
                    chat.note(if kind == "hebrew" { "The answer was not in Hebrew: asked to rewrite it once." } else { "The answer was long and listed its steps: asked to shorten it once." });
                    chat.messages.push(user(message.to_string()));
                    continue;
                }
            }
            return Ok(());
        }
        for call in &calls {
            chat.images = None;
            let output = chat.execute(call, registry, stop);
            let images = chat.images.take();
            if images.is_some() {
                chat.messages.iter_mut().for_each(|m| m.images = None);
            }
            chat.messages.push(AgentMessage { role: Role::Tool, tool_call_id: Some(call.id.clone()), tool_name: Some(call.name.clone()), images, ..user(output.clone()) });
            if let Some(key) = failure_key(&call.name, &output) {
                let why = key.split('|').nth(1).unwrap_or_default().to_string();
                let n = failures.entry(key).or_insert(0);
                *n += 1;
                if *n == 3 {
                    chat.note("The same step failed the same way three times: the agent was told to change course.");
                    chat.messages.push(user(format!("[KesherAI] {} has now failed the same way three times ({why}). Do not run it again unchanged. Read the error, check what you assumed (open the file, list the folder, look up the API), then try a different approach, or tell the user what blocks you.", call.name)));
                }
            }
        }
    }
    chat.note(&format!("Stopped after {} steps. Send a message to let it continue.", limits.max_steps));
    Ok(())
}
