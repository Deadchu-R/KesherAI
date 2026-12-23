//! K139: the tools that ask the open Editor make the same CLI calls and answers as the TypeScript with a fake CLI
//! (tools/identity/fixtures/unity-live.ts writes the fixture).

mod golden;

use std::collections::VecDeque;

use kesher_core::games::unity_cli::{CliRun, UnityCli};
use kesher_core::games::unity_live::live_tool;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

#[test]
fn the_calls_and_answers_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (n, (_, case)) in golden::cases("games-unity-live").into_iter().enumerate() {
        let mut left: VecDeque<CliRun> = items(case.get("replies"))
            .iter()
            .map(|r| CliRun { code: r.get("code").and_then(Value::as_f64).unwrap() as i32, stdout: text(r, "stdout").to_string(), stderr: text(r, "stderr").to_string() })
            .collect();
        let mut calls = Vec::new();
        let mut run = |args: &[String], ms: u64| {
            let args = Value::Arr(args.iter().map(|a| Value::Str(a.clone())).collect());
            calls.push(Value::Arr(vec![args, Value::number(ms as f64)]));
            left.pop_front().unwrap_or(CliRun { code: 0, stdout: String::new(), stderr: String::new() })
        };
        let mut sleep = |_| {};
        let said = {
            let mut unity = UnityCli { run: &mut run, sleep: &mut sleep, project: case.get("project").and_then(Value::as_str).map(str::to_string) };
            live_tool(&mut unity, text(&case, "tool"), case.get("input").unwrap()).unwrap_or_else(|e| e)
        };
        let got = Value::Arr(vec![Value::Str(said), Value::Arr(calls)]);
        let want = Value::Arr(vec![case.get("said").unwrap().clone(), case.get("calls").unwrap().clone()]);
        if got != want {
            wrong.push(format!("case {n} {}: rust {:.600}\n  ts {:.600}", text(&case, "tool"), got.write(), want.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
