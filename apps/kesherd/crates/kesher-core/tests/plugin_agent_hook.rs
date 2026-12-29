//! `plugin_agent_hook` gives the TypeScript's results: `fixtures/plugin_agent_hook.jsonl` is written and checked by
//! packages/core/src/plugin-agent-hook.identity.test.ts. The folder here is in memory, at `/p`.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::Mutex;

use kesher_core::gate_plan::AskJson;
use kesher_core::json::Value;
use kesher_core::plugin_agent_hook::*;

/// Files by full path (`None`: an empty folder) and links from a path to where it leads.
#[derive(Default)]
struct Fake {
    nodes: BTreeMap<String, Option<String>>,
    links: BTreeMap<String, String>,
    read: RefCell<Vec<String>>,
}

fn fold(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            name => parts.push(name),
        }
    }
    format!("/{}", parts.join("/"))
}

impl Fake {
    fn new(files: &[(&str, String)]) -> Fake {
        let nodes = files.iter().map(|(path, text)| (fold(&format!("/p/{path}")), (!path.ends_with('/')).then(|| text.clone()))).collect();
        Fake { nodes, ..Fake::default() }
    }

    fn is_dir(&self, path: &str) -> bool {
        path == "/p" || self.nodes.get(path) == Some(&None) || self.nodes.keys().any(|k| k.starts_with(&format!("{path}/")))
    }
}

fn missing() -> LookError {
    LookError::Code("ENOENT".into())
}

impl HookFolder for Fake {
    fn resolve(&self, root: &str, path: &str) -> Result<String, LookError> {
        let full = fold(&if path.starts_with('/') { path.to_string() } else { format!("{root}/{path}") });
        let real = self.links.get(&full).unwrap_or(&full);
        if real != root && !real.starts_with(&format!("{root}/")) {
            return Err(LookError::Message(format!("\"{path}\" is outside the project folder. Only files inside {root} can be used.")));
        }
        Ok(full)
    }

    fn realpath(&self, path: &str) -> Result<String, LookError> {
        let real = self.links.get(path).map_or(path, String::as_str);
        (self.nodes.contains_key(real) || self.is_dir(real)).then(|| real.to_string()).ok_or_else(missing)
    }

    fn relative(&self, from: &str, to: &str) -> String {
        to.strip_prefix(from).unwrap_or(to).trim_start_matches('/').to_string()
    }

    fn join(&self, dir: &str, name: &str) -> String {
        format!("{dir}/{name}")
    }

    fn read_dir(&self, dir: &str) -> Result<Vec<Entry>, LookError> {
        if !self.is_dir(dir) {
            return Err(if self.nodes.contains_key(dir) { LookError::Code("ENOTDIR".into()) } else { missing() });
        }
        let prefix = format!("{dir}/");
        let mut names: BTreeMap<&str, Entry> = BTreeMap::new();
        for path in self.nodes.keys().chain(self.links.keys()) {
            let Some(rest) = path.strip_prefix(&prefix) else { continue };
            let name = rest.split('/').next().unwrap_or(rest);
            let full = format!("{prefix}{name}");
            let link = self.links.contains_key(&full);
            let is_dir = !link && self.is_dir(&full);
            names.insert(name, Entry { name: name.to_string(), is_dir, is_file: !link && !is_dir });
        }
        Ok(names.into_values().collect())
    }

    fn stat(&self, path: &str) -> Result<Stat, LookError> {
        let real = self.realpath(path)?;
        let text = self.nodes.get(&real).and_then(Option::as_ref);
        Ok(Stat { is_file: text.is_some(), size: text.map_or(0, |t| t.len() as u64) })
    }

    fn read(&self, path: &str) -> Result<String, LookError> {
        self.read.borrow_mut().push(path.to_string());
        let real = self.realpath(path)?;
        self.nodes.get(&real).cloned().flatten().ok_or_else(missing)
    }
}

/// The model: the answers in turn, the last one again and again; `None` fails.
struct Model {
    answers: Vec<Option<String>>,
    abort_at: usize,
    calls: Mutex<Vec<(String, String)>>,
}

impl AskJson for Model {
    fn ask(&self, system: &str, user: &str, schema: &Value, strict: bool, stop: &AtomicBool) -> Result<String, String> {
        assert_eq!((schema.write().as_str(), strict), (AGENT_HOOK_SCHEMA, false));
        let mut calls = self.calls.lock().unwrap();
        calls.push((system.to_string(), user.to_string()));
        if calls.len() == self.abort_at {
            stop.store(true, SeqCst);
        }
        self.answers[calls.len().min(self.answers.len()) - 1].clone().ok_or_else(|| "model is off".to_string())
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no text {key}"))
}

fn number(v: &Value, key: &str) -> usize {
    v.get(key).and_then(Value::as_f64).unwrap_or_else(|| panic!("no number {key}")) as usize
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {key}"),
    }
}

fn folder(case: &Value) -> Fake {
    let files: Vec<(&str, String)> = items(case, "files")
        .iter()
        .map(|f| {
            let Value::Arr(f) = f else { panic!("a file") };
            let times = f.get(2).and_then(Value::as_f64).map_or(1, |n| n as usize);
            (f[0].as_str().unwrap(), f[1].as_str().unwrap().repeat(times))
        })
        .collect();
    Fake::new(&files)
}

#[test]
fn matches_the_typescript() {
    let mut seen = [0; 4];
    for (at, line) in include_str!("fixtures/plugin_agent_hook.jsonl").lines().enumerate() {
        let case = Value::parse(line).expect("a case");
        match text(&case, "kind") {
            "consts" => {
                seen[0] += 1;
                assert_eq!((number(&case, "steps"), number(&case, "max")), (AGENT_HOOK_STEPS, AGENT_HOOK_LOOK_MAX));
                assert_eq!((text(&case, "schema"), text(&case, "tools")), (AGENT_HOOK_SCHEMA, AGENT_HOOK_TOOLS));
            }
            "hidden" => {
                seen[1] += 1;
                let path = text(&case, "path");
                assert_eq!(Some(&Value::Bool(is_hidden_from_hook(path))), case.get("want"), "{path}");
            }
            "look" => {
                seen[2] += 1;
                let step = case.get("step").unwrap();
                let look = Look { action: text(step, "action"), path: step.get("path").and_then(Value::as_str), query: step.get("query").and_then(Value::as_str) };
                let stop = AtomicBool::new(case.get("aborted") == Some(&Value::Bool(true)));
                assert_eq!(agent_look(&folder(&case), "/p", look, &stop), text(&case, "want"), "line {}", at + 1);
            }
            "ask" => {
                seen[3] += 1;
                let model = Model {
                    answers: items(&case, "answers").iter().map(|a| a.as_str().map(str::to_string)).collect(),
                    abort_at: number(&case, "abortAt"),
                    calls: Mutex::default(),
                };
                let stop = AtomicBool::new(false);
                let folder = folder(&case);
                let got = ask_agent_hook(&AgentHook { ask: &model, folder: &folder, system: "You check a step.", user: text(&case, "user"), root: "/p", stop: &stop });
                let want = match case.get("error") {
                    Some(e) => Err(e.as_str().unwrap().to_string()),
                    None => Ok(text(&case, "want").to_string()),
                };
                assert_eq!(got, want, "line {}", at + 1);
                let calls = model.calls.into_inner().unwrap();
                assert!(calls.iter().all(|c| c.0 == text(&case, "system")), "line {}", at + 1);
                let users: Vec<Value> = calls.into_iter().map(|c| Value::text(c.1)).collect();
                assert_eq!(users, items(&case, "calls"), "line {}", at + 1);
            }
            other => panic!("kind {other}"),
        }
    }
    assert!(seen.iter().all(|n| *n > 0), "{seen:?}");
}

/// Links need rights on Windows, so the TypeScript's fixture has none.
#[test]
fn a_link_is_judged_by_where_it_leads_and_is_not_searched() {
    let mut fake = Fake::new(&[(".env", "TODO=sk-made-up".into()), ("src/a.ts", "// TODO".into())]);
    fake.links.insert("/p/notes.txt".into(), "/p/.env".into());
    fake.links.insert("/p/out.txt".into(), "/elsewhere/x".into());
    let stop = AtomicBool::new(false);
    let look = |action, path| agent_look(&fake, "/p", Look { action, path: Some(path), query: Some("todo") }, &stop);
    assert_eq!(look("read", "notes.txt"), "That file is not shown to hooks.");
    assert!(look("read", "out.txt").contains("outside"));
    assert!(fake.read.borrow().is_empty(), "nothing refused was opened");
    assert_eq!(look("search", "."), "src/a.ts:1: // TODO");
    assert_eq!(*fake.read.borrow(), ["/p/src/a.ts"]);
}
