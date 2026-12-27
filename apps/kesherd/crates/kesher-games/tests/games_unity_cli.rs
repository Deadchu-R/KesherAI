//! K137: a fake `unity` gets the same arguments and its answers are read the same as by the TypeScript
//! (tools/identity/fixtures/unity-cli.ts writes the fixture).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::RefCell;

use kesher_games::unity_cli::*;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

fn cli_run(v: &Value) -> CliRun {
    CliRun { code: v.get("code").and_then(Value::as_f64).unwrap_or(0.0) as i32, stdout: text(v, "stdout").to_string(), stderr: text(v, "stderr").to_string() }
}

fn strings(v: Vec<String>) -> Value {
    Value::Arr(v.into_iter().map(Value::Str).collect())
}

fn session(case: &Value) -> Value {
    let argv = RefCell::new(Vec::new());
    let mut answers: Vec<CliRun> = items(case.get("answers")).iter().map(cli_run).collect();
    answers.reverse();
    let mut run = |args: &[String], timeout: u64| {
        argv.borrow_mut().push(Value::Arr(vec![strings(args.to_vec()), Value::number(timeout as f64)]));
        answers.pop().unwrap_or(CliRun { code: 0, stdout: "{}".into(), stderr: String::new() })
    };
    let mut sleep = |_| {};
    let mut cli = UnityCli { run: &mut run, sleep: &mut sleep, project: Some("/games/A".into()) };
    let done = match text(case, "name") {
        "warm" => cli.request("graph", &[("path", Value::text("a b")), ("empty", Value::text("")), ("n", Value::number(3.0))], 30_500),
        "cold" => cli.request("compile", &[("ops", Value::parse(r#"[{"a":1}]"#).unwrap())], 1000),
        "said" | "fails" => cli.request("list", &[], 60_000),
        "reload" => cli.ready(&["recompile".into()], 5000).map(Value::Str),
        "busy" | "missing" => cli.ready(&["x".into()], 5000).map(Value::Str),
        "changed" => Ok(Value::number(cli.changed_at())),
        "open" => cli.open_project("/games/A").map(|()| Value::Null),
        "update" => cli.self_update().map(Value::Str),
        other => panic!("unknown session {other}"),
    };
    drop(cli);
    let result = match done {
        Ok(v) => ("out".to_string(), v),
        Err(e) => ("error".to_string(), Value::Str(e)),
    };
    Value::Obj(vec![("argv".into(), Value::Arr(argv.into_inner())), result])
}

#[test]
fn the_arguments_and_readings_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (n, (_, case)) in golden::cases("games-unity-cli").into_iter().enumerate() {
        let out = || case.get("out").cloned().unwrap_or(Value::Null);
        let (got, want) = match text(&case, "fn") {
            "read" => match read_result(text(&case, "stdout")) {
                Ok(v) => (v, out()),
                Err(e) => (Value::Str(e), case.get("error").cloned().unwrap_or(Value::Null)),
            },
            "failure" => {
                let run = cli_run(case.get("run").unwrap());
                (Value::Arr(vec![Value::Str(failure(&run)), Value::Bool(is_reloading(&run))]), Value::Arr(vec![out(), case.get("reloading").unwrap().clone()]))
            }
            "versions" => (strings(editor_versions(text(&case, "stdout"))), out()),
            "template" => (closest_template(text(&case, "stdout"), case.get("two") == Some(&Value::Bool(true))).map_or(Value::Null, Value::Str), out()),
            "processes" => {
                let lines: Vec<&str> = items(case.get("lines")).iter().filter_map(Value::as_str).collect();
                let procs = parse_processes(&lines);
                let open = ["C:\\My Game", "/p", "/q"].map(|p| Value::Bool(editor_open(p, true, Some(&procs))));
                (Value::Arr(vec![procs.to_value(), Value::Arr(open.to_vec())]), Value::Arr(vec![out(), case.get("open").unwrap().clone()]))
            }
            "errors" => (strings(compile_errors(text(&case, "log"), 8)), out()),
            "logFor" => (Value::Bool(log_is_for(text(&case, "head"), text(&case, "project"))), out()),
            "session" => {
                let mut want = vec![("argv".to_string(), case.get("argv").unwrap().clone())];
                want.push(match case.get("error") {
                    Some(e) => ("error".to_string(), e.clone()),
                    None => ("out".to_string(), out()),
                });
                (session(&case), Value::Obj(want))
            }
            other => panic!("unknown function {other}"),
        };
        if got != want {
            wrong.push(format!("case {n} {}: rust {}\n  ts {}", text(&case, "fn"), got.write(), case.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
