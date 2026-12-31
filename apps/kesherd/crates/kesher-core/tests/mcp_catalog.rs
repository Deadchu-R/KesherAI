//! R178: the preset catalog, the cache key, the runtime downloads and `GET /api/mcp` against the TypeScript's answers
//! (packages/core/src/mcp-catalog.identity.test.ts writes `fixtures/mcp_catalog.jsonl`), and the runtimes' install with
//! a made-up network. Made-up data only.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use kesher_core::json::Value;
use kesher_core::mcp::catalog::{self, SignedIn};
use kesher_core::mcp::runtimes::{node_download, uv_asset, Download, Fetch, Runtimes};
use kesher_core::mcp::{self, Caller, Manager, SignIns};

struct None_;
impl SignIns for None_ {}

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-mcpcat-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap()
}

fn arr(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => panic!("not a list"),
    }
}

#[test]
fn the_same_as_the_typescript() {
    let mut seen = 0;
    for line in include_str!("fixtures/mcp_catalog.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        seen += 1;
        let out = case.get("out");
        match text(&case, "kind") {
            "presets" => assert_eq!(catalog::presets("{UNITY_RELAY}").write(), out.unwrap().write()),
            "relay" => {
                let platform = text(&case, "platform");
                let home = if platform == "win32" { "C:\\Users\\a" } else { "/home/a" };
                assert_eq!(catalog::unity_relay(platform, text(&case, "arch"), home), text(&case, "out"));
            }
            "key" => {
                let server = case.get("server").unwrap();
                assert_eq!(catalog::config_key(server), text(&case, "key"));
                assert_eq!(Some(&Value::Bool(catalog::is_lazy(server))), case.get("lazy"));
            }
            "download" => {
                let (platform, arch) = (text(&case, "platform"), text(&case, "arch"));
                let node = node_download(case.get("index").unwrap(), platform, arch).map_or(Value::Null, |d| {
                    Value::Obj([("url", d.url), ("file", d.file), ("version", d.version)].map(|(k, v)| (k.to_string(), Value::Str(v))).to_vec())
                });
                assert_eq!(node.write(), case.get("node").unwrap().write(), "{platform} {arch}");
                let assets = arr(case.get("assets"));
                let uv = uv_asset(&assets, platform, arch).and_then(|a| a.get("name")).cloned().unwrap_or(Value::Null);
                assert_eq!(Some(&uv), case.get("uv"), "{platform} {arch}");
            }
            "list" => {
                let dir = folder("list");
                let saved = Value::Obj(vec![("servers".to_string(), case.get("servers").unwrap().clone())]);
                std::fs::write(dir.join("mcp.json"), saved.write()).unwrap();
                let manager = Manager::open(&dir, Arc::new(None_));
                let listed = Value::Arr(catalog::list(&manager, &|_| SignedIn::default()));
                assert_eq!(listed.write(), out.unwrap().write());
                let (status, body) = mcp::handle(&manager, Caller::default(), "GET", "/api/mcp", &Value::Null, &[]).unwrap();
                assert_eq!(status, 200);
                assert_eq!(arr(body.get("servers")).len(), arr(out).len());
                assert!(!body.write().contains("made-up"), "a secret is shown");
                std::fs::remove_dir_all(dir).unwrap();
            }
            other => panic!("unknown case {other}"),
        }
    }
    assert!(seen > 10);
}

#[test]
fn the_cache_keeps_only_lazy_servers_that_did_not_change() {
    let dir = folder("cache");
    let server = Value::parse(r#"{"id":"b","transport":"stdio","command":"x","managed":{"kind":"plugin","id":"p"}}"#).unwrap();
    let changed = Value::parse(r#"{"id":"b","transport":"stdio","command":"y","managed":{"kind":"plugin","id":"p"}}"#).unwrap();
    let entry = Value::parse(&format!(r#"{{"key":"{}","tools":[]}}"#, catalog::config_key(&server))).unwrap();
    let mut cache = vec![("b".to_string(), entry.clone()), ("gone".to_string(), entry)];
    catalog::save_cache(&dir, &mut cache, std::slice::from_ref(&server));
    let back = catalog::load_cache(&dir);
    assert_eq!(back.len(), 1);
    assert!(catalog::cached(&back, &server).is_some());
    assert!(catalog::cached(&back, &changed).is_none());
    std::fs::remove_dir_all(dir).unwrap();
}

struct Made(u16);
impl Fetch for Made {
    fn json(&self, _url: &str) -> Result<(u16, Value), String> {
        Ok((self.0, Value::parse(r#"[{"version":"v1.0.0","lts":"A","files":["linux-x64"]}]"#).unwrap()))
    }
    fn fetch_and_extract(&self, d: &Download, label: &str, archive: &Path, folder: &Path) -> Result<(), String> {
        assert_eq!(label, "Node.js v1.0.0 (for MCP servers)");
        assert_eq!(archive.file_name().unwrap().to_str().unwrap(), d.file);
        std::fs::create_dir_all(folder.join("n/bin")).unwrap();
        std::fs::write(folder.join("n/bin/npx"), "").unwrap();
        Ok(())
    }
}

#[test]
fn installs_and_puts_the_runtime_first_on_the_path() {
    let dir = folder("runtimes");
    let runtimes = Runtimes::new(&dir);
    assert_eq!(runtimes.install("node", "linux", "x64", &Made(500)).unwrap_err(), "nodejs.org answered 500.");
    assert!(runtimes.status().write().contains("nodejs.org answered 500."));
    assert!(runtimes.install("..", "linux", "x64", &Made(200)).is_err());
    runtimes.install("node", "linux", "x64", &Made(200)).unwrap();
    assert_eq!(runtimes.status().write(), r#"{"node":{"installed":true,"busy":false},"uv":{"installed":false,"busy":false}}"#);
    let env = runtimes.env(&[("Path".to_string(), "/usr/bin".to_string())]);
    let sep = if cfg!(windows) { ";" } else { ":" };
    assert_eq!(env, vec![("Path".to_string(), format!("{}{sep}/usr/bin", dir.join("node").join("n").join("bin").display()))]);
    std::fs::remove_dir_all(dir).unwrap();
}
