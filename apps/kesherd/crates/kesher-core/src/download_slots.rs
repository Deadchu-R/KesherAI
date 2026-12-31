//! A few downloads at a time: per caller and in all. The port of `packages/core/src/download-slots.ts`.
//!
//! The TypeScript's `take` hands back a release closure; Rust has no closures in a return value, so the
//! release is a [`Slot`] that gives the slot back when dropped, or when [`Slot::release`] is called.
//! Dropping a `Slot` twice is the same as calling `release` twice: nothing happens the second time.

use std::collections::HashMap;
use std::rc::Rc;
use std::cell::RefCell;

/// The shared state of one [`DownloadSlots`]: how many each caller holds, and how many all of them hold.
#[derive(Default)]
struct State {
    held: HashMap<String, u64>,
    all: u64,
}

/// A few downloads at a time: per caller and in all.
pub struct DownloadSlots {
    each: f64,
    total: f64,
    state: Rc<RefCell<State>>,
}

impl DownloadSlots {
    /// @param each - The most one caller holds at once.
    /// @param total - The most all of them hold at once.
    pub fn new(each: f64, total: f64) -> Self {
        Self { each, total, state: Rc::new(RefCell::new(State::default())) }
    }

    /// Takes a slot for `who`, when the caller and the total both have room.
    ///
    /// Returns the [`Slot`] that gives the slot back, or `None` when none is free.
    pub fn take(&self, who: &str) -> Option<Slot> {
        let mut state = self.state.borrow_mut();
        let mine = state.held.get(who).copied().unwrap_or(0) as f64;
        if mine >= self.each || state.all as f64 >= self.total {
            return None;
        }
        let next = state.held.get(who).copied().unwrap_or(0) + 1;
        state.held.insert(who.to_string(), next);
        state.all += 1;
        Some(Slot { who: who.to_string(), state: Rc::clone(&self.state), free: false })
    }
}

/// A held slot: gives it back when dropped, or when [`Slot::release`] is called. Calling either again does nothing.
pub struct Slot {
    who: String,
    state: Rc<RefCell<State>>,
    free: bool,
}

impl Slot {
    /// Gives the slot back. Calling it again does nothing.
    pub fn release(&mut self) {
        if self.free {
            return;
        }
        self.free = true;
        let mut state = self.state.borrow_mut();
        state.all = state.all.saturating_sub(1);
        let left = state.held.get(&self.who).copied().unwrap_or(0).saturating_sub(1);
        if left > 0 {
            state.held.insert(self.who.clone(), left);
        } else {
            state.held.remove(&self.who);
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.release();
    }
}
