//! K11: the time estimates and the changed-only task list answer as the TypeScript does (tools/identity/fixtures/task-eta.ts).

mod golden;

use std::fs;

use kesher_core::json::Value;
use kesher_core::tasks::eta::{default_lanes, Eta, EtaInput, EtaMemory};
use kesher_core::tasks::inbox_delta::InboxDeltas;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {key}"),
    }
}

fn input(v: &Value) -> EtaInput {
    let t = v.get("t").expect("t");
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let number = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64);
    EtaInput {
        id: text(v, "id").unwrap(),
        status: text(t, "status").unwrap(),
        run_by: text(t, "runBy").unwrap(),
        model_used: text(t, "modelUsed"),
        model: text(t, "model"),
        started_at: number(t, "startedAt"),
        ended_at: number(t, "endedAt"),
        steps: number(t, "steps"),
        category: text(t, "category"),
        size: text(t, "size"),
        kind: text(v, "kind").unwrap(),
        queue_pos: number(v, "queuePos"),
        est_steps: number(v, "estSteps"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn written(eta: &Eta) -> String {
    let text = |s: &str| Value::text(s);
    let tasks = eta.tasks.iter().map(|e| object(vec![("id", text(&e.id)), ("estMinutes", Value::number(e.est_minutes)), ("etaAt", Value::number(e.eta_at)), ("basis", text(e.basis)), ("estMinutes90", Value::number(e.est_minutes90))]));
    let categories = eta.categories.iter().map(|c| {
        object(vec![("category", text(&c.category)), ("open", Value::number(c.open as f64)), ("estMinutes", Value::number(c.est_minutes)), ("etaAt", Value::number(c.eta_at))])
    });
    let minutes = eta.run_minutes.iter().map(|(id, m)| Value::Arr(vec![text(id), Value::number(*m)]));
    let mut members = vec![("tasks", Value::Arr(tasks.collect())), ("categories", Value::Arr(categories.collect())), ("runMinutes", Value::Arr(minutes.collect()))];
    if let Some((factor, runs)) = eta.accuracy {
        members.push(("accuracy", object(vec![("factor", Value::number(factor)), ("runs", Value::number(runs as f64))])));
    }
    object(members).write()
}

#[test]
fn estimates_and_their_memory_file_match() {
    let dir = std::env::temp_dir().join(format!("k11-{}", std::process::id()));
    let mut run = 0;
    for (_, case) in golden::cases("task-eta").into_iter().filter(|(_, c)| c.get("fn").and_then(Value::as_str) == Some("eta")) {
        run += 1;
        let file = dir.join(format!("{run}.json"));
        let mut memory = EtaMemory::load(file.clone());
        for (at, step) in list(&case, "steps").iter().enumerate() {
            let inputs: Vec<EtaInput> = list(step, "inputs").iter().map(input).collect();
            let eta = memory.estimate(&inputs, step.get("now").and_then(Value::as_f64).unwrap(), default_lanes);
            assert_eq!(written(&eta), step.get("out").unwrap().write(), "run {run} step {at}");
            assert_eq!(fs::read_to_string(&file).unwrap_or_default(), step.get("saved").and_then(Value::as_str).unwrap(), "run {run} step {at}");
            assert_eq!(memory.accuracy().len() as f64, step.get("records").and_then(Value::as_f64).unwrap());
        }
        // A restart reads back what was kept.
        let kept = fs::read_to_string(&file).unwrap_or_default();
        if !kept.is_empty() {
            assert_eq!(EtaMemory::load(file).to_json(), kept);
        }
    }
    assert!(run > 0);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn changed_only_answers_match() {
    let mut deltas_seen = 0;
    for (_, case) in golden::cases("task-eta").into_iter().filter(|(_, c)| c.get("fn").and_then(Value::as_str) == Some("delta")) {
        let mut deltas = InboxDeltas::new(3);
        for poll in list(&case, "polls") {
            let answer = deltas.answer(poll.get("rest").unwrap(), list(poll, "tasks"), poll.get("since").and_then(Value::as_str));
            let out = poll.get("out").unwrap();
            assert_eq!(Some(answer.body.as_str()), out.get("body").and_then(Value::as_str));
            assert_eq!(Some(answer.rev.as_str()), out.get("rev").and_then(Value::as_str));
            assert_eq!(Some(&Value::Bool(answer.delta)), out.get("delta"));
            deltas_seen += usize::from(answer.delta);
        }
    }
    assert!(deltas_seen > 20);
}
