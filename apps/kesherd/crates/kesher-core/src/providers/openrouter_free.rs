//! OpenRouter's count of the day's free requests (KS-10), as packages/core/src/openrouter-free.ts `fetchFreeUsage`
//! reads it. `tests/provider_calls.rs` replays the recording. A library nothing calls yet.

use std::sync::atomic::AtomicBool;

use crate::json::Value;
use crate::providers::api::{HttpRequest, Transport};

/// Where the app asks.
pub const BASE_URL: &str = "https://openrouter.ai/api/v1";

/// `{used, limit, remaining}`, or `None` when the service does not say.
pub fn fetch_free_usage(transport: &mut dyn Transport, key: &str, base_url: &str, stop: &AtomicBool) -> Option<Value> {
    let request = HttpRequest { method: "GET", url: format!("{base_url}/key"), headers: vec![("authorization".to_string(), format!("Bearer {key}"))], body: Vec::new() };
    let mut body = Vec::new();
    let status = transport.send(&request, stop, &mut |b| body.extend_from_slice(b)).ok()?;
    if !(200..300).contains(&status) {
        return None;
    }
    let json = Value::parse(&String::from_utf8_lossy(&body))?;
    let counts = json.get("data").and_then(|d| d.get("free_model_daily_requests")).filter(|v| **v != Value::Null).or_else(|| json.get("free_model_daily_requests"))?;
    let number = |key: &str| match counts.get(key) {
        Some(v @ Value::Num(_)) => v.as_f64().filter(|n| n.is_finite()),
        _ => None,
    };
    let used = number("used")?.max(0.0);
    let limit = number("limit")?.max(0.0);
    let remaining = number("remaining").map_or((limit - used).max(0.0), |r| r.max(0.0));
    Some(Value::Obj([("used", used), ("limit", limit), ("remaining", remaining)].map(|(k, v)| (k.to_string(), Value::number(v))).to_vec()))
}
