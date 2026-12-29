//! The plugin sandbox tool and plan give what the TypeScript gives
//! (packages/core/src/plugin-sandbox-tool.identity.test.ts).

use kesher_core::json::Value;
use kesher_core::plugin_sandbox_tool as t;

const FIXTURE: &str = include_str!("fixtures/plugin_sandbox_tool.jsonl");

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn string(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    list(v, key).iter().map(|s| s.as_str().expect("text").to_string()).collect()
}

fn texts(all: Vec<String>) -> Value {
    Value::Arr(all.into_iter().map(Value::Str).collect())
}

fn env(v: &Value) -> t::SandboxEnv {
    t::SandboxEnv { home: string(v, "home"), data_root: string(v, "dataRoot"), extra_forbidden: strings(v, "extraForbidden") }
}

struct Deps<'a>(&'a Value);

impl Deps<'_> {
    fn items(&self, key: &str) -> Result<Vec<Value>, String> {
        match self.0.get(key) {
            Some(Value::Str(e)) => Err(e.clone()),
            _ => Ok(list(self.0, key).to_vec()),
        }
    }
}

impl t::PluginSandboxDeps for Deps<'_> {
    fn plugins(&self) -> Result<Vec<Value>, String> {
        self.items("plugins")
    }
    fn extensions(&self) -> Result<Vec<Value>, String> {
        self.items("extensions")
    }
    fn status(&self) -> Result<Option<Value>, String> {
        match self.0.get("status") {
            Some(Value::Str(e)) => Err(e.clone()),
            v => Ok(v.filter(|v| **v != Value::Null).cloned()),
        }
    }
    fn now(&self) -> f64 {
        self.0.get("now").and_then(Value::as_f64).expect("now")
    }
}

fn plan(v: &Value) -> Value {
    let tool = v.get("tool").map(|x| t::SandboxTool { kind: string(x, "kind"), path: string(x, "path") });
    let p = v.get("policy").expect("policy");
    let policy = t::SandboxPolicy {
        read_dirs: list(p, "readDirs").to_vec(),
        write_dirs: list(p, "writeDirs").to_vec(),
        network: p.get("network").cloned(),
        cwd: p.get("cwd").cloned(),
        trusted: strings(p, "trusted"),
    };
    let (platform, command, args) = (string(v, "platform"), string(v, "command"), strings(v, "args"));
    let env = env(v.get("env").expect("env"));
    let input = t::PlanInput { platform: &platform, tool: tool.as_ref(), enabled: v.get("enabled") == Some(&Value::Bool(true)), policy: &policy, env: &env, command: &command, args: &args };
    match t::plan_sandbox(input) {
        Ok(plan) => plan.to_value(),
        Err(e) => Value::Obj(vec![("error".to_string(), Value::Str(e.to_string()))]),
    }
}

#[test]
fn the_plugin_sandbox_matches_the_typescript() {
    let mut checked = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "text" => Value::Str(t::plugin_sandbox_text(input.get("status"), list(input, "plugins"), list(input, "extensions"))),
            "tool" => Value::Arr(t::plugin_sandbox_tools()),
            "run" => t::run_plugin_sandbox_status(&Deps(input)),
            "forbidden" => texts(t::forbidden_paths(&env(input))),
            "check" => {
                let (ok, refused) = t::check_dirs(list(input, "dirs"), &env(input.get("env").expect("env")), &strings(input, "trusted"));
                let refused = Value::Arr(refused.iter().map(t::RefusedDir::to_value).collect());
                Value::Obj(vec![("ok".to_string(), texts(ok)), ("refused".to_string(), refused)])
            }
            "plan" => plan(input),
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert_eq!(checked, 50);
}
