//! The task chain (docs/KESHERD.md, "The second split"): [`api`] holds the interfaces the other parts build against,
//! [`queue`] and [`policy`] the decisions (K12), [`runner`] the programs of the executors (K13),
//! [`outcome`] and [`views`] what a run's end leads to (K105).

pub mod api;
pub mod outcome;
pub mod policy;
pub mod queue;
pub mod runner;
pub mod task_time;
pub mod views;
