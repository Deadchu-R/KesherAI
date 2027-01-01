//! `/api/extensions…` against the TypeScript's answers (tools/identity/fixtures/extension-routes.ts writes
//! `fixtures/extension_routes.jsonl`), over made-up bundles in a temporary folder. Nothing is started.

use std::cell::RefCell;

use kesher_core::extension_routes::{handle, MAX_UPLOAD};
use kesher_core::extension_sandbox::{Env, PlanAsk, SandboxParts, SandboxPlan};
use kesher_core::json::Value;
use kesher_core::mcp::Caller;
use kesher_core::mcpb::default_paths;
use kesher_core::mcpb_2::{ExtensionHost, ExtensionStore};
use kesher_core::settings_store::SecretBox;

/// The server list: what was done to it.
#[derive(Default)]
struct Servers(RefCell<Vec<Value>>);
impl ExtensionHost for Servers {
    fn upsert(&self, config: &Value) -> Result<(), String> {
        self.0.borrow_mut().push(config.clone());
        Ok(())
    }
    fn remove(&self, id: &str) -> Result<(), String> {
        self.0.borrow_mut().push(Value::Obj(vec![("removed".into(), Value::text(id))]));
        Ok(())
    }
}

struct Seal;
impl SecretBox for Seal {
    fn seal(&self, text: &str) -> Option<String> {
        (!text.contains("unsealable")).then(|| format!("sealed:{text}"))
    }
    fn unseal(&self, sealed: &str) -> Option<String> {
        sealed.strip_prefix("sealed:").map(str::to_string)
    }
}

struct Parts;
impl SandboxParts for Parts {
    fn child_env(&self, _from: &[(String, String)], extra: &[(String, String)]) -> Env {
        extra.to_vec()
    }
    fn plan_sandbox(&self, _ask: &PlanAsk) -> Result<SandboxPlan, String> {
        Err("not used".into())
    }
}

#[test]
fn the_same_as_the_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-extension-routes-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let now = || (0.0, "2026-01-01T00:00:00.000Z".to_string());
    let servers = Servers::default();
    let store = ExtensionStore { dir: dir.clone(), host: &servers, seal: &Seal, paths: default_paths("/h", &|p| p.join("/")), platform: "linux".into(), electron: None, sandbox: None, parts: &Parts, roots: &[], now: &now };
    let started = RefCell::new(Vec::new());
    let connect = |id: &str| started.borrow_mut().push(Value::text(id));

    let mut cases = include_str!("fixtures/extension_routes.jsonl").lines().map(|l| Value::parse(l).unwrap());
    let Some(Value::Obj(files)) = cases.next().unwrap().get("files").cloned() else { panic!("no files") };
    let bytes = |name: &str| -> Vec<u8> {
        if name == "big" {
            return vec![0; MAX_UPLOAD + 1];
        }
        let Some((_, Value::Arr(data))) = files.iter().find(|(k, _)| k == name) else { panic!("no file {name}") };
        data.iter().map(|b| b.write().parse().unwrap()).collect()
    };

    let mut run_hash = String::new();
    let mut seen = 0;
    for case in cases {
        let text = |key: &str| case.get(key).and_then(Value::as_str).unwrap();
        let local = case.get("local") == Some(&Value::Bool(true));
        let body = Value::parse(&case.get("body").unwrap().write().replace("{HASH}", &run_hash)).unwrap();
        let file = case.get("file").and_then(Value::as_str).map(bytes);
        let (status, out) = handle(&store, &connect, Caller { local, paired: !local }, text("method"), text("url"), &body, file.as_deref())
            .unwrap_or_else(|| panic!("{} {} is not served", text("method"), text("url")));
        if let Some(hash) = out.get("extension").and_then(|e| e.get("runHash")).and_then(Value::as_str) {
            run_hash = hash.to_string();
        }
        let at = format!("case {seen}: {} {} {} {}", text("method"), text("url"), case.get("body").unwrap().write(), case.get("file").unwrap().write());
        let got = out.write().replace("2026-01-01T00:00:00.000Z", "{AT}");
        assert_eq!((status.to_string(), got), (case.get("status").unwrap().write(), case.get("out").unwrap().write()), "{at}");
        assert_eq!(Value::Arr(servers.0.take()).write(), case.get("upserts").unwrap().write(), "{at}");
        assert_eq!(Value::Arr(started.take()).write(), case.get("started").unwrap().write(), "{at}");
        seen += 1;
    }
    assert!(seen > 40);
    let anyone = Caller { local: false, paired: false };
    assert!(handle(&store, &connect, anyone, "GET", "/api/extensions/sync", &Value::Null, None).is_none());
    let _ = std::fs::remove_dir_all(&dir);
}
