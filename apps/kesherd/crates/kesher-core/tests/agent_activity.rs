//! agent_activity.rs against the TypeScript (packages/core/src/agent-activity.identity.test.ts writes the fixture).

use kesher_core::agent_activity::*;
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/agent_activity.jsonl");

fn flag(v: &Value, key: &str) -> Option<bool> {
    match v.get(key) {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        let expected = || case.get("value").unwrap().write();
        match case.get("fn").and_then(Value::as_str).unwrap() {
            "helper" => assert_eq!(helper_snapshot(case.get("run").unwrap(), "inbox-asks").write(), expected()),
            "inbox" => assert_eq!(inbox_snapshot(case.get("task").unwrap(), case.get("ask"), "inbox-asks").unwrap_or(Value::Null).write(), expected()),
            "id" => assert_eq!(Value::text(inbox_run_id(case.get("id").and_then(Value::as_str).unwrap())).write(), expected()),
            "path" => assert_eq!(clean_agent_path(case.get("path").and_then(Value::as_str).unwrap()).map_or(Value::Null, Value::text).write(), expected()),
            _ => {
                let mut activity = AgentActivity::default();
                let mut opt = OptIns { enabled: true, file_names: false };
                let mut fails = Vec::new();
                let Some(Value::Arr(steps)) = case.get("steps") else { panic!("no steps") };
                for step in steps {
                    let now = step.get("now").and_then(Value::as_f64).unwrap();
                    opt.enabled = flag(step, "enabled").unwrap_or(opt.enabled);
                    opt.file_names = flag(step, "names").unwrap_or(opt.file_names);
                    let id = step.get("id").and_then(Value::as_str).unwrap_or("");
                    let mut sent = Vec::new();
                    let mut value = Value::Null;
                    match step.get("op").and_then(Value::as_str).unwrap() {
                        "observe" => {
                            let snap = step.get("snap").unwrap();
                            if step.get("stop").and_then(Value::as_str) == Some("throw") {
                                fails.push(snap.get("runId").and_then(Value::as_str).unwrap().to_string());
                            }
                            let stop = !matches!(step.get("stop"), None | Some(Value::Bool(false)));
                            activity.observe(snap, stop, opt, now);
                        }
                        "relabel" => sent = activity.relabel(step.get("snap").unwrap(), opt, now),
                        "flush" => sent = activity.flush(opt, now),
                        "beat" => sent = activity.beat(opt, now),
                        "slow" => activity.slow_down(now),
                        "cancel" => value = Value::Bool(activity.cancel(id, &mut |id| if fails.iter().any(|f| f == id) { Err("x".into()) } else { Ok(true) })),
                        _ => value = Value::Bool(activity.has(id)),
                    }
                    assert_eq!(value.write(), step.get("value").unwrap().write(), "{}", step.write());
                    assert_eq!(Value::Arr(sent).write(), step.get("sent").unwrap().write(), "{}", step.write());
                }
            }
        }
    }
}
