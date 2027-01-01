//! The saved rules in `config.json`: `config.permissions` as `routes/library.ts` and `hub-approvals.ts` save it.
//! Only for who owns the settings file: the app writes the same file whole. Library only.
//!
//! A change whose result the settings schema would refuse is not written.

use std::sync::Arc;

use crate::approval_grants::SavedRules;
use crate::json::Value;
use crate::settings_load::{load_settings, random_token};
use crate::settings_store::SettingsStore;

/// [`SavedRules`] over the settings file.
pub struct StoredRules(Arc<SettingsStore>);

impl StoredRules {
    /// Over the one store of this settings file, so its saves take turns.
    pub fn new(store: Arc<SettingsStore>) -> StoredRules {
        StoredRules(store)
    }
}

fn rules_of(config: &Value) -> Vec<Value> {
    match config.get("permissions") {
        Some(Value::Arr(rules)) => rules.clone(),
        _ => Vec::new(),
    }
}

impl SavedRules for StoredRules {
    /// None when the file cannot be read: nothing is then allowed by a rule.
    fn list(&self) -> Vec<Value> {
        self.0.load().ok().flatten().map(|config| rules_of(&config)).unwrap_or_default()
    }

    fn change(&self, change: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        let token = &mut random_token;
        self.0.change_settings(token, |config| {
            let rules = Value::Arr(change(&rules_of(config)));
            let Value::Obj(members) = config else { return Err("the settings are not an object".to_string()) };
            match members.iter_mut().find(|(key, _)| key == "permissions") {
                Some((_, old)) => *old = rules,
                None => members.push(("permissions".to_string(), rules)),
            }
            load_settings(Some(config.clone()), &[], &mut random_token).map(drop)
        })?;
        Ok(())
    }
}
