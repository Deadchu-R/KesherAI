use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::thread;

use kesher_base::json::Value;
use kesher_games::unity_turns::{
    MAX_COMPILE_FIXES, UNITY_EDIT_TOOLS, UnityTurnCli, UnityTurnService, collapse_group,
    compile_errors, open_group, turn_title, unity_turns,
};

fn list(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else {
        panic!("expected an array: {}", value.write());
    };
    items
}

fn string(value: &Value) -> &str {
    value.as_str().expect("a string")
}

#[derive(Default)]
struct Editor {
    project: Mutex<Option<String>>,
    replies: Mutex<VecDeque<Value>>,
    transcript: Mutex<Vec<Value>>,
}

impl Editor {
    fn record(&self, value: Value) {
        self.transcript.lock().unwrap().push(value);
    }
}

struct Cli(Arc<Editor>);

impl UnityTurnCli for Cli {
    fn active_project(&self) -> Option<String> {
        self.0.project.lock().unwrap().clone()
    }

    fn cli_raw_ready(&self, args: &[&str], timeout_ms: u64) -> Option<String> {
        self.0.record(Value::Arr(vec![
            Value::Arr(args.iter().copied().map(Value::text).collect()),
            Value::number(timeout_ms as f64),
        ]));
        let reply = self.0.replies.lock().unwrap().pop_front().expect("an Editor reply");
        reply.as_str().map(str::to_owned)
    }
}

fn run_turns(input: &Value) -> Value {
    let editor = Arc::new(Editor {
        project: Mutex::new(Some("Game".into())),
        replies: Mutex::new(list(input.get("replies").unwrap()).iter().cloned().collect()),
        transcript: Mutex::default(),
    });
    let service = UnityTurnService::new(Cli(Arc::clone(&editor)));
    let turns = unity_turns(&service);
    editor.record(Value::Bool(std::ptr::eq(turns, unity_turns(&service))));
    for action in list(input.get("actions").unwrap()) {
        let action = list(action);
        if string(&action[0]) == "project" {
            *editor.project.lock().unwrap() = action[1].as_str().map(str::to_owned);
            continue;
        }
        let id = string(&action[1]);
        let handle = turns.handle(id);
        match string(&action[0]) {
            "begin" => turns.begin(id, string(&action[2])),
            "edit" => handle.before_edit(),
            "parallel" => thread::scope(|scope| {
                scope.spawn(|| handle.before_edit());
                turns.handle(id).before_edit();
            }),
            "end" => editor.record(Value::Bool(turns.end(id))),
            "fail" => {
                let failures = handle.compile_failures();
                let mut failures = failures.lock().unwrap();
                let count = failures.entry(string(&action[2]).to_owned()).or_default();
                *count += 1;
                editor.record(Value::number(*count as f64));
            }
            other => panic!("unknown action: {other}"),
        }
    }
    assert!(editor.replies.lock().unwrap().is_empty(), "unused Editor replies");
    let transcript = std::mem::take(&mut *editor.transcript.lock().unwrap());
    Value::Arr(transcript)
}

#[test]
fn matches_typescript_golden() {
    let fixture = include_str!("../../kesher-core/tests/fixtures/unity_turns.jsonl");
    assert!(!fixture.is_empty());
    for (index, line) in fixture.lines().enumerate() {
        let case = Value::parse(line).expect("a JSON fixture line");
        let input = case.get("in").unwrap();
        let op = string(case.get("op").unwrap());
        let output = match op {
            "title" => Value::text(turn_title(string(input))),
            "open" => Value::text(open_group(string(input))),
            "collapse" => Value::text(collapse_group(input.as_f64().unwrap())),
            "errors" => {
                let args = list(input);
                Value::Arr(compile_errors(string(&args[0]), string(&args[1])).into_iter().map(Value::text).collect())
            }
            "constants" => Value::Arr(vec![
                Value::Arr(UNITY_EDIT_TOOLS.iter().copied().map(Value::text).collect()),
                Value::number(MAX_COMPILE_FIXES as f64),
            ]),
            "turns" => run_turns(input),
            _ => panic!("unknown fixture operation: {op}"),
        };
        assert_eq!(output.write(), case.get("out").unwrap().write(), "{op}, line {}", index + 1);
        let actual = Value::Obj(vec![
            ("op".into(), Value::text(op)),
            ("in".into(), input.clone()),
            ("out".into(), output),
        ]);
        assert_eq!(actual.write(), line, "{op}, line {}", index + 1);
    }
}
