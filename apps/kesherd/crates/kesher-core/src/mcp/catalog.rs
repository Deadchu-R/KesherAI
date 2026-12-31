//! The preset catalog, the cached tool lists (`mcp-tools-cache.json`) and `GET /api/mcp` (mcp.ts and routes/mcp.ts).
//! `tests/mcp_catalog.rs` compares with what the TypeScript gives. Nothing calls it yet. The manager runs no programs,
//! so nothing fills the cache here yet: the key and the file are ready for when it does.

use std::path::Path;

use super::Manager;
use crate::json::Value;
use crate::store::chats::write_atomic;

/// `MCP_PRESETS`, one per line; [`presets`] fills in the Unity relay's path.
const PRESETS: &str = r##"[
{"id":"notion","name":"Notion","he":"חיפוש, קריאה וכתיבה של דפים ומסדי נתונים ב-Notion.","en":"Search, read and write Notion pages and databases.","transport":"http","url":"https://mcp.notion.com/mcp","signIn":true,"link":"https://developers.notion.com/docs/mcp"},
{"id":"linear","name":"Linear","he":"משימות, פרויקטים ותגובות ב-Linear.","en":"Issues, projects and comments in Linear.","transport":"http","url":"https://mcp.linear.app/mcp","signIn":true,"link":"https://linear.app/docs/mcp"},
{"id":"atlassian","name":"Jira & Confluence","he":"Jira (משימות) ו-Confluence (דפים) של Atlassian.","en":"Atlassian Jira (issues) and Confluence (pages).","transport":"http","url":"https://mcp.atlassian.com/v1/mcp","signIn":true,"link":"https://support.atlassian.com/atlassian-rovo-mcp-server/"},
{"id":"github","name":"GitHub","he":"מאגרים, Issues ו-Pull Requests. משתמש בחשבון מ\"חיבורים › GitHub\" (או טוקן אישי).","en":"Repositories, issues and pull requests. Uses the account from Connections › GitHub (or a personal access token).","transport":"http","url":"https://api.githubcopilot.com/mcp/","fields":[{"key":"token","label":"GitHub token","secret":true,"target":"header:Authorization","prefix":"Bearer ","help":"https://github.com/settings/personal-access-tokens"}],"link":"https://github.com/github/github-mcp-server"},
{"id":"vercel","name":"Vercel","he":"פרויקטים, פריסות ולוגים ב-Vercel.","en":"Projects, deployments and logs on Vercel.","transport":"http","url":"https://mcp.vercel.com","signIn":true,"link":"https://vercel.com/docs/mcp/vercel-mcp"},
{"id":"sentry","name":"Sentry","he":"שגיאות ותקלות מהאפליקציות שלך.","en":"Errors and issues from your apps.","transport":"http","url":"https://mcp.sentry.dev/mcp","signIn":true,"link":"https://docs.sentry.io/product/sentry-mcp/"},
{"id":"unity-mcp","name":"Unity · MCP for Unity","he":"מומלץ: השרת הפופולרי ביותר של הקהילה (קוד פתוח, MIT). עובד מ-Unity 2021.3 ומעלה: סצנות, אובייקטים, סקריפטים, חומרים, קונסול ובדיקות. מתקינים בפרויקט חבילה מ-Git URL: ‏https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity#main","en":"Recommended: the community's most used server (open source, MIT). Works from Unity 2021.3: scenes, objects, scripts, materials, console and tests. In your project add the package from Git URL: https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity#main","transport":"stdio","command":"uvx","args":["--from","mcpforunityserver","mcp-for-unity","--transport","stdio"],"needs":"uv","link":"https://coplaydev.github.io/unity-mcp/getting-started/install"},
{"id":"unity","name":"Unity · official","he":"שליטה בעורך Unity (סצנות, אובייקטים, סקריפטים, הקונסול) דרך השרת הרשמי של Unity. צריך בפרויקט את החבילה AI Assistant ‏(com.unity.ai.assistant), והעורך פתוח.","en":"Control the Unity Editor (scenes, objects, scripts, console) through Unity's official server. Needs the AI Assistant package (com.unity.ai.assistant) in your project, with the editor open.","transport":"stdio","command":"{UNITY_RELAY}","args":["--mcp"],"link":"https://docs.unity3d.com/Packages/com.unity.ai.assistant@latest/index.html?subfolder=/manual/integration/unity-mcp-get-started.html"},
{"id":"unreal","name":"Unreal Engine","he":"שליטה בעורך Unreal דרך שרת ה-MCP המובנה של Unreal Engine 5.8: מפעילים את הפלאגין Unreal MCP ואת All Toolsets, ואת Auto Start Server.","en":"Control the Unreal Editor through Unreal Engine 5.8's built-in MCP server: enable the Unreal MCP plugin and All Toolsets, and Auto Start Server.","transport":"http","url":"http://127.0.0.1:8000/mcp","link":"https://dev.epicgames.com/documentation/unreal-engine/unreal-mcp-in-unreal-editor"},
{"id":"filesystem","name":"Files","he":"גישה לתיקייה שתבחר במחשב.","en":"Access to a folder you choose on this computer.","transport":"stdio","command":"npx","args":["-y","@modelcontextprotocol/server-filesystem"],"needs":"node","fields":[{"key":"folder","label":"Folder","target":"arg"}]},
{"id":"memory","name":"Memory graph","he":"זיכרון ארוך-טווח למודלים (גרף של עובדות).","en":"Long-term memory for models (a graph of facts).","transport":"stdio","command":"npx","args":["-y","@modelcontextprotocol/server-memory"],"needs":"node"}
]"##;
const RELAY: &str = "{UNITY_RELAY}";
const MASK: &str = "••••";
const CACHE: &str = "mcp-tools-cache.json";

/// What the sign-ins (CX3.2, not ported) know of a server; the default is "none".
#[derive(Debug, Default, Clone)]
pub struct SignedIn {
    /// `signInInfo`: no token and no secret.
    pub info: Option<Value>,
    /// A client secret is kept.
    pub has_client_secret: bool,
}

/// `unityRelay`: where Unity's relay is for that system (`platform` and `arch` in Node's words).
pub fn unity_relay(platform: &str, arch: &str, home: &str) -> String {
    let sep = if platform == "win32" { "\\" } else { "/" };
    let home = home.trim_end_matches(['/', '\\']);
    let parts: Vec<String> = match platform {
        "win32" => vec!["relay_win.exe".into()],
        "darwin" => {
            let name = format!("relay_mac_{}", if arch == "arm64" { "arm64" } else { "x64" });
            vec![format!("{name}.app"), "Contents".into(), "MacOS".into(), name]
        }
        _ => vec!["relay_linux".into()],
    };
    [home, ".unity", "relay"].into_iter().chain(parts.iter().map(String::as_str)).collect::<Vec<_>>().join(sep)
}

/// The catalog with the given path for the Unity relay.
pub fn presets(relay: &str) -> Value {
    let mut all = Value::parse(PRESETS).unwrap_or(Value::Arr(Vec::new()));
    if let Value::Arr(items) = &mut all {
        for item in items {
            if let Value::Obj(members) = item {
                for (key, value) in members {
                    if key == "command" && value.as_str() == Some(RELAY) {
                        *value = Value::text(relay);
                    }
                }
            }
        }
    }
    all
}

fn truthy(v: Option<&Value>) -> bool {
    !matches!(v, None | Some(Value::Null) | Some(Value::Bool(false))) && v.and_then(Value::as_str) != Some("")
}

/// Every value of an object of secrets shown as dots; an empty one stays empty.
fn hide(v: &Value) -> Value {
    match v {
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, v)| (k.clone(), Value::text(if truthy(Some(v)) { MASK } else { "" }))).collect()),
        // Stricter than the TypeScript: anything else there is not shown at all.
        _ => Value::Obj(Vec::new()),
    }
}

/// `McpManager.list()`: the saved servers with their secrets hidden, each with its status.
pub fn list(manager: &Manager, signed: &dyn Fn(&str) -> SignedIn) -> Vec<Value> {
    manager
        .saved()
        .into_iter()
        .map(|server| {
            let id = server.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let mut members = match server {
                Value::Obj(members) => members,
                _ => Vec::new(),
            };
            for (key, value) in &mut members {
                if (key == "env" || key == "headers") && truthy(Some(value)) {
                    *value = hide(value);
                }
            }
            let sign_in = signed(&id);
            let mut set = |key: &str, value: Value| match members.iter_mut().find(|(k, _)| k == key) {
                Some(slot) => slot.1 = value,
                None => members.push((key.to_string(), value)),
            };
            set("status", manager.status(&id).json(&id));
            set("signedIn", Value::Bool(sign_in.info.is_some()));
            if let Some(info) = sign_in.info {
                set("signIn", info);
            }
            if sign_in.has_client_secret {
                set("hasClientSecret", Value::Bool(true));
            }
            Value::Obj(members)
        })
        .collect()
}

/// The answer of `GET /api/mcp`.
pub fn get(manager: &Manager, signed: &dyn Fn(&str) -> SignedIn) -> Value {
    let platform = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    };
    let arch = if std::env::consts::ARCH == "aarch64" { "arm64" } else { "x64" };
    let home = std::env::var(if platform == "win32" { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
    let presets = presets(&unity_relay(platform, arch, &home));
    Value::Obj(vec![("servers".to_string(), Value::Arr(list(manager, signed))), ("presets".to_string(), presets)])
}

/// `isLazy`: the server starts only at its first call.
pub fn is_lazy(server: &Value) -> bool {
    server.get("transport").and_then(Value::as_str) == Some("stdio") && (truthy(server.get("managed")) || server.get("preset").and_then(Value::as_str) == Some("unity"))
}

/// `configKey`: a short fingerprint of the settings a cached tool list belongs to.
pub fn config_key(server: &Value) -> String {
    let fields = ["command", "args", "env", "managed", "preset"].map(|k| server.get(k).cloned().unwrap_or(Value::Null));
    let mut digest = crate::hash::sha256(Value::Arr(fields.to_vec()).write().as_bytes());
    digest.truncate(16);
    digest
}

/// The cache file of the folder that holds `mcp.json`; empty when missing or broken.
pub fn load_cache(folder: &Path) -> Vec<(String, Value)> {
    match std::fs::read(folder.join(CACHE)).ok().and_then(|b| Value::parse(&String::from_utf8_lossy(&b))) {
        Some(Value::Obj(members)) => members,
        _ => Vec::new(),
    }
}

/// The remembered entry (`key`, `tools`, `server`) of a lazy server whose settings did not change.
pub fn cached<'a>(cache: &'a [(String, Value)], server: &Value) -> Option<&'a Value> {
    let id = server.get("id").and_then(Value::as_str)?;
    let entry = &cache.iter().find(|(k, _)| k == id).filter(|_| is_lazy(server))?.1;
    let same = entry.get("key").and_then(Value::as_str) == Some(config_key(server).as_str());
    (same && matches!(entry.get("tools"), Some(Value::Arr(_)))).then_some(entry)
}

/// `saveToolCache`: entries of removed servers are dropped. Best effort, as the TypeScript.
pub fn save_cache(folder: &Path, cache: &mut Vec<(String, Value)>, servers: &[Value]) {
    cache.retain(|(id, _)| servers.iter().any(|s| s.get("id").and_then(Value::as_str) == Some(id)));
    let _ = std::fs::create_dir_all(folder);
    let _ = write_atomic(&folder.join(CACHE), Value::Obj(cache.clone()).write().as_bytes());
}
