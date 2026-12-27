//! `kesher-tools`: the agent's tools (docs/KESHERD.md, stage 6b). They are written against `kesher-core`'s interfaces
//! (`agent::api`, `agent::command_api`); the core never names this crate. Library only, like the rest of the agent port.
//!
//! - [`system_tools`]: running commands and reading web pages.
//! - [`tools_write`]: writing and editing files, with their undo records.
//! - [`unreal_check`]: the check of an Unreal C++ file after a write.
//! - [`web_parse`]: web pages as text, and search results.

pub mod system_tools;
pub mod tools_write;
pub mod unreal_check;
pub mod web_parse;
