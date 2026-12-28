//! The gate (packages/core/src/gate/): the small model that looks at each chat message first. Sorting a message and
//! checking a plan are [`crate::gate_plan`]; here are the steps around them: translating a message in, the small
//! model's own turn, the front that sorts, and the plans that run model after model. Change both sides together.
//!
//! Nothing calls it yet (TO3.3): the model, the PC, the chat and the plans' file come in as traits.

pub mod front;
pub mod plans;
pub mod runner;
pub mod translate_in;
pub mod turn;

use std::sync::{Mutex, MutexGuard};

/// A lock that a panicked thread does not take away.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// `hasHebrew`.
pub fn has_hebrew(text: &str) -> bool {
    text.chars().any(|c| ('\u{590}'..='\u{5ff}').contains(&c))
}
