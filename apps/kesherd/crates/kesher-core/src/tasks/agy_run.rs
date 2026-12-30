//! One Antigravity run (WORK_PARTS TR13, K104): the conversation with `agy` over [`super::acp`], from the first prompt
//! to what [`super::worktree::finish`] is given, as packages/core's inbox-runner.ts (`work`, `permission`, `editStep`,
//! `stop`, `keepModels`, and `finish`'s "ended at once" reading): change them together. `tests/task_agy.rs` replays
//! the TR0 recordings. Nothing in the service calls it: the app runs every task.
//!
//! The caller (the engine) has claimed the task and made its work folder ([`super::schedule::Scheduler::began`]),
//! installs packages, runs the run guard (through [`Host`] and [`Control`]) and ends the task.
//!
//! The agent's steps are decided by [`StepGate`]: no answer, a stop, a failed save and a task that is no longer this
//! run's are refusals. Where this differs from the TypeScript it only refuses more: after the owner's Stop every
//! further question is refused.
//!
//! One writer at a time: each change is made to the task as it is in the file then, and only while it is still this
//! run's (`running` or `needs-approval`, on Antigravity, with the same start). Otherwise nothing more is written and
//! the agent is stopped.

use crate::tasks::failover::{pinned_model, pinned_reason};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use super::acp::{Agent, Handlers, Model, Permission, Update};
use super::agy_models::{default_family_for, family_of, is_model_unavailable, match_model, model_chain, Work};
use super::claude_run::{head, tail};
use super::gate::{self, ApprovalAsk, Decision, NoEdit, Remembered, Step, StepDecision, StepGate, StepNow};
use super::outcome::{is_quota_error, quota_until};
use super::policy;
use super::prompt::{agent_prompt, research_nudge, CODE_NUDGE};
use super::queue_file::QueueFile;
use super::run::USER_STOP;
use super::schedule::Scheduler;
use super::state::{at, number, put_number, put_text, set, text, unset, Members, State};
use super::watch::StopReason;
use super::worktree::Git;
use crate::json::Value;

/// How many decisions a task's log keeps.
const DECISIONS: usize = 60;
/// How much of the agent's answer is kept, in UTF-16 units.
const TEXT: usize = 6000;
/// A run shorter than this that changed nothing may have met a spent quota.
const AT_ONCE_MS: f64 = 4.0 * 60_000.0;
/// How long a family is left alone after such a run.
const AT_ONCE_PAUSE_MS: f64 = 6.0 * 3_600_000.0;

/// A queue file that would not take a change.
const UNWRITTEN: &str = "The queue file could not be written.";

/// Stops the turn in progress.
pub type Cancel = Arc<dyn Fn() + Send + Sync>;

/// The agent as a run sees it.
pub trait Chat {
    /// Stops the current turn, from any thread.
    fn canceller(&self) -> Cancel;
    /// The models the session lists.
    fn models(&self) -> &[Model];
    /// The one in use.
    fn model(&self) -> Option<&str>;
    /// Starts the session.
    fn new_session(&mut self, cwd: &str, handlers: &mut dyn Handlers) -> Result<(), String>;
    /// Switches the mode when the agent has it.
    fn set_mode(&mut self, mode: &str, handlers: &mut dyn Handlers) -> Result<(), String>;
    /// Switches the model.
    fn set_model(&mut self, id: &str, handlers: &mut dyn Handlers) -> Result<(), String>;
    /// One turn; why it stopped.
    fn prompt(&mut self, text: &str, handlers: &mut dyn Handlers) -> Result<String, String>;
}

impl Chat for Agent {
    fn canceller(&self) -> Cancel {
        let link = self.link();
        Arc::new(move || {
            // A connection that is gone has no turn to stop.
            let _ = link.cancel();
        })
    }
    fn models(&self) -> &[Model] {
        &self.models
    }
    fn model(&self) -> Option<&str> {
        self.model.as_deref()
    }
    fn new_session(&mut self, cwd: &str, handlers: &mut dyn Handlers) -> Result<(), String> {
        Agent::new_session(self, cwd, handlers).map(drop)
    }
    fn set_mode(&mut self, mode: &str, handlers: &mut dyn Handlers) -> Result<(), String> {
        Agent::set_mode(self, mode, handlers).map(drop)
    }
    fn set_model(&mut self, id: &str, handlers: &mut dyn Handlers) -> Result<(), String> {
        Agent::set_model(self, id, handlers).map(drop)
    }
    fn prompt(&mut self, text: &str, handlers: &mut dyn Handlers) -> Result<String, String> {
        Agent::prompt(self, text, handlers)
    }
}

/// Why the run is being stopped.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Why {
    /// The owner's Stop.
    Owner,
    /// The run guard.
    Guard(StopReason),
}

#[derive(Default)]
struct Held {
    why: Option<Why>,
    /// The next prompt, and whether it is the owner's edit.
    hint: Option<String>,
    own: bool,
    cancel: Option<Cancel>,
}

/// The hold on a run that other threads keep: Stop, the guard's hint, and the answers to asked steps.
pub struct Control {
    held: Mutex<Held>,
    gate: StepGate,
}

impl Control {
    /// For a run whose steps `gate` decides ([`gate_for`]).
    pub fn new(gate: StepGate) -> Control {
        Control { held: Mutex::default(), gate }
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn cancel(held: &Held) {
        if let Some(cancel) = &held.cancel {
            cancel();
        }
    }

    /// The owner's Stop: an open ask is refused and the turn cancelled.
    pub fn stop(&self) {
        let mut held = self.held();
        held.why = Some(Why::Owner);
        self.gate.stop();
        Self::cancel(&held);
    }

    /// The run guard stops the run (the first reason stays).
    pub fn guard_stop(&self, reason: StopReason) {
        let mut held = self.held();
        held.why.get_or_insert(Why::Guard(reason));
        Self::cancel(&held);
    }

    /// A hint for the agent: the turn is cancelled and the next one carries it.
    pub fn rescue(&self, hint: &str) {
        let mut held = self.held();
        held.hint = Some(hint.to_string());
        Self::cancel(&held);
    }

    /// The owner's answer to an asked step ([`StepGate::answer`]).
    pub fn answer(&self, request_id: &str, decision: StepDecision, now: u64) -> Option<Option<Remembered>> {
        self.gate.answer(request_id, decision, now)
    }

    /// The owner's Edit of an asked command ([`StepGate::edit_step`]).
    ///
    /// # Errors
    /// As [`StepGate::edit_step`].
    pub fn edit_step(&self, request_id: &str, raw: &str, rules: &[Remembered], now: u64) -> Result<String, NoEdit> {
        // Held until the hint is in place: the run reads it as soon as the cancelled turn ends.
        let mut held = self.held();
        let command = self.gate.edit_step(request_id, raw, rules, now)?;
        held.hint = self.gate.take_hint();
        held.own = true;
        Self::cancel(&held);
        Ok(command)
    }

    fn why(&self) -> Option<Why> {
        self.held().why
    }

    fn hinted(&self) -> bool {
        self.held().hint.is_some()
    }

    fn take_hint(&self) -> Option<String> {
        let mut held = self.held();
        let hint = held.hint.take()?;
        Some(if std::mem::take(&mut held.own) { hint } else { format!("A colleague suggests: {hint}\n\nContinue the task with that in mind.") })
    }
}

/// The gate of a run of this task: its worktree, paths and the allowed commands. `timeout_ms`: how long an ask waits
/// ([`gate::APPROVAL_MS`]).
pub fn gate_for(task: &Value, worktree: &str, commands: &[String], timeout_ms: u64) -> StepGate {
    let word = |key: &str| task.get(key).and_then(Value::as_str).unwrap_or_default();
    let list = |key: &str| match task.get(key) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    let ctx = super::api::PolicyContext {
        worktree: worktree.to_string(),
        allowed_paths: list("allowedPaths"),
        forbidden_paths: list("forbiddenPaths"),
        commands: commands.to_vec(),
        research: (word("kind") == "research").then_some(true),
    };
    StepGate::new(word("id"), word("branch"), ctx, timeout_ms)
}

/// What a run asks of the engine.
pub trait Host {
    /// The clock, in milliseconds.
    fn now(&mut self) -> f64;
    /// A new tool call, for the run guard (which answers through [`Control`]).
    fn step(&mut self, tool: &str, what: &str);
    /// The task's note for a stop of the run guard.
    fn stop_text(&mut self, reason: StopReason) -> String;
    /// A step waits for the owner: show the card. The task is saved as `needs-approval` already.
    fn asked(&mut self, task: &Value, ask: &ApprovalAsk);
    /// The task as the run has just written it (the live progress).
    fn changed(&mut self, task: &Value);
}

/// What to run, as the engine decided it.
pub struct Plan<'a> {
    /// The task.
    pub id: &'a str,
    /// Its `startedAt`.
    pub started_at: f64,
    /// Its work folder.
    pub worktree: &'a str,
    /// The inbox's model setting, or empty.
    pub model: &'a str,
    /// The checks every code task gets (`a && b`).
    pub base_check: &'a str,
    /// Settings > Task inbox > ask about unsure steps.
    pub ask_steps: bool,
    /// Whether the project has a file (the documents the prompt names).
    pub has_file: &'a dyn Fn(&str) -> bool,
}

/// How the conversation ended: what [`super::worktree::finish`] and the task's end are given.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Ended {
    /// The agent ended its work by itself.
    pub ok: bool,
    /// The task's note, or empty.
    pub why: String,
    /// The quota ran out: the task's status is `deferred-quota`.
    pub quota: bool,
}

/// What became of the run.
#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// The task is not this run's; nothing was started.
    NotStarted,
    /// The task stopped being this run's: nothing more is written.
    TakenOver,
    /// The conversation is over.
    Ended(Ended),
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The text past the first `n` UTF-16 units, as `slice(n)`.
fn past(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        if units >= n {
            return &s[i..];
        }
        units += c.len_utf16();
    }
    ""
}

fn units(s: &str) -> usize {
    s.encode_utf16().count()
}

fn append(to: &mut String, more: &str) {
    to.push_str(more);
    let keep = tail(to, TEXT).len();
    to.drain(..to.len() - keep);
}

/// The queue file, seen by one run of one task.
struct Own<'a> {
    queue: &'a QueueFile,
    id: &'a str,
    started_at: f64,
    lost: bool,
}

impl Own<'_> {
    /// One change while the task is still this run's; true when it was made.
    fn write(&mut self, host: &mut dyn Host, change: impl FnOnce(&mut State, &str)) -> bool {
        if self.lost {
            return false;
        }
        let (id, started_at, now) = (self.id, self.started_at, host.now());
        let done = self.queue.transact(now, |st| {
            let ours = st.task_mut(id).is_some_and(|t| {
                text(t, "runBy") == "antigravity" && matches!(text(t, "status"), "running" | "needs-approval") && number(t, "startedAt") == Some(started_at)
            });
            if ours {
                change(st, id);
            }
            Ok(ours.then(|| st.task(id).cloned()).flatten())
        });
        match done {
            Ok(Some(task)) => {
                host.changed(&task);
                true
            }
            Ok(None) => {
                self.lost = true;
                false
            }
            // The file could not be written: the caller treats it as not done.
            Err(_) => false,
        }
    }

    fn task(&mut self, host: &mut dyn Host, change: impl FnOnce(&mut Members)) -> bool {
        self.write(host, |st, id| {
            if let Some(t) = st.task_mut(id) {
                change(t);
            }
        })
    }

    /// The task and the queue's other members, as they are now.
    fn read<R: Default>(&mut self, host: &mut dyn Host, look: impl FnOnce(&State, &str) -> R) -> R {
        let (id, now) = (self.id, host.now());
        self.queue.transact(now, |st| Ok(look(st, id))).unwrap_or_default()
    }
}

/// What the updates and questions of a run are handled with.
struct Turns<'a, 'b> {
    own: Own<'a>,
    control: &'b Control,
    host: &'b mut dyn Host,
    ask_steps: bool,
    tools: BTreeSet<String>,
    /// What the agent said, and what the current model said.
    said: String,
    model_said: String,
    /// The stop was sent again for this turn.
    resent: bool,
}

impl Turns<'_, '_> {
    /// A stop that came just before its turn was sent reached no turn: it is sent once more.
    fn again(&mut self) {
        let held = self.control.held();
        if !self.resent && (held.why.is_some() || self.own.lost) {
            self.resent = true;
            Control::cancel(&held);
        }
    }

    fn replace_last_decision(&mut self, row: Value) -> bool {
        self.own.task(self.host, |t| {
            if let Some(Value::Arr(rows)) = at(t, "decisions") {
                let mut rows = rows.clone();
                if let Some(last) = rows.last_mut() {
                    *last = row;
                }
                set(t, "decisions", Value::Arr(rows));
            }
            unset(t, "pending");
            if text(t, "status") == "needs-approval" {
                put_text(t, "status", "running");
            }
        })
    }

    fn log_decision(&mut self, decision: &Decision, ask: Option<&ApprovalAsk>) -> bool {
        let row = decision.to_value();
        let pending = ask.map(ApprovalAsk::to_value);
        self.own.task(self.host, |t| {
            let mut rows = match at(t, "decisions") {
                Some(Value::Arr(rows)) => rows.clone(),
                _ => Vec::new(),
            };
            rows.push(row);
            rows.drain(..rows.len().saturating_sub(DECISIONS));
            set(t, "decisions", Value::Arr(rows));
            if let Some(pending) = pending {
                set(t, "pending", pending);
                put_text(t, "status", "needs-approval");
            }
        })
    }

    /// Whether the step may run.
    fn decide(&mut self, q: &Permission) -> bool {
        let p = policy::Permission {
            title: q.title.clone(),
            tool_kind: q.tool_kind.clone(),
            diff_paths: q.diffs.iter().map(|d| d.path.clone()).collect(),
            raw_input: q.raw_input.clone(),
        };
        let (rules, decided) = self.own.read(self.host, |st, id| {
            let decided = st.task(id).and_then(|t| t.get("decisions")).map_or(0, |d| if let Value::Arr(rows) = d { rows.len() } else { 0 });
            (st.step_rules(), decided)
        });
        let now = self.host.now();
        let step = {
            // Held while the ask is made, so a Stop either refuses it here or closes it.
            let held = self.control.held();
            let at = StepNow { now: now as u64, rules: &rules, ask_steps: self.ask_steps, stopping: held.why.is_some(), decided };
            self.control.gate.request(&p, at)
        };
        match step {
            // A decision that cannot be written down is not acted on.
            Step::Decided { allow, decision } => self.log_decision(&decision, None) && allow,
            Step::Asked { ask, mut decision, waiter } => {
                if !self.log_decision(&decision, Some(&ask)) {
                    self.control.gate.stop();
                    return false;
                }
                let task = self.own.read(self.host, |st, id| st.task(id).cloned());
                if let Some(task) = task {
                    self.host.asked(&task, &ask);
                }
                let settled = self.control.gate.wait(waiter);
                decision.answer = Some(settled.answer);
                decision.edited = settled.edited;
                self.replace_last_decision(decision.to_value()) && settled.answer == gate::Answer::Allow
            }
        }
    }
}

impl Handlers for Turns<'_, '_> {
    fn update(&mut self, update: Update) {
        self.again();
        match update {
            Update::Plan(entries) => {
                let plan = entries.iter().take(40).map(|(content, status)| object(vec![("content", Value::text(head(content, 200))), ("status", Value::text(status))])).collect();
                self.own.task(self.host, |t| set(t, "plan", Value::Arr(plan)));
            }
            Update::Tool(tool) => {
                if !self.tools.contains(&tool.id) {
                    self.host.step(tool.kind.as_deref().unwrap_or("tool"), tool.title.as_deref().unwrap_or(&tool.id));
                    self.tools.insert(tool.id);
                    let steps = self.tools.len() as f64;
                    self.own.task(self.host, |t| put_number(t, "steps", steps));
                }
            }
            Update::Text(piece) => {
                append(&mut self.said, &piece);
                append(&mut self.model_said, &piece);
            }
            Update::Thought(_) | Update::Mode(_) | Update::Options(_) => {}
        }
    }

    fn permission(&mut self, question: &Permission) -> Option<String> {
        self.again();
        // After the owner's Stop, and for a task that is no longer this run's, every step is refused.
        let allow = self.decide(question) && self.control.why() != Some(Why::Owner) && !self.own.lost;
        let options: Vec<(&str, &str)> = question.options.iter().map(|o| (o.id.as_str(), o.kind.as_str())).collect();
        gate::option_for(&options, allow).map(str::to_string)
    }
}

/// Keeps the models the session listed: this session's first, then earlier ones it did not list, at most 40.
fn keep_models(own: &mut Own, host: &mut dyn Host, models: &[Model]) {
    if models.is_empty() {
        return;
    }
    let now = host.now();
    let listed: Vec<Value> = models.iter().map(|m| object(vec![("id", Value::text(&m.id)), ("name", Value::text(&m.name)), ("available", Value::Bool(m.available))])).collect();
    own.write(host, |st, _| {
        let mut list = listed;
        if let Some(Value::Arr(old)) = st.member("models") {
            list.extend(old.iter().filter(|o| !models.iter().any(|m| o.get("id").and_then(Value::as_str) == Some(&m.id))).cloned());
        }
        list.truncate(40);
        st.set_member("models", Value::Arr(list));
        st.set_member("modelsAt", Value::number(now));
    });
}

/// A model family left alone until `until`; one spent Claude model means both.
fn spend(st: &mut State, families: &[&str], until: f64) {
    if let Some(m) = st.member_object("familyUntil") {
        for family in families {
            put_number(m, family, until);
        }
    }
}

/// The families that share a quota with this one.
fn group(family: &str) -> &'static [&'static str] {
    if family == "flash" {
        &["flash"]
    } else {
        &["opus", "sonnet"]
    }
}

/// The conversation's state between its turns.
struct Session<'a, 'b> {
    turns: Turns<'a, 'b>,
    chat: Box<dyn Chat>,
    chain: Vec<Model>,
    at: usize,
    model_used: Option<String>,
    /// The families that reported a spent quota themselves in this run.
    out_of_quota: BTreeSet<&'static str>,
}

impl Session<'_, '_> {
    fn prompt(&mut self, text: &str) -> Result<String, String> {
        if self.turns.own.lost {
            return Err("The task was taken over.".into());
        }
        self.turns.resent = false;
        self.chat.prompt(text, &mut self.turns)
    }

    /// Switches to the chain's current model and writes which one is in use.
    fn use_model(&mut self) {
        if let Some(m) = self.chain.get(self.at) {
            // A model the agent will not switch to leaves the one in use.
            let _ = self.chat.set_model(&m.id, &mut self.turns);
        }
        let current = self.chat.model();
        let name = self.chat.models().iter().find(|m| Some(m.id.as_str()) == current).map(|m| m.name.clone());
        self.model_used = name.or_else(|| current.filter(|c| !c.is_empty()).map(str::to_string));
        let used = self.model_used.clone();
        self.turns.own.task(self.turns.host, |t| match &used {
            Some(used) => put_text(t, "modelUsed", used),
            None => unset(t, "modelUsed"),
        });
    }

    fn name(&self) -> String {
        self.model_used.clone().or_else(|| self.chain.get(self.at).map(|m| m.name.clone())).unwrap_or_default()
    }

    /// Picks the chain and its first model: a family known to be spent is skipped.
    fn choose(&mut self, task: &Value, setting: &str) {
        let word = |key: &str| task.get(key).and_then(Value::as_str).unwrap_or_default();
        let allowed: Vec<String> = match task.get("allowedPaths") {
            Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => Vec::new(),
        };
        let family = default_family_for(&Work {
            kind: word("kind"),
            title: word("title"),
            goal: word("goal"),
            check: word("check"),
            allowed_paths: &allowed,
            max_files: task.get("maxFiles").and_then(Value::as_f64).unwrap_or_default(),
        });
        let own = word("model");
        let want = if own.is_empty() { setting } else { own };
        self.chain = model_chain(self.chat.models(), want, family).into_iter().cloned().collect();
        if let Some(pin) = pinned_model(task) {
            // Set by hand: it alone, by id, name or part of one, never a family's other version or a fallback.
            let w = pin.trim().to_lowercase();
            let own = match_model(self.chat.models(), pin).filter(|m| m.id.to_lowercase().contains(&w) || m.name.to_lowercase().contains(&w));
            self.chain = own.cloned().into_iter().collect();
        }
        // A model the owner picked for this task is tried even when its family was only guessed out.
        let picked = !own.is_empty() && self.chain.first().is_some_and(|first| match_model(self.chat.models(), own).is_some_and(|m| m.id == first.id));
        let now = self.turns.host.now();
        let (spent, sure): (Vec<bool>, Vec<bool>) = self.turns.own.read(self.turns.host, |st, _| {
            self.chain
                .iter()
                .map(|m| {
                    let family = family_of(&m.name);
                    let until = family.and_then(|f| st.member("familyUntil")?.get(f)?.as_f64()).unwrap_or_default();
                    let sure = family.and_then(|f| st.member("familySure")?.get(f).cloned()) == Some(Value::Bool(true));
                    (family.is_some() && until > now, sure)
                })
                .unzip()
        });
        while self.at + 1 < self.chain.len() && spent.get(self.at) == Some(&true) && !(picked && self.at == 0 && sure.first() != Some(&true)) {
            self.at += 1;
        }
    }

    /// The task's prompt, moving down the chain while the model cannot run; why the turn stopped.
    fn first(&mut self, prompt: &str) -> Result<String, String> {
        // The models skipped as spent are told with the first fallback.
        let mut tried: Vec<String> = self.chain.iter().take(self.at).map(|m| format!("{} (quota)", m.name)).collect();
        let mut stop = String::new();
        while self.turns.control.why() != Some(Why::Owner) {
            let before = units(&self.turns.said);
            let turn = self.prompt(prompt).and_then(|reason| {
                // agy answers a spent quota as plain text and ends the turn: that is the quota error too.
                let said = past(&self.turns.said, before);
                if self.turns.control.why().is_none() && reason == "end_turn" && units(said) < 600 && is_quota_error(said) {
                    Err(said.trim().to_string())
                } else {
                    Ok(reason)
                }
            });
            match turn {
                Ok(reason) => {
                    stop = reason;
                    break;
                }
                Err(msg) => {
                    // The turn was cancelled to send a hint: not a failure.
                    if self.turns.control.hinted() && self.turns.control.why().is_none() {
                        break;
                    }
                    if self.turns.control.why().is_some() || self.at + 1 >= self.chain.len() || !is_model_unavailable(&msg) || self.turns.own.lost {
                        return Err(msg);
                    }
                    let quota = is_quota_error(&msg);
                    tried.push(format!("{} ({})", self.name(), if quota { "quota" } else { "unavailable" }));
                    let family = self.chain.get(self.at).and_then(|m| family_of(&m.name));
                    if let Some(family) = family.filter(|_| quota) {
                        self.out_of_quota.insert(family);
                        let until = quota_until(&msg, self.turns.host.now()).0;
                        self.turns.own.write(self.turns.host, |st, _| spend(st, group(family), until));
                    }
                    self.at += 1;
                    self.turns.model_said.clear();
                    self.use_model();
                    let fallback = format!("{} → {}", tried.join(" → "), self.name());
                    self.turns.own.task(self.turns.host, |t| put_text(t, "modelFallback", &fallback));
                }
            }
        }
        Ok(stop)
    }

    /// The whole conversation; why its last turn stopped.
    fn talk(&mut self, plan: &Plan, task: &Value, git: &dyn Git) -> Result<String, String> {
        let worktree = plan.worktree;
        self.chat.new_session(worktree, &mut self.turns)?;
        // An agent without that mode keeps its own.
        let _ = self.chat.set_mode("accept-edits", &mut self.turns);
        let models = self.chat.models().to_vec();
        keep_models(&mut self.turns.own, self.turns.host, &models);
        self.choose(task, plan.model);
        self.use_model();
        if let Some(pin) = pinned_model(task) {
            if self.chain.is_empty() {
                return Err(pinned_reason(pin, "Antigravity לא מציע אותו", "Antigravity does not offer it"));
            }
            if self.chat.model() != self.chain.first().map(|m| m.id.as_str()) {
                return Err(pinned_reason(pin, "לא הצלחנו להעביר את Antigravity אליו", "Antigravity did not switch to it"));
            }
        }
        let branch = task.get("branch").and_then(Value::as_str).unwrap_or_default();
        let prompt = agent_prompt(task, branch, plan.base_check, plan.has_file);
        let mut stop = self.first(&prompt)?;
        // A hint: the cancelled turn is followed by one that carries it.
        while self.turns.control.why().is_none() {
            let Some(hint) = self.turns.control.take_hint() else { break };
            stop = self.prompt(&hint)?;
        }
        // A turn cancelled by nobody here usually followed a refused step: ask again, at most twice.
        for _ in 0..2 {
            if stop != "cancelled" || self.turns.control.why().is_some() || self.turns.control.hinted() {
                break;
            }
            let named = self.turns.control.gate.refused().map_or_else(String::new, |(what, rule)| {
                let rule = if rule.is_empty() { rule } else { format!(" (rule: {rule})") };
                format!("Your step `{what}` was refused{rule}. ")
            });
            stop = self.prompt(&format!("{named}Do not retry it. Use another allowed way and continue the task."))?;
        }
        let report = match (task.get("kind").and_then(Value::as_str), task.get("allowedPaths")) {
            (Some("research"), Some(Value::Arr(paths))) => paths.first().and_then(Value::as_str).filter(|p| !p.is_empty()),
            _ => None,
        };
        let ended = |control: &Control, stop: &str| control.why().is_none() && stop == "end_turn";
        // Research that gave up with no report, and code that changed nothing, get one more turn.
        if let Some(report) = report.filter(|r| ended(self.turns.control, &stop) && !Path::new(worktree).join(r).exists()) {
            stop = self.prompt(&research_nudge(report))?;
        }
        if report.is_none() && ended(self.turns.control, &stop) && !changed(git, worktree) {
            stop = self.prompt(CODE_NUDGE)?;
        }
        Ok(stop)
    }
}

/// Whether the work folder holds a change; a git error counts as one (nothing is thrown away on a doubt).
fn changed(git: &dyn Git, worktree: &str) -> bool {
    let out = git.git(Path::new(worktree), &["status", "--porcelain"]);
    !out.ok() || !out.text().trim().is_empty()
}

/// Runs the conversation of a task the engine has started. `start` starts `agy acp` in the work folder.
///
/// # Errors
/// The queue file could not be read, or the run's end could not be written.
pub fn run(
    queue: &QueueFile,
    host: &mut dyn Host,
    control: &Control,
    git: &dyn Git,
    plan: &Plan,
    start: impl FnOnce(&str, &mut dyn Handlers) -> Result<Box<dyn Chat>, String>,
) -> Result<Outcome, String> {
    let mut own = Own { queue, id: plan.id, started_at: plan.started_at, lost: false };
    // Nothing is started for a task that is not this run's.
    let mine = own.write(host, |_, _| {});
    if !mine {
        return if own.lost { Ok(Outcome::NotStarted) } else { Err(UNWRITTEN.into()) };
    }
    let Some(task) = own.read(host, |st, id| st.task(id).cloned()) else { return Err(UNWRITTEN.into()) };
    let mut turns = Turns { own, control, host, ask_steps: plan.ask_steps, tools: BTreeSet::new(), said: String::new(), model_said: String::new(), resent: false };

    let model_used = task.get("modelUsed").and_then(Value::as_str).map(str::to_string);
    let chat = match start(plan.worktree, &mut turns) {
        Ok(chat) => chat,
        Err(e) => return settle(turns, control, "", &e, model_used.as_deref(), &BTreeSet::new()),
    };
    control.held().cancel = Some(chat.canceller());
    let mut session = Session { turns, chat, chain: Vec::new(), at: 0, model_used, out_of_quota: BTreeSet::new() };
    let (stop, error) = match session.talk(plan, &task, git) {
        Ok(stop) => (stop, String::new()),
        Err(error) => (String::new(), error),
    };
    control.held().cancel = None;
    let Session { turns, chat, model_used, out_of_quota, .. } = session;
    // Ends the program.
    drop(chat);
    settle(turns, control, &stop, &error, model_used.as_deref(), &out_of_quota)
}

/// Writes what the conversation's end says about the quota, and words why it ended.
fn settle(mut turns: Turns, control: &Control, stop: &str, error: &str, model_used: Option<&str>, out_of_quota: &BTreeSet<&str>) -> Result<Outcome, String> {
    let why = control.why();
    let refused = control.gate.refused();
    let summary = tail(turns.said.trim(), 2000).to_string();
    let stop_text = match why {
        Some(Why::Guard(reason)) => turns.host.stop_text(reason),
        _ => String::new(),
    };
    let ended_well = error.is_empty() && stop == "end_turn" && why.is_none();
    let now = turns.host.now();
    let model_said = std::mem::take(&mut turns.model_said);
    let mut quota = false;
    let written = turns.own.write(turns.host, |st, id| {
        // Only what the current model said counts: an earlier model's words are in the summary alone.
        quota = Scheduler::new().agy_quota(st, id, error, &model_said, model_used.unwrap_or_default(), now);
        // A model that finished the work has quota, also where its family was marked with the one that ran out.
        if let Some(worked) = model_used.and_then(family_of) {
            if ended_well && !quota && !out_of_quota.is_empty() && !out_of_quota.contains(worked) {
                for key in ["familyUntil", "familySure"] {
                    if st.member(key).is_some() {
                        if let Some(m) = st.member_object(key) {
                            unset(m, worked);
                        }
                    }
                }
            }
        }
        if let Some(t) = st.task_mut(id) {
            if summary.is_empty() {
                unset(t, "summary");
            } else {
                put_text(t, "summary", &summary);
            }
        }
    });
    if turns.own.lost {
        return Ok(Outcome::TakenOver);
    }
    if !written {
        return Err(UNWRITTEN.into());
    }
    let why_text = if quota {
        match turns.own.read(turns.host, |st, id| st.task(id).and_then(|t| pinned_model(t).map(str::to_string))) {
            Some(pin) => format!("Antigravity's quota ran out. {}", pinned_reason(&pin, "מחכים לו", "it waits for it")),
            None => "Antigravity's quota ran out.".to_string(),
        }
    } else if why == Some(Why::Owner) {
        USER_STOP.to_string()
    } else if why.is_some() {
        stop_text
    } else if !error.is_empty() {
        format!("The agent failed: {}", head(error, 300))
    } else if let Some((what, rule)) = refused.filter(|_| stop == "cancelled") {
        let rule = if rule.is_empty() { rule } else { format!(" (rule: {rule})") };
        format!("The agent ended with cancelled after a refused step: {what}{rule}.")
    } else if stop != "end_turn" {
        format!("The agent ended with {}.", if stop.is_empty() { "no answer" } else { stop })
    } else {
        String::new()
    };
    Ok(Outcome::Ended(Ended { ok: ended_well, why: why_text, quota }))
}

/// Antigravity with a spent weekly quota sometimes ends at once with no words we know and no change: asked by the task's
/// end for a run with no changed file, nothing forced, nothing blocked or held and no `why`. It marks the family and
/// gives the note for `deferred-quota`; `None` when this is not such a run. `quota_left`: the reading on this computer
/// (`agQuotaLeft`) says there is quota.
pub fn ended_at_once(st: &mut State, id: &str, now: f64, quota_left: bool) -> Option<&'static str> {
    let t = st.task(id)?;
    let started = t.get("startedAt").and_then(Value::as_f64).unwrap_or(now);
    let steps = t.get("steps").and_then(Value::as_f64).unwrap_or_default();
    if t.get("runBy").and_then(Value::as_str) != Some("antigravity") || now - started >= AT_ONCE_MS || steps > 3.0 || quota_left {
        return None;
    }
    let family = t.get("modelUsed").and_then(Value::as_str).and_then(family_of);
    let families: &[&str] = match family {
        Some(family) => group(family),
        None => &["opus", "sonnet", "flash"],
    };
    spend(st, families, now + AT_ONCE_PAUSE_MS);
    Some("Antigravity ended at once without changing anything (its quota is likely spent); it waits and tries again later.")
}
