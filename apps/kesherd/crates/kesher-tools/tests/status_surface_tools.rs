//! Byte-for-byte parity with the TypeScript status renderers and tools.

use kesher_base::json::Value;
use kesher_tools::status_surface_tools::{
    FixedOffset, LocalClock, ScheduleUse, StatusSurfaceDeps, agent_board_text, autonomy_text,
    computer_help_text, device_target_text, dispatcher_text, limit_fallback_text, review_text,
    schedule_text, schedule_text_of, stale_move_text, status_surface_tools, updates_text,
};

const UTC: FixedOffset = FixedOffset(0);

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

struct Snapshot<'a>(&'a Value);

impl StatusSurfaceDeps for Snapshot<'_> {
    fn now(&self) -> f64 { get(self.0, "at").as_f64().unwrap() }
    fn clock(&self) -> &dyn LocalClock { &UTC }
    fn version(&self) -> &Value { get(self.0, "version") }
    fn inbox(&self) -> &Value { get(self.0, "inbox") }
    fn own_tailnet(&self) -> &str { get(self.0, "tailnet").as_str().unwrap_or_default() }
    fn tasks(&self) -> &[Value] {
        match get(self.0, "tasks") {
            Value::Arr(items) => items,
            _ => &[],
        }
    }
    fn review(&self, task_id: &str) -> Option<Result<&Value, &str>> {
        self.0.get("review").map(|review| {
            if task_id == "c-1" { Ok(review) } else { Err("no task") }
        })
    }
    fn device_target(&self, _kind: &str, _run_on: Option<&str>) -> Option<&Value> {
        self.0.get("target")
    }
    fn downtime(&self) -> &Value { get(self.0, "downtime") }
    fn limits(&self) -> &Value { get(self.0, "limits") }
    fn autonomy(&self) -> &Value { get(self.0, "autonomy") }
    fn unload_hours(&self) -> &Value { get(self.0, "unload") }
}

fn verify(line: &str, line_number: usize) {
    let Value::Obj(mut members) = Value::parse(line).expect("valid fixture JSON") else {
        panic!("expected an object on line {line_number}");
    };
    let [(_, Value::Str(op)), (_, Value::Arr(args)), (key, out)] = members.as_mut_slice() else {
        panic!("expected op, args and out on line {line_number}");
    };
    assert_eq!(key, "out");
    let expected = out.write();
    let time = |index: usize| args[index].as_f64().unwrap();
    let text = |index: usize| args[index].as_str().unwrap();
    *out = match op.as_str() {
        "descriptors" => Value::Arr(status_surface_tools().into_iter().map(|t| t.descriptor).collect()),
        "tool" => {
            let tool = status_surface_tools().into_iter()
                .find(|t| get(get(&t.descriptor, "spec"), "name").as_str() == Some(text(1)))
                .expect("registered status tool");
            tool.run(&args[2], &args[3], &Snapshot(&args[0]))
        }
        op => Value::text(match op {
            "updates" => updates_text(&args[0], &args[1], time(2)),
            "autonomy" => autonomy_text(&args[0]),
            "stale" => stale_move_text(&args[0]),
            "limit" => limit_fallback_text(&args[0], &args[1]),
            "dispatcher" => dispatcher_text(&args[0]),
            "schedule" => schedule_text(&args[0], time(1), &UTC),
            "scheduleOf" => {
                let usage = match text(2) {
                    "autonomous" => ScheduleUse::Autonomous,
                    "updates" => ScheduleUse::Updates,
                    "quiet" => ScheduleUse::Quiet,
                    "unload" => ScheduleUse::Unload,
                    other => panic!("unknown schedule {other}"),
                };
                let offset = args.get(3).and_then(Value::as_f64).unwrap_or(0.0) as i32;
                schedule_text_of(&args[0], time(1), usage, &FixedOffset(offset))
            }
            "board" => agent_board_text(&args[0]),
            "review" => review_text(&args[0]),
            "computer" => computer_help_text(&args[0], time(1), &UTC),
            "device" => device_target_text(text(0), &args[1], args[2].as_str()),
            other => panic!("unknown operation {other}"),
        }),
    };
    assert_eq!(out.write(), expected, "{op} on line {line_number}");
    assert_eq!(Value::Obj(members).write(), line, "wire order on line {line_number}");
}

#[test]
fn status_surfaces_match_typescript() {
    let fixture = include_str!("../../kesher-core/tests/fixtures/status_surface_tools.jsonl");
    assert!(!fixture.trim().is_empty());
    for (i, line) in fixture.lines().enumerate() {
        verify(line, i + 1);
    }
}
