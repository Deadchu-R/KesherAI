//! JSON answers for the unmounted Gemini batch list and settings handlers.

use kesher_base::json::Value;

use crate::gemini_batch_2::{self as batch, BatchStore, KindRules, Offered};

/// HTTP status and JSON body of an answer.
pub type Answer = (u16, Value);

/// Inputs used to render the current list after reading or updating state.
pub struct ListInput<'a> {
    pub offered: &'a Offered,
    pub remote: bool,
    pub now: f64,
    pub leaks: &'a dyn Fn(&str) -> bool,
    pub research_done: &'a dyn Fn(&[i64]) -> Vec<i64>,
}

fn field(name: &str, value: Value) -> Value {
    Value::Obj(vec![(name.to_owned(), value)])
}

fn bad_request(message: &str) -> Answer {
    (400, field("error", Value::text(message)))
}

/// Answers GET /api/gemini-batch.
pub fn list(store: &mut dyn BatchStore, input: &ListInput<'_>) -> Answer {
    (200, batch::list(store, input.offered, input.remote, input.now, input.leaks, input.research_done))
}

// Matches the route's anchored BATCH_KEY before the state service is called.
fn state_key(key: &str) -> bool {
    key.split_once(':').is_some_and(|(kind, id)| {
        matches!(kind, "design" | "research" | "deep" | "code")
            && (1..=64).contains(&id.len())
            && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    })
}

/// Answers POST /api/gemini-batch/state and returns the updated list.
pub fn state(
    store: &mut dyn BatchStore,
    body: &Value,
    input: &ListInput<'_>,
    research: &mut dyn FnMut(bool, &[i64]),
) -> Answer {
    let invalid_ids = "ids must be a list of item keys (<kind>:<id>).";
    let Some(Value::Arr(ids)) = body.get("ids") else {
        return bad_request(invalid_ids);
    };
    if ids.len() > 200 {
        return bad_request(invalid_ids);
    }
    let Some(keys) = ids
        .iter()
        .map(|id| id.as_str().filter(|key| state_key(key)).map(str::to_owned))
        .collect::<Option<Vec<_>>>()
    else {
        return bad_request(invalid_ids);
    };
    let Some(action @ ("sent" | "waiting" | "done")) = body.get("action").and_then(Value::as_str) else {
        return bad_request("action must be sent, waiting or done.");
    };
    let changed = batch::set_state(store, input.offered, &keys, action, input.now, input.research_done, research);
    (200, Value::Obj(vec![("changed".to_owned(), Value::Num(changed.to_string())), ("list".to_owned(), list(store, input).1)]))
}

/// Answers GET /api/gemini-batch/limits.
pub fn limits(store: &mut dyn BatchStore) -> Answer {
    (200, batch::limits(store).to_value())
}

/// Answers PUT /api/gemini-batch/limits.
pub fn set_limits(store: &mut dyn BatchStore, body: &Value) -> Answer {
    (200, batch::set_limits(store, body).to_value())
}

/// Answers PUT /api/gemini-batch/mode.
pub fn set_mode(store: &mut dyn BatchStore, body: &Value) -> Answer {
    match batch::set_mode(store, body.get("mode").unwrap_or(&Value::Null)) {
        Some(mode) => (200, field("mode", Value::text(mode))),
        None => bad_request("mode must be connector, link or text."),
    }
}

/// Answers PUT /api/gemini-batch/order.
pub fn set_order(store: &mut dyn BatchStore, body: &Value) -> Answer {
    match batch::set_order(store, body.get("order").unwrap_or(&Value::Null)) {
        Some(order) => (200, field("order", Value::Arr(order.into_iter().map(Value::text).collect()))),
        None => bad_request("order must be a list of item keys (<kind>:<id>), at most 2000."),
    }
}

/// The Gem's state with the members in the order the route writes them.
fn gem_state(body: Value) -> Answer {
    let members = ["text", "chars", "setUp", "stale"]
        .into_iter()
        .filter_map(|name| body.get(name).map(|value| (name.to_owned(), value.clone())))
        .collect();
    (200, Value::Obj(members))
}

/// Answers GET /api/gemini-batch/gem.
pub fn gem(store: &mut dyn BatchStore, rules: &KindRules<'_>, leaks: &dyn Fn(&str) -> bool) -> Answer {
    batch::gem(store, rules, leaks).map_or_else(bad_request, gem_state)
}

/// Answers PUT /api/gemini-batch/gem.
pub fn set_gem(
    store: &mut dyn BatchStore,
    body: &Value,
    rules: &KindRules<'_>,
    leaks: &dyn Fn(&str) -> bool,
) -> Answer {
    let Some(Value::Bool(set_up)) = body.get("setUp") else {
        return bad_request("setUp must be true or false.");
    };
    batch::set_gem(store, *set_up, rules, leaks).map_or_else(bad_request, gem_state)
}
