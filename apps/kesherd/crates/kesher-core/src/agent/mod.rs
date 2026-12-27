//! The agent (docs/KESHERD.md, "The second split"): the interfaces its parts build against, and the parts of the loop
//! ported so far (library only, no endpoint).
pub mod acp;
pub mod api;
pub mod approvals;
pub mod budget;
pub mod code_intel;
pub mod command_api;
pub mod shell_host;
pub mod diff;
pub mod documents;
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
pub(crate) use kesher_base::scan;
pub mod shape;
pub mod team;
pub mod text;
pub mod todo;
/// The old path of [`crate::hash`], for the modules that still read it here (the write tools are in `kesher-tools`).
pub(crate) mod tools_write {
    pub(crate) use crate::hash::{sha256, Sha256};
}
pub mod undo;
pub mod usage;
