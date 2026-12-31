//! The chat's schedule grammar for travel watches (R331): [`ChatGrammar`] is the [`ScheduleGrammar`] of
//! `travel_watches.rs`, built over the ported parsers — `chat_schedule::parse_schedule` for the repeat forms and
//! `chat_timers::parse_when` for a one-time date. No second parser here.
//!
//! The host gives the time zone (and the weekend days it works with) through [`Zone`]; nothing here touches the
//! disk, the network or the clock.

use crate::chat_schedule::{self, Schedule};
use crate::chat_timers::parse_when;
use crate::json::Value;
use crate::local_time::{self, Zone};
use crate::travel_watches::{ScheduleGrammar, ScheduleKind};

/// The schedule grammar of the chat (`chat-schedule.ts`), as a [`ScheduleGrammar`] for travel watches.
pub struct ChatGrammar<Z: Zone> {
    zone: Z,
    weekend: [u32; 2],
}

impl<Z: Zone> ChatGrammar<Z> {
    /// A grammar for `zone`, skipping `weekend` (0 = Sunday … 6 = Saturday) for "weekdays".
    pub fn new(zone: Z, weekend: [u32; 2]) -> Self {
        Self { zone, weekend }
    }

    /// A grammar for `zone`, with the weekend of the IANA name `time_zone` (`chat_schedule::weekend_days`).
    pub fn for_zone_name(zone: Z, time_zone: &str) -> Self {
        Self { zone, weekend: chat_schedule::weekend_days(time_zone) }
    }

    /// The parsed schedule, or the refusal text of the TypeScript.
    fn schedule(&self, when: &str, now: i64) -> Result<Schedule, String> {
        match chat_schedule::parse_schedule(Some(&Value::Str(when.to_string())), now as f64, &self.zone) {
            Ok(sc) => Ok(sc),
            Err(error) => {
                // A one-time date is read by `parse_when` (the `at` form of `chat-timers.ts`).
                match parse_when(None, Some(when), now as f64, |text| local_time::parse_date(text, &self.zone)) {
                    Ok(at) => Ok(Schedule::Once { at }),
                    Err(_) => Err(error),
                }
            }
        }
    }
}

impl<Z: Zone> ScheduleGrammar for ChatGrammar<Z> {
    fn parse(&self, when: &str, now: i64) -> Result<ScheduleKind, String> {
        match self.schedule(when, now)? {
            Schedule::Once { .. } => Ok(ScheduleKind::Once),
            sc => Ok(ScheduleKind::Repeat(chat_schedule::schedule_text(&sc))),
        }
    }

    fn next_run(&self, when: &str, after: i64) -> i64 {
        match self.schedule(when, after) {
            Err(_) => after + 6 * 3_600_000,
            Ok(sc) => chat_schedule::next_run(&sc, after as f64, &self.weekend, &self.zone) as i64,
        }
    }
}
