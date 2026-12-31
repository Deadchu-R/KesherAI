//! estimate_performance.rs against the TypeScript (packages/core/src/estimate-performance.identity.test.ts,
//! fixture estimate_performance.jsonl). The hardware facts are inputs; the Rust side reads them from the
//! case and replays the function named by `fn`.

mod golden;

use kesher_core::estimate_performance::{estimate_fit, estimate_performance, gpu_bandwidth, Fit, Gpu, Hardware, PerformanceEstimate};
use kesher_core::json::Value;

/// A number from the fixture: the TypeScript writes NaN and Infinity as their names, since
/// `JSON.stringify` would write both as `null`.
fn number(x: Option<&Value>) -> f64 {
    match x {
        Some(Value::Str(s)) => match s.as_str() {
            "NaN" => f64::NAN,
            "Infinity" => f64::INFINITY,
            "-Infinity" => f64::NEG_INFINITY,
            _ => s.parse().unwrap_or(f64::NAN),
        },
        Some(value) => value.as_f64().unwrap_or(f64::NAN),
        None => f64::NAN,
    }
}

fn hardware(value: &Value) -> Hardware {
    let cpu = value.get("cpu").and_then(Value::as_str).unwrap_or("").to_string();
    let ram_total = value.get("ramTotal").and_then(Value::as_f64).unwrap_or(0.0) as u64;
    let unified_memory = matches!(value.get("unifiedMemory"), Some(Value::Bool(true)));
    let gpus = match value.get("gpus") {
        Some(Value::Arr(items)) => items
            .iter()
            .map(|gpu| Gpu {
                name: gpu.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                vram_total: gpu.get("vramTotal").and_then(Value::as_f64).unwrap_or(0.0) as u64,
            })
            .collect(),
        _ => Vec::new(),
    };
    Hardware { cpu, ram_total, gpus, unified_memory }
}

fn fit_value(fit: Fit) -> Value {
    Value::text(fit.as_str())
}

fn estimate_value(estimate: &PerformanceEstimate) -> Value {
    Value::Obj(vec![
        ("rating".into(), Value::text(estimate.rating.as_str())),
        ("fit".into(), Value::text(estimate.fit.as_str())),
        ("tokensPerSecond".into(), Value::number(estimate.tokens_per_second)),
        ("wordsPerSecond".into(), Value::number(estimate.words_per_second)),
        ("gpuShare".into(), Value::number(estimate.gpu_share)),
        (
            "tasks".into(),
            Value::Arr(
                estimate
                    .tasks
                    .iter()
                    .map(|task| {
                        Value::Obj(vec![
                            ("task".into(), Value::text(task.task)),
                            ("seconds".into(), Value::number(task.seconds)),
                        ])
                    })
                    .collect(),
            ),
        ),
    ])
}

#[test]
fn same_as_typescript() {
    let cases = golden::cases("estimate_performance");
    assert!(cases.len() > 100);
    for (line, case) in &cases {
        let input = case.get("in").unwrap();
        let out = case.get("out").unwrap();
        let hw = hardware(input.get("hw").unwrap());
        let got = match case.get("fn").and_then(Value::as_str) {
            Some("gpuBandwidth") => Value::number(gpu_bandwidth(&hw)),
            Some("estimateFit") => fit_value(estimate_fit(number(input.get("fileBytes")), &hw)),
            Some("estimatePerformance") => {
                // An absent key is the TypeScript's default of 1; a present key is a number
                // (NaN and Infinity as their names, see `number`).
                let active_fraction = input.get("activeFraction").map(|value| number(Some(value)));
                estimate_value(&estimate_performance(number(input.get("fileBytes")), &hw, active_fraction))
            }
            other => panic!("{line}: unknown fn {other:?}"),
        };
        assert_eq!(Value::write(&got), Value::write(out), "{line}");
    }
}
