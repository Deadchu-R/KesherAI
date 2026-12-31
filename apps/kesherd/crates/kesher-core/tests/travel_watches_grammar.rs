//! `travel_watches_grammar`: the `ScheduleGrammar` over `chat_schedule`, against the TypeScript's cases
//! (packages/core/src/travel-watches.identity.test.ts and chat-timers.identity.test.ts). Made-up data only.

use kesher_core::local_time::Zone;
use kesher_core::travel_watches::{next_look, track_schedule, ScheduleGrammar, ScheduleKind};
use kesher_core::travel_watches_grammar::ChatScheduleGrammar;

/// UTC: the zone the TypeScript identity tests run in.
struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

fn grammar() -> ChatScheduleGrammar<Utc> {
    ChatScheduleGrammar::new(Utc, [0, 6])
}

/// Noon UTC on a day: the same local day in every zone from UTC-11 to UTC+11.
const NOW: i64 = 1_795_867_200_000; // 2026-11-28T12:00:00Z, a Saturday

#[test]
fn parse_matches_the_typescript() {
    let g = grammar();
    // (when, now, expected) — expected from the TypeScript's golden file and from running parseSchedule.
    let cases: &[(&str, i64, Result<ScheduleKind, &str>)] = &[
        ("every 6 hours", NOW, Ok(ScheduleKind::Repeat("every 6 hours".into()))),
        ("every 1 hour", NOW, Ok(ScheduleKind::Repeat("every 1 hours".into()))),
        ("every 0 hours", NOW, Err("A scheduled task repeats at most once an hour. For something sooner use set_timer or check_back_later.")),
        ("every 169 hours", NOW, Err(r#""every N hours" is at most 168 (a week); use "weekly" for longer."#)),
        ("every 6 hrs", NOW, Ok(ScheduleKind::Repeat("every 6 hours".into()))),
        ("EVERY 3 HOURS", NOW, Ok(ScheduleKind::Repeat("every 3 hours".into()))),
        ("  every   2 hours  ", NOW, Ok(ScheduleKind::Repeat("every 2 hours".into()))),
        ("2030-01-01T09:00", NOW, Ok(ScheduleKind::Once)),
        ("2026-11-27T09:00", NOW, Err("That time has passed. Give a time at least 30 seconds ahead.")),
        ("nonsense", NOW, Err(r#"Give "when" as "daily 08:30", "weekdays 09:00", "weekly mon 18:00", "every 6 hours" (1 hour or more) or one time like "2026-12-01T09:00" (this computer's time)."#)),
        ("", NOW, Err(r#"Give "when" as "daily 08:30", "weekdays 09:00", "weekly mon 18:00", "every 6 hours" (1 hour or more) or one time like "2026-12-01T09:00" (this computer's time)."#)),
        ("daily 09:00", NOW, Ok(ScheduleKind::Repeat("daily 09:00".into()))),
        ("weekdays 09:00", NOW, Ok(ScheduleKind::Repeat("weekdays 09:00".into()))),
        ("weekly mon 18:00", NOW, Ok(ScheduleKind::Repeat("weekly mon 18:00".into()))),
        ("daily 25:00", NOW, Err(r#""25:00" is not a time of day (00:00 to 23:59)."#)),
        ("every 6", NOW, Err(r#"Give "when" as "daily 08:30", "weekdays 09:00", "weekly mon 18:00", "every 6 hours" (1 hour or more) or one time like "2026-12-01T09:00" (this computer's time)."#)),
        // Hebrew: not a schedule word, so the help text — byte for byte.
        ("כל בוקר", NOW, Err(r#"Give "when" as "daily 08:30", "weekdays 09:00", "weekly mon 18:00", "every 6 hours" (1 hour or more) or one time like "2026-12-01T09:00" (this computer's time)."#)),
        ("כל יום", NOW, Err(r#"Give "when" as "daily 08:30", "weekdays 09:00", "weekly mon 18:00", "every 6 hours" (1 hour or more) or one time like "2026-12-01T09:00" (this computer's time)."#)),
        ("תזכיר לי כל…", NOW, Err(r#"Give "when" as "daily 08:30", "weekdays 09:00", "weekly mon 18:00", "every 6 hours" (1 hour or more) or one time like "2026-12-01T09:00" (this computer's time)."#)),
        // Chat-timers' schedule texts: case and spacing are normalized, a bad day is refused.
        (" DAILY 8:30 ", NOW, Ok(ScheduleKind::Repeat("daily 08:30".into()))),
        ("weekly friday 24:00", NOW, Err(r#""24:00" is not a time of day (00:00 to 23:59)."#)),
        ("weekly monday 18:00", NOW, Ok(ScheduleKind::Repeat("weekly mon 18:00".into()))),
        ("every 1h", NOW, Ok(ScheduleKind::Repeat("every 1 hours".into()))),
        ("every 2h", NOW, Ok(ScheduleKind::Repeat("every 2 hours".into()))),
        ("weekdays 02:00", NOW, Ok(ScheduleKind::Repeat("weekdays 02:00".into()))),
        ("2026-12-01T09:00", NOW, Ok(ScheduleKind::Once)),
        ("2020-01-01T09:00", NOW, Err("That time has passed. Give a time at least 30 seconds ahead.")),
    ];
    for (when, now, want) in cases {
        let got = g.parse(when, *now);
        match (got, want) {
            (Ok(ScheduleKind::Repeat(text)), Ok(ScheduleKind::Repeat(want_text))) => assert_eq!(text.as_str(), want_text.as_str(), "{when}"),
            (Ok(ScheduleKind::Once), Ok(ScheduleKind::Once)) => {}
            (Err(error), Err(want_error)) => assert_eq!(error.as_str(), *want_error, "{when}"),
            (got, want) => panic!("{when}: got {got:?}, want {want:?}"),
        }
    }
}

#[test]
fn next_run_matches_the_typescript() {
    let g = grammar();
    // (when, after, expected) — expected from running nextRun in UTC (weekend [0, 6]).
    let cases: &[(&str, i64, i64)] = &[
        ("every 6 hours", NOW, NOW + 6 * 3_600_000),
        ("every 1 hour", NOW, NOW + 3_600_000),
        ("every 2 hours", NOW - 3 * 3_600_000, NOW - 3_600_000),
        // Saturday noon: daily 09:00 is tomorrow, weekdays 09:00 is Monday, weekly mon 18:00 is Monday.
        ("daily 09:00", NOW, 1_795_942_800_000), // 2026-11-29T09:00:00Z
        ("weekdays 09:00", NOW, 1_796_029_200_000), // 2026-11-30T09:00:00Z
        ("weekly mon 18:00", NOW, 1_796_061_600_000), // 2026-11-30T18:00:00Z
        ("daily 08:30", NOW, 1_795_941_000_000), // 2026-11-29T08:30:00Z
        ("weekdays 02:00", NOW, 1_796_004_000_000), // 2026-11-30T02:00:00Z
        ("every 1h", NOW, NOW + 3_600_000),
        ("every 2h", NOW, NOW + 2 * 3_600_000),
        // A one-time date returns itself.
        ("2030-01-01T09:00", NOW, 1_893_488_400_000),
        // Not a schedule: the fallback the caller uses (six hours on).
        ("nonsense", NOW, NOW + 6 * 3_600_000),
        ("", NOW, NOW + 6 * 3_600_000),
        ("כל בוקר", NOW, NOW + 6 * 3_600_000),
    ];
    for (when, after, want) in cases {
        assert_eq!(g.next_run(when, *after), *want, "{when}");
    }
}

#[test]
fn track_schedule_and_next_look_through_the_grammar() {
    let g = grammar();
    assert_eq!(track_schedule(&g, "every 6 hours", NOW).as_deref(), Ok("every 6 hours"));
    assert_eq!(track_schedule(&g, "every 1 hour", NOW).as_deref(), Ok("every 1 hours"));
    assert_eq!(
        track_schedule(&g, "2030-01-01T09:00", NOW),
        Err(r#"A price tracking repeats: give "every N hours", "daily HH:MM", "weekdays HH:MM" or "weekly mon HH:MM"."#.to_string())
    );
    assert_eq!(next_look(&g, "every 6 hours", NOW), NOW + 6 * 3_600_000);
    assert_eq!(next_look(&g, "every 1 hour", NOW), NOW + 3_600_000);
    assert_eq!(next_look(&g, "every 2 hours", NOW - 3 * 3_600_000), NOW - 3_600_000);
    assert_eq!(next_look(&g, "nonsense", NOW), NOW + 6 * 3_600_000);
    assert_eq!(next_look(&g, "", NOW), NOW + 6 * 3_600_000);
    assert_eq!(next_look(&g, "daily 09:00", NOW), 1_795_942_800_000);
}
