//! What the model is offered and what a call's result reads as (mcp.ts, and `mcpTools` in build-conversations.ts).

use super::{refused, Error, Manager};
use crate::agent::api::ToolSpec;
use crate::json::Value;
use crate::mcp_pin::{clean_schema, strip_invisible, strip_tag_chars};

/// From this many tools of one server, their schemas are sent only when asked for.
const DEFER_FROM: usize = 10;

fn text_of<'a>(value: &'a Value, path: &[&str]) -> Option<&'a str> {
    path.iter().try_fold(value, |v, key| v.get(key)).and_then(Value::as_str)
}

/// A tool name models accept: letters, digits, `_` and `-`, at most 64.
pub fn tool_name(server: &str, tool: &str) -> String {
    let clean = |s: &str| -> String {
        // One `_` per UTF-16 unit, as the TypeScript's pattern replaces.
        s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c.to_string() } else { "_".repeat(c.len_utf16()) }).collect()
    };
    let mut name = format!("mcp_{}_{}", clean(server), clean(tool));
    name.truncate(64);
    name
}

/// Whether a tool's `_meta.ui.visibility` lets `who` call it (unset means both the model and the server's view).
fn visible(tool: &Value, who: &str) -> bool {
    match tool.get("_meta").and_then(|m| m.get("ui")).and_then(|u| u.get("visibility")) {
        Some(Value::Arr(list)) => list.iter().any(|v| v.as_str() == Some(who)),
        _ => true,
    }
}

/// Whether the model may call a tool.
pub(super) fn for_model(tool: &Value) -> bool {
    visible(tool, "model")
}

/// Whether the server's own view may call a tool.
pub fn for_app(tool: &Value) -> bool {
    visible(tool, "app")
}

/// Whether a tool says it only reads and does not say it destroys: it runs without a card.
pub(super) fn read_only(tool: &Value) -> bool {
    let hint = |name: &str| tool.get("annotations").and_then(|a| a.get(name)) == Some(&Value::Bool(true));
    hint("readOnlyHint") && !hint("destructiveHint")
}

/// The first `units` UTF-16 units.
fn head(text: &str, units: usize) -> String {
    let mut left = units;
    text.chars().take_while(|c| left.checked_sub(c.len_utf16()).map(|n| left = n).is_some()).collect()
}

/// The tool as the model is told of it; invisible text in the description and the schema never reaches it.
pub(super) fn spec(server: &str, server_name: &str, tool: &Value) -> Option<ToolSpec> {
    let name = text_of(tool, &["name"])?;
    let about = text_of(tool, &["description"]).or_else(|| text_of(tool, &["annotations", "title"])).unwrap_or(name);
    let input_schema = match tool.get("inputSchema") {
        Some(schema @ Value::Obj(_)) => clean_schema(schema),
        _ => Value::Obj(vec![("type".into(), Value::text("object")), ("properties".into(), Value::Obj(Vec::new()))]),
    };
    Some(ToolSpec { name: tool_name(server, name), description: head(&strip_invisible(&format!("[{server_name}] {about}")), 1024), input_schema, defer_loading: None })
}

/// A connected server's tool as a chat takes it.
#[derive(Debug)]
pub struct AgentTool {
    /// What the model is told.
    pub spec: ToolSpec,
    /// `read` runs without asking; `exec` asks first.
    pub risk: &'static str,
    /// The server's id.
    pub server: String,
    /// The tool's own name.
    pub tool: String,
    title: String,
    server_name: String,
}

impl AgentTool {
    /// The approval card's text for this input.
    pub fn preview(&self, input: &Value) -> String {
        let mut shown = String::new();
        crate::personas::indented(input, 0, &mut shown);
        format!("{} → {}\n{shown}", self.server_name, self.title)
    }

    /// Runs the call the user (or the tool's risk) allowed: the text and the images for the model. A tool's own error
    /// is an `Err` with its text.
    pub fn run(&self, manager: &Manager, input: Value, stop: Option<&std::sync::atomic::AtomicBool>) -> Result<(String, Value), Error> {
        let result = manager.call(&self.server, &self.tool, input, stop)?;
        let (text, images) = result_text(&result);
        if result.get("isError") == Some(&Value::Bool(true)) {
            return Err(refused(text));
        }
        Ok((text, images))
    }
}

/// Every offered tool of the manager, as a chat takes them.
pub fn agent_tools(manager: &Manager) -> Vec<AgentTool> {
    let offered = manager.offered();
    offered
        .iter()
        .filter_map(|o| {
            let mut spec = spec(&o.server, &o.server_name, &o.tool)?;
            if offered.iter().filter(|other| other.server == o.server).count() >= DEFER_FROM {
                spec.defer_loading = Some(true);
            }
            let name = text_of(&o.tool, &["name"])?;
            Some(AgentTool {
                spec,
                risk: if read_only(&o.tool) { "read" } else { "exec" },
                server: o.server.clone(),
                tool: name.to_string(),
                title: text_of(&o.tool, &["annotations", "title"]).unwrap_or(name).to_string(),
                server_name: o.server_name.clone(),
            })
        })
        .collect()
}

/// A tool result as text for the model, and its images (`[{mimeType, data}]`); Unicode tag characters are removed.
pub fn result_text(result: &Value) -> (String, Value) {
    let mut parts: Vec<String> = Vec::new();
    let mut images = Vec::new();
    let content = match result.get("content") {
        Some(Value::Arr(items)) => items.as_slice(),
        _ => &[],
    };
    for item in content {
        let get = |key: &str| text_of(item, &[key]).filter(|s| !s.is_empty());
        match get("type") {
            Some("text") => parts.extend(get("text").map(str::to_string)),
            Some("image") => {
                if let (Some(mime), Some(data)) = (get("mimeType"), get("data")) {
                    images.push(Value::Obj(vec![("mimeType".into(), Value::text(mime)), ("data".into(), Value::text(data))]));
                }
            }
            Some("resource") => {
                if let Some(resource) = item.get("resource") {
                    parts.push(text_of(resource, &["text"]).or_else(|| text_of(resource, &["uri"])).unwrap_or("").to_string());
                }
            }
            Some("resource_link") => parts.push(item.write()),
            _ => {}
        }
    }
    if let (true, Some(structured)) = (parts.is_empty(), result.get("structuredContent")) {
        let mut shown = String::new();
        crate::personas::indented(structured, 0, &mut shown);
        parts.push(shown);
    }
    let mut text = strip_tag_chars(&parts.join("\n\n"));
    if text.is_empty() {
        text = if images.is_empty() { "(no output)" } else { "(an image)" }.to_string();
    }
    (text, Value::Arr(images))
}
