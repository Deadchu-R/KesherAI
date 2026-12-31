//! R331: `ChatGrammar` gives what the TypeScript gives for every `when` text of the travel-watches and
//! chat-timers tests (packages/core/src/travel-watches.identity.test.ts, chat-schedule.test.ts, chat-timers.test.ts).
//! Expected values were taken from running the TypeScript under Node with `TZ=UTC` (and, for the DST cases, from
//! `America/New_York`); made-up data only.

use kesher_core::local_time::Zone;
use kesher_core::travel_watches::{ScheduleGrammar, ScheduleKind};
use kesher_core::travel_watches_grammar::ChatGrammar;

const NOW: i64 = 1_795_867_200_000; // noon(2026, 11, 28) in UTC
const HOUR: i64 = 3_600_000;

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

/// America/New_York for the DST cases: -300 (EST) until the spring change, -240 (EDT) until the autumn one.
struct NewYork;

impl Zone for NewYork {
    fn offset_minutes(&self, utc_ms: f64) -> f64 {
        // 2026: springs forward 8 March 07:00 UTC, falls back 1 November 06:00 UTC.
        if utc_ms < 1_772_953_200_000.0 {
            -300.0
        } else if utc_ms < 1_793_510_400_000.0 {
            -240.0
        } else {
            -300.0
        }
    }
}

fn grammar() -> ChatGrammar<Utc> {
    ChatGrammar::new(Utc, [0, 6])
}

#[test]
fn parse_gives_what_the_typescript_gives() {
    let g = grammar();
    let cases: &[(&str, Result<ScheduleKind, &str>)] = &[
        ("every 6 hours", Ok(ScheduleKind::Repeat("every 6 hours".into()))),
        ("every 1 hour", Ok(ScheduleKind::Repeat("every 1 hours".into()))),
        ("every 0 hours", Err("A scheduled task repeats at most once an hour. For something sooner use set_timer or check_back_later.")),
        ("every 169 hours", Err("\"every N hours\" is at most 168 (a week); use \"weekly\" for longer.")),
        ("every 6 hrs", Ok(ScheduleKind::Repeat("every 6 hours".into()))),
        ("EVERY 3 HOURS", Ok(ScheduleKind::Repeat("every 3 hours".into()))),
        ("  every   2 hours  ", Ok(ScheduleKind::Repeat("every 2 hours".into()))),
        ("2030-01-01T09:00", Ok(ScheduleKind::Once)),
        ("2026-11-27T09:00", Err("That time has passed. Give a time at least 30 seconds ahead.")),
        ("nonsense", Err("Give \"when\" as \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more) or one time like \"2026-12-01T09:00\" (this computer's time).")),
        ("", Err("Give \"when\" as \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more) or one time like \"2026-12-01T09:00\" (this computer's time).")),
        ("daily 09:00", Ok(ScheduleKind::Repeat("daily 09:00".into()))),
        ("weekdays 09:00", Ok(ScheduleKind::Repeat("weekdays 09:00".into()))),
        ("weekly mon 18:00", Ok(ScheduleKind::Repeat("weekly mon 18:00".into()))),
        ("daily 25:00", Err("\"25:00\" is not a time of day (00:00 to 23:59).")),
        ("every 6", Err("Give \"when\" as \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more) or one time like \"2026-12-01T09:00\" (this computer's time).")),
        ("Daily 8:30", Ok(ScheduleKind::Repeat("daily 08:30".into()))),
        ("weekly Monday 18:00", Ok(ScheduleKind::Repeat("weekly mon 18:00".into()))),
        ("every 500 hours", Err("\"every N hours\" is at most 168 (a week); use \"weekly\" for longer.")),
        ("weekly xyz 10:00", Err("\"xyz\" is not a day of the week (mon, tue, ...).")),
        ("weekly m 10:00", Err("\"m\" is not a day of the week (mon, tue, ...).")),
        ("2020-01-01T09:00", Err("That time has passed. Give a time at least 30 seconds ahead.")),
        ("every minute", Err("Give \"when\" as \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more) or one time like \"2026-12-01T09:00\" (this computer's time).")),
        ("hourly", Err("Give \"when\" as \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more) or one time like \"2026-12-01T09:00\" (this computer's time).")),
        ("daily 11:00", Ok(ScheduleKind::Repeat("daily 11:00".into()))),
        ("daily 10:00", Ok(ScheduleKind::Repeat("daily 10:00".into()))),
        ("weekly sun 20:00", Ok(ScheduleKind::Repeat("weekly sun 20:00".into()))),
        ("weekly fri 09:00", Ok(ScheduleKind::Repeat("weekly fri 09:00".into()))),
        ("2026-12-01T09:00", Ok(ScheduleKind::Once)),
        ("2026-11-27T12:00", Err("That time has passed. Give a time at least 30 seconds ahead.")),
        ("2026-12-01 09:00", Ok(ScheduleKind::Once)),
        ("2026-11-27 12:00", Err("That time has passed. Give a time at least 30 seconds ahead.")),
        ("כל בוקר", Err("Give \"when\" as \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more) or one time like \"2026-12-01T09:00\" (this computer's time).")),
        ("כל יום", Err("Give \"when\" as \"daily 08:30\", \"weekdays 09:00\", \"weekly mon 18:00\", \"every 6 hours\" (1 hour or more) or one time like \"2026-12-01T09:00\" (this computer's time).")),
        ("daily 02:30", Ok(ScheduleKind::Repeat("daily 02:30".into()))),
        ("every 2 hours", Ok(ScheduleKind::Repeat("every 2 hours".into()))),
        ("every 1 hours", Ok(ScheduleKind::Repeat("every 1 hours".into()))),
    ];
    for (when, want) in cases {
        let got = g.parse(when, NOW);
        match (got, want) {
            (Ok(ScheduleKind::Repeat(text)), Ok(ScheduleKind::Repeat(want))) => assert_eq!(text, *want, "{when}"),
            (Ok(ScheduleKind::Once), Ok(ScheduleKind::Once)) => {}
            (Err(error), Err(want)) => assert_eq!(error, *want, "{when}"),
            (got, want) => panic!("{when}: got {got:?}, want {want:?}"),
        }
    }
}

#[test]
fn next_run_gives_what_the_typescript_gives() {
    let g = grammar();
    // The chat-schedule.test.ts cases, in UTC (T0 = Friday 2026-11-27 10:00 UTC).
    let t0 = 1_795_773_600_000;
    let cases: &[(&str, i64, i64)] = &[
        ("daily 11:00", t0, 1_795_777_200_000),
        ("daily 09:00", t0, 1_795_856_400_000),
        ("daily 10:00", t0, 1_795_860_000_000),
        ("weekdays 09:00", t0, 1_796_029_200_000),
        ("weekly sun 20:00", t0, 1_795_982_400_000),
        ("weekly fri 09:00", t0, 1_796_374_800_000),
        ("every 6 hours", t0, 1_795_795_200_000),
        ("every 2 hours", NOW - 3 * HOUR, 1_795_863_600_000),
        ("every 1 hour", NOW, 1_795_870_800_000),
        ("nonsense", NOW, NOW + 6 * HOUR),
        ("", NOW, NOW + 6 * HOUR),
    ];
    for (when, after, want) in cases {
        assert_eq!(g.next_run(when, *after), *want, "{when} after {after}");
    }
}

#[test]
fn next_run_keeps_local_time_across_daylight_saving() {
    let g = ChatGrammar::new(NewYork, [0, 6]);
    // 2026-03-07 10:00 local (EST, UTC-5) = 15:00 UTC: the next "daily 09:00" is 22 hours later, not 23.
    let spring = 1_772_895_600_000;
    let d1 = g.next_run("daily 09:00", spring);
    assert_eq!(d1, 1_772_974_800_000);
    assert_eq!(d1 - spring, 22 * HOUR);
    // A time the clock skips (02:30 on 8 March) still runs once that day.
    let skipped = g.next_run("daily 02:30", 1_772_929_800_000);
    assert_eq!(skipped, 1_772_955_000_000);
    // The autumn change (1 November): 09:00 stays 09:00.
    let fall = 1_793_455_200_000;
    assert_eq!(g.next_run("daily 09:00", fall), 1_793_541_600_000);
    // Thursday 10:00 local (EST) -> next "weekdays 09:00" is Friday (weekend [0, 6]).
    assert_eq!(g.next_run("weekdays 09:00", 1_793_023_200_000), 1_793_106_000_000);
}

#[test]
fn track_schedule_and_next_look_use_the_grammar() {
    use kesher_core::travel_watches::{next_look, track_schedule};
    let g = grammar();
    assert_eq!(track_schedule(&g, "every 6 hours", NOW).unwrap(), "every 6 hours");
    assert_eq!(track_schedule(&g, "daily 09:00", NOW).unwrap(), "daily 09:00");
    assert_eq!(
        track_schedule(&g, "2030-01-01T09:00", NOW).unwrap_err(),
        "A price tracking repeats: give \"every N hours\", \"daily HH:MM\", \"weekdays HH:MM\" or \"weekly mon HH:MM\"."
    );
    assert_eq!(next_look(&g, "every 6 hours", NOW), NOW + 6 * HOUR);
    assert_eq!(next_look(&g, "nonsense", NOW), NOW + 6 * HOUR);
    assert_eq!(next_look(&g, "", NOW), NOW + 6 * HOUR);
    assert_eq!(next_look(&g, "daily 09:00", 1_795_773_600_000), 1_795_856_400_000);
}
