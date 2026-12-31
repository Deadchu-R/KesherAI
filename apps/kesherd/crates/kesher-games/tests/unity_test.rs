use std::path::Path;
use std::slice::Iter;

use kesher_base::json::Value;
use kesher_games::unity_test::{CliResult, TestLine, TestRun, UnityTestIo, new_lines, parse_console, run_unity_test};

const GOLDEN: &str = include_str!("../../kesher-core/tests/fixtures/unity_test.jsonl");
const DIR: &str = "capture-dir";

fn obj(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array: {value:?}") };
    items
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn number(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(Value::as_f64)
}

fn read_lines(value: &Value) -> Vec<TestLine> {
    array(value).iter().map(|item| TestLine {
        kind: text(item, "kind").unwrap().into(),
        category: text(item, "category").unwrap().into(),
        text: text(item, "text").unwrap().into(),
    }).collect()
}

fn write_lines(lines: Vec<TestLine>) -> Value {
    Value::Arr(lines.into_iter().map(|line| obj([
        ("kind", Value::text(line.kind)),
        ("category", Value::text(line.category)),
        ("text", Value::text(line.text)),
    ])).collect())
}

fn write_run(run: Result<TestRun, String>) -> Value {
    let run = match run {
        Ok(run) => run,
        Err(error) => return obj([("error", Value::text(error))]),
    };
    let mut fields = vec![("played", Value::Bool(run.played))];
    if let Some(reason) = run.reason {
        fields.push(("reason", Value::text(reason)));
    }
    fields.push(("compile", Value::Arr(run.compile.into_iter().map(Value::text).collect())));
    fields.push(("log", write_lines(run.log)));
    if let Some(picture) = run.picture {
        fields.push(("picture", obj([
            ("type", Value::text("Buffer")),
            ("data", Value::Arr(picture.into_iter().map(|byte| Value::number(f64::from(byte))).collect())),
        ])));
    }
    fields.push(("seconds", Value::number(run.seconds)));
    obj(fields)
}

struct Fake<'a> {
    input: &'a Value,
    replies: Iter<'a, Value>,
    elapsed: i64,
    calls: Vec<Value>,
}

fn path_value(path: &Path) -> Value {
    Value::text(path.to_str().unwrap().replace('\\', "/"))
}

impl Fake<'_> {
    fn fs(&self) -> &Value {
        self.input.get("fs").unwrap_or(&Value::Null)
    }

    fn record(&mut self, name: &str, fields: impl IntoIterator<Item = Value>) {
        self.calls.push(Value::Arr(std::iter::once(Value::text(name)).chain(fields).collect()));
    }
}

impl UnityTestIo for Fake<'_> {
    fn active_project(&self) -> Option<&str> {
        text(self.input, "project")
    }

    fn cli_raw(&mut self, args: &[&str], timeout_ms: u64) -> Result<CliResult, String> {
        let args = args.iter().map(|arg| {
            if arg.starts_with(DIR) { path_value(Path::new(arg)) } else { Value::text(*arg) }
        }).collect();
        self.record("cli", [Value::Arr(args), Value::number(timeout_ms as f64)]);
        let reply = self.replies.next().expect("unexpected Unity command");
        if let Some(error) = text(reply, "error") {
            return Err(error.into());
        }
        Ok(CliResult {
            code: number(reply, "code").unwrap() as i32,
            stdout: text(reply, "stdout").unwrap().into(),
            stderr: text(reply, "stderr").unwrap().into(),
        })
    }

    fn now_ms(&self) -> i64 {
        10_000 + self.elapsed
    }

    fn aborted(&self) -> bool {
        number(self.input, "abortAt").is_some_and(|at| self.elapsed as f64 >= at)
    }

    fn sleep_ms(&mut self, ms: u64) {
        self.record("sleep", [Value::number(ms as f64)]);
        self.elapsed += ms as i64;
    }

    fn mkdir_all(&mut self, dir: &Path) -> Result<(), String> {
        self.record("mkdir", [path_value(dir), obj([("recursive", Value::Bool(true))])]);
        text(self.fs(), "mkdirError").map_or(Ok(()), |error| Err(error.into()))
    }

    fn remove_file(&mut self, dir: &Path, name: &str) -> Result<(), String> {
        assert_eq!(dir, Path::new(DIR));
        assert_eq!(name, "unity-test-run.png");
        self.record("remove", [path_value(&dir.join(name)), obj([("force", Value::Bool(true))])]);
        text(self.fs(), "removeError").map_or(Ok(()), |error| Err(error.into()))
    }

    fn exists(&mut self, file: &Path) -> bool {
        self.record("exists", [path_value(file)]);
        !matches!(self.fs().get("exists"), Some(Value::Bool(false)))
    }

    fn read_file(&mut self, file: &Path) -> Result<Vec<u8>, String> {
        self.record("read", [path_value(file)]);
        text(self.fs(), "picture").map(|picture| picture.as_bytes().to_vec()).ok_or_else(|| "Missing picture".into())
    }
}

#[test]
fn unity_test_matches_typescript() {
    for (index, line) in GOLDEN.lines().enumerate() {
        let case = Value::parse(line).expect("fixture JSON");
        let op = text(&case, "op").unwrap();
        let input = case.get("in").unwrap();
        let actual = match op {
            "parseConsole" => write_lines(parse_console(input.as_str().unwrap())),
            "newLines" => write_lines(new_lines(
                &read_lines(input.get("before").unwrap()),
                &read_lines(input.get("after").unwrap()),
            )),
            "runUnityTest" => {
                let mut io = Fake { input, replies: array(input.get("replies").unwrap()).iter(), elapsed: 0, calls: Vec::new() };
                let result = run_unity_test(&mut io, number(input, "seconds"), Path::new(DIR));
                assert_eq!(io.replies.len(), 0, "unused Unity replies");
                obj([("result", write_run(result)), ("calls", Value::Arr(io.calls))])
            }
            _ => panic!("unknown fixture operation {op}"),
        };
        let rebuilt = obj([("op", Value::text(op)), ("in", input.clone()), ("out", actual)]);
        assert_eq!(rebuilt.write(), line, "{op} on fixture line {}", index + 1);
    }
}
