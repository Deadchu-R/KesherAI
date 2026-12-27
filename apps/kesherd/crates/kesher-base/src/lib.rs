//! `kesher-base`: what `kesher-core` and the tool crates both stand on (docs/KESHERD.md, stage 6b). It names no other
//! crate of this workspace. `kesher-core` re-exports these at their old paths.
//!
//! - [`agent_rules`]: the agent's command parsing and permission rules.
//! - [`date`]: JavaScript's `Date` as text.
//! - [`js`]: JavaScript's strings, for the agent modules.
//! - [`json`]: JSON as `JSON.stringify` writes it.
//! - [`owned`]: a file shared with the app, under its lock.
//! - [`scan`]: a small cursor for the patterns that need their captured parts.
//! - [`unity_processes`]: the running Unity editors, from their command lines.
//! - [`v8_math`]: JavaScript's `Math` functions to the bit.

pub mod agent_rules;
pub mod date;
pub mod js;
pub mod json;
pub mod owned;
pub mod scan;
pub mod unity_processes;
pub mod v8_math;
