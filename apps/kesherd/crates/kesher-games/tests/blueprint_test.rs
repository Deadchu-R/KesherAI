use std::cell::RefCell;
use std::path::Path;

use kesher_base::json::Value;
use kesher_games::blueprint_test::{
    Judgment, RunJudge, TEST_BRIDGE, TestBridge, TestRun, UnityProject, clean_log,
    connect_unity_assistant, describe_run, judge_run, run_blueprint_test,
};

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const EMPTY: Value = Value::Arr(Vec::new());

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn yes(value: &Value, key: &str) -> bool {
    value.get(key) == Some(&Value::Bool(true))
}

fn num(n: u64) -> Value {
    Value::Num(n.to_string())
}

fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn outcome(result: Result<Value, String>) -> Value {
    match result {
        Ok(value) => object([("value", value)]),
        Err(error) => object([("error", Value::text(error))]),
    }
}

struct Fake<'a> {
    input: &'a Value,
    calls: RefCell<Vec<Value>>,
    now: f64,
}

impl Fake<'_> {
    fn record(&self, call: &str, args: impl IntoIterator<Item = Value>) {
        self.calls.borrow_mut().push(Value::Arr(std::iter::once(Value::text(call)).chain(args).collect()));
    }
}

impl TestBridge for Fake<'_> {
    fn connected(&self) -> bool {
        self.record("connected", []);
        !yes(self.input, "disconnected")
    }

    fn status(&mut self) -> Result<Value, String> {
        self.record("status", []);
        if text(self.input, "failure") == "status" {
            return Err("example failure".into());
        }
        Ok(object([("editor", object([("bridge", self.input.get("bridge").unwrap().clone())]))]))
    }

    fn request(&mut self, command: &str, args: Value, timeout_ms: u64) -> Result<Value, String> {
        self.record(command, [args, num(timeout_ms)]);
        if text(self.input, "failure") == command {
            return Err("example failure".into());
        }
        Ok(self.input.get(if command == "play" { "start" } else { "stop" }).unwrap().clone())
    }

    fn now_ms(&self) -> f64 {
        self.now
    }

    fn aborted(&self) -> bool {
        yes(self.input, "aborted")
    }

    fn sleep_ms(&mut self, ms: u64) {
        self.record("sleep", [num(ms)]);
        self.now += ms as f64;
    }

    fn read_picture(&mut self, path: &str) -> Result<Vec<u8>, String> {
        self.record("picture", [Value::text(path)]);
        if yes(self.input, "file") { Ok(PNG.to_vec()) } else { Err("missing".into()) }
    }
}

impl RunJudge for Fake<'_> {
    fn turn(&mut self, model: &str, request: Value, timeout_ms: u64) -> Result<String, String> {
        self.record("timeout", [num(timeout_ms)]);
        self.record("model", [Value::text(model)]);
        self.record("turn", [request, Value::Bool(yes(self.input, "aborted"))]);
        Ok(" \n עובד \t".into())
    }
}

fn path_text(path: &Path) -> Value {
    Value::text(path.to_str().unwrap().replace(std::path::MAIN_SEPARATOR, "/"))
}

impl UnityProject for Fake<'_> {
    fn exists(&self, path: &Path) -> bool {
        self.record("exists", [path_text(path)]);
        !yes(self.input, "missingAssets")
    }

    fn read_text(&mut self, path: &Path) -> Result<String, String> {
        self.record("read", [path_text(path), Value::text("utf8")]);
        self.input.get("raw").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "missing".into())
    }

    fn mkdir_all(&mut self, path: &Path) -> Result<(), String> {
        self.record("mkdir", [path_text(path), object([("recursive", Value::Bool(true))])]);
        Ok(())
    }

    fn write_text(&mut self, path: &Path, text: &str) -> Result<(), String> {
        self.record("write", [path_text(path), Value::text(text)]);
        Ok(())
    }
}

#[test]
fn blueprint_test_matches_typescript() {
    let fixture = include_str!("../../kesher-core/tests/fixtures/blueprint_test.jsonl");
    assert!(!fixture.is_empty());
    for (i, line) in fixture.lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let input = case.get("input").unwrap_or(&Value::Null);
        let context = format!("fixture line {} ({})", i + 1, text(&case, "op"));
        let mut fake = Fake { input, calls: RefCell::new(Vec::new()), now: 0.0 };
        let output = match text(&case, "op") {
            "version" => Value::text(TEST_BRIDGE),
            "clean" => outcome(clean_log(
                input.get("lines").unwrap(),
                input.get("max").and_then(Value::as_f64).unwrap_or(120.0),
            ).map(Value::Arr)),
            "describe" => outcome(describe_run(input.get("run").unwrap(), text(input, "path"), text(input, "engine")).map(Value::text)),
            "run" => outcome(run_blueprint_test(&mut fake, text(input, "path"), input.get("opts").unwrap_or(&Value::Null))
                .map(|run| {
                    let picture = run.picture.map_or(Value::Null, |picture| {
                        assert_eq!(picture, PNG, "{context}");
                        Value::text("iVBORw0KGgo=")
                    });
                    object([("report", run.report), ("picture", picture)])
                })),
            "judge" => {
                let run = TestRun {
                    report: input.get("run").unwrap().clone(),
                    picture: yes(input, "image").then(|| PNG.to_vec()),
                };
                outcome(judge_run(&mut fake, Judgment {
                    model: text(input, "model"),
                    graph: input.get("graph").unwrap(),
                    path: text(input, "path"),
                    run: &run,
                    goal: text(input, "goal"),
                    lang: text(input, "lang"),
                    engine: text(input, "engine"),
                }).map(Value::text))
            }
            "connect" => outcome(connect_unity_assistant(
                &mut fake, Path::new(text(input, "project")), text(input, "url"), "example",
            ).map(|path| path_text(&path))),
            op => panic!("unknown fixture operation {op}"),
        };
        assert_eq!(output.write(), case.get("output").unwrap().write(), "{context}");
        assert_eq!(Value::Arr(fake.calls.into_inner()).write(), case.get("calls").unwrap_or(&EMPTY).write(), "{context}");
    }
}
