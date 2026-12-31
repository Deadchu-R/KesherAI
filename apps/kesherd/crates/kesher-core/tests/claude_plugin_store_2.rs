//! R184 against the TypeScript's answers (packages/core/src/claude-plugin-store-2.identity.test.ts writes
//! `fixtures/claude_plugin_store_2.jsonl`). A made-up git, server list and sealing; no network.

use std::cell::{Cell, RefCell};
use std::path::Path;

use kesher_core::claude_plugin_store::{GitRun, PluginError};
use kesher_core::claude_plugin_store_2::*;
use kesher_core::json::Value;
use kesher_core::mcpb_2::ExtensionHost;
use kesher_core::settings_store::SecretBox;

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

#[derive(Default)]
struct Host(RefCell<Vec<Value>>);
impl ExtensionHost for Host {
    fn upsert(&self, config: &Value) -> Result<(), String> {
        self.0.borrow_mut().push(config.clone());
        Ok(())
    }
    fn remove(&self, id: &str) -> Result<(), String> {
        self.0.borrow_mut().push(object(vec![("removed", Value::text(id))]));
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

struct Git {
    repos: RefCell<Value>,
    head: RefCell<String>,
}

impl GitRun for Git {
    fn run(&self, args: &[&str], cwd: Option<&Path>) -> Result<String, PluginError> {
        let write = |to: &Path, url: &str| {
            let repos = self.repos.borrow();
            let repo = repos.get(url).ok_or_else(|| PluginError("git failed: no such repository".into()))?;
            *self.head.borrow_mut() = repo.get("commit").and_then(Value::as_str).unwrap().to_string();
            let Some(Value::Obj(files)) = repo.get("files") else { panic!("no files") };
            for (rel, text) in files {
                let path = rel.split('/').fold(to.to_path_buf(), |p, part| p.join(part));
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, text.as_str().unwrap()).unwrap();
            }
            Ok::<(), PluginError>(())
        };
        match args[0] {
            "clone" => write(Path::new(args[args.len() - 1]), args[args.len() - 2])?,
            "fetch" => write(cwd.unwrap(), args[args.len() - 2])?,
            "rev-parse" => return Ok(format!("{}\n", self.head.borrow())),
            _ => {}
        }
        Ok(String::new())
    }
}

/// The answer with the folder and the times put as the fixture has them.
fn clean(v: &Value, dir: &str) -> String {
    let mut out = v.write().replace(&dir.replace('\\', "\\\\"), "{DIR}").replace("\\\\", "/");
    out = out.replace("2026-01-01T00:00:00.000Z", "{AT}");
    out
}

#[test]
fn the_same_as_the_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-cps2-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("base").join("commands")).unwrap();
    std::fs::write(dir.join("base").join("commands").join("base.md"), "Base").unwrap();
    let shown = dir.to_string_lossy().into_owned();
    let folder = dir.join("store");

    let cases: Vec<Value> = include_str!("fixtures/claude_plugin_store_2.jsonl").lines().map(|l| Value::parse(l).unwrap()).collect();
    let out_of = |op: &str| cases.iter().find(|c| c.get("op").and_then(Value::as_str) == Some(op)).unwrap().get("out").unwrap().clone();
    let (repos, url_market) = (out_of("repos"), out_of("urlMarket"));
    let host = Host::default();
    let git = Git { repos: RefCell::new(repos), head: RefCell::default() };
    let fetch = |_: &str| Ok((200, url_market.as_str().unwrap().to_string()));
    let now = || "2026-01-01T00:00:00.000Z".to_string();
    let outside = || Outside { host: &host, git: &git, fetch: &fetch, seal: &Seal, sandbox: None, now: &now };
    let mut store = ClaudePluginStore::open(&folder, outside());

    let seen = Cell::new(0);
    for case in &cases {
        let op = case.get("op").and_then(Value::as_str).unwrap();
        let input = case.get("in").unwrap();
        let out = case.get("out").unwrap();
        let text = |v: &Value| v.as_str().unwrap().to_string();
        let pair = || (text(&items(input)[0]), items(input)[1].clone());
        let done = |r: Result<(), String>| r.map(|()| None);
        let some = |r: Result<Value, String>| r.map(Some);
        let list = |v: Vec<Value>| Ok(Some(Value::Arr(v)));
        seen.set(seen.get() + 1);
        let result: Result<Option<Value>, String> = match op {
            "repos" | "urlMarket" => continue,
            "hooksHash" => {
                assert_eq!(hooks_hash(items(input)), text(out), "{}", input.write());
                continue;
            }
            "mcpHash" => {
                assert_eq!(mcp_hash(input), text(out), "{}", input.write());
                continue;
            }
            "fill" => {
                let values = Value::parse(r#"{"a":"safe/x y","b":"; rm","l":["1","2"]}"#).unwrap();
                let raw = input.get("raw") == Some(&Value::Bool(true));
                assert_eq!(fill_user_config(&text(input.get("text").unwrap()), &values, raw), text(out));
                continue;
            }
            "mcpId" => {
                assert_eq!(plugin_mcp_id(&text(&items(input)[0]), &text(&items(input)[1])), text(out));
                continue;
            }
            "installFolder" => some(store.install_folder(&dir.join(text(input)).to_string_lossy())),
            "installGit" => some(store.install_git(&pair().0, &pair().1)),
            "hookCommands" => list(store.hook_commands()),
            "resolve" => {
                let transport = if text(input) == "kit:web" { "http" } else { "stdio" };
                let config = format!(r#"{{"id":"i","name":"n","transport":"{transport}","command":"plugin","args":[],"env":{{}},"enabled":true,"managed":{{"kind":"plugin","id":"{}"}}}}"#, text(input));
                some(store.resolve(&Value::parse(&config).unwrap()))
            }
            "approveHooks" => done(store.approve_hooks(&pair().0, &text(&pair().1))),
            "approveMcp" => done(store.approve_mcp(&pair().0, &text(&pair().1))),
            "configure" => some(store.configure(&pair().0, &pair().1)),
            "addMarketplace" => some(store.add_marketplace(&if text(input) == "made/market" { " made/market ".to_string() } else { text(input) })),
            "marketplaces" => list(store.marketplaces()),
            "setSkipped" => done(store.set_skipped(&pair().0, pair().1.as_str())),
            "installFromMarketplace" => some(store.install_from_marketplace(&pair().0, &text(&pair().1))),
            "update" => store.update(&text(input)),
            "setPinned" => done(store.set_pinned(&pair().0, pair().1 == Value::Bool(true))),
            "setNetwork" => done(store.set_network(&pair().0, true)),
            "setEnabled" => done(store.set_enabled(&pair().0, false)),
            "revokeHooks" => done(store.revoke_hooks(&text(input))),
            "revokeMcp" => done(store.revoke_mcp(&text(input))),
            "list" => list(store.list()),
            "skillRoots" => list(store.skill_roots()),
            "commands" => list(store.commands()),
            "agents" => list(store.agents()),
            "removeMarketplace" => done(store.remove_marketplace(&text(input))),
            "uninstall" => done(store.uninstall(&text(input))),
            "state" => Ok(Value::parse(&std::fs::read_to_string(folder.join("state.json")).unwrap())),
            "reopened" => list(ClaudePluginStore::open(&folder, outside()).list()),
            other => panic!("unknown case {other}"),
        };
        let mut got = match result {
            Ok(Some(value)) => vec![("value", value)],
            Ok(None) => Vec::new(),
            Err(e) => vec![("error", Value::Str(e))],
        };
        got.push(("calls", Value::Arr(host.0.take())));
        assert_eq!(clean(&object(got), &shown), out.write(), "{op} at line {}", seen.get());
    }
    assert!(seen.get() > 40);
    std::fs::remove_dir_all(dir).unwrap();
}
