//! The saved sign-in and sync status of the two clouds (R196): what `GET /api/google` and `GET /api/onedrive` answer
//! from the settings, and the status kept back into them (routes/google.ts, routes/onedrive.ts, drive-sync.ts). Tokens
//! are only asked whether they are there: opening them is CX3.2. Nothing calls it yet. `tests/sync_status.rs` compares
//! with the TypeScript.

use std::sync::{Arc, Mutex, PoisonError};

use super::{StatusStore, SyncStatus};
use crate::json::Value;

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|n| n != 0.0),
        _ => true,
    }
}

fn or_null(section: &Value, key: &str) -> Value {
    section.get(key).cloned().unwrap_or(Value::Null)
}

fn view(section: &Value, default_client: Option<&str>) -> Vec<(String, Value)> {
    let configured = truthy(section.get("clientId")) || default_client.is_some_and(|c| !c.is_empty());
    let mut out = vec![("configured".to_string(), Value::Bool(configured)), ("connected".to_string(), Value::Bool(truthy(section.get("refreshToken"))))];
    out.extend(["email", "name"].map(|k| (k.to_string(), or_null(section, k))));
    out
}

/// `GET /api/google` from the `google` section; `default_client` is the project's client id, when it has one.
pub fn google_view(section: &Value, default_client: Option<&str>) -> Value {
    let mut out = view(section, default_client);
    out.extend(["picture", "lastSync", "lastError"].map(|k| (k.to_string(), or_null(section, k))));
    out.push(("customClient".to_string(), Value::Bool(truthy(section.get("clientId")))));
    out.push(("folder".to_string(), or_null(section, "saveFolder")));
    let services = Some(or_null(section, "services")).filter(|s| *s != Value::Null);
    out.push(("services".to_string(), services.unwrap_or(Value::Arr(Vec::new()))));
    Value::Obj(out)
}

/// `GET /api/onedrive` from the `onedrive` section.
pub fn onedrive_view(section: &Value, default_client: Option<&str>) -> Value {
    let mut out = view(section, default_client);
    out.extend(["lastSync", "lastError"].map(|k| (k.to_string(), or_null(section, k))));
    out.push(("customClient".to_string(), Value::Bool(truthy(section.get("clientId")))));
    Value::Obj(out)
}

/// The status a cloud's section holds.
pub fn read_status(section: &Value) -> SyncStatus {
    let text = |k| section.get(k).and_then(Value::as_str).map(str::to_string);
    let pending_deletes = match section.get("pendingDeletes") {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    SyncStatus { last_sync: text("lastSync"), last_error: text("lastError"), pending_deletes }
}

/// Puts the status into the section; everything else there (the sign-in) and the order of its keys stay.
pub fn write_status(section: &mut Value, status: &SyncStatus) {
    let Value::Obj(members) = section else { return };
    let deletes = (!status.pending_deletes.is_empty()).then(|| Value::Arr(status.pending_deletes.iter().map(|k| Value::text(k.as_str())).collect()));
    for (key, value) in [("pendingDeletes", deletes), ("lastError", status.last_error.as_deref().map(Value::text)), ("lastSync", status.last_sync.as_deref().map(Value::text))] {
        match (members.iter().position(|(k, _)| k == key), value) {
            (Some(at), Some(value)) => members[at].1 = value,
            (Some(at), None) => {
                members.remove(at);
            }
            (None, Some(value)) => members.push((key.to_string(), value)),
            (None, None) => {}
        }
    }
}

/// How the whole config reaches the disk.
pub type Persist = Box<dyn Fn(&Value) -> Result<(), String> + Send + Sync>;

/// The [`StatusStore`] of one section (`google` or `onedrive`) of the config held in memory.
pub struct SectionStore {
    /// The whole config, shared with whoever else changes it.
    pub config: Arc<Mutex<Value>>,
    /// The section's key.
    pub section: &'static str,
    /// Saves the config.
    pub persist: Persist,
}

impl StatusStore for SectionStore {
    fn save(&self, status: &SyncStatus) -> Result<(), String> {
        // Held while it is written, so two clouds saving at once cannot put an older config last.
        let mut config = self.config.lock().unwrap_or_else(PoisonError::into_inner);
        let Value::Obj(members) = &mut *config else { return Err("The settings are not an object.".into()) };
        let Some((_, section)) = members.iter_mut().find(|(k, _)| k == self.section) else {
            return Err(format!("The settings have no {} section.", self.section));
        };
        write_status(section, status);
        (self.persist)(&config)
    }
}
