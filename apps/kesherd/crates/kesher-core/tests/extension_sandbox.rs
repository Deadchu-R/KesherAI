//! CX2.5: the extension sandbox gives what the TypeScript gives. The identity test in `packages/core` writes the
//! fixture, with what `childEnv` and `planSandbox` were asked and answered; the fake here checks the question and gives
//! that answer. Made-up data only; no program runs.

use std::cell::RefCell;

use kesher_core::extension_sandbox as x;
use kesher_core::json::Value;

fn at<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("{key} in {}", v.write()))
}

fn text(v: &Value, key: &str) -> String {
    at(v, key).as_str().expect(key).to_string()
}

fn yes(v: &Value, key: &str) -> bool {
    *at(v, key) == Value::Bool(true)
}

fn list(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(items)) => items.iter().map(|i| i.as_str().expect("a text").to_string()).collect(),
        None => Vec::new(),
        Some(other) => panic!("a list: {}", other.write()),
    }
}

fn env(v: Option<&Value>) -> x::Env {
    match v {
        Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), v.as_str().expect("a text").to_string())).collect(),
        None => Vec::new(),
        Some(other) => panic!("an object: {}", other.write()),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts(items: &[String]) -> Value {
    Value::Arr(items.iter().map(Value::text).collect())
}

fn env_value(env: &[(String, String)]) -> Value {
    Value::Obj(env.iter().map(|(k, v)| (k.clone(), Value::text(v))).collect())
}

fn kind(name: &str) -> Option<x::ToolKind> {
    match name {
        "bwrap" => Some(x::ToolKind::Bwrap),
        "sandbox-exec" => Some(x::ToolKind::SandboxExec),
        "none" => None,
        other => panic!("{other}"),
    }
}

fn reason(name: &str) -> x::SandboxReason {
    match name {
        "off" => x::SandboxReason::Off,
        "no-tool" => x::SandboxReason::NoTool,
        "unsupported-os" => x::SandboxReason::UnsupportedOs,
        other => panic!("{other}"),
    }
}

fn tool(v: &Value) -> x::SandboxTool {
    x::SandboxTool { kind: kind(&text(v, "kind")).expect("a tool"), path: text(v, "path") }
}

fn sandbox_env(v: &Value) -> x::SandboxEnv {
    x::SandboxEnv { home: text(v, "home"), data_root: text(v, "dataRoot"), extra_forbidden: v.get("extraForbidden").map(|e| list(Some(e))) }
}

fn policy(v: &Value) -> x::SandboxPolicy {
    x::SandboxPolicy {
        read_dirs: list(v.get("readDirs")),
        write_dirs: list(v.get("writeDirs")),
        network: yes(v, "network"),
        cwd: v.get("cwd").map(|_| text(v, "cwd")),
        trusted: v.get("trusted").map(|t| list(Some(t))),
    }
}

/// `childEnv` and `planSandbox` as the case recorded them.
struct Recorded<'a>(&'a Value);

impl x::SandboxParts for Recorded<'_> {
    fn child_env(&self, _from: &[(String, String)], extra: &[(String, String)]) -> x::Env {
        let part = at(self.0, "childEnv");
        assert_eq!(env_value(extra).write(), at(part, "extra").write(), "childEnv's extra");
        env(part.get("out"))
    }

    fn plan_sandbox(&self, ask: &x::PlanAsk) -> Result<x::SandboxPlan, String> {
        let part = at(self.0, "planSandbox");
        let want = at(part, "ask");
        let expected = x::PlanAsk {
            platform: text(want, "platform"),
            tool: want.get("tool").map(tool),
            enabled: yes(want, "enabled"),
            policy: policy(at(want, "policy")),
            env: sandbox_env(at(want, "env")),
            command: text(want, "command"),
            args: list(want.get("args")),
        };
        assert_eq!(ask, &expected, "planSandbox's question");
        if let Some(error) = part.get("error") {
            let error = error.as_str().expect("a text").to_string();
            assert_eq!(ask.plan(), Err(error.clone()), "the ported planSandbox");
            return Err(error);
        }
        let out = at(part, "out");
        let Value::Arr(refused) = at(out, "refused") else { panic!("refused") };
        let recorded = x::SandboxPlan {
            kind: kind(&text(out, "kind")),
            reason: out.get("reason").map(|_| reason(&text(out, "reason"))),
            command: text(out, "command"),
            args: list(out.get("args")),
            network: yes(out, "network"),
            refused_dirs: refused.iter().map(|r| text(r, "dir")).collect(),
        };
        assert_eq!(ask.plan().as_ref(), Ok(&recorded), "the ported planSandbox");
        Ok(recorded)
    }
}

/// A made-up computer: what is found, whether it works, and what was asked of it.
#[derive(Default)]
struct Computer {
    found: Option<String>,
    works: bool,
    looked: RefCell<Vec<String>>,
    ran: RefCell<Vec<(String, Vec<String>, u64)>>,
}

impl x::ToolHost for Computer {
    fn find(&self, name: &str) -> Option<String> {
        self.looked.borrow_mut().push(name.to_string());
        self.found.clone()
    }

    fn run(&self, program: &str, args: &[&str], timeout_ms: u64) -> bool {
        self.ran.borrow_mut().push((program.to_string(), args.iter().map(ToString::to_string).collect(), timeout_ms));
        self.works
    }
}

fn computer(v: &Value) -> Computer {
    Computer { found: at(v, "found").as_str().map(str::to_string), works: yes(v, "works"), ..Computer::default() }
}

fn launch_value(l: &x::Launch) -> Value {
    let mut isolation = vec![("kind", Value::text(l.kind.map_or("none", x::ToolKind::as_str)))];
    if let Some(r) = l.reason {
        isolation.push(("reason", Value::text(r.as_str())));
    }
    isolation.push(("network", Value::Bool(l.network)));
    isolation.push(("note", Value::text(&l.note)));
    obj(vec![
        ("command", Value::text(&l.command)),
        ("args", texts(&l.args)),
        ("env", env_value(&l.env)),
        ("cwd", Value::text(&l.cwd)),
        ("isolation", obj(isolation)),
        ("refusedEnv", texts(&l.refused_env)),
        ("refusedDirs", texts(&l.refused_dirs)),
    ])
}

fn request(v: &Value) -> x::ExtensionRequest {
    x::ExtensionRequest {
        runtime: text(v, "runtime"),
        command: text(v, "command"),
        args: list(v.get("args")),
        declared_env: env(v.get("declaredEnv")),
        app_dir: text(v, "appDir"),
        data_dir: text(v, "dataDir"),
        user_read_dirs: list(v.get("userReadDirs")),
        user_write_dirs: list(v.get("userWriteDirs")),
        network: yes(v, "network"),
        runtime_dirs: list(v.get("runtimeDirs")),
    }
}

fn launch_input(v: &Value) -> x::LaunchInput {
    let sandbox = at(v, "sandbox");
    let r = request(v);
    x::LaunchInput {
        runtime: r.runtime,
        command: r.command,
        args: r.args,
        declared_env: r.declared_env,
        app_dir: r.app_dir,
        data_dir: r.data_dir,
        user_read_dirs: r.user_read_dirs,
        user_write_dirs: r.user_write_dirs,
        network: r.network,
        platform: text(v, "platform"),
        parent_env: env(v.get("parentEnv")),
        electron_exec_path: v.get("electronExecPath").and_then(Value::as_str).map(str::to_string),
        enabled: yes(sandbox, "enabled"),
        tool: sandbox.get("tool").map(tool),
        sandbox_env: sandbox_env(at(sandbox, "env")),
        runtime_dirs: r.runtime_dirs,
    }
}

fn status_value(s: &x::SandboxStatus) -> Value {
    let mut out = vec![("enabled", Value::Bool(s.enabled)), ("platform", Value::text(&s.platform))];
    if let Some(t) = s.tool {
        out.push(("tool", Value::text(t.as_str())));
    }
    out.push(("active", Value::Bool(s.active)));
    if let Some(r) = s.reason {
        out.push(("reason", Value::text(r.as_str())));
    }
    obj(out)
}

fn tool_value(t: &x::SandboxTool) -> Value {
    obj(vec![("kind", Value::text(t.kind.as_str())), ("path", Value::text(&t.path))])
}

#[test]
fn the_extension_sandbox_matches_the_typescript() {
    let fixture = include_str!("fixtures/extension_sandbox.jsonl");
    let mut checked = 0;
    for line in fixture.lines() {
        let case = Value::parse(line).expect("JSON");
        let input = at(&case, "in");
        let parts = Recorded(case.get("parts").unwrap_or(&Value::Null));
        let got: Result<Value, String> = match text(&case, "fn").as_str() {
            "extensionEnv" => {
                let (made, refused) = x::extension_env(&parts, &env(input.get("parent")), &text(input, "runtime"), &env(input.get("declared")), yes(input, "builtInNode"));
                Ok(obj(vec![("env", env_value(&made)), ("refused", texts(&refused))]))
            }
            "extensionCommand" => {
                let (command, built_in) = x::extension_command(&text(input, "runtime"), &text(input, "command"), at(input, "electronExecPath").as_str());
                Ok(obj(vec![("command", Value::Str(command)), ("builtInNode", Value::Bool(built_in))]))
            }
            "planExtensionLaunch" => x::plan_extension_launch(&parts, &launch_input(input)).map(|l| launch_value(&l)),
            "runtimeDirs" => {
                let joined = input.get("folders").filter(|f| **f != Value::Null).map(|f| list(Some(f)).join(":"));
                Ok(texts(&x::runtime_dirs(joined.as_deref(), ':')))
            }
            "SandboxRuntime" => {
                let host = computer(input);
                let enabled = yes(input, "enabled");
                let setting = move || enabled;
                let runtime = x::SandboxRuntime::new(&setting, sandbox_env(at(input, "env")), &text(input, "platform"), &host);
                let found = runtime.tool();
                let status = runtime.status();
                let planned = runtime.plan(&parts, &text(input, "command"), &list(input.get("args")), policy(at(input, "policy")));
                assert_eq!(planned.is_err(), at(parts.0, "planSandbox").get("error").is_some(), "{line}");
                let ran = host.ran.borrow();
                let probed = ran.iter().map(|(path, args, timeout)| {
                    let t = found.clone().unwrap_or_else(|| {
                        let kind = if text(input, "platform") == "darwin" { x::ToolKind::SandboxExec } else { x::ToolKind::Bwrap };
                        x::SandboxTool { kind, path: path.clone() }
                    });
                    assert_eq!((path, *timeout), (&t.path, 10_000));
                    assert_eq!(args.as_slice(), x::smoke_args(t.kind));
                    tool_value(&t)
                });
                let probed = Value::Arr(probed.collect());
                drop(ran);
                let looked = texts(&host.looked.borrow());
                Ok(obj(vec![
                    ("tool", found.as_ref().map_or(Value::Null, tool_value)),
                    ("status", status_value(&status)),
                    ("looked", looked),
                    ("probed", probed),
                ]))
            }
            "supervisor" => {
                let c = at(input, "computer");
                let host = if *c == Value::Null { Computer::default() } else { computer(c) };
                let enabled = c.get("enabled") == Some(&Value::Bool(true));
                let setting = move || enabled;
                let runtime = (*c != Value::Null).then(|| x::SandboxRuntime::new(&setting, sandbox_env(at(input, "env")), &text(c, "platform"), &host));
                let supervisor = x::ExtensionSandboxSupervisor {
                    runtime: runtime.as_ref(),
                    env: sandbox_env(at(input, "env")),
                    platform: text(input, "platform"),
                    parent_env: env(input.get("parent")),
                    electron_exec_path: at(input, "electronExecPath").as_str().map(str::to_string),
                };
                supervisor.plan(&parts, request(at(input, "request"))).map(|l| launch_value(&l))
            }
            other => panic!("{other}"),
        };
        match got {
            Ok(value) => assert_eq!(value.write(), at(&case, "out").write(), "{line}"),
            Err(error) => assert_eq!(error, text(&case, "error"), "{line}"),
        }
        checked += 1;
    }
    assert!(checked >= 49, "{checked}");
}

#[test]
fn the_search_and_the_smoke_test_are_the_typescripts() {
    assert_eq!(x::search_folders(Some("/made-up/bin::/opt/x"), ':'), ["/made-up/bin", "/opt/x", "/usr/bin", "/bin", "/usr/local/bin"]);
    assert_eq!(x::search_folders(None, ';'), ["/usr/bin", "/bin", "/usr/local/bin"]);
    assert_eq!(x::smoke_args(x::ToolKind::Bwrap), ["--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", "true"]);
    assert_eq!(x::smoke_args(x::ToolKind::SandboxExec), ["-p", "(version 1)(allow default)", "/usr/bin/true"]);
    assert_eq!(x::SMOKE_TIMEOUT_MS, 10_000);
}

#[test]
fn start_hands_the_launch_to_the_spawner_as_it_is() {
    struct Fake;
    impl x::Spawner for Fake {
        type Child = x::Launch;
        fn spawn(&self, launch: &x::Launch) -> x::Launch {
            launch.clone()
        }
    }
    let launch = x::Launch {
        command: "made-up".into(),
        args: vec!["שלום".into()],
        env: vec![("A".into(), "1".into())],
        cwd: "/made-up".into(),
        kind: None,
        reason: None,
        network: true,
        note: String::new(),
        refused_env: Vec::new(),
        refused_dirs: Vec::new(),
    };
    let env = x::SandboxEnv { home: "/made-up".into(), data_root: "/made-up/data".into(), extra_forbidden: None };
    let supervisor = x::ExtensionSandboxSupervisor { runtime: None, env, platform: "linux".into(), parent_env: Vec::new(), electron_exec_path: None };
    assert_eq!(supervisor.start(&Fake, &launch), launch);
}
