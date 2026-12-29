//! The chat's `plugin_update_status` tool: `core/plugin-update-tool.ts`. Library only: nothing calls it. Whether plugins
//! from marketplaces update by themselves, when the last pass ran, and which installed plugins have a newer version.
//! Read-only; its result opens the "plugin-updates" surface.

use std::collections::HashSet;

use crate::json::Value;
use crate::plugin_updates::{AutoUpdateResult, AutoUpdateSettings, Market};

/// The tools' risk and specs: `plugin_update_status`.
pub const TOOL_SPECS: &str = r#"[{"risk":"read","spec":{"name":"plugin_update_status","description":"Shows whether Claude Code plugins from marketplaces update by themselves, when the last check ran, and which installed plugins have a newer version. The card has the switch, the interval and a Check now button.","inputSchema":{"type":"object","properties":{}}}}]"#;

/// Where the tool reads from.
pub trait PluginUpdateSource {
    /// The setting.
    fn settings(&self) -> AutoUpdateSettings;
    /// The last pass.
    fn last(&self) -> Option<AutoUpdateResult>;
    /// The marketplaces with their plugins.
    fn marketplaces(&self) -> Result<Vec<Market>, String>;
    /// The clock (ms).
    fn now(&self) -> f64;
}

/// The state as short English text for the model; `waiting` names installed plugins with a newer version.
pub fn plugin_update_text(s: &AutoUpdateSettings, last: Option<&AutoUpdateResult>, waiting: &[String]) -> String {
    let head = if s.auto_update {
        format!("Plugins from marketplaces update by themselves every {} h.", Value::number(s.hours).write())
    } else {
        "Automatic plugin updates are off.".to_string()
    };
    let ran = match last {
        Some(l) => format!("Last pass: {} updated, {} failed.", l.updated.len(), l.failed.len()),
        None => "No pass has run since KesherAI started.".to_string(),
    };
    let newer = if waiting.is_empty() { "No installed plugin has a newer version.".to_string() } else { format!("Newer version waiting: {}.", waiting.join(", ")) };
    [head, ran, newer].join("\n")
}

/// Runs `plugin_update_status`: the answer's `output` and `surface`. A store that fails counts as no marketplaces.
pub fn run_plugin_update_status(d: &dyn PluginUpdateSource) -> Value {
    let at = d.now();
    let markets = d.marketplaces().unwrap_or_default();
    let mut seen = HashSet::new();
    let waiting: Vec<String> = markets.into_iter().flat_map(|m| m.plugins).filter(|p| p.installed && p.update && seen.insert(p.name.clone())).map(|p| p.name).collect();
    let output = plugin_update_text(&d.settings(), d.last().as_ref(), &waiting);
    let data = Value::Obj(vec![("at".into(), Value::number(at))]);
    let surface = Value::Obj(vec![("kind".into(), Value::text("plugin-updates")), ("data".into(), data)]);
    Value::Obj(vec![("output".into(), Value::text(output)), ("surface".into(), surface)])
}
