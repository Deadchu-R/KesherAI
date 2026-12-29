//! What the engine's routes ask of the engine (WORK_PARTS TR8): the interface TR10 implements. The routes
//! (`port/task_engine.rs`) check the request and who sent it; an [`Engine`] does the work and words its own refusals.
//! Until one is seated every route declines, so the app's runner stays the only one.

use std::sync::{Arc, PoisonError, RwLock};

pub use super::gate::{RunDecision, StepDecision};
pub use super::state::Refusal;
use crate::json::Value;

/// One request to the engine. `by` is who the app verified: `pc`, or a paired device's id.
#[derive(Debug, Clone, PartialEq)]
pub enum Call {
    /// The inbox state (`InboxState`).
    State { here: bool, tz: Option<f64> },
    /// One task.
    Task { id: String },
    /// The review pane of a task.
    Review { id: String, open_pr: Option<f64> },
    /// The owner's answer in the review pane: `approved`, `rejected` or `changes`.
    Decide { id: String, decision: &'static str, by: String, note: Value, pr: Option<f64> },
    /// "+ Task": the input of `TaskEngine.add`, as an object. The fields that widen, narrow or hold a task come only
    /// from the app on this computer (the route checks).
    Add { input: Value },
    /// A held task becomes a waiting one.
    Release { id: String },
    /// Run; `here` is this computer.
    Run { id: String, here: bool },
    /// Run for an ask a verified device answered (`run` with `approvedBy`): not a press, never "here".
    RunApproved { id: String, by: String },
    /// Stop; answers a boolean.
    Stop { id: String },
    /// Into the queue.
    QueueAdd { id: String, by: String },
    /// Out of the queue.
    QueueRemove { id: String },
    /// Asks the Run question again.
    AskRun { id: String },
    /// The answer to a chat agent's message ask; `false` when the id is not one.
    AnswerMessage { request: String, allow: bool, by: String },
    /// The answer to a Run ask; `null` when it is no longer open.
    AnswerRun { request: String, decision: RunDecision, by: String },
    /// The answer to a step's ask; `false` when it no longer waits.
    AnswerStep { id: String, request: String, decision: StepDecision },
    /// The owner's own command in place of the asked one.
    EditStep { id: String, request: String, edited: Value },
    /// The remembered tiers.
    StepRules,
    /// Takes one back; `false` when there is none.
    RemoveStepRule { key: String },
    /// Ends the task as not wanted; `note` is the app's own reason (none: "Skipped by you.").
    Skip { id: String, note: Option<String> },
    /// Ends the task as already built.
    MarkBuilt { id: String, note: Option<String> },
    /// Another executor.
    Reassign { id: String, to: &'static str, again: bool },
    /// The model; empty is the default.
    SetModel { id: String, model: String },
    /// The category.
    SetCategory { id: String, category: String },
    /// What the task may change.
    SetAllowedPaths { id: String, paths: Value },
    /// "Only this executor".
    SetOnlyThis { id: String, on: bool },
    /// "Check now".
    Sync { fresh: bool },
    /// The app saved its settings; the copy is in [`super::app_link::AppLink::copy`]. Answers the state.
    Settings { here: bool, tz: Option<f64> },
    /// The worktree cleanup (`CleanupResult`, with whole paths: the route keeps the names only).
    Cleanup { dry_run: bool },
    /// Claude Code's install and sign-in again; `null` when it is not there.
    CheckClaude,
    /// Codex's.
    CheckCodex,
    /// Why tasks fail, over the last days.
    Failures { days: f64 },
    /// A method of `TaskEngine` the app calls from its own code, by its name there (`port/task_engine.rs`, `METHODS`).
    Method { name: &'static str, args: Value },
}

/// The engine behind the routes.
pub trait Engine: Send + Sync {
    /// Does one request: the answer's value, or why not.
    fn call(&self, call: Call) -> Result<Value, Refusal>;
}

static SEAT: RwLock<Option<Arc<dyn Engine>>> = RwLock::new(None);

/// Puts the engine behind the routes, or takes it away.
pub fn seat(engine: Option<Arc<dyn Engine>>) {
    *SEAT.write().unwrap_or_else(PoisonError::into_inner) = engine;
}

/// The engine, when one is seated.
pub fn seated() -> Option<Arc<dyn Engine>> {
    SEAT.read().unwrap_or_else(PoisonError::into_inner).clone()
}
