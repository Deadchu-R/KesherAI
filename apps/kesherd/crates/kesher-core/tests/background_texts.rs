use kesher_base::json::Value;
use kesher_core::background_texts::{self as bg, Command, CommandOutput, State};

fn object(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap()
}

fn number(value: &Value, key: &str) -> f64 {
    match value.get(key).unwrap() {
        Value::Str(s) if s.is_empty() => 0.0,
        Value::Str(s) => s.parse().unwrap_or(f64::NAN),
        n => n.as_f64().unwrap(),
    }
}

fn command(record: &Value) -> Command<'_> {
    Command {
        id: text(record, "id"),
        chat: text(record, "convId"),
        command: text(record, "command"),
        state: match text(record, "state") {
            "running" => State::Running,
            "exited" => State::Exited,
            "stopped" => State::Stopped,
            "ended" => State::Ended,
            state => panic!("unknown state {state}"),
        },
        exit: record.get("exit").and_then(Value::as_f64),
        started_at: number(record, "startedAt"),
        ended_at: record.get("endedAt").and_then(Value::as_f64),
    }
}

fn commands(input: &Value) -> Vec<Command<'_>> {
    let Some(Value::Arr(records)) = input.get("records") else { panic!("missing records") };
    records.iter().map(command).collect()
}

struct Logs<'a>(&'a Value);

impl CommandOutput for Logs<'_> {
    fn read_output(&self, command: &Command<'_>) -> String {
        self.0.get(command.id).and_then(Value::as_str).unwrap_or_default().to_owned()
    }
}

struct Log<'a>(&'a str);

impl CommandOutput for Log<'_> {
    fn read_output(&self, _: &Command<'_>) -> String {
        self.0.into()
    }
}

fn limits() -> Value {
    object([
        ("OUTPUT_CAP", Value::number(bg::OUTPUT_CAP as f64)),
        ("RUNNING_PER_CHAT", Value::number(bg::RUNNING_PER_CHAT as f64)),
        ("RUNNING_TOTAL", Value::number(bg::RUNNING_TOTAL as f64)),
        ("FINISHED_KEPT", Value::number(bg::FINISHED_KEPT as f64)),
        ("WAKE_TAIL_LINES", Value::number(bg::WAKE_TAIL_LINES as f64)),
        ("MEMORY_POLL_MS", Value::number(bg::MEMORY_POLL_MS as f64)),
        ("LOW_MEMORY_SHARE", Value::number(bg::LOW_MEMORY_SHARE)),
        ("LOW_MEMORY_FLOOR", Value::number(bg::LOW_MEMORY_FLOOR)),
        ("LOW_MEMORY_NOTE", Value::text(bg::LOW_MEMORY_NOTE)),
        ("MAX_TAIL_LINES", Value::number(bg::MAX_TAIL_LINES as f64)),
    ])
}

fn result(op: &str, input: &Value) -> Value {
    match op {
        "limits" => limits(),
        "isLowMemory" => Value::Bool(bg::is_low_memory(number(input, "free"), number(input, "total"))),
        "duration" => Value::text(bg::duration(number(input, "ms"))),
        "tailLines" => {
            let grep = input.get("grep").and_then(Value::as_str);
            let lines = bg::tail_lines(text(input, "text"), number(input, "n"), grep);
            Value::Arr(lines.into_iter().map(Value::text).collect())
        }
        "list" => {
            let output = bg::list_text(&commands(input), text(input, "chat"), number(input, "now"));
            object([("output", Value::text(output))])
        }
        "output" => {
            let logs = Logs(input.get("logs").unwrap());
            let args = input.get("args").unwrap();
            match bg::output_text(&commands(input), text(input, "chat"), args, number(input, "now"), &logs) {
                Ok(output) => object([("output", Value::text(output))]),
                Err(error) => object([("error", Value::text(error))]),
            }
        }
        "wake" => {
            let mut command = command(input.get("record").unwrap());
            command.exit = input.get("exit").and_then(Value::as_f64);
            command.ended_at = Some(number(input, "now"));
            Value::text(bg::wake_text(&command, &Log(text(input, "text"))))
        }
        "lowMemoryWake" => {
            let command = command(input.get("record").unwrap());
            Value::text(bg::low_memory_wake_text(&command, number(input, "free")))
        }
        _ => panic!("unknown operation {op}"),
    }
}

#[test]
fn matches_typescript_background_texts() {
    for (i, line) in include_str!("fixtures/background_texts.jsonl").lines().enumerate() {
        let row = Value::parse(line).unwrap();
        let op = text(&row, "op");
        let input = row.get("input").unwrap();
        let actual = object([("op", Value::text(op)), ("input", input.clone()), ("output", result(op, input))]);
        assert_eq!(actual.write(), line, "case {} ({op})", i + 1);
    }
}
