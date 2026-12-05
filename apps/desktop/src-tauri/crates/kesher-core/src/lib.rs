//! Kesher Core - Hexagonal architecture domain layer.
//!
//! This crate contains pure domain logic with no Tauri or UI dependencies.
//! Types derive `ts_rs::TS` for automatic TypeScript binding generation.

pub mod domain;

pub use domain::*;