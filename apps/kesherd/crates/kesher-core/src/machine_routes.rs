//! The MC4.2 routes over the real modules: `/api/ssh…`, `/api/ides…`, `/api/agent-clis` and the editor's
//! `/api/conversations/:id/files/text`, with the TypeScript's checks: every one needs a signed-in request, and SSH's
//! all but the path need one from this computer. Stricter than it: another device cannot open a network path. Not wired into the server: it has no guard rules for them. The server
//! keeps its origin and browser checks and gives `signed_in` and `local`; the terminal is [`crate::terminal_run`].

use std::path::PathBuf;

use crate::editor_files;
use crate::ide::IdeRoutes;
use crate::json::Value;
use crate::machine::{Machine, Programs};
use crate::{ssh, terminal};

/// One request as the server saw it.
pub struct Asked<'a> {
    /// `GET`, `POST` or `PUT`.
    pub method: &'a str,
    /// The path, its parts decoded.
    pub path: &'a str,
    /// A query value, decoded.
    pub query: &'a dyn Fn(&str) -> Option<String>,
    /// The body.
    pub body: &'a Value,
    /// It passed the app's sign-in check.
    pub signed_in: bool,
    /// It comes from this computer (`isLocalRequest`).
    pub local: bool,
}

/// What the app knows.
pub trait App {
    /// A conversation's folder.
    fn folder(&self, conversation: &str) -> Option<PathBuf>;
    /// Whether a program of this name is on the `PATH`.
    fn on_path(&self, name: &str) -> bool;
}

fn refused(status: u16, error: &str) -> (u16, Value) {
    (status, Value::Obj(vec![("error".to_string(), Value::text(error))]))
}

/// Whether the body names a `\\host\share` file (either slash).
fn network_path(body: &Value) -> bool {
    let file = body.get("file").and_then(Value::as_str).unwrap_or("").as_bytes();
    file.len() >= 2 && file[..2].iter().all(|b| matches!(b, b'/' | b'\\'))
}

/// Answers one of the routes, or none when the path is not one. `ides` keeps the editor list between calls.
pub fn handle(app: &dyn App, ides: &mut IdeRoutes, asked: &Asked<'_>, now_ms: u64, machine: &Machine<'_>, programs: &mut dyn Programs) -> Option<(u16, Value)> {
    let conversation = asked.path.strip_prefix("/api/conversations/").and_then(|rest| rest.strip_suffix("/files/text")).filter(|id| !id.is_empty() && !id.contains('/'));
    let known = match (asked.method, asked.path) {
        ("GET", "/api/agent-clis" | "/api/ssh" | "/api/ides" | "/api/ides/look") => true,
        ("POST", "/api/ssh/key" | "/api/ssh/check" | "/api/ssh/install" | "/api/ssh/path" | "/api/ides/open") => true,
        ("GET" | "PUT", _) => conversation.is_some(),
        _ => false,
    };
    if !known {
        return None;
    }
    if !asked.signed_in {
        return Some(refused(401, "Sign in first."));
    }
    // With no home folder the key would be made under kesherd's own folder.
    if asked.path.starts_with("/api/ssh") && asked.path != "/api/ssh/path" && !machine.home.is_absolute() {
        return Some(refused(500, "The home folder is not known."));
    }
    Some(match (asked.method, asked.path) {
        ("GET", "/api/agent-clis") => (200, terminal::agent_clis(&|name| app.on_path(name), machine)),
        ("GET", "/api/ssh") => ssh::status(asked.local, machine),
        ("POST", "/api/ssh/key") => ssh::make_key(asked.local, machine, programs),
        ("POST", "/api/ssh/check") => ssh::check(asked.local, asked.body, programs),
        ("POST", "/api/ssh/install") => ssh::install(asked.local, machine, programs),
        ("POST", "/api/ssh/path") => ssh::path(asked.body),
        ("GET", "/api/ides") => ides.list(now_ms, machine, programs),
        ("GET", "/api/ides/look") => ides.look((asked.query)("id").as_deref(), now_ms, machine, programs),
        // A path on another computer would make this one sign in there: only the person at this computer may ask that.
        ("POST", "/api/ides/open") if !asked.local && network_path(asked.body) => refused(403, "A network path opens only from this computer."),
        ("POST", "/api/ides/open") => ides.open(asked.body, now_ms, machine, programs),
        (method, _) => {
            let root = app.folder(conversation?);
            if method == "GET" {
                editor_files::read(root.as_deref(), (asked.query)("path").as_deref())
            } else {
                let text = |key| asked.body.get(key).and_then(Value::as_str);
                editor_files::save(root.as_deref(), text("path"), text("text"))
            }
        }
    })
}
