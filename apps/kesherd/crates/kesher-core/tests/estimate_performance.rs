//! R332: `estimate_performance` matches TypeScript `packages/downloads/src/hardware.ts`
//! (`packages/core/src/estimate-performance.identity.test.ts` writes `tests/fixtures/estimate_performance.jsonl`).

mod golden;

use kesher_core::estimate_performance as ep;
use kesher_core::json::Value;

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn boolean(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn hardware(v: &Value) -> ep::Hardware {
    let gpus = match v.get("gpus") {
        Some(Value::Arr(items)) => items
            .iter()
            .map(|g| ep::Gpu { name: text(g, "name"), vram_total: number(g, "vramTotal") })
            .collect(),
        _ => Vec::new(),
    };
    ep::Hardware {
        cpu: text(v, "cpu"),
        ram_total: number(v, "ramTotal"),
        gpus,
        unified_memory: boolean(v, "unifiedMemory"),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn estimate_value(e: &ep::PerformanceEstimate) -> Value {
    obj(vec![
        ("rating", Value::text(e.rating.as_str())),
        ("fit", Value::text(e.fit.as_str())),
        ("tokensPerSecond", Value::number(e.tokens_per_second)),
        ("wordsPerSecond", Value::number(e.words_per_second)),
        ("gpuShare", Value::number(e.gpu_share)),
        (
            "tasks",
            Value::Arr(
                e.tasks
                    .iter()
                    .map(|t| obj(vec![("task", Value::text(t.task)), ("seconds", Value::number(t.seconds))]))
                    .collect(),
            ),
        ),
    ])
}

fn answer(function: &str, i: &Value) -> Value {
    match function {
        "estimateFit" => Value::text(ep::estimate_fit(number(i, "fileBytes"), &hardware(i.get("hw").unwrap())).as_str()),
        "gpuBandwidth" => Value::number(ep::gpu_bandwidth(&hardware(i.get("hw").unwrap()))),
        "estimatePerformance" => {
            let active = i.get("activeFraction").and_then(Value::as_f64);
            estimate_value(&ep::estimate_performance(number(i, "fileBytes"), &hardware(i.get("hw").unwrap()), active))
        }
        other => panic!("unknown fn: {other}"),
    }
}

#[test]
fn estimate_performance_matches_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("estimate_performance") {
        let got = answer(&text(&case, "fn"), case.get("in").unwrap()).write();
        let expected = case.get("out").unwrap().write();
        if got != expected {
            wrong.push(format!("{line}\n  got {got}\n  exp {expected}"));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
