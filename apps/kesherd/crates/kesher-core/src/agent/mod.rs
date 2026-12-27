//! The agent (docs/KESHERD.md, "The second split"): the interfaces its parts build against, and the parts of the loop
//! ported so far (library only, no endpoint).
pub mod acp;
pub mod api;
pub mod approvals;
pub mod budget;
pub mod command_api;
pub mod shell_host;
pub mod diff;
pub mod execute;
pub mod external;
pub mod fit;
pub mod finish;
pub(crate) use kesher_base::js;
pub mod output_filter;
pub mod projection;
pub mod prompt;
mod prompt_text;
pub mod routing;
pub mod run;
pub mod safety;
pub mod shape;
pub mod team;
pub mod text;
pub mod todo;
pub mod undo;
pub mod usage;
