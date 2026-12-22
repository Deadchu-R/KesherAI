//! The shared command registry: one list of commands (id, args schema, permission tier, headless-allowed flag) that the
//! CLI, the desktop UI and the MCP meta-tools (`describe_command`, `execute`, `batch`) all go through, so each command
//! has one Rust handler. The TypeScript side of the schema is `packages/shared/src/kesher-commands.ts`.

use crate::protocol::{error_body, health_json, version_json};

/// How much a command may do: `read` only looks, `write` changes files or state, `exec` runs programs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Tier {
    Read,
    Write,
    Exec,
}

impl Tier {
    /// The name used in the JSON.
    pub fn name(self) -> &'static str {
        match self {
            Tier::Read => "read",
            Tier::Write => "write",
            Tier::Exec => "exec",
        }
    }
}

/// One command in the registry.
#[derive(Debug, Clone, Copy)]
pub struct CommandSpec {
    /// The command ID, for example `kesher.health`.
    pub id: &'static str,
    /// One line for `describe_command`.
    pub doc: &'static str,
    /// The args schema as JSON text (a JSON-Schema-like object).
    pub args_schema: &'static str,
    /// The permission tier.
    pub tier: Tier,
    /// True when the command may run with no desktop window open (headless MCP).
    pub headless: bool,
    handler: fn(&str) -> Result<String, String>,
}

fn health(_args: &str) -> Result<String, String> {
    Ok(health_json())
}

fn version(_args: &str) -> Result<String, String> {
    Ok(version_json())
}

/// Every command, in a stable order.
pub const REGISTRY: &[CommandSpec] = &[
    CommandSpec {
        id: "kesher.health",
        doc: "Is the service up.",
        args_schema: "{\"type\":\"object\",\"properties\":{},\"additionalProperties\":false}",
        tier: Tier::Read,
        headless: true,
        handler: health,
    },
    CommandSpec {
        id: "kesher.version",
        doc: "The service name, version, RPC version, OS and architecture.",
        args_schema: "{\"type\":\"object\",\"properties\":{},\"additionalProperties\":false}",
        tier: Tier::Read,
        headless: true,
        handler: version,
    },
];

/// Finds a command by its ID.
pub fn find(id: &str) -> Option<&'static CommandSpec> {
    REGISTRY.iter().find(|c| c.id == id)
}

fn quote(s: &str) -> String {
    let mut out = String::from("\"");
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn spec_json(c: &CommandSpec) -> String {
    format!(
        "{{\"id\":{},\"doc\":{},\"args\":{},\"tier\":\"{}\",\"headless\":{}}}",
        quote(c.id),
        quote(c.doc),
        c.args_schema,
        c.tier.name(),
        c.headless
    )
}

/// `describe_command`: one command's spec, or the compact list of all IDs when `id` is empty.
pub fn describe(id: &str) -> Result<String, String> {
    if id.is_empty() {
        let items: Vec<String> = REGISTRY.iter().map(|c| format!("{{\"id\":{},\"tier\":\"{}\"}}", quote(c.id), c.tier.name())).collect();
        return Ok(format!("{{\"commands\":[{}]}}", items.join(",")));
    }
    find(id).map(spec_json).ok_or_else(|| format!("no such command: {id}"))
}

/// `execute`: runs one command. `headless` says the caller has no desktop window; commands that need one are refused.
/// `allow` is the highest tier the caller may use.
pub fn execute(id: &str, args: &str, headless: bool, allow: Tier) -> Result<String, String> {
    let c = find(id).ok_or_else(|| format!("no such command: {id}"))?;
    if headless && !c.headless {
        return Err(format!("{id} needs the desktop app and is not allowed headless"));
    }
    if c.tier > allow {
        return Err(format!("{id} needs the {} tier", c.tier.name()));
    }
    (c.handler)(args)
}

/// `batch`: runs several commands in order (each as `(id, args)`) and answers `{"results":[...]}`, one entry per
/// command: its body, or `{"error":...}`. A failure does not stop the rest.
pub fn batch(calls: &[(&str, &str)], headless: bool, allow: Tier) -> String {
    let items: Vec<String> = calls
        .iter()
        .map(|(id, args)| execute(id, args, headless, allow).unwrap_or_else(|e| error_body(&e)))
        .collect();
    format!("{{\"results\":[{}]}}", items.join(","))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describe_lists_and_details() {
        assert!(describe("").unwrap().contains("kesher.health"));
        assert!(describe("kesher.version").unwrap().contains("\"tier\":\"read\""));
        assert!(describe("nope").is_err());
    }

    #[test]
    fn execute_uses_the_same_handlers_as_the_routes() {
        assert_eq!(execute("kesher.health", "{}", true, Tier::Read).unwrap(), health_json());
        assert_eq!(execute("kesher.version", "{}", false, Tier::Read).unwrap(), version_json());
        assert!(execute("nope", "{}", false, Tier::Read).is_err());
    }

    #[test]
    fn batch_keeps_going_after_an_error() {
        let out = batch(&[("kesher.health", "{}"), ("nope", "{}")], true, Tier::Read);
        assert!(out.starts_with("{\"results\":[{\"ok\":true"));
        assert!(out.contains("error"));
    }
}
