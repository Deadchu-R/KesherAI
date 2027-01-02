//! The real hosts of a run in kesherd (CP9-c, docs/RUST_SPLIT.md): which model a chat asks and how ([`choice`]), the
//! families' presets ([`presets`]), the model itself ([`chat`], a [`crate::turns::chat_run::ChatModel`]), the tools
//! offered to a run ([`tools`]) and where a run's changed files are recorded ([`records`]). `kesherd` builds a
//! [`chat::HostModel`] for `port/turn_chats.rs` only, which the app does not use while the group is not ready.
//!
//! Keys come only from what the app handed over in memory ([`chat::KeySource`], [`app_keys`], RUST_DECISIONS 2, KS2.1),
//! and the app's limits on a model call apply ([`limits`]). What is not
//! read here the same way as in the app is refused, so that the app runs it.

pub mod app_keys;
pub mod app_rules;
pub mod background;
pub mod chat;
pub mod choice;
pub mod limits;
pub mod presets;
pub mod records;
mod rules;
pub mod tools;
