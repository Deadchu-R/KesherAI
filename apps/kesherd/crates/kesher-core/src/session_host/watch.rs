//! Who follows an open chat as it happens: `GET /conversations/:id/events` (routes/library.ts). A watcher hears each
//! event as it is added, the passing ones included, and is dropped once it says it is gone.

use crate::agent::api::Event;
use crate::json::Value;

use super::chat::State;

/// Hears one event of the chat whose state is given; `false` when nobody listens any more. Called while the chat is
/// held, so it must not wait or call back into the host.
pub(super) type Watcher = Box<dyn Fn(&Event, &State) -> bool + Send>;

impl State {
    /// Tells the watchers of an event.
    pub(super) fn tell(&mut self, event: &Event) {
        let mut watchers = std::mem::take(&mut self.watchers);
        watchers.retain(|hears| hears(event, self));
        self.watchers = watchers;
    }

    /// The cards of one kind that nothing closed, oldest first.
    pub(super) fn open_cards(&self, opens: &str, closes: &str, key: &str) -> Vec<Value> {
        let of = |e: &Event, kind: &str| (e.kind() == kind).then(|| e.get(key).and_then(Value::as_str).map(str::to_string)).flatten();
        let mut open: Vec<String> = Vec::new();
        for event in &self.events {
            open.extend(of(event, opens));
            if let Some(closed) = of(event, closes) {
                open.retain(|card| *card != closed);
            }
        }
        open.into_iter().map(Value::Str).collect()
    }
}
