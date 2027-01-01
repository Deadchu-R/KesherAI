//! The real LocalZone (task_assign_zone.rs) against the golden fixture the TypeScript writes
//! (packages/core/src/task-assign-zone.identity.test.ts): Asia/Jerusalem, both daylight-saving changes, midnight and
//! the end of the month. Made-up data only.

mod golden;
mod zone_table;

use kesher_core::json::Value;
use kesher_core::task_assign::{clock, local_day, next_local_midnight, LocalZone};
use kesher_core::task_assign_zone::HostZone;
use zone_table::Table;

#[test]
fn the_zone_matches_the_typescript() {
    let mut table: Option<Table> = None;
    let mut checked = 0;
    for (line, case) in golden::cases("task_assign_zone") {
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        if name == "zone" {
            table = Some(Table::new(want));
            continue;
        }
        let zone = HostZone(table.as_ref().expect("a zone first"));
        let ms = input.as_f64().unwrap_or(f64::NAN);
        let got = match name {
            "localDay" => Value::text(local_day(ms, &zone)),
            "nextLocalMidnight" => Value::number(next_local_midnight(ms, &zone)),
            "clock" => Value::text(clock(ms, &zone)),
            // `new Date(year, month, day, hour, minute).getTime()` for the wall time given as if it were UTC.
            "resolve" => Value::number(zone.resolve_local(ms as i64) as f64),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 100, "{checked}");
}
