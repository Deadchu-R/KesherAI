//! K139: the tools that ask the open Editor make the same CLI calls and answers as the TypeScript with a fake CLI
//! (tools/identity/fixtures/unity-live.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::collections::VecDeque;
use std::fs;

use kesher_games::unity_cli::{CliRun, UnityCli};
use kesher_games::unity_live::{capture, live_tool};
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
        // A made-up project folder stands where the fixture says `PROJECT`.
        let dir = std::env::temp_dir().join(format!("kesher-unity-live-{}-{n}", std::process::id()));
        let at = dir.to_string_lossy().into_owned();
        fs::create_dir_all(dir.join("Packages")).unwrap();
        fs::create_dir_all(dir.join("Temp")).unwrap();
        if let Some(manifest) = case.get("manifest").and_then(Value::as_str) {
            fs::write(dir.join("Packages/manifest.json"), manifest).unwrap();
        }
        let project = case.get("project").and_then(Value::as_str).map(|p| p.replace("PROJECT", &at));
        let writes = case.get("input").and_then(|i| i.get("writes")).and_then(Value::as_f64).unwrap_or(0.0) as usize;
        let mut calls = Vec::new();
        let mut run = |args: &[String], ms: u64| {
            let shown = Value::Arr(args.iter().map(|a| Value::Str(a.replace(&at, "PROJECT"))).collect());
            calls.push(Value::Arr(vec![shown, Value::number(ms as f64)]));
            if calls.len() == writes {
                let scene = args.iter().any(|a| a == "--save_path");
                fs::write(if scene { dir.join(args.last().unwrap()) } else { dir.join("shot.png") }, "PNG").unwrap();
            }
            left.pop_front().unwrap_or(CliRun { code: 0, stdout: String::new(), stderr: String::new() })
        };
        let mut sleep = |_| {};
        let said = {
            let mut unity = UnityCli { run: &mut run, sleep: &mut sleep, project: project.clone() };
            if text(&case, "tool") == "capture" {
                let view = text(case.get("input").unwrap(), "view");
                capture(&mut unity, &at, view, &dir.join("shot.png"), 1).map_or_else(|e| e, |data| String::from_utf8(data).unwrap())
            } else {
                live_tool(&mut unity, text(&case, "tool"), case.get("input").unwrap()).unwrap_or_else(|e| e).replace(&at, "PROJECT")
            }
        };
        fs::remove_dir_all(&dir).unwrap();
        let got = Value::Arr(vec![Value::Str(said), Value::Arr(calls)]);
        let want = Value::Arr(vec![case.get("said").unwrap().clone(), case.get("calls").unwrap().clone()]);
        if got != want {
            wrong.push(format!("case {n} {}: rust {:.600}\n  ts {:.600}", text(&case, "tool"), got.write(), want.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
