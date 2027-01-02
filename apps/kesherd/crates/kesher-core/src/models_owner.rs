//! MD-53 (docs/RUST_SPLIT.md), switch a: who owns the local models. The group is kesherd's only with
//! `kesherd.owners.models = "kesherd"` under `kesherd.enabled`, and then one kesherd holds `models.owner` in its folder.
//! Also the one rule of which files are models: the app's models folder and the folders the user added.

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use crate::engines::gguf::inside_any;
use crate::json::Value;

/// The lock file, in kesherd's folder of the app's data folder.
pub(crate) const LOCK_FILE: &str = "models.owner";

fn config(app: &Path) -> Option<Value> {
    fs::read_to_string(app.join("config.json")).ok().and_then(|t| Value::parse(&t))
}

/// Whether `config.json` gives the models group to kesherd. Absent or unreadable: no.
pub(crate) fn switched_on(app: &Path) -> bool {
    config(app).as_ref().and_then(|c| c.get("kesherd")).is_some_and(|k| {
        matches!(k.get("enabled"), Some(Value::Bool(true))) && k.get("owners").and_then(|o| o.get("models")).and_then(Value::as_str) == Some("kesherd")
    })
}

/// Whether `path` is under `models` or a folder of `config`'s `modelFolders`: the lexical rule of `model-scan.ts`
/// `insideAny`.
pub(crate) fn in_model_folders(config: &Value, models: PathBuf, path: &str) -> bool {
    inside_any(Path::new(path), &model_folders(config, models))
}

/// `models` and the folders the user added.
pub(crate) fn model_folders(config: &Value, models: PathBuf) -> Vec<PathBuf> {
    let added = match config.get("modelFolders") {
        Some(Value::Arr(items)) => items.as_slice(),
        _ => &[],
    };
    let added = added.iter().filter_map(|f| f.get("folder")?.as_str()).filter(|f| !f.is_empty()).map(PathBuf::from);
    std::iter::once(models).chain(added).collect()
}

/// [`in_model_folders`] for the app whose data folder is `app`.
pub(crate) fn is_a_model_path(app: &Path, path: &str) -> bool {
    let Some(models) = crate::download::root_folder(app, "models") else { return false };
    in_model_folders(&config(app).unwrap_or(Value::Null), models, path)
}

/// Why the models are not this kesherd's.
#[derive(Debug, PartialEq)]
pub(crate) enum NotOwner {
    /// The settings leave them to the app, or the lock file cannot be made.
    Apps,
    /// Another kesherd holds the lock.
    Held,
}

/// The lock while it is held, with the app it is held for.
#[derive(Default)]
pub(crate) struct ModelsOwner(Mutex<Option<(PathBuf, File)>>);

impl ModelsOwner {
    pub(crate) const fn new() -> Self {
        ModelsOwner(Mutex::new(None))
    }

    /// Takes (or keeps) the models of `app`; with the switch off, lets them go.
    pub(crate) fn hold(&self, app: &Path) -> Result<(), NotOwner> {
        let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if !switched_on(app) {
            *held = None;
            return Err(NotOwner::Apps);
        }
        if held.as_ref().is_some_and(|(of, _)| of == app) {
            return Ok(());
        }
        let folder = app.join("kesherd");
        fs::create_dir_all(&folder).map_err(|_| NotOwner::Apps)?;
        let lock = File::options().create(true).truncate(false).write(true).open(folder.join(LOCK_FILE)).map_err(|_| NotOwner::Apps)?;
        lock.try_lock().map_err(|_| NotOwner::Held)?;
        *held = Some((app.to_path_buf(), lock));
        Ok(())
    }
}
