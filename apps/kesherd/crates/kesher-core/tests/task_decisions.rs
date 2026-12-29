//! K12: the Rust decisions give what packages/core's inbox-queue.ts and inbox-policy.ts give
//! (tools/identity/fixtures/task-decisions.ts writes the fixture, on Linux).
#![cfg(unix)]

mod golden;

use kesher_core::json::{Value, Wire};
use kesher_core::tasks::api::{FreedInput, PolicyContext, QueueInput, StandingInput};
use kesher_core::tasks::policy::{self, Permission, StepRule};
use kesher_core::tasks::queue;

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn list(v: &Value, key: &str) -> Vec<String> {
    v.get(key).map_or_else(Vec::new, |x| Vec::from_value(x).expect("strings"))
}

fn optional(s: Option<String>) -> Value {
    s.map_or(Value::Null, Value::Str)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn answer(function: &str, i: &Value) -> Value {
    let num = |k: &str| i.get(k).and_then(Value::as_f64).expect("a number");
    let rules: Vec<StepRule> = [("cmd:make build", true), ("cmd:echo hi", false), ("edit:other/", true)].iter().map(|(k, always)| StepRule { key: (*k).to_string(), always: *always }).collect();
    let ctx = || PolicyContext::from_value(i.get("ctx").expect("ctx")).expect("a context");
    match function {
        "queueStep" => queue::queue_step(&QueueInput::from_value(i).expect("input")).to_value(),
        "freedSlotNote" => queue::freed_slot_note(&FreedInput::from_value(i).expect("input")).to_value(),
        "standingPlan" => Value::text(queue::standing_plan(&StandingInput::from_value(i).expect("input"))),
        "periodicDue" => {
            let Some(Value::Arr(copies)) = i.get("copies") else { panic!("copies") };
            let copies: Vec<_> = copies.iter().map(|c| (c.get("ended") == Some(&Value::Bool(true)), c.get("at").and_then(Value::as_f64))).collect();
            Value::Bool(queue::periodic_due(&copies, num("everyDays"), num("now")))
        }
        "standingId" => Value::Str(queue::standing_id(num("now"), num("n") as u64)),
        "step" => {
            let p = Permission {
                title: text(i, "title"),
                tool_kind: i.get("toolKind").and_then(Value::as_str).map(str::to_string),
                diff_paths: list(i, "diffs"),
                raw_input: i.get("rawInput").and_then(Value::as_str).map(str::to_string),
            };
            let verdict = policy::decide_step(&p, &ctx());
            let key = policy::step_rule_key(&p, &ctx().worktree);
            let ruled = policy::apply_step_rules(verdict.clone(), key.as_deref(), &rules);
            object(vec![("verdict", verdict.to_value()), ("key", optional(key)), ("ruled", ruled.to_value()), ("command", optional(policy::step_command_of(&p)))])
        }
        "checkStepEdit" => policy::check_step_edit(&text(i, "command"), &ctx(), &rules).to_value(),
        "scanDiff" => policy::scan_diff(&text(i, "diff"), Some(&text(i, "username")), Some(&text(i, "home"))).to_value(),
        "redactReport" => {
            let (out, count) = policy::redact_report(&text(i, "text"), Some(&text(i, "username")), Some(&text(i, "home")));
            object(vec![("text", Value::Str(out)), ("count", Value::number(count as f64))])
        }
        "changesVersion" => Value::Bool(policy::changes_version(&text(i, "diff"))),
        "isResearchReport" => Value::Bool(policy::is_research_report(&text(i, "path"))),
        "writeGuard" => optional(policy::write_refusal(&text(i, "path"), &list(i, "allowed"), &list(i, "forbidden"))),
        "checkPaths" => {
            let (outside, too_many) = policy::check_paths(&list(i, "files"), &list(i, "allowed"), &list(i, "forbidden"), num("maxFiles") as usize);
            object(vec![("outside", outside.to_value()), ("tooMany", Value::Bool(too_many))])
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_decisions_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("task-decisions") {
        let got = answer(&text(&case, "fn"), case.get("in").expect("in"));
        let want = case.get("out").expect("out");
        if &got != want {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn the_stale_run_chain_is_walked_as_the_app_walks_it() {
    use kesher_core::tasks::failover::{pick_stale_move, stale_chain_of, Room, Settings, Stale, Task};
    let chain = stale_chain_of(None, None, &[]);
    assert_eq!(chain, ["ghostcli", "auto", "claude"]);
    assert_eq!(stale_chain_of(Some(&["local", "nonsense", "local"]), None, &[]), ["local", "auto", "claude"]);
    assert_eq!(stale_chain_of(Some(&[]), None, &[]), ["ghostcli", "auto", "claude"]);
    assert_eq!(stale_chain_of(None, Some("opencode"), &[]), ["opencode", "ghostcli", "auto", "claude"]);
    assert_eq!(stale_chain_of(None, None, &["local".to_string()]), ["local", "ghostcli", "auto", "claude"]);
    let task = Task { size: "M".into(), status: "waiting".into(), executor: "antigravity".into(), run_by: "antigravity".into(), relay_ok: true, train_ok: true, ..Task::default() };
    let open = Room { open: true, ..Room::default() };
    let shut = Room::default();
    let settings = Settings { enabled: true, ..Settings::default() };
    let hour = 3_600_000.0;
    let pick = |t: &Task, ghost: &Room, waited: f64, lead_sent| pick_stale_move(t, |e| Some(if e == "ghostcli" { ghost } else if e == "opencode" { &open } else { &shut }), &settings, waited, 12.0, &chain, lead_sent);
    assert_eq!(pick(&task, &open, 12.0 * hour, false), Stale::Move("ghostcli"));
    assert_eq!(pick(&task, &open, 12.0 * hour - 1.0, false), Stale::Stay);
    assert_eq!(pick(&task, &shut, 12.0 * hour, false), Stale::Move("opencode"));
    for restricted in [Task { sensitive: true, ..task.clone() }, Task { train_ok: false, ..task.clone() }] {
        assert_eq!(pick(&restricted, &open, 13.0 * hour, false), Stale::Lead);
        assert_eq!(pick(&restricted, &open, 13.0 * hour, true), Stale::Stay);
    }
    assert_eq!(pick(&Task { only_this: true, ..task.clone() }, &open, 13.0 * hour, false), Stale::Stay);
}
