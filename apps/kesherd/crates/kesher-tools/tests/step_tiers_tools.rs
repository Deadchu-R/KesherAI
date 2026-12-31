use std::cell::{Cell, RefCell};

use kesher_base::json::Value;
use kesher_tools::step_tiers_tools::{
    Clock, StepTiersDeps, StuckStopDeps, TaskBoardDeps, TaskManageDeps, WatchNotifyDeps, WhoWaitsDeps,
    manage_tasks_tool, step_tiers_text, step_tiers_tools, stuck_recent_text, stuck_stop_text,
    stuck_stop_tools, task_board_tool, watch_notify_tools, who_waits_text, who_waits_tools,
};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/step_tiers_tools.jsonl");

fn obj<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn list(value: &Value) -> &[Value] {
    match value {
        Value::Arr(values) => values,
        _ => panic!("expected a list: {value:?}"),
    }
}

struct FixtureDeps<'a> {
    values: &'a Value,
    at: f64,
    chat_id: &'a str,
    updated: Cell<bool>,
    calls: RefCell<Vec<Value>>,
}

impl FixtureDeps<'_> {
    fn response(&self, key: &str, default: Value) -> Result<Value, String> {
        match self.values.get(key) {
            Some(Value::Str(error)) => Err(error.clone()),
            Some(value) => Ok(value.clone()),
            None => Ok(default),
        }
    }

    fn rows(&self, key: &str) -> Result<Vec<Value>, String> {
        self.response(key, Value::Arr(Vec::new())).map(|value| list(&value).to_vec())
    }
}

impl Clock for FixtureDeps<'_> {
    fn now(&self) -> f64 {
        self.at
    }
}

impl StepTiersDeps for FixtureDeps<'_> {
    fn rules(&self) -> Result<Vec<Value>, String> {
        self.rows("rules")
    }
}

impl StuckStopDeps for FixtureDeps<'_> {
    fn inbox(&self) -> Value {
        let next = self.updated.get().then(|| self.values.get("updated")).flatten();
        next.or_else(|| self.values.get("inbox")).cloned().unwrap_or_else(|| obj([]))
    }

    fn put_inbox(&self, change: Value) -> Result<(), String> {
        self.calls.borrow_mut().push(change);
        self.response("putError", Value::Null)?;
        self.updated.set(true);
        Ok(())
    }

    fn utc_offset_min(&self, _at: f64) -> i32 {
        0
    }

    fn recent(&self) -> Option<Result<Vec<Value>, String>> {
        self.values.get("recent").map(|_| self.rows("recent"))
    }
}

impl TaskBoardDeps for FixtureDeps<'_> {
    fn read(&self) -> Result<Value, String> {
        self.response("board", Value::Null)
    }

    fn change(&self, actor: &str, changes: Vec<Value>) -> Result<Value, String> {
        self.calls.borrow_mut().push(obj([("actor", Value::text(actor)), ("changes", Value::Arr(changes))]));
        self.response("changed", Value::Null)
    }
}

impl TaskManageDeps for FixtureDeps<'_> {
    fn chat_id(&self) -> String {
        self.chat_id.into()
    }

    fn call(&self, ask: Value) -> Result<Value, String> {
        self.calls.borrow_mut().push(ask);
        self.response("answer", Value::Null)
    }
}

impl WatchNotifyDeps for FixtureDeps<'_> {
    fn answers(&self) -> Option<Result<Vec<Value>, String>> {
        self.values.get("answers").map(|_| self.rows("answers"))
    }
}

impl WhoWaitsDeps for FixtureDeps<'_> {
    fn waits(&self) -> Result<Vec<Value>, String> {
        self.rows("waits")
    }
}

#[test]
fn matches_typescript_including_json_key_order() {
    assert!(!FIXTURE.is_empty());
    for (index, line) in FIXTURE.lines().enumerate() {
        let case = Value::parse(line).expect("fixture JSON");
        let name = case.get("name").and_then(Value::as_str).expect("case name");
        let input = case.get("input").expect("case input");
        let at = case.get("at").and_then(Value::as_f64).unwrap_or_default();
        let actual = match name {
            "stepTiersText" => Value::text(step_tiers_text(list(input))),
            "stuckRecentText" => Value::text(stuck_recent_text(list(input)).expect("recent text")),
            "stuckStopText" => Value::text(stuck_stop_text(input, at, 0)),
            "whoWaitsText" => Value::text(who_waits_text(list(input))),
            _ => {
                let deps = FixtureDeps {
                    values: case.get("deps").expect("dependencies"),
                    at,
                    chat_id: case.get("chatId").and_then(Value::as_str).expect("chat ID"),
                    updated: Cell::new(false),
                    calls: RefCell::new(Vec::new()),
                };
                let tool = match name {
                    "step_permissions_status" => { let [tool] = step_tiers_tools(&deps); tool }
                    "stuck_stop_status" => { let [tool, _] = stuck_stop_tools(&deps); tool }
                    "stuck_stop_set" => { let [_, tool] = stuck_stop_tools(&deps); tool }
                    "task_board" => task_board_tool(&deps),
                    "manage_tasks" => manage_tasks_tool(&deps),
                    "watch_notification_test" => { let [tool, _] = watch_notify_tools(&deps); tool }
                    "device_answers_status" => { let [_, tool] = watch_notify_tools(&deps); tool }
                    "who_waits" => { let [tool] = who_waits_tools(&deps); tool }
                    _ => panic!("unknown fixture case {name}"),
                };
                let (key, result) = match tool.run(input) {
                    Ok(value) => ("result", value),
                    Err(error) => ("error", Value::text(error)),
                };
                obj([
                    ("risk", Value::text(tool.risk)),
                    ("spec", tool.spec),
                    (key, result),
                    ("calls", Value::Arr(deps.calls.take())),
                ])
            }
        };
        assert_eq!(actual.write(), case.get("expected").expect("expected result").write(),
            "fixture line {}: {name}", index + 1);
    }
}
