//! The "Always" rules and grants of a hosted chat: read from the app's `config.json` at each look, so a rule taken back
//! in the app counts at once. The file is the app's: a new rule is answered to the app with the card's answer (`keep`),
//! and the app saves it.

use std::path::{Path, PathBuf};

use crate::approval_grants::SavedRules;
use crate::json::Value;

/// The rules of an app data folder.
#[derive(Debug, Clone)]
pub struct AppRules(PathBuf);

impl AppRules {
    /// Over `data/config.json`.
    pub fn new(data: &Path) -> AppRules {
        AppRules(data.join("config.json"))
    }
}

impl SavedRules for AppRules {
    /// None where the settings cannot be read: every ask stays a card.
    fn list(&self) -> Vec<Value> {
        let settings = std::fs::read_to_string(&self.0).ok().and_then(|text| Value::parse(&text));
        match settings.as_ref().and_then(|settings| settings.get("permissions")) {
            Some(Value::Arr(rules)) => rules.clone(),
            _ => Vec::new(),
        }
    }

    /// Nothing is written here: the app saves what the card's answer names.
    fn change(&self, _: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        Ok(())
    }
}
