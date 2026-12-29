//! The checkpoints taken before kesherd's engine writes: the real host of the links' `checkpoint` (a sync batch,
//! server/build-extras.ts `beforeSync`) and of queued Unity moves (`beforeSave` in routes/unity-scene.ts). As there, a
//! checkpoint that fails never stops the write. Change it with the TypeScript. Library only: nothing calls it yet.

use std::path::{Path, PathBuf};

use kesher_core::json::Value;

use super::checkpoints::{Checkpoints, Meta};
use super::unreal_link::SyncHost;

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// Keeps the files of one sync batch (`{ engine, project, name, files, count }`) before it is applied.
///
/// # Errors
/// A file cannot be copied or the index cannot be written.
pub fn before_sync(store: &Checkpoints<'_>, batch: &Value) -> Result<(), String> {
    let files: Vec<String> = match batch.get("files") {
        Some(Value::Arr(list)) => list.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    let count = batch.get("count").and_then(Value::as_f64).unwrap_or(0.0);
    let label = format!("Sync: {count} change(s)");
    let group = format!("sync:{}", (store.now)().1);
    let meta = Meta { engine: word(batch, "engine"), project: word(batch, "project"), name: word(batch, "name"), source: "sync", label: &label, group: &group, chat_id: None };
    store.capture(&meta, &files).map(|_| ())
}

/// The keeper [`super::unity_moves::queue_unity_moves`] asks before it writes a queue: the scene and the queue file.
pub fn before_stand_in<'a>(store: &'a Checkpoints<'a>) -> impl FnMut(&Path, &str, &[PathBuf]) -> Result<(), String> + 'a {
    move |project, rel, files| {
        let name = project.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let at = project.to_string_lossy();
        let label = format!("Stand-in: {rel}");
        let group = format!("stand-in:{}", (store.id)());
        let meta = Meta { engine: "unity", project: &at, name: &name, source: "stand-in", label: &label, group: &group, chat_id: None };
        let files: Vec<String> = files.iter().map(|f| f.to_string_lossy().into_owned()).collect();
        let _ = store.capture(&meta, &files);
        Ok(())
    }
}

/// The host of an Unreal link: checkpoints in `store`, screen events and sync reports to `tell`.
pub struct Kept<'a> {
    /// The checkpoint store.
    pub store: Checkpoints<'a>,
    /// Gets `{ event, playing }` for the screens and `{ report }` after a sync.
    pub tell: Box<dyn FnMut(Value) + 'a>,
}

impl SyncHost for Kept<'_> {
    fn event(&mut self, name: &str, playing: bool) {
        (self.tell)(Value::Obj(vec![("event".to_string(), Value::text(name)), ("playing".to_string(), Value::Bool(playing))]));
    }

    fn checkpoint(&mut self, batch: Value) {
        let _ = before_sync(&self.store, &batch);
    }

    fn report(&mut self, report: Value) {
        (self.tell)(Value::Obj(vec![("report".to_string(), report)]));
    }
}
