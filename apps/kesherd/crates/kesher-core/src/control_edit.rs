//! The "Edit" answer of a browser or computer card: `shared/control-edit.ts`. Pure. The edited call must still pass the
//! policy again before it runs. Library only.

use crate::json::Value;
use kesher_base::js;

/// An edit that may replace the asked input, once it passed the policy.
#[derive(Debug, Clone, PartialEq)]
pub struct Edited {
    pub input: Value,
    /// `url`, `text`, `value`, `keys` or `key`.
    pub field: &'static str,
    /// A short line for the logs, without typed text.
    pub summary: String,
}

/// `controlEditField`: the field of this action the owner may edit.
pub fn edit_field(tool: &str, input: &Value) -> Option<&'static str> {
    let field = match tool {
        "browser_open" => "url",
        "browser_type" | "computer_type" | "computer_clipboard_write" => "text",
        "browser_press_key" => "key",
        "computer_set_value" => "value",
        "computer_key" => "keys",
        _ => return None,
    };
    input.get(field).and_then(Value::as_str).map(|_| field)
}

/// `cleanControlEdit`.
fn clean(field: &str, raw: &str) -> Option<String> {
    let one_line = matches!(field, "url" | "keys" | "key");
    let s = if one_line { js::trim(raw).to_string() } else { raw.replace("\r\n", "\n").replace('\r', "\n") };
    let bad = |c: char| c == '\x7f' || (c < ' ' && (one_line || (c != '\t' && c != '\n')));
    if js::trim(&s).is_empty() || s.chars().any(bad) {
        return None;
    }
    let lower = s.get(..8.min(s.len())).unwrap_or(&s).to_ascii_lowercase();
    if field == "url" && !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return None;
    }
    let max = match field {
        "url" => 2000,
        "text" | "value" => 4000,
        _ => 100,
    };
    (s.encode_utf16().count() <= max).then_some(s)
}

/// `applyControlEdit`: the input with the owner's edit in place of the field.
///
/// # Errors
/// Why the edit is not taken, in English.
pub fn apply_edit(tool: &str, input: &Value, raw: Option<&Value>) -> Result<Edited, String> {
    let field = edit_field(tool, input).ok_or("This action cannot be edited.")?;
    let Some(value) = raw.and_then(Value::as_str).and_then(|raw| clean(field, raw)) else {
        return Err(if field == "url" { "The address must start with http:// or https:// and be one line.".to_string() } else { format!("The {field} is empty, too long or has characters that are not allowed.") });
    };
    if input.get(field).and_then(Value::as_str) == Some(value.as_str()) {
        return Err("Nothing was changed.".to_string());
    }
    let shown = if matches!(field, "text" | "value") { format!("{} characters", value.encode_utf16().count()) } else { js::head(&value, 200).to_string() };
    let mut edited = input.clone();
    if let Value::Obj(members) = &mut edited {
        for (key, old) in members {
            if key == field {
                *old = Value::text(&value);
            }
        }
    }
    Ok(Edited { input: edited, field, summary: format!("{field}: {shown}") })
}
