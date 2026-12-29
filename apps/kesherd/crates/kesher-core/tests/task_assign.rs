use kesher_base::json::Value;
use kesher_core::task_assign::*;
use std::{cell::RefCell, fmt::Write};

const HOUR: i64 = 3_600_000;
const SPRING_FORWARD: i64 = 1_774_569_600_000;
const FALL_BACK: i64 = 1_792_882_800_000;
const OLD_LOCAL_OFFSET: i64 = 8_454_000;
const EARLY_STANDARD_OFFSET: i64 = 8_440_000;

// The fixed Asia/Jerusalem transitions around the fixture dates.
struct Jerusalem;

impl LocalZone for Jerusalem {
    fn offset_at(&self, utc_ms: i64) -> i64 {
        match utc_ms {
            ..-2_840_149_254_000 => OLD_LOCAL_OFFSET,
            -2_840_149_254_000..-1_641_003_640_000 => EARLY_STANDARD_OFFSET,
            SPRING_FORWARD..FALL_BACK => 3 * HOUR,
            _ => 2 * HOUR,
        }
    }

    fn resolve_local(&self, wall_ms: i64) -> i64 {
        [3 * HOUR, OLD_LOCAL_OFFSET, EARLY_STANDARD_OFFSET, 2 * HOUR]
            .into_iter()
            .find(|&offset| self.offset_at(wall_ms - offset) == offset)
            .map_or(wall_ms - 2 * HOUR, |offset| wall_ms - offset)
    }
}

fn get<'a>(input: &'a Value, key: &str) -> &'a Value {
    input.get(key).unwrap_or(&Value::Null)
}

fn array(value: &Value) -> &[Value] {
    if let Value::Arr(items) = value { items } else { &[] }
}

fn text<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    get(input, key).as_str()
}

fn number(input: &Value, key: &str) -> Option<f64> {
    get(input, key).as_f64()
}

fn flag(input: &Value, key: &str) -> bool {
    get(input, key) == &Value::Bool(true)
}

fn wire_text(text: Option<&str>) -> Value {
    text.map_or(Value::Null, Value::text)
}

struct Inbox<'a> {
    input: &'a Value,
    calls: RefCell<Vec<Value>>,
}

impl Inbox<'_> {
    fn log(&self, parts: &[&str]) {
        self.calls.borrow_mut().push(Value::Arr(parts.iter().map(|s| Value::text(*s)).collect()));
    }
}

impl AssignDeps for Inbox<'_> {
    fn task(&self, id: &str) -> Result<Option<AssignTask>, String> {
        self.log(&["task", id]);
        Ok((id == "r-1").then(|| AssignTask {
            title: "בדיקת בנייה".into(),
            goal: "Fix the build".into(),
            status: text(self.input, "status").unwrap_or("waiting").into(),
            run_by: Some(text(self.input, "runBy").unwrap_or("antigravity").into()),
        }))
    }

    fn drive_task_id(&self, id: &str) -> Result<Option<String>, String> {
        self.log(&["drive", id]);
        Ok((id == "drive-1").then(|| "r-1".into()))
    }

    fn work_item(&self, id: &str) -> Result<Option<WorkItem>, String> {
        self.log(&["work", id]);
        Ok((id == "w-abc").then(|| WorkItem { title: "Write docs".into(), text: "Write docs for X".into() }))
    }

    fn stop(&self, id: &str) -> Result<bool, String> {
        self.log(&["stop", id]);
        Ok(!flag(self.input, "stopFails"))
    }

    fn reassign(&self, id: &str, executor: Option<&str>, again: bool) -> Result<(), String> {
        self.calls.borrow_mut().push(Value::Arr(vec![
            Value::text("reassign"), Value::text(id), wire_text(executor), Value::Bool(again),
        ]));
        text(self.input, "error").map_or(Ok(()), |message| Err(message.into()))
    }

    fn add(&self, title: &str, goal: &str, executor: Option<&str>) -> Result<String, String> {
        self.calls.borrow_mut().push(Value::Arr(vec![
            Value::text("add"), Value::text(title), Value::text(goal), wire_text(executor),
        ]));
        Ok("r-9".into())
    }

    fn chat(&self) -> Option<&dyn AssignChat> {
        if flag(self.input, "noChat") { None } else { Some(self) }
    }

    fn hand_to_chat(
        &self, id: &str, who: &str, open: &mut dyn FnMut() -> Result<String, String>,
    ) -> Result<String, String> {
        self.log(&["claim", id, who]);
        let title = open()?;
        self.log(&["moved", id]);
        Ok(title)
    }
}

impl AssignChat for Inbox<'_> {
    fn open(&self, role: &str, title: &str, text: &str) -> Result<String, String> {
        self.log(&["chat", role, title, text]);
        Ok(format!("🛠️ {title}"))
    }
}

fn assignment(i: &Value) -> String {
    let inbox = Inbox { input: i, calls: RefCell::default() };
    let result = assign_task(&inbox, text(i, "id").unwrap(), text(i, "to").unwrap(), flag(i, "confirm"));
    format!(r#"{{"result":{},"calls":{}}}"#, result.write_json(), Value::Arr(inbox.calls.into_inner()).write())
}

fn language(i: &Value) -> Language {
    match text(i, "lang") {
        Some("en") => Language::English,
        Some("he") => Language::Hebrew,
        _ => Language::Automatic,
    }
}

fn report(i: &Value) -> DailySummary {
    let summary = get(i, "summary");
    let state = get(summary, "state");
    let state = match text(state, "state") {
        Some("paused") => LoopState::Paused { until: number(state, "until").unwrap_or(f64::NAN), why: "quota" },
        Some("off") => LoopState::Off,
        _ => LoopState::Running,
    };
    let next: Vec<_> = array(get(summary, "next")).iter().map(|s| s.as_str().unwrap()).collect();
    let input = SummaryInput {
        tasks: array(get(summary, "tasks")), next: &next, since: number(summary, "since").unwrap(),
        state, savings: array(get(summary, "savings")),
    };
    daily_summary(&input, language(i), &Jerusalem)
}

fn evaluate(op: &str, i: &Value) -> String {
    let time = || i.as_f64().unwrap_or(f64::NAN);
    match op {
        "assignTask" => return assignment(i),
        "constants" => Value::Arr(vec![Value::number(LOOP_TICK_MS), Value::number(SUMMARY_HOUR), Value::number(LINE_TARGET as f64)]),
        "standingLoopNote" => {
            let note = standing_loop_note(|path| i == &Value::Null || array(i).iter().any(|f| f.as_str() == Some(path)));
            let mut hex = String::with_capacity(note.len() * 2);
            for byte in note.bytes() {
                write!(hex, "{byte:02x}").unwrap();
            }
            Value::text(hex)
        }
        "localDay" => Value::text(local_day(time(), &Jerusalem)),
        "nextLocalMidnight" => Value::number(next_local_midnight(time(), &Jerusalem)),
        "clock" => Value::text(clock(time(), &Jerusalem)),
        "loopState" => {
            let families: Vec<_> = array(get(i, "families")).iter().map(|f| f.as_str().unwrap()).collect();
            loop_state(&LoopInput {
                on: flag(i, "on"), inbox_on: flag(i, "inboxOn"), quota_until: number(i, "quotaUntil"),
                family_until: get(i, "familyUntil"), families: &families, cap_reached: flag(i, "capReached"),
                now: number(i, "now").unwrap(),
            }, &Jerusalem).to_json()
        }
        "standingDue" => Value::Bool(standing_due(&StandingDueInput {
            running: flag(i, "running"), backlog_empty: flag(i, "backlogEmpty"), idle: flag(i, "idle"),
            last_day: text(i, "lastDay"), now: number(i, "now").unwrap(),
        }, &Jerusalem)),
        "summaryDue" => {
            let [now, rest @ ..] = array(i) else { panic!("missing timestamp") };
            Value::Bool(summary_due(
                now.as_f64().unwrap(), rest.first().and_then(Value::as_str),
                rest.get(1).and_then(Value::as_f64), &Jerusalem,
            ))
        }
        "dailySummary" => return report(i).write_json(),
        "savingsLines" => {
            let lines: Vec<_> = savings_lines(array(i), Language::Automatic).iter().map(JsText::write_json).collect();
            return format!("[{}]", lines.join(","));
        }
        _ => panic!("unknown fixture operation: {op}"),
    }.write()
}

#[test]
fn task_assign_matches_typescript() {
    for (index, line) in include_str!("fixtures/task_assign.jsonl").lines().enumerate() {
        let row = Value::parse(line).expect("valid golden row");
        let op = text(&row, "op").expect("operation");
        let input = get(&row, "input");
        let output = evaluate(op, input);
        let actual = format!(r#"{{"op":{},"input":{},"output":{output}}}"#, Value::text(op).write(), input.write());
        assert_eq!(actual, line, "fixture line {} ({op})", index + 1);
    }
}
