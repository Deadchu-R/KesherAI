//! `update_drain` gives the TypeScript's answers (fixture written by update-drain.identity.test.ts).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use kesher_base::json::Value;
use kesher_core::local_time::Zone;
use kesher_core::update_drain::*;

struct Utc;
impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

const NOW: f64 = 1_700_000_000_000.0;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn string(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn parts(input: &Value) -> UpdateParts {
    let field = |v: &Value, k: &str| string(v, k).unwrap_or_default();
    let run = input.get("run");
    UpdateParts {
        activity: list(input, "activity")
            .iter()
            .map(|a| ChatActivity {
                id: field(a, "id"),
                title: string(a, "title"),
                status: field(a, "status"),
                since: number(a, "since").unwrap_or_default(),
                model: string(a, "model"),
            })
            .collect(),
        run_status: run.and_then(|r| string(r, "status")),
        run_goal: run.and_then(|r| string(r, "goal")),
        worker_host: input.get("workerHost") == Some(&Value::Bool(true)),
        downloads: list(input, "downloads").iter().map(|d| (field(d, "id"), field(d, "label"), field(d, "status"))).collect(),
        updating: input.get("updating") == Some(&Value::Bool(true)),
        study: number(input, "study").unwrap_or_default(),
        agent_task: input.get("agentTask").map(|t| (field(t, "id"), field(t, "title"))),
        unity_compiling: 0,
        jobs: list(input, "jobs").iter().map(|j| (field(j, "key"), field(j, "startedAt"))).collect(),
        local_runs: list(input, "localRuns").iter().map(|k| (k.as_str().unwrap_or_default().to_string(), NOW)).collect(),
        lead_hold: field(input, "leadHold"),
        lead_seen: number(input, "leadSeen"),
    }
}

fn drain_steps() -> String {
    let clock = Arc::new(AtomicU64::new(1000));
    let read = clock.clone();
    let mut d = UpdateDrain::new(move || read.load(Ordering::SeqCst) as f64);
    let pass = |ms: f64| clock.fetch_add(ms as u64, Ordering::SeqCst);
    let b = Value::Bool;
    let n = Value::number;
    let mut out = vec![vec![b(d.pending()), n(d.elapsed_ms()), b(d.take_long_notice()), b(d.use_code(""))]];
    d.begin();
    pass(DRAIN_NOTIFY_MS - 1.0);
    d.begin();
    out.push(vec![b(d.pending()), n(d.elapsed_ms()), b(d.take_long_notice())]);
    pass(1.0);
    out.push(vec![b(d.take_long_notice()), b(d.take_long_notice())]);
    let code = d.make_code();
    assert!(code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    out.push(vec![n(code.len() as f64), b(d.use_code("wrong")), b(d.use_code(&"א".repeat(32)))]);
    d.end(true);
    out.push(vec![b(d.pending()), b(d.use_code(&code)), b(d.use_code(&code))]);
    let code = d.make_code();
    d.end(false);
    out.push(vec![b(d.use_code(&code))]);
    let code = d.make_code();
    pass(INSTALL_CODE_MS);
    out.push(vec![b(d.use_code(&code))]);
    Value::Arr(out.into_iter().map(Value::Arr).collect()).write()
}

#[test]
fn matches_the_typescript() {
    let cases: Vec<Value> = include_str!("fixtures/update_drain.jsonl").lines().map(|l| Value::parse(l).unwrap()).collect();
    assert!(cases.len() > 5);
    for case in &cases {
        if let Some(drain) = case.get("drain") {
            assert_eq!(drain.get("note").and_then(Value::as_str), Some(DRAIN_NOTE));
            assert_eq!(number(drain, "notify"), Some(DRAIN_NOTIFY_MS));
            assert_eq!(number(drain, "install"), Some(INSTALL_CODE_MS));
            assert_eq!(drain_steps(), drain.get("steps").unwrap().write());
            continue;
        }
        let want = case.get("out").unwrap();
        let facts = facts_of(parts(case.get("input").unwrap()), &Utc);
        assert_eq!(facts.to_value().write(), want.get("facts").unwrap().write());
        assert_eq!(free_state_of(&facts).write(), want.get("free").unwrap().write());
        assert_eq!(update_waits_of(&facts, NOW).write(), want.get("waits").unwrap().write());
    }
}
