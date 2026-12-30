//! The clock of kesherd's work loops: each runs every so often, and only while [`super::owner::Owner::may_run`] says it
//! is kesherd's.
//! A loop that was just handed over waits one interval before its first run, as the app's `setInterval` does.

struct Item {
    name: &'static str,
    every_ms: f64,
    next: Option<f64>,
    tick: Box<dyn FnMut() + Send>,
}

/// The loops. The host calls [`Loops::tick`] often.
#[derive(Default)]
pub struct Loops {
    items: Vec<Item>,
}

impl Loops {
    /// Adds a loop.
    pub fn add(&mut self, name: &'static str, every_ms: u64, tick: Box<dyn FnMut() + Send>) {
        self.items.push(Item { name, every_ms: every_ms as f64, next: None, tick });
    }

    /// The names, for [`Owner::new`].
    pub fn names(&self) -> Vec<&'static str> {
        self.items.iter().map(|i| i.name).collect()
    }

    /// Runs what is due of the loops `may` allows. It is asked before each, so no lock is held while a loop works.
    pub fn tick(&mut self, may: impl Fn(&str) -> bool, now: f64) {
        for item in &mut self.items {
            if !may(item.name) {
                item.next = None;
                continue;
            }
            match item.next {
                None => item.next = Some(now + item.every_ms),
                Some(at) if now >= at => {
                    (item.tick)();
                    item.next = Some(now + item.every_ms);
                }
                Some(_) => {}
            }
        }
    }
}
