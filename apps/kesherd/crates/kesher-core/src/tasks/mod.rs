//! The task chain (docs/KESHERD.md, "The second split"): [`api`] holds the interfaces the other parts build against,
//! [`queue`] and [`policy`] the decisions (K12), [`queue_file`] the queue file as a store (K97), [`runner`] the programs of the executors (K13), [`run`] one run from its claim to its end (K104),
//! [`outcome`], [`views`], [`failover`] and [`handoff`] what a run's end leads to, and [`sensitivity`] which tasks the
//! services that may train (Codex among them) may take (K105), [`eta`] the time estimates, [`inbox_delta`] the
//! list's changed-only answers (K11), [`gate`] what waits for the owner and what the answer does (TR6) and [`acp`]
//! the client of the agents that speak the Agent Client Protocol (K104), [`keys`] the model keys the app hands over (KS2.1), [`state`] what user actions write (TR3),
//! [`schedule`] what starts when (TR2), [`claude_run`] and [`codex_run`] Claude Code's and Codex's programs and
//! [`watch`] what stops a run (TR5), [`agy_run`] Antigravity's conversation, with [`agy_models`] and [`prompt`] (TR13);
//! [`engine_api`] what the engine's routes ask of it and [`app_link`] what it asks of the app (TR8). [`engine`] is the
//! engine itself (TR10, part built) over [`task_file`].

pub mod acp;
pub mod agy_models;
pub mod agy_quota;
pub mod agy_run;
pub mod api;
pub mod app_link;
pub mod chat_code;
pub mod chat_code_view;
pub mod claude_run;
pub mod codex_run;
pub mod dispatch_score;
pub mod engine;
pub mod engine_api;
pub mod eta;
pub mod failover;
pub mod gate;
pub mod handoff;
pub mod inbox_delta;
pub mod keys;
pub mod outcome;
pub mod policy;
pub mod prompt;
pub mod queue;
pub mod queue_file;
pub mod rescue;
pub mod run;
pub mod runner;
pub mod schedule;
pub mod sensitivity;
mod slug_table;
pub mod state;
pub mod task_file;
pub mod views;
pub mod watch;
pub mod worktree;
