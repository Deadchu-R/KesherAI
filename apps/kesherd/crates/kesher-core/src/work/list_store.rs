//! The real store of the work list sync ([`crate::work_list_sync`]): the owner's Drive records stay the app's, read and
//! written by host calls (`sync.records`, `sync.write`). Neither name is in the work group's table
//! ([`super::link::CALLS`]) and the app has no handler, so the real link refuses them and nothing is written.

use std::sync::Arc;

use super::{object, AppPort};
use crate::json::Value;
use crate::work_list_sync::{Body, Head, Store};

/// The app's sync records.
pub struct AppStore {
    app: Arc<dyn AppPort>,
}

impl AppStore {
    /// The app behind its interface.
    pub fn new(app: Arc<dyn AppPort>) -> AppStore {
        AppStore { app }
    }

    /// The records, or why they could not be read: check this before a sync, as [`Store::records`] cannot fail.
    ///
    /// # Errors
    /// No answer from the app.
    pub fn read(&self) -> Result<Vec<Head>, String> {
        let answer = self.app.ask("sync.records", object(Vec::new())).map_err(|e| format!("the app did not answer: {e:?}"))?;
        let Value::Arr(records) = answer else { return Err("the records are not a list".to_string()) };
        let word = |r: &Value, key: &str| r.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        Ok(records.iter().map(|r| Head { kind: word(r, "kind"), id: word(r, "id"), deleted: r.get("deleted") == Some(&Value::Bool(true)) }).collect())
    }
}

impl Store for AppStore {
    fn records(&self) -> Vec<Head> {
        self.read().unwrap_or_default()
    }

    fn write(&mut self, rid: &str, body: Option<&Body>) -> Result<(), String> {
        // The body goes as its own JSON text, so that the record holds exactly what the TypeScript writes.
        let body = body.map_or(Value::Null, |b| Value::text(b.json()));
        self.app.ask("sync.write", object(vec![("id", Value::text(rid)), ("body", body)])).map(drop).map_err(|e| format!("not written: {e:?}"))
    }
}
