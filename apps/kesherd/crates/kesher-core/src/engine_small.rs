//! Two small engine helpers: loading an LM Studio model with enough context (`core/lmstudio-context.ts`) and moving
//! the chat model aside for a ComfyUI job (`core/slot-park.ts`). Library only: nothing calls it. It sends nothing
//! itself: the caller does the requests.

use crate::json::Value;

/// The free graphics memory a ComfyUI flow should have beside the chat model (GiB).
pub const COMFY_FREE_GIB: f64 = 10.0;

/// One request to LM Studio's API.
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<String>,
    pub timeout_ms: u32,
}

/// Sends a request: the status and the body of the answer, or an error when none came.
pub trait LmStudio {
    fn send(&self, request: &Request) -> Result<(u16, String), String>;
}

/// What was there and what is there now.
#[derive(Debug, Clone, PartialEq)]
pub struct Context {
    pub before: Option<f64>,
    pub after: f64,
    pub reloaded: bool,
}

impl Context {
    /// The object the TypeScript returns.
    pub fn to_value(&self) -> Value {
        let mut members = Vec::new();
        if let Some(before) = self.before {
            members.push(("before".to_string(), Value::number(before)));
        }
        members.push(("after".to_string(), Value::number(self.after)));
        members.push(("reloaded".to_string(), Value::Bool(self.reloaded)));
        Value::Obj(members)
    }
}

/// `lmStudioRoot`: the server's root from a provider's `/v1` address.
pub fn lm_studio_root(base_url: &str) -> &str {
    let trimmed = base_url.trim_end_matches('/');
    trimmed.strip_suffix("/v1").unwrap_or(trimmed)
}

fn items(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// `ensureLmStudioContext`: `None` when the server has no such API or does not know the model.
pub fn ensure_lm_studio_context(base_url: &str, model: &str, want: f64, api_key: Option<&str>, server: &impl LmStudio) -> Result<Option<Context>, String> {
    let root = lm_studio_root(base_url);
    let mut headers = vec![("content-type", "application/json".to_string())];
    if let Some(key) = api_key.filter(|k| !k.is_empty()) {
        headers.push(("authorization", format!("Bearer {key}")));
    }
    let request = |method, path: &str, body: Option<Value>, timeout_ms| Request { method, url: format!("{root}{path}"), headers: headers.clone(), body: body.map(|b| b.write()), timeout_ms };
    let ok = |status: u16| (200..300).contains(&status);

    let Ok((status, body)) = server.send(&request("GET", "/api/v1/models", None, 5000)) else { return Ok(None) };
    if !ok(status) {
        return Ok(None);
    }
    let list = Value::parse(&body).ok_or("LM Studio's model list is not JSON")?;
    let named = |i: &Value| i.get("id").and_then(Value::as_str) == Some(model);
    let Some(found) = items(list.get("models")).iter().find(|m| m.get("key").and_then(Value::as_str) == Some(model) || items(m.get("loaded_instances")).iter().any(named)) else {
        return Ok(None);
    };
    let loaded = items(found.get("loaded_instances"));
    let length = |i: &Value| i.get("config").and_then(|c| c.get("context_length")).and_then(Value::as_f64).unwrap_or(0.0);
    let before = loaded.iter().map(length).reduce(f64::max);
    let target = want.min(found.get("max_context_length").and_then(Value::as_f64).filter(|n| *n != 0.0).unwrap_or(want));
    if let Some(before) = before.filter(|b| *b >= target) {
        return Ok(Some(Context { before: Some(before), after: before, reloaded: false }));
    }
    // One copy at a time: the small one goes first.
    for instance in loaded {
        let id = instance.get("id").map(|id| ("instance_id".to_string(), id.clone()));
        let _ = server.send(&request("POST", "/api/v1/models/unload", Some(Value::Obj(id.into_iter().collect())), 60_000));
    }
    let key = found.get("key").and_then(Value::as_str).unwrap_or_default();
    let load = Value::Obj(vec![
        ("model".to_string(), Value::text(key)),
        ("context_length".to_string(), Value::number(target)),
        ("flash_attention".to_string(), Value::Bool(true)),
        ("echo_load_config".to_string(), Value::Bool(true)),
    ]);
    let (status, body) = server.send(&request("POST", "/api/v1/models/load", Some(load), 600_000))?;
    if !ok(status) {
        return Err(format!("LM Studio could not load {key} with {} tokens of context ({status}).", Value::number(target).write()));
    }
    let answer = Value::parse(&body);
    let after = answer.as_ref().and_then(|j| j.get("load_config")).and_then(|c| c.get("context_length")).and_then(Value::as_f64).unwrap_or(target);
    Ok(Some(Context { before, after, reloaded: true }))
}

/// `vramShort`: whether the card with the most free memory has less than `min_free_gib`. Cards are `(used, total)`
/// bytes; with none that can be read the answer is no.
pub fn vram_short(cards: &[(f64, f64)], min_free_gib: f64) -> bool {
    let free = cards.iter().filter(|(_, total)| *total > 0.0).map(|(used, total)| total - used).reduce(f64::max);
    free.is_some_and(|free| free < min_free_gib * 1024f64.powi(3))
}

/// What [`park_chat_for`] needs from the chat engine and the guard.
pub trait ParkDeps {
    /// A chat model is loaded.
    fn running(&self) -> bool;
    /// Other local work runs now.
    fn busy(&self) -> bool;
    /// The card is too full for the job beside the chat model.
    fn short(&self) -> bool;
    /// Saves the main chat's slot to disk.
    fn park(&self) -> Result<bool, String>;
    /// Stops the chat engine.
    fn stop(&self, reason: &str) -> Result<(), String>;
}

/// `parkChatFor`: frees the card from the chat model when a job needs it; whether the model was stopped.
pub fn park_chat_for(d: &impl ParkDeps) -> Result<bool, String> {
    if !d.running() || d.busy() || !d.short() {
        return Ok(false);
    }
    let _ = d.park();
    d.stop("a ComfyUI job needs the graphics card (the chat's cache is saved and comes back with the next message)")?;
    Ok(true)
}
