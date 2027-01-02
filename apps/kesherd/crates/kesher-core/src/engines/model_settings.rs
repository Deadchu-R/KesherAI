//! The settings the engine routes change, handed to the app. kesherd never rewrites `config.json`, so [`ModelSettings`]
//! keeps each saved change in an outbox of kesherd's folder until the app says it has applied it
//! (packages/core/src/rust-groups/models-settings.ts, the same list of keys: change both together), and reads the
//! settings as the file will be once it has.
//!
//! Two keys are not handed over until the security review: `engines.draftModel` (a model's path) and
//! `engines.modelSettings` (engine arguments). A change of them is dropped, and a read keeps showing the file's value.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::config_keep::{read_json_or, write_json_atomic};
use crate::engines::llama_host::Settings;
use crate::json::Value;

/// The outbox, in kesherd's folder of the app's data folder.
pub(crate) const OUTBOX: &str = "models-settings.json";

/// The keys handed over; `*` stands for one name (a model's).
const KEYS: &[&[&str]] = &[
    &["activeModels", "chat"],
    &["comfyui", "gpu"],
    &["computer", "visionGpu"],
    &["engines", "autoInstall"],
    &["engines", "autoModelGb"],
    &["engines", "calibrations", "*"],
    &["engines", "fitTargetMiB"],
    &["engines", "gpus", "main"],
    &["engines", "gpus", "mode"],
    &["engines", "gpus", "split"],
    &["engines", "gpus", "use"],
    &["engines", "kindSlots"],
    &["engines", "kvAuto"],
    &["engines", "kvType"],
    &["engines", "lastModel"],
    &["engines", "lastUnloaded"],
    &["engines", "lookup"],
    &["engines", "mtpDraft"],
    &["engines", "noDayLoads"],
    &["engines", "parallel"],
    &["engines", "ramCache"],
];

/// A name that would reach an object's prototype in the app.
const NEVER: [&str; 3] = ["__proto__", "constructor", "prototype"];

fn handed(path: &[String]) -> bool {
    !path.iter().any(|p| NEVER.contains(&p.as_str()))
        && KEYS.iter().any(|key| key.len() == path.len() && key.iter().zip(path).all(|(k, p)| *k == "*" || k == p))
}

/// One change; `None` removes the setting.
#[derive(Debug, Clone, PartialEq)]
struct Change {
    path: Vec<String>,
    value: Option<Value>,
}

impl Change {
    fn write(&self) -> Value {
        let mut out = vec![("path".to_string(), Value::Arr(self.path.iter().map(|p| Value::text(p.as_str())).collect()))];
        out.extend(self.value.clone().map(|v| ("value".to_string(), v)));
        Value::Obj(out)
    }

    fn read(value: &Value) -> Option<Change> {
        let Some(Value::Arr(path)) = value.get("path") else { return None };
        let path: Vec<String> = path.iter().map(|p| p.as_str().map(str::to_string)).collect::<Option<_>>()?;
        handed(&path).then(|| Change { path, value: value.get("value").cloned() })
    }

    /// The settings with this change made.
    fn apply(&self, settings: Value) -> Value {
        put(settings, &self.path, self.value.as_ref())
    }
}

fn put(settings: Value, path: &[String], value: Option<&Value>) -> Value {
    let Some((key, rest)) = path.split_first() else { return settings };
    let mut members = match settings {
        Value::Obj(members) => members,
        _ => Vec::new(),
    };
    let at = members.iter().position(|(k, _)| k == key);
    let new = if rest.is_empty() {
        value.cloned()
    } else if at.is_none() && value.is_none() {
        None
    } else {
        Some(put(at.map_or(Value::Null, |i| members[i].1.clone()), rest, value))
    };
    match (at, new) {
        (Some(i), Some(new)) => members[i].1 = new,
        (Some(i), None) => drop(members.remove(i)),
        (None, Some(new)) => members.push((key.clone(), new)),
        (None, None) => {}
    }
    Value::Obj(members)
}

#[derive(Default)]
struct Held {
    /// Set and not saved yet.
    staged: Vec<Change>,
    /// A save that could not be written: its changes stay staged.
    error: Option<String>,
}

pub(crate) struct ModelSettings {
    config: PathBuf,
    outbox: PathBuf,
    held: Mutex<Held>,
}

/// The saved changes the app has not applied: the number of the last one, and each.
fn saved(outbox: &Path) -> (u64, Vec<(u64, Change)>) {
    let all = read_json_or(outbox, Value::Null, |v| matches!(v, Value::Obj(_)));
    let number = |v: Option<&Value>| v.and_then(Value::as_f64).unwrap_or(0.0) as u64;
    let changes = match all.get("changes") {
        Some(Value::Arr(items)) => items.iter().filter_map(|i| Some((number(i.get("seq")), Change::read(i)?))).collect(),
        _ => Vec::new(),
    };
    (number(all.get("seq")), changes)
}

fn store(outbox: &Path, seq: u64, changes: &[(u64, Change)]) -> std::io::Result<()> {
    let list = changes.iter().map(|(n, c)| {
        let Value::Obj(mut members) = c.write() else { return Value::Null };
        members.insert(0, ("seq".to_string(), Value::number(*n as f64)));
        Value::Obj(members)
    });
    let all = Value::Obj(vec![("seq".into(), Value::number(seq as f64)), ("changes".into(), Value::Arr(list.collect()))]);
    if let Some(folder) = outbox.parent() {
        std::fs::create_dir_all(folder)?;
    }
    write_json_atomic(outbox, &all)
}

impl ModelSettings {
    /// For the app whose data folder is `app`.
    pub(crate) fn new(app: &Path) -> Self {
        ModelSettings { config: app.join("config.json"), outbox: app.join("kesherd").join(OUTBOX), held: Mutex::default() }
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What the app has still to apply, in order: `{seq, changes: [{seq, path, value?}]}`.
    pub(crate) fn waiting(&self) -> Value {
        let _held = self.held();
        read_json_or(&self.outbox, Value::Obj(vec![("seq".into(), Value::number(0.0)), ("changes".into(), Value::Arr(Vec::new()))]), |v| matches!(v, Value::Obj(_)))
    }

    /// The app has applied every change up to `seq`.
    pub(crate) fn applied(&self, seq: u64) -> std::io::Result<()> {
        let _held = self.held();
        let (last, mut changes) = saved(&self.outbox);
        changes.retain(|(n, _)| *n > seq);
        store(&self.outbox, last, &changes)
    }

    /// Why the last save did not reach the disk.
    #[cfg(test)]
    pub(crate) fn error(&self) -> Option<String> {
        self.held().error.clone()
    }
}

impl Settings for ModelSettings {
    fn read(&self) -> Value {
        let held = self.held();
        let file = read_json_or(&self.config, Value::Obj(Vec::new()), |v| matches!(v, Value::Obj(_)));
        let (_, changes) = saved(&self.outbox);
        changes.iter().map(|(_, c)| c).chain(&held.staged).fold(file, |settings, c| c.apply(settings))
    }

    fn set(&self, path: &[&str], value: Option<Value>) {
        let path: Vec<String> = path.iter().map(|p| p.to_string()).collect();
        if handed(&path) {
            self.held().staged.push(Change { path, value });
        }
    }

    fn save(&self) {
        let mut held = self.held();
        if held.staged.is_empty() {
            return;
        }
        let (mut seq, mut changes) = saved(&self.outbox);
        for change in &held.staged {
            seq += 1;
            // A later change of the same setting replaces the waiting one.
            changes.retain(|(_, c)| c.path != change.path);
            changes.push((seq, change.clone()));
        }
        match store(&self.outbox, seq, &changes) {
            Ok(()) => *held = Held::default(),
            Err(e) => held.error = Some(e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(name: &str) -> PathBuf {
        let app = std::env::temp_dir().join(format!("kesher-model-settings-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&app);
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("config.json"), r#"{"remoteToken":"sealed","engines":{"lastModel":"old","parallel":2}}"#).unwrap();
        app
    }

    fn at(value: &Value, path: &[&str]) -> Option<String> {
        path.iter().try_fold(value.clone(), |v, k| v.get(k).cloned()).map(|v| v.write())
    }

    #[test]
    fn a_saved_change_waits_for_the_app_and_the_file_is_never_written() {
        let app = app("round");
        let before = std::fs::read(app.join("config.json")).unwrap();
        let settings = ModelSettings::new(&app);
        settings.set(&["engines", "lastModel"], Some(Value::text("new")));
        assert_eq!(at(&settings.read(), &["engines", "lastModel"]).as_deref(), Some(r#""new""#));
        assert_eq!(at(&settings.waiting(), &["seq"]).as_deref(), Some("0"));
        settings.set(&["engines", "parallel"], None);
        settings.save();
        // A restart of kesherd keeps what was not applied.
        let again = ModelSettings::new(&app);
        assert_eq!(at(&again.read(), &["engines", "lastModel"]).as_deref(), Some(r#""new""#));
        assert_eq!(at(&again.read(), &["engines", "parallel"]), None);
        assert_eq!(at(&again.waiting(), &["seq"]).as_deref(), Some("2"));
        assert_eq!(std::fs::read(app.join("config.json")).unwrap(), before);
        again.applied(1).unwrap();
        assert_eq!(at(&again.read(), &["engines", "lastModel"]).as_deref(), Some(r#""old""#));
        assert!(again.waiting().write().contains("parallel"));
        again.applied(2).unwrap();
        again.set(&["engines", "lastUnloaded"], Some(Value::Bool(true)));
        again.save();
        assert_eq!(at(&again.waiting(), &["seq"]).as_deref(), Some("3"));
        let _ = std::fs::remove_dir_all(&app);
    }

    #[test]
    fn a_path_an_argument_and_any_other_key_are_not_handed_over() {
        let app = app("refused");
        let settings = ModelSettings::new(&app);
        for path in [&["engines", "draftModel"][..], &["engines", "modelSettings", "m.gguf"], &["engines", "llamaServerPath"], &["modelFolders"], &["remoteToken"], &["engines", "calibrations", "__proto__"]] {
            settings.set(path, Some(Value::text("x")));
        }
        settings.save();
        assert_eq!(at(&settings.waiting(), &["changes"]).as_deref(), Some("[]"));
        assert_eq!(at(&settings.read(), &["engines", "draftModel"]), None);
        let _ = std::fs::remove_dir_all(&app);
    }

    #[test]
    fn a_save_that_cannot_be_written_says_so_and_keeps_the_change() {
        let app = app("unwritten");
        // A folder where the outbox goes: the write fails.
        std::fs::create_dir_all(app.join("kesherd").join(OUTBOX)).unwrap();
        let settings = ModelSettings::new(&app);
        settings.set(&["engines", "lastModel"], Some(Value::text("new")));
        settings.save();
        assert!(settings.error().is_some());
        assert_eq!(at(&settings.read(), &["engines", "lastModel"]).as_deref(), Some(r#""new""#));
        let _ = std::fs::remove_dir_all(&app);
    }
}
