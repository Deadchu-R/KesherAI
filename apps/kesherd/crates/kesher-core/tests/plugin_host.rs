//! JSH-01: the plugins' processes. Fake plugins only: small `sh` programs, and a made-up plugin under the app's own
//! runner when this computer's Node can run it.

#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::plugins::host::{child_env, node_launch, Launch, Limits, PluginProcesses, PluginSpec};

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-plugin-host-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn fake(dir: &Path, script: &str) -> Launch {
    Launch { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()], env: vec![("PATH".into(), "/usr/bin:/bin".into())], cwd: dir.into() }
}

type Lines = Arc<Mutex<Vec<String>>>;

fn host(limits: Limits) -> (PluginProcesses, Lines) {
    let lines: Lines = Arc::default();
    let seen = lines.clone();
    let log = Arc::new(move |id: &str, level: &str, text: &str| seen.lock().unwrap().push(format!("{id} {level} {text}")));
    (PluginProcesses::new(limits, log), lines)
}

fn short() -> Limits {
    Limits { start: Duration::from_secs(5), call: Duration::from_secs(5), stop: Duration::from_millis(500), ..Limits::default() }
}

/// Gone, or only waiting to be collected.
fn gone(pid: &str) -> bool {
    let stat = fs::read_to_string(format!("/proc/{}/stat", pid.trim())).unwrap_or_default();
    stat.is_empty() || stat.contains(") Z ")
}

fn wait_gone(pid: &str) {
    let until = Instant::now() + Duration::from_secs(3);
    while !gone(pid) {
        assert!(Instant::now() < until, "process {pid} still runs");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn tool(name: &str) -> Vec<(String, Value)> {
    vec![("t".into(), Value::text("tool")), ("name".into(), Value::text(name)), ("input".into(), Value::Obj(vec![]))]
}

const FAKE: &str = r#"
m() { printf '\036%s\n' "$1"; }
sleep 30 & echo $! > child
echo $$ > pid
echo hello
m '{"t":"tool","name":"one","description":"d","inputSchema":{"type":"object"}}'
m '{"t":"category","category":{"id":"c"}}'
m '{"t":"ready"}'
while read -r line; do
  case "$line" in
    *deactivate*) exit 0 ;;
    *'"cancel"'*) ;;
    *slow*) ;;
    *die*) exit 7 ;;
    *) id=${line##*\"id\":}; id=${id%\}}
       m "{\"t\":\"event\",\"id\":$id,\"data\":\"part\"}"
       m "{\"t\":\"result\",\"id\":$id,\"ok\":true,\"value\":{\"n\":$id}}" ;;
  esac
done
"#;

#[test]
fn a_fake_plugin_runs_and_no_process_is_left() {
    let (a, b) = (folder("a"), folder("b"));
    let (host, lines) = host(short());
    assert!(host.running().is_empty());
    let parts = host.start("one", &fake(&a, FAKE)).unwrap();
    assert_eq!((parts.tools.len(), parts.categories.len(), parts.factories.len()), (1, 1, 0));
    host.start("two", &fake(&b, FAKE)).unwrap();
    assert_eq!(host.running(), ["one", "two"]);
    assert!(host.start("one", &fake(&a, FAKE)).unwrap_err().contains("already running"));

    let no = AtomicBool::new(false);
    let mut events = Vec::new();
    let value = host.call("one", tool("one"), &no, &mut |e| events.push(e.write())).unwrap();
    assert_eq!((value.write().as_str(), events.concat().as_str()), (r#"{"n":1}"#, "\"part\""));
    assert!(lines.lock().unwrap().contains(&"one info hello".to_string()));

    let pids: Vec<String> = [&a, &b].iter().flat_map(|d| ["pid", "child"].map(|f| fs::read_to_string(d.join(f)).unwrap())).collect();
    host.stop("one");
    assert_eq!(host.running(), ["two"]);
    assert!(host.call("one", tool("one"), &no, &mut |_| ()).unwrap_err().contains("not running"));
    drop(host);
    pids.iter().for_each(|p| wait_gone(p));
    let _ = (fs::remove_dir_all(a), fs::remove_dir_all(b));
}

#[test]
fn calls_are_limited_cancelled_and_end_with_the_process() {
    let dir = folder("calls");
    let (host, _) = host(Limits { call: Duration::from_millis(300), ..short() });
    host.start("p", &fake(&dir, FAKE)).unwrap();
    let no = AtomicBool::new(false);
    assert!(host.call("p", tool("slow"), &no, &mut |_| ()).unwrap_err().contains("in time"));
    assert_eq!(host.call("p", tool("slow"), &AtomicBool::new(true), &mut |_| ()).unwrap_err(), "Cancelled");
    assert!(host.call("p", tool("die"), &no, &mut |_| ()).unwrap_err().contains("ended (7)"));
    assert!(host.running().is_empty());
    wait_gone(&fs::read_to_string(dir.join("child")).unwrap());
    // A plugin whose process ended may start again.
    host.start("p", &fake(&dir, FAKE)).unwrap();
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn a_start_that_fails_leaves_nothing() {
    let dir = folder("fails");
    let limits = Limits { start: Duration::from_millis(400), message: 1000, registered: 2, processes: 1, ..short() };
    let (host, _) = host(limits);
    let start = |script: &str| host.start("p", &fake(&dir, script)).unwrap_err();
    assert!(start("echo $$ > pid; sleep 30").contains("did not start within"));
    wait_gone(&fs::read_to_string(dir.join("pid")).unwrap());
    assert_eq!(start(r#"printf '\036{"t":"failed","error":"no key"}\n'; sleep 30"#), "no key");
    assert_eq!(start("echo 'Error: broken' >&2; exit 3"), "The plugin's process ended (3). Error: broken");
    assert!(start("head -c 5000 /dev/zero | tr '\\0' x; sleep 30").contains("larger than 1000 bytes"));
    assert!(start(r#"for i in 1 2 3; do printf '\036{"t":"tool"}\n'; done; sleep 30"#).contains("more than 2"));
    assert!(host.running().is_empty());
    host.start("p", &fake(&dir, FAKE)).unwrap();
    assert!(host.start("q", &fake(&dir, FAKE)).unwrap_err().contains("Too many"));
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn only_what_a_program_needs_is_passed_on() {
    let from = [("Path", "x"), ("HOME", "y"), ("KESHERD_TOKEN", "made-up"), ("SOME_API_KEY", "made-up"), ("NODE_OPTIONS", "z")];
    let from: Vec<(String, String)> = from.map(|(k, v)| (k.to_string(), v.to_string())).to_vec();
    let kept: Vec<String> = child_env(&from).into_iter().map(|(k, _)| k).collect();
    assert_eq!(kept, ["Path", "HOME"]);
}

/// The app's own runner over the bridge: what it registers, a tool's answer with bytes, a refused permission.
#[test]
fn the_apps_runner_talks_over_the_bridge() {
    let node = std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join("node")).find(|n| n.is_file()));
    let runner = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/core/src/plugin-runner.ts");
    let strips = node.as_ref().is_some_and(|n| {
        let status = std::process::Command::new(n).args(["--experimental-strip-types", "-e", "0"]).output();
        status.is_ok_and(|o| o.status.success())
    });
    let Some(node) = node.filter(|_| strips) else {
        eprintln!("skipped: no Node that runs the runner's source");
        return;
    };
    let dir = folder("node");
    let data = dir.join("data");
    fs::create_dir_all(&data).unwrap();
    fs::write(
        dir.join("main.mjs"),
        r#"export default { activate(ctx) {
  ctx.registerTool({ name: "echo", description: "made up", inputSchema: { type: "object" }, run: async (input) => ({ got: input.word, bytes: new Uint8Array([1, 2, 3]) }) });
  ctx.registerTool({ name: "net", description: "made up", inputSchema: { type: "object" }, run: async () => fetch("http://127.0.0.1:9/") });
  ctx.registerTool({ name: "ways", description: "made up", inputSchema: { type: "object" }, run: async () => {
    const cp = await import("node:child_process"), dns = await import("node:dns"), v8 = await import("node:v8");
    const tries = {
      socket: () => new process.stdin.constructor().connect(9, "127.0.0.1"),
      lookup: () => dns.promises.lookup("localhost"),
      spawn: () => new cp.ChildProcess().spawn({ file: "true" }),
      kill: () => process.kill(process.ppid, 0),
      env: () => process.loadEnvFile("x"),
      heap: () => v8.writeHeapSnapshot("x"),
      report: () => process.report.writeReport("x"),
      hooks: async () => (await import("node:module")).register("data:text/javascript,"),
      sqlite: async () => new (await import("node:sqlite")).DatabaseSync(":memory:"),
    };
    const open = [];
    for (const [name, way] of Object.entries(tries)) {
      try { await way(); open.push(name); } catch (e) { if (!/permission|not a constructor/.test(e.message)) open.push(`${name}: ${e.message}`); }
    }
    return open;
  } });
  console.log("activated");
} };"#,
    )
    .unwrap();
    let spec = PluginSpec { id: "made-up".into(), dir: dir.clone(), main: "main.mjs".into(), data_dir: data, settings: Value::Obj(vec![]), permissions: vec![], node_sandbox: false };
    let env: Vec<(String, String)> = std::env::vars().collect();
    let launch = node_launch(&node, &["--experimental-strip-types".to_string()], &runner, &spec, &env);
    let (host, lines) = host(Limits { start: Duration::from_secs(60), ..Limits::default() });
    let parts = host.start("made-up", &launch).unwrap();
    assert_eq!(parts.tools.iter().filter_map(|t| t.get("name").and_then(Value::as_str)).collect::<Vec<_>>(), ["echo", "net", "ways"]);
    let no = AtomicBool::new(false);
    let input = Value::Obj(vec![("word".into(), Value::text("שלום\nworld"))]);
    let message = vec![("t".into(), Value::text("tool")), ("name".into(), Value::text("echo")), ("input".into(), input)];
    let value = host.call("made-up", message, &no, &mut |_| ()).unwrap();
    assert_eq!(value.write(), r#"{"got":"שלום\nworld","bytes":{"$bytes":"AQID"}}"#);
    let refused = host.call("made-up", tool("net"), &no, &mut |_| ()).unwrap_err();
    assert!(refused.contains("did not ask for the \"network\" permission"), "{refused}");
    // The ways around the runner that the security review found.
    assert_eq!(host.call("made-up", tool("ways"), &no, &mut |_| ()).unwrap().write(), "[]");
    host.stop("made-up");
    assert!(host.running().is_empty());
    assert!(lines.lock().unwrap().iter().any(|l| l == "made-up info activated"));
    let _ = fs::remove_dir_all(dir);
}
