//! Hook commands reach kesherd's runner only from Claude Code plugins that are on and whose exact commands the owner
//! approved. Made-up plugins.

use std::fs;

use kesher_core::claude_plugin_store::{GitRun, PluginError};
use kesher_core::claude_plugin_store_2::{ClaudePluginStore, Outside};
use kesher_core::json::Value;
use kesher_core::mcpb_2::ExtensionHost;
use kesher_core::settings_store::SecretBox;
use kesher_core::plugins::approved_hooks::approved_hooks;

struct Servers;
impl ExtensionHost for Servers {
    fn upsert(&self, _: &Value) -> Result<(), String> {
        Ok(())
    }
    fn remove(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
}

struct Seal;
impl SecretBox for Seal {
    fn seal(&self, _: &str) -> Option<String> {
        None
    }
    fn unseal(&self, _: &str) -> Option<String> {
        None
    }
}

struct NoGit;
impl GitRun for NoGit {
    fn run(&self, _: &[&str], _: Option<&std::path::Path>) -> Result<String, PluginError> {
        Err(PluginError("no git here".into()))
    }
}

#[test]
fn only_enabled_plugins_with_approved_commands_give_hooks() {
    let dir = std::env::temp_dir().join(format!("kesher-approved-hooks-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    for name in ["on", "off", "unapproved"] {
        let hooks = dir.join("plugins").join(name).join("hooks");
        fs::create_dir_all(&hooks).unwrap();
        let file = format!(r#"{{"hooks":{{"PreToolUse":[{{"matcher":"Bash","hooks":[{{"type":"command","command":"echo {name}","onFailure":"block"}}]}}]}}}}"#);
        fs::write(hooks.join("hooks.json"), file).unwrap();
    }
    let fetch = |_: &str| Err("no network".to_string());
    let now = String::new;
    let open = || ClaudePluginStore::open(&dir, Outside { host: &Servers, git: &NoGit, fetch: &fetch, seal: &Seal, sandbox: None, now: &now });
    let save = |state: &str| fs::write(dir.join("state.json"), state).unwrap();

    // The hash the owner would approve, as the store reads each plugin's commands.
    let hash = |name: &str| {
        let loaded = kesher_core::claude_plugin::load_plugin(&dir.join("plugins").join(name).to_string_lossy(), Some(name), None);
        let Some(Value::Arr(hooks)) = loaded.get("hooks") else { panic!("no hooks") };
        kesher_core::claude_plugin_store_2::hooks_hash(hooks)
    };
    let state = |approved: &str| format!(r#"{{"plugins":{{"on":{{"enabled":true,"hooksApproved":{approved}}},"off":{{"enabled":false,"hooksApproved":{}}},"unapproved":{{"enabled":true}}}},"marketplaces":[]}}"#, Value::text(hash("off")).write());

    save(&state(&Value::text(hash("on")).write()));
    let commands = approved_hooks(&open());
    assert_eq!(commands.len(), 1);
    let only = &commands[0];
    assert_eq!((only.plugin.as_str(), only.event.as_str(), only.matcher.as_str(), only.command.as_str()), ("on", "PreToolUse", "Bash", "echo on"));
    assert!(only.block_on_failure && !only.prompt && only.timeout_ms > 0);

    // A changed command is not the approved one.
    fs::write(dir.join("plugins").join("on").join("hooks").join("hooks.json"), r#"{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"echo other"}]}]}}"#).unwrap();
    assert!(approved_hooks(&open()).is_empty());
    let _ = fs::remove_dir_all(&dir);
}
