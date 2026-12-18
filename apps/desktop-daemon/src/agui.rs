//! AG-UI events as JSON (same shapes as `AgUiEvent` in desktop-bridge.ts), framed for SSE or sent as one WebSocket
//! text message. Written by hand so the crate has no dependencies.

use crate::approval::{Action, Interrupt};
use crate::prune::UiNode;

/// Escapes a string as a JSON string literal (with the quotes).
pub fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// One pruned node as JSON (only the fields that are set, like the TypeScript side).
pub fn node_json(n: &UiNode) -> String {
    let mut parts = vec![format!("\"id\":{}", json_str(&n.id)), format!("\"role\":{}", json_str(&n.role))];
    if let Some(v) = &n.name {
        parts.push(format!("\"name\":{}", json_str(v)));
    }
    if let Some(v) = &n.text {
        parts.push(format!("\"text\":{}", json_str(v)));
    }
    if let Some(b) = n.bounds {
        parts.push(format!("\"bounds\":[{},{},{},{}]", b[0], b[1], b[2], b[3]));
    }
    if n.enabled == Some(false) {
        parts.push("\"enabled\":false".into());
    }
    if n.clickable {
        parts.push("\"clickable\":true".into());
    }
    if n.focusable {
        parts.push("\"focusable\":true".into());
    }
    if !n.children.is_empty() {
        let kids: Vec<String> = n.children.iter().map(node_json).collect();
        parts.push(format!("\"children\":[{}]", kids.join(",")));
    }
    format!("{{{}}}", parts.join(","))
}

pub fn action_json(a: &Action) -> String {
    match a {
        Action::Click { node_id } => format!("{{\"kind\":\"click\",\"nodeId\":{}}}", json_str(node_id)),
        Action::Scroll { node_id, dy } => format!("{{\"kind\":\"scroll\",\"nodeId\":{},\"dy\":{dy}}}", json_str(node_id)),
        Action::Type { node_id, text } => format!("{{\"kind\":\"type\",\"nodeId\":{},\"text\":{}}}", json_str(node_id), json_str(text)),
        Action::Key { key } => format!("{{\"kind\":\"key\",\"key\":{}}}", json_str(key)),
        Action::Launch { app } => format!("{{\"kind\":\"launch\",\"app\":{}}}", json_str(app)),
    }
}

pub enum Event<'a> {
    RunStarted { thread_id: &'a str, run_id: &'a str },
    StateSnapshot { ui: Option<&'a UiNode> },
    RunFinished { thread_id: &'a str, run_id: &'a str, interrupt: Option<&'a Interrupt> },
    RunError { message: &'a str },
}

impl Event<'_> {
    pub fn type_name(&self) -> &'static str {
        match self {
            Event::RunStarted { .. } => "RUN_STARTED",
            Event::StateSnapshot { .. } => "STATE_SNAPSHOT",
            Event::RunFinished { .. } => "RUN_FINISHED",
            Event::RunError { .. } => "RUN_ERROR",
        }
    }

    /// The event as one JSON object (a WebSocket text message).
    pub fn to_json(&self) -> String {
        let t = self.type_name();
        match self {
            Event::RunStarted { thread_id, run_id } => {
                format!("{{\"type\":\"{t}\",\"threadId\":{},\"runId\":{}}}", json_str(thread_id), json_str(run_id))
            }
            Event::StateSnapshot { ui } => {
                let ui = ui.map_or_else(|| "null".to_string(), node_json);
                format!("{{\"type\":\"{t}\",\"snapshot\":{{\"ui\":{ui}}}}}")
            }
            Event::RunFinished { thread_id, run_id, interrupt } => {
                let tail = match interrupt {
                    Some(i) => format!(
                        ",\"outcome\":\"interrupt\",\"interrupt\":{{\"id\":{},\"reason\":\"approval\",\"action\":{},\"expiresAt\":{}}}",
                        json_str(&i.id),
                        action_json(&i.action),
                        i.expires_at
                    ),
                    None => ",\"outcome\":\"success\"".to_string(),
                };
                format!("{{\"type\":\"{t}\",\"threadId\":{},\"runId\":{}{tail}}}", json_str(thread_id), json_str(run_id))
            }
            Event::RunError { message } => format!("{{\"type\":\"{t}\",\"message\":{}}}", json_str(message)),
        }
    }

    /// The event as one SSE frame.
    pub fn to_sse(&self) -> String {
        format!("event: {}\ndata: {}\n\n", self.type_name(), self.to_json())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_matches_the_typescript_framing() {
        let e = Event::RunStarted { thread_id: "t", run_id: "r" };
        assert_eq!(e.to_sse(), "event: RUN_STARTED\ndata: {\"type\":\"RUN_STARTED\",\"threadId\":\"t\",\"runId\":\"r\"}\n\n");
    }

    #[test]
    fn interrupt_and_escaping() {
        let i = Interrupt { id: "apr-1".into(), action: Action::Type { node_id: "e".into(), text: "a\"b\n".into() }, expires_at: 5 };
        let json = Event::RunFinished { thread_id: "t", run_id: "r", interrupt: Some(&i) }.to_json();
        assert!(json.contains("\"outcome\":\"interrupt\""));
        assert!(json.contains("\"text\":\"a\\\"b\\n\""));
        let snap = Event::StateSnapshot { ui: None }.to_json();
        assert_eq!(snap, "{\"type\":\"STATE_SNAPSHOT\",\"snapshot\":{\"ui\":null}}");
    }
}
