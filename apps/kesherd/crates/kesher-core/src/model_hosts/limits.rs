//! The app's limits on a model call that are not part of the privacy guard: business mode (an administrator's
//! `policy.json`, else the settings) and the folder whose training answer a code chat's content goes by.

use std::path::Path;

use crate::json::Value;
use crate::privacy_rules::{business_in_force, provider_refusal};
use crate::privacy_small::BusinessPolicy;

/// The settings' business policy.
fn of_settings(settings: &Value) -> BusinessPolicy {
    let business = settings.get("business");
    let allowed = match business.and_then(|b| b.get("allowed")) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    BusinessPolicy { enabled: business.and_then(|b| b.get("enabled")) == Some(&Value::Bool(true)), allowed }
}

/// The app registry's refusal of a connection business mode does not allow.
pub fn refused(app: &Path, settings: &Value, provider_id: &str, name: &str) -> Option<String> {
    provider_refusal(&business_in_force(app, &of_settings(settings)).0, provider_id, name)
}

/// A code chat's folder as the app names it for the training answer: with a worktree, the user's own checkout.
/// `None` when it is not a code chat; `Some(None)` when the folder is its project's, which is not read here.
pub fn code_folder(record: &Value) -> Option<Option<String>> {
    if record.get("kind").and_then(Value::as_str) != Some("code") {
        return None;
    }
    let text = |v: Option<&Value>| v.and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
    let folder = text(record.get("worktree").and_then(|w| w.get("repo"))).or_else(|| text(record.get("workspace")));
    Some(match folder {
        Some(folder) => Some(folder),
        None if text(record.get("projectId")).is_some() => None,
        // The app asks with an empty folder then: only the switch for all code lets it go.
        None => Some(String::new()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> Value {
        Value::parse(text).expect("JSON")
    }

    #[test]
    fn business_mode_refuses_every_other_connection() {
        let app = std::env::temp_dir().join(format!("kesher-limits-{}", std::process::id()));
        std::fs::create_dir_all(&app).unwrap();
        let settings = json(r#"{"business":{"enabled":true,"allowed":["work"]}}"#);
        assert_eq!(refused(&app, &settings, "work", "Work"), None);
        assert_eq!(refused(&app, &settings, "other", "Other").as_deref(), Some("Other is turned off by your organisation's business mode."));
        assert_eq!(refused(&app, &json("{}"), "other", "Other"), None);
        std::fs::write(app.join("policy.json"), r#"{"business":{"enabled":true,"allowed":[]}}"#).unwrap();
        assert!(refused(&app, &json("{}"), "work", "Work").is_some());
        std::fs::remove_dir_all(&app).unwrap();
    }

    #[test]
    fn a_code_chats_folder_is_the_users_checkout() {
        assert_eq!(code_folder(&json(r#"{"workspace":"/a"}"#)), None);
        assert_eq!(code_folder(&json(r#"{"kind":"code","workspace":"/w","worktree":{"repo":"/r"}}"#)), Some(Some("/r".into())));
        assert_eq!(code_folder(&json(r#"{"kind":"code","workspace":"/w"}"#)), Some(Some("/w".into())));
        assert_eq!(code_folder(&json(r#"{"kind":"code","projectId":"p"}"#)), Some(None));
        assert_eq!(code_folder(&json(r#"{"kind":"code"}"#)), Some(Some(String::new())));
    }
}
