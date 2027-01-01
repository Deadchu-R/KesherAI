//! What `routes/mcp-server.ts` answers the app about KesherAI's own MCP server: `GET /api/mcp-server` (how to add it to
//! other apps) and `GET /api/mcp-server/claude-desktop.mcpb`. Not mounted: nothing calls it yet. Change it with the
//! TypeScript.

use crate::builtin_skills::{find_bridge_file, mcpb_from_disk, ExtensionTool};
use crate::json::Value;
use crate::update_guard::pretty;

use super::own_server::{tools, Host};

/// Who asks, as the app's own checks tell it.
#[derive(Debug, Clone, Copy)]
pub struct Asker {
    /// The request is from this computer.
    pub local: bool,
    /// It carries a paired device's sign-in.
    pub paired: bool,
}

/// This install.
pub struct Install<'a> {
    /// The app's port.
    pub port: u16,
    pub enabled: bool,
    pub allow_approvals: bool,
    /// The app's resources folder, when it is the installed app.
    pub resources: Option<&'a str>,
    /// The bridge's file in the source folder.
    pub repo_bridge: &'a str,
    /// The app's own program, when it is Electron (it then runs the bridge); else `node` does.
    pub electron: Option<&'a str>,
}

/// The extension file, with the headers it is sent under.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Extension {
    pub bytes: Vec<u8>,
    pub headers: [(&'static str, &'static str); 3],
}

const HEADERS: [(&str, &str); 3] =
    [("content-type", "application/octet-stream"), ("content-disposition", "attachment; filename=\"KesherAI.mcpb\""), ("cache-control", "no-store")];

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `JSON.stringify(v, null, 2)`: a string holds no raw line break, so each line's spaces are its indent.
fn two_spaces(v: &Value) -> String {
    let one = pretty(v);
    let lines = one.split('\n').map(|line| {
        let indent = line.len() - line.trim_start_matches(' ').len();
        format!("{}{line}", " ".repeat(indent))
    });
    lines.collect::<Vec<_>>().join("\n")
}

fn refused(status: u16, why: &str) -> (u16, Value) {
    (status, object(vec![("error", Value::text(why))]))
}

fn address(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp")
}

fn named(tool: &Value, key: &str) -> String {
    tool.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// `GET /api/mcp-server`: the status and the answer. It holds no secrets, so a paired device may read it.
pub fn status(host: &dyn Host, install: &Install<'_>, asker: Asker, exists: &mut dyn FnMut(&str) -> bool) -> (u16, Value) {
    if !asker.local && !asker.paired {
        return refused(403, "Only on this computer or a paired device.");
    }
    let url = address(install.port);
    let bridge = find_bridge_file(exists, install.resources, install.repo_bridge);
    let servers = |key: &str, server: Value| two_spaces(&object(vec![(key, object(vec![("kesherai", server)]))]));
    let mut snippets = vec![
        ("claudeCode", Value::Str(format!("claude mcp add --transport http kesherai {url}"))),
        ("cursor", Value::Str(servers("mcpServers", object(vec![("url", Value::text(url.as_str()))])))),
        ("vscode", Value::Str(servers("servers", object(vec![("type", Value::text("http")), ("url", Value::text(url.as_str()))])))),
    ];
    if let Some(bridge) = &bridge {
        let args = Value::Arr(vec![Value::text(bridge.as_str()), Value::text(url.as_str())]);
        let mut stdio = vec![("command", Value::text(install.electron.unwrap_or("node"))), ("args", args)];
        if install.electron.is_some() {
            stdio.push(("env", object(vec![("ELECTRON_RUN_AS_NODE", Value::text("1"))])));
        }
        snippets.push(("claudeDesktop", Value::Str(servers("mcpServers", object(stdio)))));
    }
    let names = tools(host).iter().map(|t| Value::Str(named(t, "name"))).collect();
    let answer = object(vec![
        ("enabled", Value::Bool(install.enabled)),
        ("allowApprovals", Value::Bool(install.allow_approvals)),
        ("url", Value::Str(url)),
        ("extension", Value::Bool(bridge.is_some())),
        ("tools", Value::Arr(names)),
        ("snippets", object(snippets)),
    ]);
    (200, answer)
}

/// `GET /api/mcp-server/claude-desktop.mcpb`: this computer only (it is for Claude Desktop here).
///
/// # Errors
/// The status and JSON the app answers instead of the file.
pub fn download(
    host: &dyn Host,
    install: &Install<'_>,
    asker: Asker,
    exists: &mut dyn FnMut(&str) -> bool,
    read: &mut dyn FnMut(&str) -> Option<Vec<u8>>,
) -> Result<Extension, (u16, Value)> {
    if !asker.local {
        return Err(refused(403, "Only on this computer."));
    }
    let listed: Vec<ExtensionTool> = tools(host).iter().map(|t| ExtensionTool { name: named(t, "name"), description: named(t, "description") }).collect();
    let url = address(install.port);
    let made = mcpb_from_disk(&host.version(), &url, &listed, exists, read, install.resources, install.repo_bridge);
    match made {
        Ok(Some(bytes)) => Ok(Extension { bytes, headers: HEADERS }),
        Ok(None) => Err(refused(404, "The bridge file is missing from this install.")),
        Err(why) => Err(refused(500, why)),
    }
}
