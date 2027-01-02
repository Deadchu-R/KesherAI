//! JSH-06, kesherd's side: the app's commands about plugins. A made-up plugin under the app's own runner when this
//! computer's Node can run it.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use kesher_core::json::Value;
use kesher_core::plugin_sandbox_tool::SandboxEnv;
use kesher_core::plugins::host::{Limits, PluginProcesses};
use kesher_core::plugins::link::PluginLink;
use kesher_core::plugins::sandbox::{NodeSetup, OsSandbox};

fn link(node: &Path, root: &Path) -> PluginLink {
    let runner = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/core/src/plugin-runner.ts");
    let setup = NodeSetup { node: node.into(), runner, flags: vec!["--experimental-strip-types".into()], permission_model: false };
    let os = OsSandbox { platform: "linux".into(), tool: None, enabled: true, env: SandboxEnv { home: root.join("home").to_string_lossy().into(), data_root: root.to_string_lossy().into(), extra_forbidden: vec![] } };
    PluginLink::new(PluginProcesses::new(Limits::default(), Arc::new(|_, _, _| ())), setup, os, std::env::vars().collect())
}

fn say(link: &PluginLink, members: &[(&str, Value)]) -> Value {
    let command = Value::Obj(members.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()).write();
    Value::parse(&link.handle(&command).unwrap()).unwrap()
}

fn error(answer: &Value) -> &str {
    assert_eq!(answer.get("ok"), Some(&Value::Bool(false)), "{}", answer.write());
    answer.get("error").and_then(Value::as_str).unwrap()
}

#[test]
fn starts_calls_and_stops_only_what_was_approved() {
    let node = std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join("node")).find(|n| n.is_file()));
    let runs = |n: &std::path::PathBuf| std::process::Command::new(n).args(["--experimental-strip-types", "-e", "0"]).output().is_ok_and(|o| o.status.success());
    let Some(node) = node.filter(runs) else {
        eprintln!("skipped: no Node that runs the runner's source");
        return;
    };
    let root = std::env::temp_dir().join(format!("kesher-plugin-link-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let make = |id: &str, body: &str| {
        let dir = root.join("plugins").join(id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("kesher-plugin.json"), format!(r#"{{"id":"{id}","name":"Made up","version":"1.0.0","main":"main.mjs","kesher":{{"apiVersion":1}}}}"#)).unwrap();
        fs::write(dir.join("main.mjs"), format!("export default {{ activate(ctx) {{ {body} }} }};")).unwrap();
        dir
    };
    let tool = r#"ctx.registerTool({ name: "say", description: "made up", inputSchema: { type: "object" }, run: async (i) => i.word });"#;
    let dir = make("one", tool);
    let same_name = make("two", tool);
    let provider = make("models", r#"ctx.registerProviderFactory({ type: "made", displayName: "Made", categories: [], create: () => ({ listModels() {} }) });"#);
    let link = link(&node, &root);
    let at = |dir: &Path| Value::text(dir.to_string_lossy());
    let approve = |dir: &Path| say(&link, &[("op", Value::text("approve")), ("dir", at(dir))]);
    let start = |id: &str, dir: &Path, approval: Value| {
        say(&link, &[("op", Value::text("start")), ("id", Value::text(id)), ("dir", at(dir)), ("dataDir", at(&root.join("plugin-data").join(id))), ("approval", approval)])
    };
    let call = |id: &str, name: &str| {
        let input = Value::Obj(vec![("word".into(), Value::text("made up"))]);
        say(&link, &[("op", Value::text("call")), ("id", Value::text(id)), ("callId", Value::text("c1")), ("name", Value::text(name)), ("input", input)])
    };

    assert!(error(&start("one", &dir, Value::Null)).contains("not approved"));
    assert!(error(&start("other", &dir, approve(&dir))).contains("another plugin"));
    assert!(link.running().is_empty());
    let approval = approve(&dir);
    let started = start("one", &dir, approval.clone());
    assert!(started.write().contains(r#""name":"say""#), "{}", started.write());
    assert_eq!(call("one", "say").get("value"), Some(&Value::text("made up")));
    assert_eq!(error(&call("one", "none")), "No tool none");
    assert_eq!(error(&start("two", &same_name, approve(&same_name))), "Tool \"say\" is already registered");
    assert_eq!(start("models", &provider, approve(&provider)).get("app"), Some(&Value::Bool(true)));
    assert_eq!(link.running(), ["one"]);
    // A start again replaces what runs, and one that is refused leaves nothing of it.
    assert_eq!(start("one", &dir, approval.clone()).get("ok"), Some(&Value::Bool(true)));
    assert!(error(&start("one", &dir, Value::Null)).contains("not approved"));
    assert!(link.running().is_empty());
    assert_eq!(start("one", &dir, approval.clone()).get("ok"), Some(&Value::Bool(true)));

    fs::write(dir.join("main.mjs"), "export default {};").unwrap();
    assert!(error(&call("one", "say")).contains("changed"));
    assert!(link.running().is_empty());
    assert!(error(&call("one", "say")).contains("not running"));
    assert!(error(&start("one", &dir, approval)).contains("changed"));
    assert_eq!(say(&link, &[("op", Value::text("stopAll"))]).get("ok"), Some(&Value::Bool(true)));
    assert!(link.handle("{}").is_err() && link.handle(r#"{"op":"run"}"#).is_err());
    let _ = fs::remove_dir_all(root);
}

/// Review: a `stopAll` while a start is still checking the files leaves nothing running. A made-up `sh` stands for Node.
#[cfg(unix)]
#[test]
fn a_stop_during_a_start_leaves_nothing_running() {
    stopped_while_starting("stopAll");
}

#[cfg(unix)]
#[test]
fn turning_one_plugin_off_during_its_start_leaves_nothing_running() {
    stopped_while_starting("stop");
}

#[cfg(unix)]
fn stopped_while_starting(op: &str) {
    use std::os::unix::fs::PermissionsExt;
    let root = std::env::temp_dir().join(format!("kesher-plugin-link-{op}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let dir = root.join("plugins").join("one");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("kesher-plugin.json"), r#"{"id":"one","name":"Made up","version":"1.0.0","main":"main.mjs","kesher":{"apiVersion":1}}"#).unwrap();
    fs::write(dir.join("main.mjs"), "export default { activate() {} };").unwrap();
    // Large, so that the check before the start takes a while.
    fs::File::create(dir.join("large.bin")).unwrap().set_len(120 * 1024 * 1024).unwrap();
    let node = root.join("node");
    fs::write(&node, "#!/bin/sh\nprintf '\\036{\"t\":\"ready\"}\\n'\nwhile read -r line; do case \"$line\" in *deactivate*) exit 0;; esac; done\n").unwrap();
    fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
    let link = link(&node, &root);
    let approval = say(&link, &[("op", Value::text("approve")), ("dir", Value::text(dir.to_string_lossy()))]);
    let answer = std::thread::scope(|s| {
        let start = s.spawn(|| {
            let data = root.join("plugin-data").join("one");
            say(&link, &[("op", Value::text("start")), ("id", Value::text("one")), ("dir", Value::text(dir.to_string_lossy())), ("dataDir", Value::text(data.to_string_lossy())), ("approval", approval.clone())])
        });
        std::thread::sleep(std::time::Duration::from_millis(100));
        say(&link, &[("op", Value::text(op)), ("id", Value::text("one"))]);
        start.join().unwrap()
    });
    assert!(error(&answer).contains("stopped"), "{}", answer.write());
    assert!(link.running().is_empty());
    let _ = fs::remove_dir_all(root);
}
