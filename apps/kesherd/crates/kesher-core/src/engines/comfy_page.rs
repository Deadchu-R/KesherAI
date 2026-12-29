//! What the settings page and the chip under the chat box are told about ComfyUI
//! (packages/core/src/routes/comfy.ts and comfy-live.ts): the answers, without the web server.

use std::path::Path;

use super::js::truthy;
use crate::json::Value;

/// ComfyUI's settings (`config.comfyui`).
#[derive(Debug, Clone, PartialEq)]
pub struct ComfySettings {
    /// Start with KesherAI.
    pub auto_start: bool,
    /// The port.
    pub port: u16,
    /// The user's own ComfyUI folder.
    pub folder: Option<String>,
}

/// `GET /api/comfy`: the manager's status with the settings added.
pub fn page_view(status: Value, settings: &ComfySettings) -> Value {
    let mut members = match status {
        Value::Obj(members) => members,
        _ => Vec::new(),
    };
    members.push(("autoStart".into(), Value::Bool(settings.auto_start)));
    members.push(("port".into(), Value::number(f64::from(settings.port))));
    members.push(("ownFolder".into(), settings.folder.as_deref().map_or(Value::Null, Value::text)));
    Value::Obj(members)
}

/// Whether a folder holds a ComfyUI (its own, or a Windows portable copy).
pub fn has_comfy(folder: &Path) -> bool {
    folder.join("main.py").exists() || folder.join("ComfyUI").join("main.py").exists()
}

/// `PUT /api/comfy`. `local` says the request came from this computer: a folder or a port is chosen only here.
/// `Err` is the status and the text; nothing is changed then. The caller saves the settings after `Ok`.
pub fn change_settings(settings: &mut ComfySettings, body: &Value, local: bool, holds_comfy: &dyn Fn(&Path) -> bool) -> Result<(), (u16, &'static str)> {
    let (folder, port) = (body.get("folder"), body.get("port"));
    if (folder.is_some() || port.is_some()) && !local {
        return Err((403, "Choose ComfyUI's folder and port on the computer itself."));
    }
    let mut next = settings.clone();
    if let Some(folder) = folder {
        const NONE: (u16, &str) = (400, "That folder has no ComfyUI (main.py, or ComfyUI\\main.py in a portable copy).");
        next.folder = match folder.as_str() {
            Some(path) if !path.is_empty() => Some(holds_comfy(Path::new(path)).then(|| path.to_string()).ok_or(NONE)?),
            _ if truthy(folder) => return Err(NONE),
            _ => None,
        };
    }
    if let Some(port) = port {
        next.port = port.as_f64().filter(|p| p.fract() == 0.0 && (1024.0..=65535.0).contains(p)).ok_or((400, "Port: 1024 to 65535."))? as u16;
    }
    if let Some(auto) = body.get("autoStart") {
        next.auto_start = truthy(auto);
    }
    *settings = next;
    Ok(())
}

/// `GET /api/comfy/live`: `queue` is ComfyUI's `/queue`, `None` when it did not answer.
pub fn live_body(installed: bool, managed: bool, phase: Option<&str>, queue: Option<&Value>) -> Value {
    let count = |key: &str| match queue.and_then(|q| q.get(key)) {
        Some(Value::Arr(items)) => items.len(),
        _ => 0,
    };
    let mut out = vec![("installed", Value::Bool(installed)), ("managed", Value::Bool(managed))];
    if let Some(phase) = phase {
        out.push(("phase", Value::text(phase)));
    }
    out.push(("up", Value::Bool(queue.is_some())));
    out.push(("running", Value::number(count("queue_running") as f64)));
    out.push(("pending", Value::number(count("queue_pending") as f64)));
    Value::Obj(out.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}
