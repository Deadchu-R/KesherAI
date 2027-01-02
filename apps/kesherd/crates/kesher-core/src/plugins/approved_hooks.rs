//! Where kesherd's hook commands come from (docs/security/plugin-host.md): the store of Claude Code plugins, which
//! gives only those of plugins that are on and whose exact commands the owner approved. Whoever comes to run
//! [`super::hooks`] takes them from here.

use crate::claude_plugin_store_2::ClaudePluginStore;
use crate::json::Value;
use crate::plugins::hooks::HookCommand;

fn command(hook: &Value) -> HookCommand {
    let text = |key: &str| hook.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let env = match hook.get("env") {
        Some(Value::Obj(members)) => members.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect(),
        _ => Vec::new(),
    };
    HookCommand {
        plugin: text("plugin"),
        root: text("root"),
        event: text("event"),
        matcher: text("matcher"),
        command: text("command"),
        prompt: text("type") == "prompt",
        agent: hook.get("agent") == Some(&Value::Bool(true)),
        timeout_ms: hook.get("timeoutMs").and_then(Value::as_f64).unwrap_or_default() as u64,
        block_on_failure: text("onFailure") == "block",
        env,
    }
}

/// The hook commands that may run now; read at each event, as the app does.
pub fn approved_hooks(store: &ClaudePluginStore<'_>) -> Vec<HookCommand> {
    store.hook_commands().iter().map(command).collect()
}
