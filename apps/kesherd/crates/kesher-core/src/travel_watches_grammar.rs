//! The chat's schedule grammar for travel watches: [`ChatGrammar`] is the [`ScheduleGrammar`] of `travel_watches.rs`
//! over `chat_schedule` (the port of `chat-schedule.ts`, which `travel/watches.ts` reads its schedules with, one-time
//! dates included). No second parser. The zone and its name are the host's to give.

use crate::chat_schedule::{self, Schedule};
use crate::json::Value;
use crate::local_time::Zone;
use crate::travel_watches::{ScheduleGrammar, ScheduleKind};

/// `chat-schedule.ts` as a [`ScheduleGrammar`].
pub struct ChatGrammar<Z: Zone> {
    zone: Z,
    weekend: [u32; 2],
}

impl<Z: Zone> ChatGrammar<Z> {
    /// A grammar for `zone`; `time_zone` is its IANA name, which sets the days "weekdays" skips.
    pub fn new(zone: Z, time_zone: &str) -> Self {
        Self { zone, weekend: chat_schedule::weekend_days(time_zone) }
    }

    fn schedule(&self, when: &str, now: i64) -> Result<Schedule, String> {
        chat_schedule::parse_schedule(Some(&Value::Str(when.to_string())), now as f64, &self.zone)
    }
}

impl<Z: Zone> ScheduleGrammar for ChatGrammar<Z> {
    fn parse(&self, when: &str, now: i64) -> Result<ScheduleKind, String> {
        Ok(match self.schedule(when, now)? {
            Schedule::Once { .. } => ScheduleKind::Once,
            repeat => ScheduleKind::Repeat(chat_schedule::schedule_text(&repeat)),
        })
    }

    /// Six hours on when the text is not a schedule, as `nextLook` does.
    fn next_run(&self, when: &str, after: i64) -> i64 {
        match self.schedule(when, after) {
            Ok(schedule) => chat_schedule::next_run(&schedule, after as f64, &self.weekend, &self.zone) as i64,
            Err(_) => after + 6 * 3_600_000,
        }
    }
}
