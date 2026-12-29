//! Registry and approval state for connector tools.

use kesher_base::js::{found, pattern};
use kesher_base::json::Value;
use std::sync::LazyLock;

static ALWAYS_ASK: LazyLock<_> = LazyLock::new(|| pattern(r"^computer_", false));

/// Whether this tool needs approval for these arguments.
pub fn needs_owner_yes(tool: &Tool, args: &Value) -> bool {
    found(&ALWAYS_ASK, &tool.name)
        || matches!(tool.risk.as_str(), "write" | "exec")
        || tool.gate
        || tool.ask_first.is_some_and(|ask| ask(args))
}

/// The catalog metadata used by the connector.
#[derive(Clone)]
pub struct Tool {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
    pub risk: String,
    pub gate: bool,
    pub ask_first: Option<fn(&Value) -> bool>,
}
