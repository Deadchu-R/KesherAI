//! JSH-03: the sandbox around a plugin's process. The command lines are checked as planned; Node's permission model is
//! tried with a made-up plugin when this computer's Node can run the app's runner.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use kesher_core::json::Value;
use kesher_core::plugin_sandbox_tool::{SandboxEnv, SandboxTool};
use kesher_core::plugins::host::{Limits, PluginProcesses, PluginSpec};
use kesher_core::plugins::sandbox::{node_flags, permission_model_works, sandboxed_launch, NodeSetup, OsSandbox};

fn spec(root: &str, permissions: &[&str]) -> PluginSpec {
    PluginSpec {
        id: "made-up".into(),
        dir: format!("{root}/plugins/p").into(),
        main: "main.mjs".into(),
        data_dir: format!("{root}/plugin-data/p").into(),
        settings: Value::Obj(vec![]),
        permissions: permissions.iter().map(|p| p.to_string()).collect(),
        node_sandbox: false,
    }
}

fn os(tool: bool, enabled: bool) -> OsSandbox {
    OsSandbox {
        platform: "linux".into(),
        tool: tool.then(|| SandboxTool { kind: "bwrap".into(), path: "/fake/bwrap".into() }),
        enabled,
        env: SandboxEnv { home: "/made/home".into(), data_root: "/made/home/app-data".into(), extra_forbidden: vec![] },
    }
}

fn setup(model: bool) -> NodeSetup {
    NodeSetup { node: "/made/bin/node".into(), runner: "/made/app/plugin-runner.js".into(), flags: vec![], permission_model: model }
}

fn has_pair(args: &[String], flag: &str, value: &str) -> bool {
    args.windows(3).any(|w| w[0] == flag && w[1] == value)
}

#[test]
fn the_plan_opens_only_what_the_plugin_may_reach() {
    let root = "/made/home/app-data";
    let s = sandboxed_launch(&setup(true), &spec(root, &[]), &[], &os(true, true)).unwrap();
    let args = &s.launch.args;
    assert_eq!((s.launch.program.to_str(), s.kind, s.files_closed, s.note.as_str()), (Some("/fake/bwrap"), "bwrap", true, ""));
    assert!(has_pair(args, "--ro-bind-try", &format!("{root}/plugins/p")));
    assert!(has_pair(args, "--bind-try", &format!("{root}/plugin-data/p")));
    assert!(!args.contains(&"--share-net".to_string()) && !args.iter().any(|a| a == root));
    assert!(args.contains(&"/made/bin/node".to_string()) && args.contains(&format!("--allow-fs-write={root}/plugin-data/p")));

    let net = sandboxed_launch(&setup(true), &spec(root, &["network"]), &[], &os(true, true)).unwrap();
    assert!(net.launch.args.contains(&"--share-net".to_string()));
    for (tool, enabled, why) in [(false, true, "missing"), (true, false, "off")] {
        let s = sandboxed_launch(&setup(true), &spec(root, &[]), &[], &os(tool, enabled)).unwrap();
        assert!(s.kind == "none" && s.note.contains(why) && s.launch.program == Path::new("/made/bin/node"), "{}", s.note);
    }
    for permission in ["shell", "filesystem"] {
        let s = sandboxed_launch(&setup(true), &spec(root, &[permission]), &[], &os(true, true)).unwrap();
        assert_eq!((s.kind, s.files_closed), ("none", permission == "shell"));
    }
}

#[test]
fn a_folder_name_node_would_widen_is_refused() {
    let mut spec = spec("/made", &[]);
    spec.dir = "/made/plugins/*".into();
    let refused = sandboxed_launch(&setup(true), &spec, &[], &os(false, true)).unwrap_err();
    assert!(refused.contains("rename it"), "{refused}");
}

#[test]
fn node_flags_follow_the_permissions() {
    let flags = |p: &[&str]| node_flags(&spec("/made", p), Path::new("/made/runner.js")).join(" ");
    let plain = flags(&[]);
    assert_eq!(plain, "--experimental-permission --allow-fs-read=/made/plugins/p --allow-fs-read=/made/plugin-data/p --allow-fs-read=/made/runner.js --allow-fs-write=/made/plugin-data/p");
    assert!(flags(&["filesystem"]).ends_with("--allow-fs-read=* --allow-fs-write=*"));
    assert!(flags(&["shell"]).ends_with("--allow-child-process --allow-worker"));
}

/// Node itself refuses a file outside the folders, with the runner's own file guard off.
#[test]
fn node_closes_the_files() {
    let env: Vec<(String, String)> = std::env::vars().collect();
    let node = std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join("node")).find(|n| n.is_file()));
    let runs = |n: &PathBuf| std::process::Command::new(n).args(["--experimental-strip-types", "-e", "0"]).output().is_ok_and(|o| o.status.success());
    let runner = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/core/src/plugin-runner.ts");
    let setup = node.filter(runs).map(|node| NodeSetup { node, runner, flags: vec!["--experimental-strip-types".into()], permission_model: true });
    let Some(setup) = setup.filter(|s| permission_model_works(s, &env)) else {
        eprintln!("skipped: no Node with the permission model that runs the runner's source");
        return;
    };
    let broken = NodeSetup { runner: "/made/nothing.js".into(), ..setup.clone() };
    assert!(!permission_model_works(&broken, &env));
    let root = std::env::temp_dir().join(format!("kesher-plugin-sandbox-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("plugins/p")).unwrap();
    fs::create_dir_all(root.join("plugin-data/p")).unwrap();
    fs::write(root.join("outside.txt"), "made up").unwrap();
    fs::write(
        root.join("plugins/p/main.mjs"),
        r#"import { readFileSync } from "node:fs";
export default { activate(ctx) {
  ctx.registerTool({ name: "read", description: "made up", inputSchema: { type: "object" }, run: async (i) => readFileSync(i.path, "utf8") });
} };"#,
    )
    .unwrap();
    let spec = spec(&root.to_string_lossy(), &[]);
    let host = PluginProcesses::new(Limits::default(), Arc::new(|_, _, _| ()));
    let s = sandboxed_launch(&setup, &spec, &env, &os(false, true)).unwrap();
    let parts = host.start(&spec.id, &s.launch).unwrap();
    assert_eq!((parts.tools.len(), s.files_closed), (1, true));
    let read = |path: PathBuf| {
        let input = Value::Obj(vec![("path".into(), Value::text(path.to_string_lossy()))]);
        let message = vec![("t".into(), Value::text("tool")), ("name".into(), Value::text("read")), ("input".into(), input)];
        host.call("made-up", message, &AtomicBool::new(false), &mut |_| ())
    };
    let refused = read(root.join("outside.txt")).unwrap_err();
    assert!(refused.contains("restricted"), "{refused}");
    assert!(read(spec.dir.join("main.mjs")).is_ok());
    drop(host);
    let _ = fs::remove_dir_all(root);
}
