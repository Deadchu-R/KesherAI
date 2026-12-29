//! The chat code lane and the tools available to inline action buttons.

use kesher_base::{js, json::Value};

/// The standing code agent letters.
pub const CODE_AGENT_LETTERS: [&str; 4] = ["E", "F", "G", "H"];
/// The maximum number of task rows in a view.
pub const CHAT_CODE_ROWS: usize = 40;

const SESSION_TOOLS: [&str; 5] = [
    "generate_image",
    "transcribe_audio",
    "unity_import_sprite",
    "unity_create_pbr_material",
    "make_pbr_texture",
];

/// Whether this relative path or glob can be named in the add form.
pub fn valid_chat_path(path: &str) -> bool {
    js::found(&js::pattern(r"^(?-u:[\w@+.*/-]){1,120}$", false), path)
        && !path.starts_with('/')
        && !js::found(&js::pattern(r"^(?-u:[a-z]):", true), path)
        && !path.split('/').any(|part| matches!(part, ".." | "." | "") || part.eq_ignore_ascii_case(".git"))
}

/// Whether this tool is available only through a button.
pub fn is_button_tool(name: &str) -> bool {
    matches!(name, "upscale_image" | "remove_background")
}

/// The sorted names that a chat's buttons can run with the available services.
pub fn quick_action_names<'a>(session_tools: &[&'a str], upscale: bool, remove_background: bool) -> Vec<&'a str> {
    let mut names: Vec<_> = session_tools.iter().copied().filter(|name| SESSION_TOOLS.contains(name)).collect();
    if upscale {
        names.push("upscale_image");
    }
    if remove_background {
        names.push("remove_background");
    }
    names.sort_unstable();
    names
}

/// Why an inline action is refused, or no reason when it is allowed.
pub fn quick_action_problem(name: &str, input: &Value) -> Option<String> {
    if !SESSION_TOOLS.contains(&name) && !is_button_tool(name) {
        return Some(format!("{name} cannot run from a button."));
    }
    if !matches!(input, Value::Object(_)) {
        return Some("The input must be an object.".into());
    }
    if js::len(&input.write()) > 8000 {
        return Some("The input is too long.".into());
    }
    let asset_id = js::pattern(r"^[0-9a-f-]{36}$", false);
    let is_id = |v: Option<&Value>| v.and_then(Value::as_str).is_some_and(|s| js::found(&asset_id, s));
    if (is_button_tool(name) && !is_id(input.get("asset")))
        || (name == "unity_import_sprite" && !is_id(input.get("file")))
    {
        return Some("Give the picture's asset id.".into());
    }
    if matches!(name, "generate_image" | "make_pbr_texture")
        && !input.get("prompt").and_then(Value::as_str).is_some_and(|s| !js::trim(s).is_empty())
    {
        return Some("Give the prompt.".into());
    }
    if name == "unity_create_pbr_material" {
        if !matches!(input.get("maps"), Some(Value::Object(maps)) if !maps.is_empty() && maps.iter().all(|(_, v)| is_id(Some(v)))) {
            return Some("Give the maps as library picture ids.".into());
        }
        if let Some(apply_to) = input.get("apply_to") {
            if !matches!(apply_to, Value::Array(items) if items.len() == 1 && items[0].as_str() == Some("selection")) {
                return Some("A button only puts the material on the selected objects.".into());
            }
        }
    }
    None
}
