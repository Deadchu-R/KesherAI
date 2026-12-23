//! The agent (docs/KESHERD.md, "The second split"): the interfaces its parts build against, and the parts of the loop
//! ported so far (library only, no endpoint).
pub mod api;
pub mod approvals;
pub mod budget;
pub mod code_intel;
pub mod command_api;
pub mod shell_host;
pub mod diff;
pub mod execute;
pub mod external;
pub mod finish;
mod js;
pub mod projection;
pub mod prompt;
mod prompt_text;
pub mod routing;
pub mod run;
pub mod safety;
mod scan;
pub mod shape;
pub mod system_tools;
pub mod team;
pub mod text;
pub mod tools_write;
pub mod unreal_check;
pub mod undo;
pub mod usage;
pub mod web_parse;
