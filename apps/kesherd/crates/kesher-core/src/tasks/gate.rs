//! The gates and asks of the task engine (WORK_PARTS TR6, docs/KESHERD.md "The task engine"): what may run without
//! asking, what waits for the owner, and what the answer does. As packages/core's inbox-runner.ts (`permission`,
//! `answer`, `editStep`, `makeAsk`, `answerRun`, `askMessage`, `answerMessage`), task-inbox.ts (`checkParts`),
//! project-check.ts and agy-unattended.ts have them: change both together. `tests/task_gate.rs` replays them.
//!
//! The verdict on one step is [`super::policy`], the scan of what a command printed is
//! [`crate::leak_guard::read_leaks`]. Nothing here starts a task or writes the queue: the engine does, with what these
//! answer.
//!
//! **No answer means no.** An ask that times out, is replaced, is stopped or whose channel closes is a refusal, and
//! every ask takes one answer. Once a task's decision log is full the ask ids get a random end (as in the TypeScript),
//! so an old card cannot answer a later step. Where this differs from the TypeScript it only refuses more: an answer
//! after the ask's time is not taken.

use std::path::Path;
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use aws_lc_rs::rand;

use super::api::{PolicyContext, PolicyVerdict, Verdict};
use super::policy::{self, Permission, StepRule, STEP_RULE_KEY_MAX};
use crate::agent_rules::{found, js_space, pattern};
use crate::json::Value;

/// How long an ask waits before it is refused (`approvalMs`).
pub const APPROVAL_MS: u64 = 30 * 60_000;
/// The longest command the owner may put in place of an asked step (`STEP_EDIT_MAX`).
pub const STEP_EDIT_MAX: usize = 200;
/// At most this many remembered step kinds are kept (`STEP_RULES_MAX`).
pub const STEP_RULES_MAX: usize = 40;
/// The decisions a task keeps.
const DECISIONS_MAX: usize = 60;
/// The Rust check KesherAI runs itself for a change in kesherd (`RUST_CHECK`).
const RUST_CHECK: &str = "cargo test --manifest-path apps/kesherd/Cargo.toml --workspace --locked";

fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The first `max` UTF-16 units, as `String.slice` counts them (a character is never cut in half).
fn head(s: &str, max: usize) -> &str {
    let mut units = 0;
    let end = s.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > max
    });
    &s[..end.map_or(s.len(), |(i, _)| i)]
}

fn words(s: &str) -> Vec<&str> {
    s.split(js_space).filter(|w| !w.is_empty()).collect()
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

fn object(members: Vec<(&str, Option<Value>)>) -> Value {
    Value::Obj(members.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect())
}

fn text(s: &str) -> Option<Value> {
    Some(Value::text(s))
}

fn number(n: u64) -> Option<Value> {
    Some(Value::number(n as f64))
}

/// Random bytes as hex; `None` when the system gives none (then nothing is asked: a guessable id is no ask).
fn random_hex<const N: usize>() -> Option<String> {
    let mut bytes = [0; N];
    rand::fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// A member of an object; the last one of a repeated name, as `JSON.parse` keeps it.
fn member<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The remembered tiers of kinds of steps.

/// A kind of step the owner decided about, as it is stored (`StepRule`).
#[derive(Debug, Clone, PartialEq)]
pub struct Remembered {
    /// The key of [`policy::step_rule_key`].
    pub key: String,
    /// `true` for "always allow", `false` for "blocked".
    pub always: bool,
    /// When it was decided, ms.
    pub at: u64,
}

impl Remembered {
    /// The stored form.
    pub fn to_value(&self) -> Value {
        object(vec![("key", text(&self.key)), ("tier", text(if self.always { "always" } else { "blocked" })), ("at", number(self.at))])
    }
}

/// Reads stored rules: only well formed ones, no duplicate keys, the newest [`STEP_RULES_MAX`].
pub fn step_rules_of(raw: &Value) -> Vec<Remembered> {
    let Value::Arr(items) = raw else { return Vec::new() };
    let mut out: Vec<Remembered> = Vec::new();
    for r in items {
        let Some(key) = member(r, "key").and_then(Value::as_str) else { continue };
        if key.is_empty() || key.encode_utf16().count() > STEP_RULE_KEY_MAX {
            continue;
        }
        let always = match member(r, "tier").and_then(Value::as_str) {
            Some("always") => true,
            Some("blocked") => false,
            _ => continue,
        };
        let at = member(r, "at").and_then(Value::as_f64).filter(|n| n.is_finite()).map_or(0, |n| n as u64);
        let rule = Remembered { key: key.to_string(), always, at };
        match out.iter_mut().find(|x| x.key == rule.key) {
            Some(slot) => *slot = rule,
            None => out.push(rule),
        }
    }
    let extra = out.len().saturating_sub(STEP_RULES_MAX);
    out.split_off(extra)
}

/// Adds or replaces a rule (the same key), keeping the newest [`STEP_RULES_MAX`].
pub fn with_step_rule(rules: &[Remembered], rule: Remembered) -> Vec<Remembered> {
    let mut out: Vec<Remembered> = rules.iter().filter(|r| r.key != rule.key).cloned().collect();
    out.push(rule);
    let extra = out.len().saturating_sub(STEP_RULES_MAX);
    out.split_off(extra)
}

fn for_policy(rules: &[Remembered]) -> Vec<StepRule> {
    rules.iter().map(|r| StepRule { key: r.key.clone(), always: r.always }).collect()
}

// ---------------------------------------------------------------------------------------------------------------------
// One step of a running agent.

/// The option to answer an agent's question with, from its own options as (id, kind). `None`: it offered none of the
/// wanted kind, and the question is left unanswered (never the other answer).
pub fn option_for<'a>(options: &[(&'a str, &str)], allow: bool) -> Option<&'a str> {
    let want = if allow { ["allow_once", "allow_always"] } else { ["reject_once", "reject_always"] };
    want.iter().find_map(|k| options.iter().find(|(_, kind)| kind == k).map(|(id, _)| *id))
}

/// Cleans the owner's edit of an asked command: one line, spaces collapsed, at most [`STEP_EDIT_MAX`].
pub fn clean_step_edit(raw: &str) -> Option<String> {
    if raw.chars().any(|c| u32::from(c) < 32 || c == '\u{7f}') {
        return None;
    }
    let mut one = String::with_capacity(raw.len());
    for c in raw.chars() {
        if c != ' ' || !one.ends_with(' ') {
            one.push(c);
        }
    }
    let one = trim(&one);
    (!one.is_empty() && one.encode_utf16().count() <= STEP_EDIT_MAX).then(|| one.to_string())
}

/// The tier a verdict stands for (`tierOfVerdict`).
pub fn tier_of(verdict: Verdict) -> &'static str {
    match verdict {
        Verdict::Allow => "always",
        Verdict::Deny => "blocked",
        Verdict::Ask => "ask",
    }
}

/// How an asked step ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    /// The owner allowed it.
    Allow,
    /// The owner refused it, or edited it.
    Deny,
    /// Nobody answered: refused.
    Timeout,
}

impl Answer {
    /// The word in the decision log.
    pub fn word(self) -> &'static str {
        match self {
            Answer::Allow => "allow",
            Answer::Deny => "deny",
            Answer::Timeout => "timeout",
        }
    }
}

/// What the owner pressed on a step's card.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StepDecision {
    /// Once.
    Allow,
    /// Not this one.
    Deny,
    /// And remember the kind as "always".
    AllowAlways,
    /// And remember the kind as "blocked".
    DenyAlways,
}

impl StepDecision {
    /// As the route reads it: anything else is a refusal.
    pub fn parse(word: &str) -> StepDecision {
        match word {
            "allow" => StepDecision::Allow,
            "allow-always" => StepDecision::AllowAlways,
            "deny-always" => StepDecision::DenyAlways,
            _ => StepDecision::Deny,
        }
    }
}

/// One row of a task's decision log.
#[derive(Debug, Clone, PartialEq)]
pub struct Decision {
    /// When, ms.
    pub at: u64,
    /// The policy's verdict after the owner's tiers.
    pub verdict: PolicyVerdict,
    /// The command the owner put in its place.
    pub edited: Option<String>,
    /// How an asked (or refused without asking) step ended.
    pub answer: Option<Answer>,
}

impl Decision {
    /// The stored form, members in the TypeScript's order.
    pub fn to_value(&self) -> Value {
        object(vec![
            ("at", number(self.at)),
            ("verdict", text(self.verdict.verdict.as_str())),
            ("what", text(&self.verdict.what)),
            ("rule", text(&self.verdict.rule)),
            ("tier", text(tier_of(self.verdict.verdict))),
            ("edited", self.edited.as_deref().map(Value::text)),
            ("answer", self.answer.map(|a| Value::text(a.word()))),
        ])
    }
}

/// The open ask of a step (`InboxApprovalAsk`).
#[derive(Debug, Clone, PartialEq)]
pub struct ApprovalAsk {
    /// What an answer must name.
    pub request_id: String,
    /// The step in a few words.
    pub what: String,
    /// The agent's title for it.
    pub why: Option<String>,
    /// The work branch.
    pub place: String,
    /// The rule that made it an ask.
    pub rule: String,
    /// When it is refused, ms.
    pub until: u64,
    /// The kind, when it can be remembered.
    pub rule_key: Option<String>,
    /// Whether it is a command the owner may edit.
    pub editable: bool,
}

impl ApprovalAsk {
    /// The stored form (`pending`).
    pub fn to_value(&self) -> Value {
        object(vec![
            ("requestId", text(&self.request_id)),
            ("what", text(&self.what)),
            ("why", self.why.as_deref().map(Value::text)),
            ("where", text(&self.place)),
            ("rule", text(&self.rule)),
            ("until", number(self.until)),
            ("ruleKey", self.rule_key.as_deref().map(Value::text)),
            ("editable", self.editable.then_some(Value::Bool(true))),
        ])
    }
}

/// What the engine reads afresh for each step.
#[derive(Debug, Clone, Copy)]
pub struct StepNow<'a> {
    /// The clock, ms.
    pub now: u64,
    /// The owner's remembered tiers.
    pub rules: &'a [Remembered],
    /// Settings > Task inbox > ask about unsure steps.
    pub ask_steps: bool,
    /// The run is being stopped (the guard or the owner): nothing more is asked.
    pub stopping: bool,
    /// How many decisions the task's log holds already.
    pub decided: usize,
}

/// What a permission question leads to.
#[derive(Debug)]
pub enum Step {
    /// Decided now: answer the agent.
    Decided {
        /// Whether to allow it.
        allow: bool,
        /// The row for the log.
        decision: Decision,
    },
    /// The owner is asked: show `ask`, then [`StepGate::wait`].
    Asked {
        /// The card.
        ask: ApprovalAsk,
        /// The row for the log; [`Settled`] completes it.
        decision: Decision,
        /// What [`StepGate::wait`] waits on.
        waiter: Waiter,
    },
}

/// The waiting end of one ask.
#[derive(Debug)]
pub struct Waiter {
    request_id: String,
    answer: Receiver<Settled>,
}

/// How a wait ended.
#[derive(Debug, Clone, PartialEq)]
pub struct Settled {
    /// Only [`Answer::Allow`] lets the step run.
    pub answer: Answer,
    /// The command the owner put in its place.
    pub edited: Option<String>,
}

#[derive(Debug)]
struct Open {
    request_id: String,
    until: u64,
    what: String,
    rule_key: Option<String>,
    editable: bool,
    send: SyncSender<Settled>,
}

#[derive(Debug, Default)]
struct Run {
    open: Option<Open>,
    edited: Option<String>,
    hint: Option<String>,
    refused: Option<(String, String)>,
}

/// Why an edit was not taken.
#[derive(Debug, Clone, PartialEq)]
pub struct NoEdit {
    /// HTTP: 410 no longer waiting, 400 not editable or bad text, 409 refused by the policy.
    pub code: u16,
    /// The message.
    pub error: String,
}

/// The permission questions of one run of one task.
#[derive(Debug)]
pub struct StepGate {
    task: String,
    branch: String,
    ctx: PolicyContext,
    timeout_ms: u64,
    run: Mutex<Run>,
}

impl StepGate {
    /// A gate for a run: the task's worktree, paths and commands, and how long an ask waits.
    pub fn new(task: &str, branch: &str, ctx: PolicyContext, timeout_ms: u64) -> StepGate {
        StepGate { task: task.to_string(), branch: branch.to_string(), ctx, timeout_ms, run: Mutex::default() }
    }

    /// One permission question: the policy decides, or the owner does.
    pub fn request(&self, p: &Permission, at: StepNow<'_>) -> Step {
        let base = policy::decide_step(p, &self.ctx);
        // The owner's tiers only decide a step the policy is unsure about.
        let rule_key = if base.verdict == Verdict::Ask { policy::step_rule_key(p, &self.ctx.worktree) } else { None };
        let mut v = policy::apply_step_rules(base, rule_key.as_deref(), &for_policy(at.rules));
        let mut run = locked(&self.run);
        // The command the owner put in with Edit: allowed once, and only past "unsure", never past a hard rule.
        if run.edited.as_deref().is_some_and(|e| policy::is_edited_step(p, e)) {
            run.edited = None;
            if v.verdict == Verdict::Ask {
                v = PolicyVerdict { verdict: Verdict::Allow, rule: "edited by you".to_string(), what: v.what };
            }
        }
        let mut decision = Decision { at: at.now, verdict: v.clone(), edited: None, answer: None };
        if v.verdict != Verdict::Ask {
            let allow = v.verdict == Verdict::Allow;
            if !allow {
                run.refused = Some((v.what, v.rule));
            }
            return Step::Decided { allow, decision };
        }
        // One approval per task (the Run press): an unsure step is refused, not asked, unless the owner wants asks.
        let number = (at.decided + 1).min(DECISIONS_MAX);
        let mut request_id = Some(format!("{}-{number}", self.task));
        if at.decided >= DECISIONS_MAX {
            request_id = request_id.zip(random_hex::<8>()).map(|(id, end)| format!("{id}-{end}"));
        }
        let Some(request_id) = request_id.filter(|_| !at.stopping && at.ask_steps) else {
            run.refused = Some((v.what, v.rule));
            decision.answer = Some(Answer::Deny);
            return Step::Decided { allow: false, decision };
        };
        let ask = ApprovalAsk {
            request_id: request_id.clone(),
            what: v.what.clone(),
            why: (!p.title.is_empty()).then(|| head(&p.title, 300).to_string()),
            place: self.branch.clone(),
            rule: v.rule.clone(),
            until: at.now.saturating_add(self.timeout_ms),
            rule_key: rule_key.clone(),
            editable: policy::step_command_of(p).is_some(),
        };
        let (send, answer) = sync_channel(1);
        // A second question replaces the first, whose wait then ends refused.
        run.open = Some(Open { request_id: request_id.clone(), until: ask.until, what: v.what, rule_key, editable: ask.editable, send });
        Step::Asked { ask, decision, waiter: Waiter { request_id, answer } }
    }

    /// Waits for the answer of an ask, at most its time.
    pub fn wait(&self, waiter: Waiter) -> Settled {
        let timeout = Settled { answer: Answer::Timeout, edited: None };
        match waiter.answer.recv_timeout(Duration::from_millis(self.timeout_ms)) {
            Ok(settled) => settled,
            Err(_) => {
                let mut run = locked(&self.run);
                if run.open.as_ref().is_some_and(|o| o.request_id == waiter.request_id) {
                    run.open = None;
                }
                // An answer taken just as the time ran out was already confirmed to whoever gave it.
                waiter.answer.try_recv().unwrap_or(timeout)
            }
        }
    }

    /// Takes the open ask `request_id`, if it is still within its time.
    fn take(run: &mut Run, request_id: &str, now: u64) -> Option<Open> {
        run.open.take_if(|o| o.request_id == request_id && now < o.until)
    }

    /// The owner's answer. `None`: that step is no longer waiting. `Some`: taken, with the rule to remember.
    pub fn answer(&self, request_id: &str, decision: StepDecision, now: u64) -> Option<Option<Remembered>> {
        // Held until the answer is sent, so a wait that times out now sees it.
        let mut run = locked(&self.run);
        let open = Self::take(&mut run, request_id, now)?;
        let allow = matches!(decision, StepDecision::Allow | StepDecision::AllowAlways);
        let remember = matches!(decision, StepDecision::AllowAlways | StepDecision::DenyAlways);
        let answer = if allow { Answer::Allow } else { Answer::Deny };
        // A run that ended meanwhile takes no answer.
        open.send.try_send(Settled { answer, edited: None }).ok()?;
        Some(open.rule_key.filter(|_| remember).map(|key| Remembered { key, always: allow, at: now }))
    }

    /// The owner's "Edit": the new command meets the same policy and tiers; when it passes, the asked step is refused
    /// and the agent is told ([`StepGate::take_hint`], after cancelling its turn) to run that command instead.
    ///
    /// # Errors
    /// The step is no longer waiting, is not a command, the text is bad, or the policy refuses it (the step then stays
    /// waiting).
    pub fn edit_step(&self, request_id: &str, raw: &str, rules: &[Remembered], now: u64) -> Result<String, NoEdit> {
        let no = |code, error: &str| NoEdit { code, error: error.to_string() };
        let gone = || no(410, "That step is no longer waiting.");
        let mut run = locked(&self.run);
        let Some(open) = run.open.as_ref().filter(|o| o.request_id == request_id && now < o.until) else { return Err(gone()) };
        if !open.editable {
            return Err(no(400, "Only a command step can be edited."));
        }
        let Some(command) = clean_step_edit(raw) else { return Err(no(400, "Write the command on one line, at most 200 characters.")) };
        let v = policy::check_step_edit(&command, &self.ctx, &for_policy(rules));
        if v.verdict == Verdict::Deny {
            return Err(no(409, &format!("Not allowed: {}.", v.rule)));
        }
        let Some(open) = run.open.take() else { return Err(gone()) };
        open.send.try_send(Settled { answer: Answer::Deny, edited: Some(command.clone()) }).map_err(|_| gone())?;
        run.hint = Some(format!("The owner edited your last step before allowing it. Do not run `{}`. Run exactly this command instead, once: {command}\n\nThen continue the task.", open.what));
        run.edited = Some(command.clone());
        Ok(command)
    }

    /// The prompt to send next after an edit.
    pub fn take_hint(&self) -> Option<String> {
        locked(&self.run).hint.take()
    }

    /// The last step refused without the owner saying so, as (what, rule).
    pub fn refused(&self) -> Option<(String, String)> {
        locked(&self.run).refused.clone()
    }

    /// The run is stopped: an open ask ends refused.
    pub fn stop(&self) {
        if let Some(open) = locked(&self.run).open.take() {
            // A waiter that is gone needs no answer.
            let _ = open.send.try_send(Settled { answer: Answer::Deny, edited: None });
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The Run ask.

/// "Run this task?" (`InboxRunAsk`): one yes is one run.
#[derive(Debug, Clone, PartialEq)]
pub struct RunAsk {
    /// What an answer must name.
    pub request_id: String,
    /// When it was asked, ms.
    pub at: u64,
    /// When it lapses, ms.
    pub until: u64,
    /// Runs left today.
    pub left: u64,
    /// For "Next in line — Start?": the task that ended and how many more wait.
    pub next: Option<(String, u64)>,
}

impl RunAsk {
    /// A fresh ask; `None` when the system gives no random id (nothing is then asked).
    pub fn new(now: u64, timeout_ms: u64, cap: u64, used: u64, next: Option<(String, u64)>) -> Option<RunAsk> {
        Some(RunAsk { request_id: random_hex::<12>()?, at: now, until: now.saturating_add(timeout_ms), left: cap.saturating_sub(used), next })
    }

    /// The stored form (`runAsk`).
    pub fn to_value(&self) -> Value {
        let next = self.next.as_ref().map(|(done, more)| object(vec![("done", text(done)), ("more", number(*more))]));
        object(vec![("requestId", text(&self.request_id)), ("at", number(self.at)), ("until", number(self.until)), ("left", number(self.left)), ("next", next)])
    }

    /// Reads a stored ask; `None` for one without its id or its time, which starts nothing.
    pub fn from_value(v: &Value) -> Option<RunAsk> {
        let n = |v: &Value, key: &str| member(v, key).and_then(Value::as_f64).map(|x| x as u64);
        let request_id = member(v, "requestId").and_then(Value::as_str).filter(|s| !s.is_empty())?.to_string();
        let next = member(v, "next").map(|x| (member(x, "done").and_then(Value::as_str).unwrap_or_default().to_string(), n(x, "more").unwrap_or(0)));
        Some(RunAsk { request_id, at: n(v, "at").unwrap_or(0), until: n(v, "until")?, left: n(v, "left").unwrap_or(0), next })
    }

    /// Whether its time is over.
    pub fn expired(&self, now: u64) -> bool {
        self.until <= now
    }
}

/// The note on the tasks of a line cleared because its "Next in line" ask lapsed.
pub const EXPIRED_CLEARED_NOTE: &str = "The ask expired and the queue was cleared; press Run when you want it.";
/// The note on the tasks of a line the owner cleared.
pub const CLEARED_NOTE: &str = "The queue was cleared; press Run when you want it.";

/// What the owner pressed on a Run ask.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunDecision {
    /// Run / Start.
    Allow,
    /// Not now.
    Deny,
    /// Leave this one, ask about the one after.
    Skip,
    /// Empty the line.
    Clear,
}

impl RunDecision {
    /// As the route reads it: anything else is "Not now".
    pub fn parse(word: &str) -> RunDecision {
        match word {
            "allow" => RunDecision::Allow,
            "skip" => RunDecision::Skip,
            "clear" => RunDecision::Clear,
            _ => RunDecision::Deny,
        }
    }
}

/// What an answered Run ask asks of the engine.
#[derive(Debug, Clone, PartialEq)]
pub enum RunAnswer {
    /// Run it now, approved by the answerer (the engine still checks that it can run).
    Start,
    /// A local-model task: hand it to the board.
    HandToLocal,
    /// The task does not start.
    No {
        /// The task's note.
        note: &'static str,
        /// It leaves the line and does not start by itself afterwards.
        unqueued: bool,
        /// The line to empty, with [`CLEARED_NOTE`].
        clear_line: Option<&'static str>,
        /// Ask about the next of this line: the title of the task that ended, and the line.
        ask_next: Option<(String, &'static str)>,
    },
}

/// The answer to the Run ask in `open`. `by` is who answered, as the caller verified it (a paired device, or "pc").
/// `None`: no such ask, it lapsed, or nobody is named. The ask is taken either way it is answered.
pub fn answer_run(open: &mut Option<RunAsk>, request_id: &str, decision: RunDecision, by: &str, run_by: &str, now: u64) -> Option<RunAnswer> {
    if by.is_empty() {
        return None;
    }
    let ask = open.take_if(|a| a.request_id == request_id && !a.expired(now))?;
    let local = run_by == "local";
    if decision == RunDecision::Allow {
        return Some(if local { RunAnswer::HandToLocal } else { RunAnswer::Start });
    }
    let unqueued = run_by == "antigravity";
    let line = if local { "local" } else { "antigravity" };
    Some(match ask.next {
        Some(_) if decision == RunDecision::Clear => RunAnswer::No { note: CLEARED_NOTE, unqueued, clear_line: Some(line), ask_next: None },
        Some((done, _)) => RunAnswer::No { note: "Skipped for now; press Run when you want it.", unqueued, clear_line: None, ask_next: Some((done, line)) },
        None => RunAnswer::No { note: "Not now.", unqueued, clear_line: None, ask_next: None },
    })
}

// ---------------------------------------------------------------------------------------------------------------------
// The ask before one chat message goes to Antigravity.

/// What the message is, for the card and the phone.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MessageInfo {
    /// The card's title.
    pub title: String,
    /// The message.
    pub text: String,
    /// The chat.
    pub place: String,
}

/// Today's limit and quota when a message is asked.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Settings > Task inbox > daily cap.
    pub cap: u64,
    /// Runs counted today.
    pub used: u64,
    /// Antigravity's quota is out until then, ms.
    pub quota_until: Option<u64>,
}

struct Message {
    ask: RunAsk,
    info: MessageInfo,
    send: SyncSender<Answer>,
}

/// The open message asks. They are never saved: a restart refuses them.
#[derive(Default)]
pub struct MessageAsks {
    open: Mutex<Vec<Message>>,
}

/// The waiting end of a message ask.
pub struct MessageWaiter {
    /// The ask to show.
    pub ask: RunAsk,
    answer: Receiver<Answer>,
}

impl MessageAsks {
    /// Asks "Run this in Antigravity?"; one ask for one message, never remembered.
    ///
    /// # Errors
    /// The quota ran out or today's limit is reached (429), or no id could be made (500): nothing is asked.
    pub fn ask(&self, info: &MessageInfo, now: u64, timeout_ms: u64, limits: Limits) -> Result<MessageWaiter, (u16, String)> {
        if let Some(until) = limits.quota_until.filter(|u| *u > now) {
            return Err((429, format!("Antigravity's quota ran out; it can run again at {}.", crate::date::iso(until as f64))));
        }
        if limits.used >= limits.cap {
            return Err((429, format!("Today's limit of {} Antigravity runs is reached (Settings > Task inbox).", limits.cap)));
        }
        let ask = RunAsk::new(now, timeout_ms, limits.cap, limits.used, None).ok_or((500, "No randomness.".to_string()))?;
        let info = MessageInfo { title: head(&info.title, 200).to_string(), text: head(&info.text, 2000).to_string(), place: head(&info.place, 200).to_string() };
        let (send, answer) = sync_channel(1);
        locked(&self.open).push(Message { ask: ask.clone(), info, send });
        Ok(MessageWaiter { ask, answer })
    }

    /// The open asks with what they are about, for the hub.
    pub fn open(&self) -> Vec<(RunAsk, MessageInfo)> {
        locked(&self.open).iter().map(|m| (m.ask.clone(), m.info.clone())).collect()
    }

    fn take(&self, request_id: &str) -> Option<Message> {
        let mut open = locked(&self.open);
        let at = open.iter().position(|m| m.ask.request_id == request_id)?;
        Some(open.remove(at))
    }

    /// Waits for the answer, at most `timeout_ms`.
    pub fn wait(&self, waiter: MessageWaiter, timeout_ms: u64) -> Answer {
        match waiter.answer.recv_timeout(Duration::from_millis(timeout_ms)) {
            Ok(answer) => answer,
            Err(_) => {
                drop(self.take(&waiter.ask.request_id));
                waiter.answer.try_recv().unwrap_or(Answer::Timeout)
            }
        }
    }

    /// The chat was cancelled.
    pub fn cancel(&self, request_id: &str) {
        if let Some(m) = self.take(request_id) {
            let _ = m.send.try_send(Answer::Deny);
        }
    }

    /// The owner's answer; `Ok(false)` when no such ask is open. `count` adds a run to today's count and saves it,
    /// answering false when the limit was reached meanwhile (the message is then refused).
    ///
    /// # Errors
    /// What `count` could not save: the ask stays open and nothing runs.
    pub fn answer(&self, request_id: &str, allow: bool, by: &str, now: u64, count: impl FnOnce() -> Result<bool, String>) -> Result<bool, String> {
        if by.is_empty() {
            return Ok(false);
        }
        // Taken out first, so two taps cannot count and run twice.
        let Some(m) = self.take(request_id) else { return Ok(false) };
        if m.ask.expired(now) {
            let _ = m.send.try_send(Answer::Timeout);
            return Ok(false);
        }
        let answer = match allow.then(count) {
            Some(Ok(true)) => Answer::Allow,
            Some(Err(e)) => {
                locked(&self.open).push(m);
                return Err(e);
            }
            _ => Answer::Deny,
        };
        let _ = m.send.try_send(answer);
        Ok(true)
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Starting without a Run tap.

/// The inbox's security and privacy checks on the task (`failoverTask`).
#[derive(Debug, Clone, Copy, Default)]
pub struct UnattendedChecks {
    /// The routing reads it as security or infrastructure work.
    pub sensitive: bool,
    /// The relay may take it.
    pub relay_ok: bool,
    /// A service that may train may take it.
    pub train_ok: bool,
}

/// What JavaScript takes as true.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(other) => other.as_f64().is_none_or(|n| n != 0.0),
    }
}

/// Whether nothing about an Antigravity task asks for the owner's own tap (not: whether it may start now).
pub fn may_run_unattended(task: &Value, checks: UnattendedChecks) -> bool {
    let word = |key: &str| member(task, key).and_then(Value::as_str);
    let clean = member(task, "sensitivity").and_then(|s| member(s, "level")).and_then(Value::as_str) == Some("clean");
    word("runBy") == Some("antigravity")
        && !truthy(member(task, "standing"))
        && !truthy(member(task, "held"))
        && matches!(word("from"), Some("claude" | "roee" | "self-work"))
        && word("risk") != Some("high")
        && clean
        && !checks.sensitive
        && checks.relay_ok
        && checks.train_ok
}

/// Whether a text (a prompt, a question) holds no key, address or personal path, so a service that may train on it may
/// read it: the diff scan over its lines.
pub fn text_is_clean(text: &str, username: Option<&str>, home: Option<&str>) -> bool {
    let added: Vec<String> = text.split('\n').map(|l| format!("+{l}")).collect();
    policy::scan_diff(&added.join("\n"), username, home).is_empty()
}

// ---------------------------------------------------------------------------------------------------------------------
// The check commands KesherAI runs itself.

fn parts(command: &str) -> impl Iterator<Item = &str> {
    command.split("&&").map(trim).filter(|p| !p.is_empty())
}

/// The check of a task: its own, then the base checks for a code task that its own does not already run.
pub fn run_check_of(check: &str, kind: &str, base: &str) -> String {
    let own = trim(check);
    if kind == "research" || kind == "design" {
        return own.to_string();
    }
    let mut all: Vec<&str> = parts(own).collect();
    for b in parts(base) {
        if !all.contains(&b) {
            all.push(b);
        }
    }
    all.join(" && ")
}

/// Programs a check part may start with: such a part is a command, never prose.
const COMMAND_WORDS: [&str; 37] = ["node", "pnpm", "npm", "npx", "yarn", "bun", "deno", "git", "tsc", "eslint", "vitest", "jest", "python", "python3", "py", "pip", "cargo", "go", "dotnet", "make", "cmake", "gradle", "mvn", "powershell", "pwsh", "cmd", "bash", "sh", "rg", "curl", "wget", "rm", "del", "adb", "docker", "ollama", "godot"];

/// `s` with each quoted stretch written as `x`.
fn unquoted(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(at) = rest.find(['"', '\'']) {
        let quote = &rest[at..at + 1];
        match rest[at + 1..].find(quote) {
            Some(len) => {
                out.push_str(&rest[..at]);
                out.push('x');
                rest = &rest[at + len + 2..];
            }
            None => {
                out.push_str(&rest[..=at]);
                rest = &rest[at + 1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Whether a check part is a sentence describing what to check rather than a command: not run and not a failure.
pub fn is_prose_check(part: &str) -> bool {
    let s = trim(part);
    if s.is_empty() {
        return false;
    }
    let w = words(s);
    let result_verb = pattern(r"(\A|{S})(passes|pass|fails|exists?|shows?|has|have|is|are|prints|plays|refuses|returns|gives?|uses|parses|works|gets|answers|cannot|must|should)([{S}.,;:]|\z)", false);
    if w.len() >= 4 && found(&result_verb, &unquoted(&w[1..].join(" "))) {
        return true;
    }
    let first = w[0];
    let lower = first.to_lowercase();
    let program = [".exe", ".cmd", ".bat"].iter().find_map(|e| lower.strip_suffix(e)).unwrap_or(&lower);
    let script = [".js", ".mjs", ".cjs", ".ts", ".ps1", ".sh", ".py"].iter().any(|e| lower.ends_with(e));
    if COMMAND_WORDS.contains(&program) || script || first.contains(['\\', '/']) || first.starts_with('-') {
        return false;
    }
    if !s.is_ascii() {
        return true;
    }
    let b = first.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_uppercase() && b[1].is_ascii_lowercase() && w.len() >= 3 {
        return true;
    }
    w.len() >= 5 && found(&pattern(r"[a-z][.,:!?]({S}|\z)", false), s)
}

/// Splits a check into the commands KesherAI may run (each a plain command starting with an allowed one), the ones it
/// refuses and the sentences.
pub fn check_parts(check: &str, allowed: &[String]) -> Checks {
    let mut out = Checks::default();
    for raw in parts(check) {
        let argv = words(raw);
        let plain = !raw.contains([';', '|', '<', '>', '`', '$', '"', '\'', '\\', '&', '(', ')', '{', '}', '\n']);
        let listed = allowed.iter().any(|a| {
            let want = words(a);
            !want.is_empty() && want.iter().enumerate().all(|(i, w)| argv.get(i) == Some(w))
        });
        if plain && listed {
            out.run.push(argv.iter().map(|w| (*w).to_string()).collect());
        } else if is_prose_check(raw) {
            out.prose.push(head(raw, 120).to_string());
        } else {
            out.refused.push(head(raw, 120).to_string());
        }
    }
    out
}

/// The biggest manifest read.
const MANIFEST_MAX: u64 = 512 * 1024;

/// A small file's text; empty when it is missing, too big or unreadable.
fn read(dir: &Path, name: &str) -> String {
    let file = dir.join(name);
    match std::fs::metadata(&file) {
        Ok(m) if m.is_file() && m.len() <= MANIFEST_MAX => std::fs::read(&file).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default(),
        _ => String::new(),
    }
}

fn node_checks(dir: &Path) -> Vec<String> {
    let Some(manifest) = Value::parse(&read(dir, "package.json")) else { return Vec::new() };
    let scripts = member(&manifest, "scripts");
    let has = |name: &str| scripts.and_then(|s| member(s, name)).and_then(Value::as_str).is_some_and(|s| !s.contains("no test specified"));
    let there = |name: &str| dir.join(name).exists();
    let run = if there("pnpm-lock.yaml") {
        "pnpm -s"
    } else if there("yarn.lock") {
        "yarn run"
    } else if there("bun.lockb") || there("bun.lock") {
        "bun run"
    } else {
        "npm run -s"
    };
    let names: Vec<&str> = if has("check") { vec!["check"] } else { ["typecheck", "lint", "test"].into_iter().filter(|n| has(n)).collect() };
    names.iter().map(|n| format!("{run} {n}")).collect()
}

fn uses_pytest(dir: &Path) -> bool {
    if ["pytest.ini", "conftest.py", "tests/conftest.py"].iter().any(|f| dir.join(f).exists()) {
        return true;
    }
    let configured = pattern(r#"\[tool\.pytest|["']pytest(["'<>=~!\[; ])"#, false);
    let bare = pattern(r"\Apytest{S}*=", false);
    let toml = read(dir, "pyproject.toml");
    let lines = |s: &str, m: &grep_regex::RegexMatcher| s.split(['\n', '\r']).any(|l| found(m, l));
    found(&configured, &toml)
        || lines(&toml, &bare)
        || read(dir, "setup.cfg").contains("[tool:pytest]")
        || read(dir, "tox.ini").contains("[pytest]")
        || ["requirements.txt", "requirements-dev.txt", "dev-requirements.txt"].iter().any(|f| lines(&read(dir, f), &pattern(r"\Apytest(\z|[^0-9A-Za-z_-])", true)))
}

/// The commands that check a project, chosen by its files: nothing read from them goes into a command.
pub fn detect_project_checks(dir: Option<&Path>, windows: bool) -> Vec<String> {
    let Some(dir) = dir.filter(|d| !d.as_os_str().is_empty()) else { return Vec::new() };
    let mut out = node_checks(dir);
    if dir.join("Cargo.toml").exists() {
        out.push("cargo test".to_string());
    }
    if dir.join("go.mod").exists() {
        out.push("go test ./...".to_string());
    }
    if uses_pytest(dir) {
        out.push(format!("{} -B -m pytest -p no:cacheprovider", if windows { "python" } else { "python3" }));
    }
    out
}

/// Lets a refused part run when it is exactly a detected command.
pub fn allow_detected(mut checks: Checks, detected: &[String]) -> Checks {
    let (extra, refused): (Vec<String>, Vec<String>) = checks.refused.into_iter().partition(|r| detected.contains(r));
    checks.run.extend(extra.iter().map(|r| r.split(' ').map(str::to_string).collect()));
    checks.refused = refused;
    checks
}

/// What the check commands of a finished code task are chosen from.
#[derive(Debug, Clone, Copy)]
pub struct CheckInput<'a> {
    /// The task's own `check`.
    pub check: &'a str,
    /// Its kind.
    pub kind: &'a str,
    /// Settings > Task inbox > baseCheck; `None`: the project's detected checks.
    pub base: Option<&'a str>,
    /// Settings > Task inbox > commands.
    pub commands: &'a [String],
    /// The project's folder.
    pub repo: Option<&'a Path>,
    /// The changed files.
    pub files: &'a [String],
    /// Whether this computer runs Windows.
    pub windows: bool,
}

/// The check commands for the changed files, as the app's `checkParts` splits them.
#[derive(Default)]
pub struct Checks {
    /// Allowed commands, each an argument list.
    pub run: Vec<Vec<String>>,
    /// Commands not on the allowed list: reported, never run.
    pub refused: Vec<String>,
    /// Sentences that describe a check.
    pub prose: Vec<String>,
}

/// The check commands of a finished task, as `finish` chooses them (it runs the first six).
pub fn checks_for(i: CheckInput<'_>) -> Checks {
    let detected = detect_project_checks(i.repo, i.windows);
    let base = i.base.map_or_else(|| detected.join(" && "), str::to_string);
    let mut out = check_parts(&run_check_of(i.check, i.kind, &base), i.commands);
    if i.base.is_none() {
        out = allow_detected(out, &detected);
    }
    let cargo = |a: &Vec<String>| a.first().is_some_and(|w| w == "cargo");
    if i.files.iter().any(|f| f.starts_with("apps/kesherd/")) && !out.run.iter().any(cargo) {
        out.run.extend(check_parts(RUST_CHECK, i.commands).run);
    }
    out
}

/// Why a check command is not started (`commandPlan`): on Windows a program other than git goes through `cmd.exe`, so
/// no argument may hold shell syntax.
pub fn command_refusal(argv: &[String], windows: bool) -> Option<&'static str> {
    let Some(program) = argv.first().filter(|p| !p.is_empty()) else { return Some("No command.") };
    let git = program.eq_ignore_ascii_case("git") || program.eq_ignore_ascii_case("git.exe");
    (windows && !git && argv.iter().any(|a| a.contains(['&', '|', '<', '>', '^', '%', '"', '`', ';', '(', ')']))).then_some("Refused: shell characters.")
}
