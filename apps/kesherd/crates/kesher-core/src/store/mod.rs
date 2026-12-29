//! Storage (docs/KESHERD.md, "The second split"): [`api`] holds the interfaces the other parts build against.

pub mod api;
pub mod chats;
pub mod history;
pub mod history_feed;
pub(crate) mod library;
pub mod owner;
pub mod summaries;
pub(crate) mod undo_files;
mod unsaved;
