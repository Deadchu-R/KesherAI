//! The run loop (session.ts `run`, `recoverBrokenFormat`, `injectSteers`, `stop`): model turns, retries, broken
//! formats, steering, the follow-ups before stopping, tool calls and repeated failures.
//! Not here: plugin hooks, a team's planner and reviewer, translation and polish.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use grep_regex::RegexMatcher;

use super::api::{AgentMessage, ModelReply, ModelRequest, ModelTurn, Role, ToolCall, ToolSpec};
use super::execute::{failure_key, user, Chat};
use super::finish::{unfinished, verification_of_run};
use super::fit::{fit_context, Settings};
use super::js::{found, pattern, trim};
use super::routing::ask_gate;
use super::shape::{clean_said, finish_follow_up, needs_say_first, shape_follow_up, Finish};
use super::text::without_notes;
use super::todo::{latest_todo, todo_open_line, todo_open_nudge};
use super::usage::{size_of, Call, Meter};
use crate::json::{Value, Wire};
use crate::providers::openai_stream::THINKING_BUDGET_MESSAGE;

const CUT_OFF_NOTE: &str = "The model ran out of room while thinking; it was asked to answer briefly.";
const CUT_OFF_NUDGE: &str = "[KesherAI] You ran out of room while thinking. Do not think any more: answer briefly now, or make the next tool call with short arguments.";
const EMPTY_ANSWER_NUDGE: &str = "[KesherAI] Your last reply was empty: nothing visible and no tool call (only thinking, or nothing). Answer the user now in visible text, or make the tool call you need.";
const SAY_FIRST_STEPS_NUDGE: &str = "[KesherAI] Start again: write one short sentence saying what you are about to do (in the user's language), then make the tool call. For this job with several steps, the first call is todo with the whole list.";
const SAY_ONLY_NUDGE: &str = "[KesherAI] Before you make the tool call, write ONE short sentence saying what you are about to do (in the user's language, e.g. \"I'll read notes.txt.\"). Only that sentence: no tool call, no list.";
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

/// The most steps of a run the gate's model answers.
pub const GATE_MAX_STEPS: usize = 4;

/// The gate: a small model that answers light turns with its own few tools.
pub struct Gate<'a> {
    /// The small model.
    pub model: &'a mut dyn ModelTurn,
    /// Its id.
    pub model_id: &'a str,
    /// The tools it may call.
    pub tools: HashSet<String>,
}

/// An app that owns the chat while this loop drives the model (`crate::turns`): it keeps the conversation and events,
/// fits the context, and runs every tool call itself, with its own permission rules, approvals and taint.
pub trait Host {
    /// Before a model call: hands over what the loop added, takes the app's conversation and events into `chat`, and
    /// answers what to send.
    fn step(&mut self, chat: &mut Chat, last: bool) -> Result<Vec<AgentMessage>, String>;
    /// One model call ended: its answer and how long the first word and the writing took. `extra`: the asked-for
    /// sentence, not a step's own answer.
    fn replied(&mut self, reply: &ModelReply, timing: Option<(u64, u64)>, extra: bool);
    /// Before a second model call for the same step (the asked-for sentence): the app waits for the engine as it does
    /// before any call. `false`: the call is left out.
    fn again(&mut self) -> Result<bool, String>;
    /// Runs these calls in the app, which keeps their results.
    fn tools(&mut self, chat: &mut Chat, calls: &[ToolCall]) -> Result<(), String>;
    /// The loop loaded a tool by name.
    fn load(&mut self, name: &str);
    /// The request asks for several steps (turn-shape.ts `asksManySteps`, judged by the app).
    fn many_steps(&self) -> bool;
}

/// What a run has beyond its limits; everything is off by default.
#[derive(Default)]
pub struct Options<'a> {
    /// The chat's numbers: with it, each model call pushes a `usage` event.
    pub meter: Option<&'a mut Meter>,
    /// The chat's model id.
    pub model_id: &'a str,
    /// With it, what is sent is fitted to the window, and a too-long request is shortened and sent again.
    pub context: Option<Settings<'a>>,
    /// The gate for this message.
    pub gate: Option<Gate<'a>>,
    /// Made files are asked to be sent (`sendMadeFiles`).
    pub send_files: bool,
    /// The app that owns the chat; unset: the loop runs the tools itself.
    pub host: Option<&'a mut dyn Host>,
    /// The model turns the chat had before; counted on, so turn numbers do not start again.
    pub turns: Option<&'a mut u32>,
}

/// Whether a server says the request was too long; `again` leaves out the vaguest wording, as the second try does.
fn too_long(error: &str, again: bool) -> bool {
    static FIRST: OnceLock<RegexMatcher> = OnceLock::new();
    static NEXT: OnceLock<RegexMatcher> = OnceLock::new();
    let request = r"request \([0-9]+ tokens\) exceeds the available context size \([0-9]+ tokens\)|context (?:size|length|window) (?:has been |was )?exceeded";
    let matcher = if again {
        NEXT.get_or_init(|| pattern(request, true))
    } else {
        FIRST.get_or_init(|| pattern(&format!(r"{request}|exceeds? (?:the )?(?:maximum )?context (?:length|size|window)"), true))
    };
    found(matcher, error)
}

/// The number after `before` and in front of " tokens)", as the server wrote it (0: none).
fn tokens_after(error: &str, before: &str) -> f64 {
    let lower = error.to_ascii_lowercase();
    let Some(at) = lower.find(before) else { return 0.0 };
    let rest = &lower[at + before.len()..];
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if rest[digits..].starts_with(" tokens)") {
        rest[..digits].parse().unwrap_or(0.0)
    } else {
        0.0
    }
}

struct Turns<'m> {
    model: &'m mut dyn ModelTurn,
    tools_unsupported: bool,
    /// The model has called a tool: a later error naming tools is a failure, not a model without them.
    tools_worked: bool,
    turn: u32,
    first_at: Option<Instant>,
}

fn request(messages: Vec<AgentMessage>, tools: Vec<ToolSpec>) -> ModelRequest {
    ModelRequest { messages, tools, max_tokens: None, json_schema: None, thinking_budget: None, temperature: None }
}

/// Whether a server's error says it could not read the model's tool call.
/// Nine letters and digits for `seed`, the strictest form a provider asks for. It only has to differ from the other
/// ids of the conversation, so no randomness is needed.
fn call_id(seed: u64) -> String {
    const ABC: &[u8; 62] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    // splitmix64
    let mut x = seed.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^= x >> 31;
    (0..9)
        .map(|_| {
            let c = ABC[(x % 62) as usize];
            x /= 62;
            char::from(c)
        })
        .collect()
}

/// A new id for every call whose id the conversation already used (`uniqueCallIds`, call-ids.ts): some servers number
/// each answer's calls from `call_0`, and a repeated id hid results the model still needed.
fn unique_call_ids(messages: &[AgentMessage], mut calls: Vec<ToolCall>) -> Vec<ToolCall> {
    if calls.is_empty() {
        return calls;
    }
    let asked = messages.iter().flat_map(|m| m.tool_calls.iter().flatten().map(|c| c.id.as_str()));
    let mut used: HashSet<String> = asked.chain(messages.iter().filter_map(|m| m.tool_call_id.as_deref())).map(str::to_string).collect();
    let mut seed = used.len() as u64;
    for call in &mut calls {
        while used.contains(&call.id) {
            call.id = call_id(seed);
            seed += 1;
        }
        used.insert(call.id.clone());
    }
    calls
}

fn broken_format(error: &str) -> bool {
    static BROKEN: OnceLock<RegexMatcher> = OnceLock::new();
    found(BROKEN.get_or_init(|| pattern(r"does not match the expected [0-9A-Za-z_-]+ format|failed to parse (the )?(tool call|model output)", true)), error)
}

impl Turns<'_> {
    fn ask(&mut self, chat: &mut Chat, messages: Vec<AgentMessage>, tools: Vec<ToolSpec>, stop: &AtomicBool) -> Result<ModelReply, String> {
        let turn = self.turn;
        let mut said = Vec::new();
        let first_at = &mut self.first_at;
        let reply = self.model.turn(&request(messages, tools), stop, &mut |t| {
            first_at.get_or_insert_with(Instant::now);
            said.push(t.to_string());
        });
        // The sink is the chat's: the pieces go out when the turn ends (a live caller streams from its model).
        for text in said {
            chat.push("assistant_delta", vec![("turn", Value::number(f64::from(turn))), ("text", Value::text(text))], false);
        }
        reply
    }

    /// One step's answer, with the retries.
    fn step(&mut self, chat: &mut Chat, options: &mut Options, conversation: &[AgentMessage], last: bool, rewrite: bool, stop: &AtomicBool) -> Result<ModelReply, String> {
        let tools = if last || self.tools_unsupported { vec![] } else { chat.tools.specs() };
        let error = match self.ask(chat, conversation.to_vec(), tools, stop) {
            Ok(reply) => return Ok(reply),
            Err(e) => e,
        };
        if stop.load(Ordering::Relaxed) {
            return Err(error);
        }
        if options.context.is_some_and(|c| c.context_tokens > 2000.0) && too_long(&error, false) {
            return shorter(chat, self, options, error, conversation, rewrite, stop);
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
        if !self.tools_unsupported && !self.tools_worked && (lower.contains("tool") || lower.contains("function")) {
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
    run_with(chat, model, registry, limits, Options::default(), steers, stop);
}

/// [`run`] with usage events, context fitting and the gate.
pub fn run_with(chat: &mut Chat, model: &mut dyn ModelTurn, registry: &[&str], limits: Limits, mut options: Options, steers: &mut dyn FnMut() -> Vec<String>, stop: &AtomicBool) {
    chat.status("running", None);
    chat.guards.memo.new_message();
    match steps(chat, model, registry, limits, &mut options, steers, stop) {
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

/// The conversation for this step, and the characters the budget left out of it.
fn fitted(chat: &mut Chat, model: &mut dyn ModelTurn, options: &Options, specs: &[ToolSpec], rewrite: bool, stop: &AtomicBool) -> (Vec<AgentMessage>, usize) {
    let Some(mut settings) = options.context else {
        chat.guards.sent_in_full = chat.messages.iter().filter_map(|m| m.tool_call_id.clone()).collect();
        return (chat.messages.clone(), 0);
    };
    settings.rewrite_step = rewrite;
    if let Some(meter) = &options.meter {
        settings.chars_per_token = meter.chars_per_token;
    }
    let fit = fit_context(&settings, &chat.messages, &chat.events, specs, None, model, stop);
    if let Some((up_to, summary)) = fit.compacted {
        chat.push("compacted", vec![("upTo", Value::number(up_to as f64)), ("summary", Value::Str(summary))], true);
    }
    chat.guards.sent_in_full = fit.sent_in_full;
    (fit.messages, fit.pruned_chars)
}

fn record(chat: &mut Chat, options: &mut Options, call: Call, sent: &[AgentMessage], reply: &ModelReply, specs: &[ToolSpec]) {
    let window = options.context.map_or(0, |c| c.context_tokens as u64);
    let own_model = call.model_id == options.model_id;
    let Some(meter) = options.meter.as_deref_mut() else { return };
    let call = Call { role: "main", own_model, window, ..call };
    let members = meter.record(&call, sent, reply, specs);
    chat.push("usage", members.iter().map(|(k, v)| (k.as_str(), v.clone())).collect(), true);
}

/// Sends a too-long conversation again, shorter, up to twice, with the server's own numbers.
fn shorter(chat: &mut Chat, turns: &mut Turns, options: &mut Options, mut error: String, sent: &[AgentMessage], rewrite: bool, stop: &AtomicBool) -> Result<ModelReply, String> {
    let mut specs = chat.tools.specs();
    let mut chars = size_of(sent) + super::js::len(&specs.to_vec().to_value().write());
    for attempt in 0.. {
        let (asked, room) = (tokens_after(&error, "request ("), tokens_after(&error, "context size ("));
        if let Some(settings) = options.context.as_mut() {
            if asked > 0.0 {
                let ratio = (chars as f64 / asked).clamp(1.5, 6.0);
                settings.chars_per_token = ratio;
                if let Some(meter) = options.meter.as_deref_mut() {
                    meter.chars_per_token = ratio;
                }
            }
            settings.context_tokens = if room > 0.0 { settings.context_tokens.min((room * 0.9).floor()) } else { (settings.context_tokens * 0.7).floor().max(2000.0) };
        }
        if attempt == 0 {
            chat.note("The conversation was too long for the model; KesherAI shortened it (older steps are summarised) and tried again.");
        }
        let (again, _) = fitted(chat, turns.model, options, &specs, rewrite, stop);
        specs = chat.tools.specs();
        chars = size_of(&again) + super::js::len(&specs.to_vec().to_value().write());
        match turns.ask(chat, again, specs.clone(), stop) {
            Ok(reply) => return Ok(reply),
            Err(e) if attempt == 0 && too_long(&e, true) && !stop.load(Ordering::Relaxed) => error = e,
            Err(e) => return Err(e),
        }
    }
    unreachable!("the loop returns")
}

fn steps(chat: &mut Chat, model: &mut dyn ModelTurn, registry: &[&str], limits: Limits, options: &mut Options, steers: &mut dyn FnMut() -> Vec<String>, stop: &AtomicBool) -> Result<(), String> {
    let stopped = || stop.load(Ordering::Relaxed);
    let mut turns = Turns { model, tools_unsupported: false, tools_worked: false, turn: options.turns.as_deref().copied().unwrap_or(0), first_at: None };
    let (mut nudges, mut cut_nudged, mut reshaped, mut empty_asked) = (0, false, false, false);
    let mut nudged = BTreeSet::new();
    let mut finish_used: HashSet<&str> = HashSet::new();
    let mut rewrite = false;
    // A step cut off while thinking is asked again; only when that one is cut off too does the run fail.
    let mut thinking_cut = false;
    let mut failures: HashMap<String, u32> = HashMap::new();
    let (mut first_output, mut say_nudged) = (false, false);
    for step in 0..limits.max_steps {
        if stopped() {
            return Err("Stopped.".to_string());
        }
        turns.turn += 1;
        if let Some(count) = options.turns.as_deref_mut() {
            *count = turns.turn;
        }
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
        let specs = if turns.tools_unsupported { vec![] } else { chat.tools.specs() };
        let rewriting = std::mem::take(&mut rewrite);
        let (conversation, left_out) = match options.host.as_deref_mut() {
            Some(host) => (host.step(chat, last_step)?, 0),
            None => fitted(chat, turns.model, options, &specs, rewriting, stop),
        };
        let specs = if options.host.is_some() && !turns.tools_unsupported { chat.tools.specs() } else { specs };
        let asked_at = Instant::now();
        // The gate's turn: anything but a good answer hands the rest of the message to the main model.
        if step >= GATE_MAX_STEPS {
            options.gate = None;
        }
        turns.first_at = None;
        let mut gated = None;
        if let Some(gate) = options.gate.as_mut().filter(|_| !last_step) {
            let mut said = Vec::new();
            gated = ask_gate(gate.model, &gate.tools, &specs, &conversation, stop, &mut |t| said.push(t.to_string())).map(|r| (r, gate.model_id));
            for text in said {
                turns.first_at.get_or_insert_with(Instant::now);
                chat.push("assistant_delta", vec![("turn", Value::number(f64::from(turns.turn))), ("text", Value::Str(text))], false);
            }
            if gated.is_none() {
                options.gate = None;
            }
        }
        let by_gate = gated.is_some();
        let (reply, answered_by) = match gated {
            Some((reply, id)) => (reply, id),
            None => {
                match turns.step(chat, options, &conversation, last_step, rewriting, stop) {
                    Err(e) if e == THINKING_BUDGET_MESSAGE && !thinking_cut && !last_step && !stopped() => {
                        thinking_cut = true;
                        chat.note(CUT_OFF_NOTE);
                        chat.messages.push(user(CUT_OFF_NUDGE.to_string()));
                        continue;
                    }
                    reply => (reply?, options.model_id),
                }
            }
        };
        thinking_cut = false;
        let turn = turns.turn;
        let reply = chat.repair_arguments(reply, &conversation, turns.model, stop, &mut |_| {});
        let timing = turns.first_at.map(|at| ((at - asked_at).as_millis() as u64, at.elapsed().as_millis() as u64));
        let prefix = (!by_gate && !last_step).then(|| options.meter.as_deref_mut().map(|m| m.watch_prefix(&conversation, &specs).1)).flatten();
        record(chat, options, Call { model_id: answered_by, timing, prefix, left_out_chars: left_out, ..Call::default() }, &conversation, &reply, &specs);
        if let Some(host) = options.host.as_deref_mut() {
            // With the ids the conversation will use, as session.ts counts it.
            let tool_calls = unique_call_ids(&chat.messages, reply.tool_calls.clone());
            host.replied(&ModelReply { tool_calls, ..reply.clone() }, timing, false);
        }
        if reply.truncated == Some(true) && !cut_nudged && !stopped() {
            cut_nudged = true;
            chat.note(CUT_OFF_NOTE);
            if !trim(&reply.text).is_empty() {
                chat.messages.push(AgentMessage { role: Role::Assistant, ..user(reply.text.clone()) });
            }
            chat.messages.push(user(CUT_OFF_NUDGE.to_string()));
            continue;
        }
        // One id per call over the whole conversation, whatever the server numbers them (call-ids.ts).
        let calls = unique_call_ids(&chat.messages, reply.tool_calls.clone());
        // "One short sentence before the first tool" (session.ts), only for an app's chat.
        let mut reply = reply;
        if let Some(host) = options.host.as_deref_mut() {
            let names: Vec<&str> = calls.iter().map(|c| c.name.as_str()).collect();
            if !first_output && !say_nudged && step == 0 && !last_step && !stopped() && limits.short_answers.is_some() && needs_say_first(&reply.text, &names) {
                say_nudged = true;
                if host.many_steps() && !names.contains(&"todo") {
                    chat.messages.push(user(SAY_FIRST_STEPS_NUDGE.to_string()));
                    continue;
                }
                let mut again = conversation.clone();
                again.push(user(SAY_ONLY_NUDGE.to_string()));
                let said_at = Instant::now();
                if host.again()? {
                    if let Ok(said) = turns.ask(chat, again, specs.clone(), stop) {
                        host.replied(&said, Some((said_at.elapsed().as_millis() as u64, 0)), true);
                        if let Some(sentence) = clean_said(&said.text) {
                            reply.text = sentence;
                        }
                    }
                }
            }
        }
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
        first_output = true;
        if !reply.text.is_empty() {
            let mut members = vec![("turn", Value::number(f64::from(turn))), ("text", Value::text(&reply.text))];
            if by_gate {
                members.push(("by", Value::text("gate")));
            }
            if let Some(check) = (calls.is_empty() && !by_gate).then(|| verification_of_run(&chat.events)).flatten() {
                members.push(("verification", Value::text(check.verification)));
                members.extend(check.tail.map(|t| ("tail", Value::text(t))));
            }
            chat.push("assistant", members, true);
        }
        chat.last_said = trim(&reply.text).to_string();
        chat.messages.push(AgentMessage { role: Role::Assistant, tool_calls: (!calls.is_empty()).then(|| calls.clone()), ..user(reply.text.clone()) });
        if calls.is_empty() {
            // The gate's final answer stands as it is: no nudges or rewrites.
            if by_gate {
                options.gate = None;
                return Ok(());
            }
            let has = |name: &str| registry.contains(&name);
            if let Some(nudge) = (nudges < 3).then(|| unfinished(&chat.events, &reply.text, turns.tools_unsupported, &has, &mut nudged)).flatten() {
                nudges += 1;
                chat.note(&nudge.note);
                chat.messages.push(user(nudge.message));
                continue;
            }
            if limits.short_answers.is_some() {
                let since = chat.events.iter().rev().find(|e| e.kind() == "user").map_or(0, |e| e.seq());
                let called = |name: &str| chat.events.iter().any(|e| e.kind() == "tool_call" && e.get("name").and_then(Value::as_str) == Some(name) && e.seq() > since);
                let open_steps = latest_todo(&chat.events).and_then(|items| todo_open_nudge(&items));
                let user_text = last_asked(&chat.messages);
                let finish = finish_follow_up(
                    &Finish {
                        answer: &reply.text,
                        user_text: &user_text,
                        open_steps: open_steps.as_deref(),
                        asked_user: called("ask_user"),
                        skip: stopped() || step >= limits.max_steps - 1,
                        made_file: called("write_file"),
                        sent_file: called("send_file"),
                        can_send: options.send_files && registry.contains(&"send_file"),
                    },
                    &finish_used,
                );
                if let Some((kind, message)) = finish {
                    finish_used.insert(kind);
                    chat.note(match kind {
                        "open-steps" => "The task list still has open steps: the agent was asked to continue once.",
                        "send-file" => "The file was made but not sent to the chat: the agent was asked to send it.",
                        _ => "The agent asked for permission for work you already asked for: it was told to do it.",
                    });
                    if kind == "send-file" {
                        chat.loaded.load("send_file");
                        if let Some(host) = options.host.as_deref_mut() {
                            host.load("send_file");
                        }
                    }
                    chat.messages.push(user(message));
                    continue;
                }
            }
            if let Some(max) = limits.short_answers.filter(|_| !reshaped && !stopped()) {
                if let Some((kind, message)) = shape_follow_up(&reply.text, &last_asked(&chat.messages), max) {
                    reshaped = true;
                    rewrite = true;
                    chat.note(if kind == "hebrew" { "The answer was not in Hebrew: asked to rewrite it once." } else { "The answer was long and listed its steps: asked to shorten it once." });
                    chat.messages.push(user(message.to_string()));
                    continue;
                }
            }
            return Ok(());
        }
        if let Some(host) = options.host.as_deref_mut() {
            host.tools(chat, &calls)?;
            continue;
        }
        for call in &calls {
            chat.images = None;
            let output = chat.execute(call, registry, stop);
            let images = chat.images.take();
            if images.is_some() {
                chat.messages.iter_mut().for_each(|m| m.images = None);
            }
            // While the task list has open steps, its short state ends each result.
            let open = (call.name != "todo" && limits.short_answers.is_some()).then(|| latest_todo(&chat.events).and_then(|items| todo_open_line(&items))).flatten();
            let content = open.map_or_else(|| output.clone(), |line| format!("{output}\n\n{line}"));
            chat.messages.push(AgentMessage { role: Role::Tool, tool_call_id: Some(call.id.clone()), tool_name: Some(call.name.clone()), images, ..user(content) });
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
