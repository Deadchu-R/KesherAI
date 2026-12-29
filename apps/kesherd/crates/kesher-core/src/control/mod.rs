//! Between an agent and the browser or the computer (`control-gate.ts`, `control-reviewer.ts`, `control-task.ts`;
//! MC1.4). The rules are [`crate::control_policy`] and [`crate::control_task_rules`]; here they are put in front of the
//! tools, with the computer tasks and their routes. Change it with the TypeScript. `tests/control_guard.rs` replays the recording. Library only: nothing is
//! switched over.

pub mod computer;
pub mod gate;
pub mod handover;
pub mod reviewer;
pub mod routes;
pub mod task;
