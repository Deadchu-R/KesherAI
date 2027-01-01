//! The answer of `POST /api/models/scan` (`core/routes/models.ts`): the refusal, and each scanned folder with its
//! models and their speed estimates. The scan itself is `model_scan`. The route is not built.

use std::path::Path;

use crate::estimate_performance::{estimate_performance, Hardware};
use crate::json::Value;

/// The route reads nothing of the body; its one refusal is for a caller on another computer.
const ELSEWHERE: (u16, &str) = (403, "Scanning runs only on this computer.");

/// `results` is the list of `{ folder, source, models }` that the scan found, `added` the folders already in the
/// settings, and `local` whether the request came from this computer.
///
/// # Errors
/// The status and the text of the refusal.
pub fn scan_answer(local: bool, results: &[Value], added: &[&Path], hardware: &Hardware) -> Result<Value, (u16, &'static str)> {
    if !local {
        return Err(ELSEWHERE);
    }
    let size = |m: &Value| m.get("size").and_then(Value::as_f64).unwrap_or(f64::NAN);
    let folder = |result: &Value| {
        let text = |key: &str| result.get(key).cloned().unwrap_or(Value::Null);
        let models = match result.get("models") {
            Some(Value::Arr(models)) => models.as_slice(),
            _ => &[],
        };
        let shown = models.iter().map(|m| with_estimate(m, estimate_performance(size(m), hardware, None).to_value()));
        let path = result.get("folder").and_then(Value::as_str);
        Value::Obj(vec![
            ("folder".into(), text("folder")),
            ("source".into(), text("source")),
            // The same text, as `===` compares: not the same path written another way.
            ("added".into(), Value::Bool(added.iter().any(|f| f.to_str() == path))),
            ("totalSize".into(), Value::number(models.iter().fold(0.0, |n, m| n + size(m)))),
            ("models".into(), Value::Arr(shown.collect())),
        ])
    };
    Ok(Value::Arr(results.iter().map(folder).collect()))
}

/// `{ ...model, estimate }`.
fn with_estimate(model: &Value, estimate: Value) -> Value {
    let mut members = match model {
        Value::Obj(members) => members.clone(),
        _ => Vec::new(),
    };
    match members.iter_mut().find(|(k, _)| k == "estimate") {
        Some(slot) => slot.1 = estimate,
        None => members.push(("estimate".into(), estimate)),
    }
    Value::Obj(members)
}
