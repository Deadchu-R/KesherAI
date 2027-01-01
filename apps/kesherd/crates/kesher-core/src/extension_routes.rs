//! `/api/extensions…` (routes/extensions.ts): the installed `.mcpb` extensions. Everyone the app's guard lets through may
//! look; installing, settings, approval, the network switch and removing are for this computer only. Library only:
//! nothing mounts it. Starting an approved extension is the caller's (`connect`).
//!
//! Not served: `/api/extensions/sync` (it needs the plugin store and the saved prompts too).

use crate::json::Value;
use crate::mcp::Caller;
use crate::mcpb::McpbError;
use crate::mcpb_2::ExtensionStore;
use crate::providers::local::percent_decode;

const LOCAL_ONLY: &str = "Install and change extensions and plugins from the computer that runs KesherAI.";

/// Not the TypeScript's own 400: its server's 500.
const UNSEALABLE: &str = "The secret cannot be saved safely on this computer.";

/// The largest `.mcpb` file taken (the upload route's `bodyLimit`).
pub const MAX_UPLOAD: usize = 200 * 1024 * 1024;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, text: impl Into<String>) -> (u16, Value) {
    (status, object(vec![("error", Value::Str(text.into()))]))
}

/// The store's own refusal: a 400 with its text (and the Hebrew one when there is one).
fn guarded(result: Result<Value, McpbError>) -> (u16, Value) {
    match result {
        Ok(value) => (200, value),
        Err(e) if e.message == UNSEALABLE => (
            500,
            object(vec![("statusCode", Value::number(500.0)), ("error", Value::text("Internal Server Error")), ("message", Value::Str(e.message))]),
        ),
        Err(e) => {
            let mut members = vec![("error", Value::Str(e.message))];
            members.extend(e.he.filter(|he| !he.is_empty()).map(|he| ("errorHe", Value::Str(he))));
            (400, object(members))
        }
    }
}

fn extension(info: Value) -> Value {
    object(vec![("extension", info)])
}

/// Starts the extension's server when it may run now.
fn start_if_ready(info: &Value, id: &str, connect: &dyn Fn(&str)) {
    let on = |key| info.get(key) == Some(&Value::Bool(true));
    if on("ready") && on("approved") {
        connect(id);
    }
}

fn configure(store: &ExtensionStore<'_>, connect: &dyn Fn(&str), id: &str, body: &Value) -> (u16, Value) {
    let empty = Value::Obj(Vec::new());
    let values = body.get("values").filter(|v| **v != Value::Null).unwrap_or(&empty);
    guarded(store.configure(id, values).map(|(info, errors)| {
        start_if_ready(&info, id, connect);
        object(vec![("extension", info), ("errors", errors)])
    }))
}

fn approve(store: &ExtensionStore<'_>, connect: &dyn Fn(&str), id: &str, body: &Value) -> (u16, Value) {
    // Only an explicit `approve: false` takes the approval back; anything else needs the hash the card showed.
    let hash = if body.get("approve") == Some(&Value::Bool(false)) {
        None
    } else {
        let shown = body.get("hash").and_then(Value::as_str).filter(|h| h.len() == 64 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        let Some(shown) = shown else { return error(400, "Send the hash the card showed.") };
        Some(shown)
    };
    guarded(store.approve(id, hash).map(|info| {
        start_if_ready(&info, id, connect);
        extension(info)
    }))
}

/// Answers a route of this module, or `None` for one it does not serve. `target` is the path with its query; `file` is
/// the raw body of an `application/x-mcpb` upload, `body` the parsed JSON of the other requests.
pub fn handle(store: &ExtensionStore<'_>, connect: &dyn Fn(&str), caller: Caller, method: &str, target: &str, body: &Value, file: Option<&[u8]>) -> Option<(u16, Value)> {
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    let parts: Vec<&str> = path.strip_prefix("/api/")?.split('/').collect();
    let forbidden = || error(403, LOCAL_ONLY);
    Some(match (method, parts.as_slice()) {
        ("GET", ["extensions"]) => (200, object(vec![("extensions", Value::Arr(store.list()))])),
        // The size limit comes before the handler, as the server's body reader does.
        ("POST", ["extensions", "install"]) if file.is_some_and(|f| f.len() > MAX_UPLOAD) => (
            413,
            object(vec![
                ("statusCode", Value::number(413.0)),
                ("code", Value::text("FST_ERR_CTP_BODY_TOO_LARGE")),
                ("error", Value::text("Payload Too Large")),
                ("message", Value::text("Request body is too large")),
            ]),
        ),
        ("POST", ["extensions", "install"] | ["extensions", _, "approve" | "network"]) | ("PUT", ["extensions", _, "config"]) | ("DELETE", ["extensions", _]) if !caller.local => forbidden(),
        ("POST", ["extensions", "install"]) => match file {
            Some(file) => guarded(store.install(file).map(extension)),
            None => error(400, "Send the .mcpb file."),
        },
        ("PUT", ["extensions", id, "config"]) => configure(store, connect, &percent_decode(id), body),
        ("POST", ["extensions", id, "approve"]) => approve(store, connect, &percent_decode(id), body),
        ("POST", ["extensions", id, "network"]) => match body.get("network") {
            Some(&Value::Bool(on)) => guarded(store.set_network(&percent_decode(id), on).map(extension)),
            _ => error(400, "network: true or false."),
        },
        ("DELETE", ["extensions", id]) => guarded(store.uninstall(&percent_decode(id)).map(|()| object(vec![("ok", Value::Bool(true))]))),
        _ => return None,
    })
}
