//! The `ScheduleGrammar` of a price watch, over the ported chat-schedule grammar (`chat_schedule.rs`).
//!
//! A watch's `when` is the chat's schedule grammar: "daily 09:00", "weekdays 09:00", "weekly mon 18:00",
//! "every 6 hours" or one time like "2026-12-01T09:00". The grammar is not written again here: `parse` reads it
//! with `chat_schedule::parse_schedule` and `next_run` with `chat_schedule::next_run`, in the host's zone.
//! Library only: nothing calls it yet.

use crate::chat_schedule::{self, Schedule};
use crate::local_time::Zone;
use crate::travel_watches::{ScheduleGrammar, ScheduleKind};
use crate::json::Value;

/// The chat's schedule grammar in a host zone, for price watches.
pub struct ChatScheduleGrammar<Z: Zone> {
    /// The host's time zone (its offset at each instant).
    pub zone: Z,
    /// The weekend days "weekdays" skips (0 = Sunday … 6 = Saturday).
    pub weekend: [u32; 2],
}

impl<Z: Zone> ChatScheduleGrammar<Z> {
    /// A grammar in `zone`, skipping `weekend` for "weekdays".
    pub fn new(zone: Z, weekend: [u32; 2]) -> Self {
        Self { zone, weekend }
    }
}

impl<Z: Zone> ScheduleGrammar for ChatScheduleGrammar<Z> {
    fn parse(&self, when: &str, now: i64) -> Result<ScheduleKind, String> {
        match chat_schedule::parse_schedule(Some(&Value::Str(when.to_string())), now as f64, &self.zone) {
            Err(error) => Err(error),
            Ok(Schedule::Once { .. }) => Ok(ScheduleKind::Once),
            Ok(sc) => Ok(ScheduleKind::Repeat(chat_schedule::schedule_text(&sc))),
        }
    }

    fn next_run(&self, when: &str, after: i64) -> i64 {
        match chat_schedule::parse_schedule(Some(&Value::Str(when.to_string())), after as f64, &self.zone) {
            Ok(sc) => chat_schedule::next_run(&sc, after as f64, &self.weekend, &self.zone) as i64,
            // A text that does not parse has no next run of its own; the caller falls back to six hours.
            Err(_) => after + 6 * 3_600_000,
        }
    }
}
