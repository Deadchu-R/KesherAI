//! K136: the models-per-job card, the run mark and the starter pick are those of the TypeScript
//! (apps/kesherd/scripts/engine-jobs-fixture.ts writes the fixture; made-up data).

mod golden;

use kesher_core::engines::jobs::*;
use kesher_core::json::Value;

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        (Value::Num(x), Value::Num(y)) => x == y || x.parse::<f64>().ok() == y.parse::<f64>().ok(),
        _ => a == b,
    }
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("a list"),
    }
}

fn budget(v: &Value) -> MemoryBudget {
    let n = |k: &str| v.get(k).and_then(Value::as_f64).expect("number");
    MemoryBudget { vram: n("vram"), ram: n("ram"), unified: v.get("unified") == Some(&Value::Bool(true)) }
}

/// A made-up image pick, the same as the fixture's.
fn pick_image(vram_gb: f64) -> (String, f64) {
    if vram_gb >= 12.0 {
        ("Big picture model".into(), 12.5)
    } else if vram_gb >= 6.0 {
        ("Middle picture model".into(), 6.04)
    } else {
        ("Small picture model".into(), 2.6)
    }
}

fn answer(function: &str, i: &Value) -> Value {
    match function {
        "fit" => {
            let kind = match i.get("kind").and_then(Value::as_str) {
                Some("diffusion") => Kind::Diffusion,
                Some("audio") => Kind::Audio,
                _ => Kind::Llm,
            };
            let r = estimate_run_fit(i.get("bytes").and_then(Value::as_f64).unwrap(), &budget(i.get("budget").unwrap()), kind);
            Value::Arr(vec![Value::text(r.fit), Value::number(r.gpu_share)])
        }
        "starter" => {
            let roles: Vec<&str> = items(i.get("roles").unwrap()).iter().map(|r| r.as_str().unwrap()).collect();
            let picks = pick_starter_models(items(i.get("models").unwrap()), &budget(i.get("budget").unwrap()), &roles, i.get("hebrew") == Some(&Value::Bool(true)));
            Value::Arr(picks.into_iter().map(|(id, r, why)| Value::Arr(vec![Value::Str(id), Value::text(r.fit), Value::number(r.gpu_share), Value::text(why)])).collect())
        }
        "jobs" => {
            let jobs = build_model_jobs(i.get("facts").unwrap(), items(i.get("models").unwrap()), i.get("router").unwrap(), &pick_image);
            let (list, total) = setup_all_plan(&jobs);
            let plan = Value::Obj(vec![("jobs".into(), Value::Arr(list)), ("totalGb".into(), Value::number(total))]);
            Value::Arr(vec![Value::Arr(jobs), plan])
        }
        "chat" => chat_suggestion(i.get("facts").unwrap(), items(i.get("models").unwrap())).unwrap_or(Value::Null),
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    // The fixture is written by `node --conditions=source --import tsx apps/kesherd/scripts/engine-jobs-fixture.ts`.
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/engine-jobs.jsonl");
    if !path.exists() {
        eprintln!("engine-jobs.jsonl is not written yet: run the generator named above");
        return;
    }
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-jobs") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if !same(&got, case.get("out").expect("out")) {
            wrong.push(format!("{}\n  rust: {}", line.chars().take(600).collect::<String>(), got.write().chars().take(600).collect::<String>()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(3).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn a_small_computer_is_offered_the_small_model() {
    let models = Value::parse(r#"[{"id":"a","name":"A","sizeGb":2.5,"memoryGb":4,"goodForCode":false},{"id":"b","name":"B","sizeGb":40,"memoryGb":50,"goodForCode":true}]"#).unwrap();
    let b = MemoryBudget { vram: 0.0, ram: 8.0 * 1024.0 * 1024.0 * 1024.0, unified: false };
    let picks = pick_starter_models(items(&models), &b, &[], false);
    assert_eq!(picks.len(), 1);
    assert_eq!(picks[0].0, "a");
    assert_eq!(estimate_run_fit(0.0, &b, Kind::Llm).fit, "unknown");
}
