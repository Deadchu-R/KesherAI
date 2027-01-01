//! `/api/claude-plugins…` against the TypeScript's answers (tools/identity/fixtures/claude-plugin-routes.ts writes
//! `fixtures/claude_plugin_routes.jsonl`). A made-up git, server list and sealing; no network.

use std::path::Path;

use kesher_core::claude_plugin_routes::handle;
use kesher_core::claude_plugin_store::{GitRun, PluginError};
use kesher_core::claude_plugin_store_2::*;
use kesher_core::json::Value;
use kesher_core::mcp::Caller;
use kesher_core::mcpb_2::ExtensionHost;
use kesher_core::settings_store::SecretBox;

struct Host;
impl ExtensionHost for Host {
    fn upsert(&self, _: &Value) -> Result<(), String> {
        Ok(())
    }
    fn remove(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
}

struct Seal;
impl SecretBox for Seal {
    fn seal(&self, text: &str) -> Option<String> {
        Some(format!("sealed:{text}"))
    }
    fn unseal(&self, sealed: &str) -> Option<String> {
        sealed.strip_prefix("sealed:").map(str::to_string)
    }
}

struct Git(Value);
impl GitRun for Git {
    fn run(&self, args: &[&str], _: Option<&Path>) -> Result<String, PluginError> {
        if args[0] == "clone" {
            let repo = self.0.get(args[args.len() - 2]).ok_or_else(|| PluginError("git failed: no such repository".into()))?;
            let Value::Obj(files) = repo else { panic!("no files") };
            for (rel, text) in files {
                let path = rel.split('/').fold(Path::new(args[args.len() - 1]).to_path_buf(), |p, part| p.join(part));
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, text.as_str().unwrap()).unwrap();
            }
        }
        Ok(if args[0] == "rev-parse" { format!("{}\n", "a".repeat(40)) } else { String::new() })
    }
}

#[test]
fn the_same_as_the_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-cpr-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let shown = dir.to_string_lossy().replace('\\', "\\\\");

    let mut cases = include_str!("fixtures/claude_plugin_routes.jsonl").lines().map(|l| Value::parse(l).unwrap());
    let git = Git(cases.next().unwrap().get("repos").unwrap().clone());
    let fetch = |_: &str| -> Result<(u16, String), String> { panic!("no fetch is expected") };
    let now = || "2026-01-01T00:00:00.000Z".to_string();
    let mut store = ClaudePluginStore::open(&dir.join("store"), Outside { host: &Host, git: &git, fetch: &fetch, seal: &Seal, sandbox: None, now: &now });

    let mut seen = 0;
    for case in cases {
        let text = |key: &str| case.get(key).and_then(Value::as_str).unwrap();
        let local = case.get("local") == Some(&Value::Bool(true));
        let (status, out) = handle(&mut store, Caller { local, paired: !local }, text("method"), text("url"), case.get("body").unwrap()).unwrap_or_else(|| panic!("{} {} is not served", text("method"), text("url")));
        let got = out.write().replace(&shown, "{DIR}").replace("2026-01-01T00:00:00.000Z", "{AT}");
        let at = format!("case {seen}: {} {} {}", text("method"), text("url"), case.get("body").unwrap().write());
        assert_eq!((status.to_string(), got), (case.get("status").unwrap().write(), case.get("out").unwrap().write()), "{at}");
        seen += 1;
    }
    assert!(seen > 60);

    // Served elsewhere or not a route here.
    let anyone = Caller { local: false, paired: false };
    for (method, target) in [("GET", "/api/claude-plugins/sandbox"), ("PUT", "/api/claude-plugins/sandbox"), ("GET", "/api/claude-plugins/auto-update"), ("PUT", "/api/claude-plugins/auto-update"), ("POST", "/api/claude-plugins/auto-update/run"), ("GET", "/api/claude-pluginsx"), ("POST", "/api/claude-plugins//enable"), ("GET", "/api/extensions")] {
        assert!(handle(&mut store, anyone, method, target, &Value::Null).is_none(), "{method} {target}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}
