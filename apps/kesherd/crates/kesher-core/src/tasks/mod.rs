//! The task chain (docs/KESHERD.md, "The second split"): [`api`] holds the interfaces the other parts build against,
//! [`queue`] and [`policy`] the decisions (K12), [`runner`] the programs of the executors (K13).

pub mod api;
pub mod policy;
pub mod queue;
pub mod runner;
