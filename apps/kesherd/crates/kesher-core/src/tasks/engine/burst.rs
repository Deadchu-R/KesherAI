//! One push for several new tasks (`NotifyBurst` and `digestOf` of packages/core/src/inbox-burst.ts): change them
//! together. Only the pushes are merged; each task's card and Run ask stay as they are.

use super::runs::object;
use super::{locked, word, TaskEngine};
use crate::json::Value;
use crate::tasks::state::Refusal;

/// The least time between two pushes (`burstGapMs`).
const GAP_MS: f64 = 15.0 * 60_000.0;

/// One new task of a burst.
struct Event {
    id: String,
    title: String,
    /// It waits for the owner's Run on Antigravity.
    ask: bool,
}

/// The new tasks not told yet.
#[derive(Default)]
pub(super) struct Burst {
    events: Vec<Event>,
    due: f64,
    sent: Option<f64>,
}

impl Burst {
    /// A task counts once; an ask wins over the rest. The window opens at the first one and never ends before the gap
    /// since the last push is over.
    fn add(&mut self, event: Event, now: f64, window: f64) {
        if let Some(have) = self.events.iter_mut().find(|e| e.id == event.id) {
            have.ask |= event.ask;
            return;
        }
        if self.events.is_empty() {
            self.due = now + window.max(self.sent.map_or(0.0, |sent| sent + GAP_MS - now));
        }
        self.events.push(event);
    }

    fn take_due(&mut self, now: f64) -> Vec<Event> {
        if self.events.is_empty() || now < self.due {
            return Vec::new();
        }
        self.sent = Some(now);
        std::mem::take(&mut self.events)
    }
}

/// Cut at 40 units of the app's text, as it counts them.
fn short(title: &str) -> String {
    let units: Vec<u16> = title.encode_utf16().collect();
    if units.len() <= 40 {
        return title.to_string();
    }
    format!("{}…", String::from_utf16_lossy(&units[..39]))
}

/// The title and body of the digest of several tasks.
fn digest(events: &[Event], english: bool) -> (String, String) {
    let ask = events.iter().filter(|e| e.ask).count();
    let auto = events.len() - ask;
    let counts = [(ask, "waiting for Antigravity", "מחכות ל-Antigravity"), (auto, "automatic", "אוטומטיות")];
    let counts = counts.iter().filter(|c| c.0 > 0).map(|c| format!("{} {}", c.0, if english { c.1 } else { c.2 })).collect::<Vec<_>>().join(" · ");
    let names = events.iter().take(2).map(|e| short(&e.title)).collect::<Vec<_>>().join("; ");
    let title = if english { format!("📥 {} new tasks", events.len()) } else { format!("📥 {} משימות חדשות", events.len()) };
    (title, format!("{counts}\n{names}{}", if events.len() > 2 { "…" } else { "" }))
}

impl TaskEngine {
    /// A new task's push: at once without a window, else with the burst's others.
    pub(super) fn tell_later(&self, id: &str, title: &str, ask: bool) -> Result<(), Refusal> {
        let event = Event { id: id.to_string(), title: title.to_string(), ask };
        let window = self.host.burst_ms();
        if window <= 0.0 {
            return self.tell_alone(&event);
        }
        locked(&self.burst).add(event, self.host.now(), window);
        Ok(())
    }

    /// The push that is due, from the timers.
    pub(super) fn flush_burst(&self) -> Result<(), Refusal> {
        let events = locked(&self.burst).take_due(self.host.now());
        match events.as_slice() {
            [] => Ok(()),
            [one] => self.tell_alone(one),
            many => {
                let (title, body) = digest(many, self.host.english());
                let mut note = vec![("notify", Value::Str(title)), ("body", Value::Str(body)), ("path", Value::text("#/task-inbox"))];
                if many.iter().any(|e| e.ask) {
                    note.push(("phone", Value::Bool(true)));
                }
                self.host.note(&object(note));
                Ok(())
            }
        }
    }

    /// The task's own push; an ask's only while it still waits for its answer.
    fn tell_alone(&self, event: &Event) -> Result<(), Refusal> {
        if !event.ask {
            self.tell_new(&event.id, &event.title);
            return Ok(());
        }
        let waits = self.task(&event.id).is_ok_and(|t| !word(&t, "id").is_empty() && t.get("runAsk").and_then(|a| a.get("until")).and_then(Value::as_f64).is_some_and(|until| until > self.host.now()));
        if waits {
            self.tell_ask(&event.id, true)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(n: u32, ask: bool) -> Event {
        Event { id: format!("t{n}"), title: format!("Task number {n}"), ask }
    }

    #[test]
    fn a_burst_is_one_push_and_the_next_waits_the_gap() {
        let mut burst = Burst::default();
        for n in 0..8 {
            burst.add(event(n, n < 5), 1000.0, 90_000.0);
        }
        assert!(burst.take_due(90_999.0).is_empty());
        let sent = burst.take_due(91_000.0);
        let (title, body) = digest(&sent, false);
        assert_eq!(title, "📥 8 משימות חדשות");
        assert_eq!(body, "5 מחכות ל-Antigravity · 3 אוטומטיות\nTask number 0; Task number 1…");
        // Twice the same task is one, and an ask wins.
        burst.add(event(9, false), 200_000.0, 90_000.0);
        burst.add(event(9, true), 200_000.0, 90_000.0);
        assert!(burst.take_due(91_000.0 + GAP_MS - 1.0).is_empty());
        let sent = burst.take_due(91_000.0 + GAP_MS);
        assert!(sent.len() == 1 && sent[0].ask);
    }
}
