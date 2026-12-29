//! The night lead watchdog, ported from `packages/core/src/night-lead-watchdog.ts` (library only, nothing calls it
//! yet). The events file, the life sign, the switch, the start of a lead and the notice are the caller's
//! ([`WatchdogHost`]); the clock and the zone are passed in and the caller keeps the timer.

use crate::json::Value;
use crate::lead_session::{lead_first_step, Broken, HasFile};
use crate::local_time::{local, Zone};
use kesher_base::date::iso;
use kesher_base::js::head;

/// A lead silent for longer than this is dead (90 minutes).
const DEAD_AFTER_MS: f64 = 90.0 * 60_000.0;
/// The default check interval: 2 hours.
pub const DEFAULT_INTERVAL_MS: f64 = 2.0 * 60.0 * 60_000.0;
/// How many events are kept.
const KEPT: usize = 50;

/// Whether this instant is in the night window (23:00 to 08:00 local).
pub fn in_night_window(zone: &dyn Zone, ms: f64) -> bool {
    let h = local(zone, ms).hour;
    !(8..23).contains(&h)
}

/// The prompt of a lead started again at night.
pub fn night_wake_prompt(last_seen: f64, has: HasFile) -> String {
    [
        format!("You are KesherAI's lead (Claude Code). The previous lead session went silent at {} during the night; KesherAI started you to carry on.", iso(last_seen)),
        lead_first_step(has, "night plan"),
        "2. Check what already finished (git log, the task inbox: kesher_tasks) and carry on from the next open item; do not redo finished items.".to_string(),
        "3. Do nothing that needs an approval prompt; skip such steps and list them for the morning report. If nothing is open, post one line with kesher_lead_reply and stop.".to_string(),
    ]
    .join("\n")
}

/// What the watchdog asks of its host.
pub trait WatchdogHost {
    /// The events file's text (`None`: no file).
    fn read(&mut self) -> Option<String>;
    /// Writes the events file (a failure is ignored).
    fn write(&mut self, text: &str);
    /// The lead's last life sign.
    fn last_seen(&mut self) -> Option<f64>;
    /// Whether the owner lets KesherAI start the lead by itself.
    fn enabled(&mut self) -> bool;
    /// Starts the lead; the error's message when it cannot.
    fn wake(&mut self, prompt: &str) -> Result<(), String>;
    /// Tells the owner.
    fn notify(&mut self, text: &str);
    /// Whether a file of the lead's project exists.
    fn has_file(&self, path: &str) -> bool;
    /// The owner reads English.
    fn english(&self) -> bool;
}

/// The night lead watchdog: its events and one check.
#[derive(Debug, Default)]
pub struct NightLeadWatchdog {
    events: Vec<Value>,
    loaded: bool,
}

impl NightLeadWatchdog {
    /// Reads the events file once.
    pub fn load(&mut self, host: &mut impl WatchdogHost) -> Result<(), Broken> {
        if self.loaded {
            return Ok(());
        }
        if let Some(text) = host.read() {
            if let Value::Arr(all) = Value::parse(&text).ok_or(Broken)? {
                self.events = all.into_iter().filter(|e| e.get("at").and_then(Value::as_f64).is_some()).collect();
                self.trim();
            }
            self.loaded = true;
        }
        Ok(())
    }

    fn trim(&mut self) {
        self.events.drain(..self.events.len().saturating_sub(KEPT));
    }

    /// The recorded events.
    pub fn list(&self) -> &[Value] {
        &self.events
    }

    /// One check: inside the night window, starts a lead that worked and went silent; answers the event.
    pub fn tick(&mut self, now: f64, zone: &dyn Zone, host: &mut impl WatchdogHost) -> Result<Option<Value>, Broken> {
        if !in_night_window(zone, now) || !host.enabled() {
            return Ok(None);
        }
        // No lead worked since KesherAI started: nothing to carry on.
        let Some(last_seen) = host.last_seen().filter(|seen| now - seen >= DEAD_AFTER_MS) else { return Ok(None) };
        self.load(host)?;
        let reason = format!("silent for {} min", ((now - last_seen) / 60_000.0 + 0.5).floor());
        let prompt = night_wake_prompt(last_seen, &|p| host.has_file(p));
        let english = host.english();
        let (ok, error) = match host.wake(&prompt) {
            Ok(()) => {
                host.notify(if english {
                    "The lead chat stopped in the night: KesherAI started it again with the night plan."
                } else {
                    "שיחת הניהול נעצרה בלילה — KesherAI הפעיל אותה שוב עם תוכנית הלילה."
                });
                (true, None)
            }
            Err(e) => {
                let e = head(&e, 200).to_string();
                host.notify(&if english {
                    format!("Could not start the lead chat in the night: {e}")
                } else {
                    format!("לא הצלחתי להפעיל את שיחת הניהול בלילה: {e}")
                });
                (false, Some(e))
            }
        };
        let mut event = vec![
            ("at".to_string(), Value::number(now)),
            ("lastSeen".to_string(), Value::number(last_seen)),
            ("reason".to_string(), Value::text(reason)),
            ("ok".to_string(), Value::Bool(ok)),
        ];
        if let Some(e) = error.filter(|e| !e.is_empty()) {
            event.push(("error".to_string(), Value::text(e)));
        }
        let event = Value::Obj(event);
        self.events.push(event.clone());
        self.trim();
        host.write(&Value::Arr(self.events.clone()).write());
        Ok(Some(event))
    }
}
