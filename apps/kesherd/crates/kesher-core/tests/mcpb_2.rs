//! R195 against the TypeScript's answers (packages/core/src/mcpb-2.identity.test.ts writes `fixtures/mcpb_2.jsonl`).
//! Made-up data, a made-up server list and sealing.

use std::cell::RefCell;

use kesher_core::extension_sandbox::{Env, PlanAsk, SandboxParts, SandboxPlan};
use kesher_core::json::Value;
use kesher_core::mcpb::{default_paths, parse_manifest, McpbPaths};
use kesher_core::mcpb_2::*;
use kesher_core::settings_store::SecretBox;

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

struct Parts;
impl SandboxParts for Parts {
    fn child_env(&self, _from: &[(String, String)], extra: &[(String, String)]) -> Env {
        extra.to_vec()
    }
    fn plan_sandbox(&self, _ask: &PlanAsk) -> Result<SandboxPlan, String> {
        Err("not used".into())
    }
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn paths() -> McpbPaths {
    default_paths("/h", &|parts| parts.join("/"))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// The answer with the folder and the time put as the fixture has them.
fn clean(v: &Value, dir: &str) -> String {
    let out = v.write().replace(&dir.replace('\\', "\\\\"), "{DIR}").replace("\\\\", "/");
    out.replace("2026-01-01T00:00:00.000Z", "{AT}")
}

#[test]
fn the_same_as_the_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-mcpb2-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let shown = dir.to_string_lossy().into_owned();
    let (host, paths) = (Host(RefCell::default()), paths());
    let now = || (0.0, "2026-01-01T00:00:00.000Z".to_string());
    let store = ExtensionStore { dir: dir.clone(), host: &host, seal: &Seal, paths: paths.clone(), platform: "linux".into(), electron: None, sandbox: None, parts: &Parts, roots: &[], now: &now };
    let id = "ext-made-up-kit";
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut manifest = Value::Null;
    let mut seen = 0;
    for line in include_str!("fixtures/mcpb_2.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        seen += 1;
        let (op, input) = (text(&case, "op"), case.get("in").unwrap());
        let out = case.get("out").unwrap();
        let result = match op {
            "files" => {
                let Value::Arr(list) = out else { panic!("no files") };
                for f in list {
                    let Value::Arr(f) = f else { panic!("no file") };
                    files.push((f[0].as_str().unwrap().into(), f[1].as_str().unwrap().into()));
                }
                continue;
            }
            "bundleHash" => {
                assert_eq!(Some(bundle_hash(&files).as_str()), out.as_str());
                continue;
            }
            "idOf" => {
                assert_eq!(Some(id_of(input.as_str().unwrap()).as_str()), out.as_str());
                continue;
            }
            "start" => {
                // The manifest with the platform overrides is the one of the TypeScript test.
                if manifest == Value::Null {
                    let full = r#"{"manifest_version":"0.3","name":"Made Up Kit!","version":"1.0.0","description":"made-up","server":{"type":"node","entry_point":"server/index.js","mcp_config":{"command":"node","args":["${__dirname}/server/index.js","${user_config.folders}","--k=${user_config.key}","${user_config.gone}","${nope}","a${/}b","${}"],"env":{"KEY":"${user_config.key}","EMPTY":"${user_config.gone}","HOME_DIR":"${HOME}/x","PATH":"/bad"},"platform_overrides":{"linux":{"env":{"EXTRA":"${DOCUMENTS}"}},"win32":{"command":"node.exe","args":["w"]}}}}}"#;
                    manifest = parse_manifest(full, "linux").unwrap().to_value();
                }
                let platform = text(input, "platform");
                let values = input.get("values").unwrap();
                let ctx = Context { dir: "/ext/app", values, paths: &paths, sep: "/" };
                let (command, args, env) = start_command(&manifest, &ctx, platform);
                let got = object(vec![
                    ("command", Value::Str(command)),
                    ("args", Value::Arr(args.into_iter().map(Value::Str).collect())),
                    ("env", Value::Obj(env.into_iter().map(|(k, v)| (k, Value::Str(v))).collect())),
                ]);
                assert_eq!(got.write(), out.write(), "{line}");
                continue;
            }
            "expand" => {
                let values = Value::parse(r#"{"a":["1","2"]}"#).unwrap();
                let ctx = Context { dir: "/e", values: &values, paths: &paths, sep: "/" };
                assert_eq!(Some(expand_template(input.as_str().unwrap(), &ctx).as_str()), out.as_str(), "{line}");
                continue;
            }
            "install" => store.install_files(&files, input, None),
            "resolve" => store.resolve(input).map(|mut v| {
                if let Value::Obj(m) = &mut v {
                    for (key, value) in m {
                        if let (true, Value::Obj(env)) = (key == "env", value) {
                            env.retain(|(k, _)| matches!(k.as_str(), "KEY" | "HOME_DIR" | "EXTRA" | "PATH" | "EMPTY"));
                        }
                    }
                }
                v
            }),
            "configure" => store.configure(id, input).map(|(info, errors)| object(vec![("info", info), ("errors", errors)])),
            "approve" => store.approve(id, input.as_str()),
            "network" => store.set_network(id, true),
            "list" => Ok(Value::Arr(store.list())),
            "uninstall" => store.uninstall(id).map(|()| Value::Null),
            "bad" => store.approve("../x", None),
            "noManifest" => store.install_files(&[], &Value::Obj(Vec::new()), None),
            other => panic!("unknown case {other}"),
        };
        let first = match result {
            Ok(value) => ("value", value),
            Err(e) => ("error", Value::Str(e.message)),
        };
        let mut got = vec![first, ("upserts", Value::Arr(host.0.take()))];
        // The TypeScript gives nothing (`undefined`) after an uninstall.
        got.retain(|(k, v)| !(*k == "value" && *v == Value::Null));
        let got = object(got);
        assert_eq!(clean(&got, &shown), out.write(), "{op} at line {seen}");
    }
    assert!(seen > 30);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_bundle_cannot_write_outside_its_folder() {
    let dir = std::env::temp_dir().join(format!("kesher-mcpb2-out-{}", std::process::id()));
    let host = Host(RefCell::default());
    let now = || (0.0, String::new());
    let store = ExtensionStore { dir: dir.clone(), host: &host, seal: &Seal, paths: paths(), platform: "linux".into(), electron: None, sandbox: None, parts: &Parts, roots: &[], now: &now };
    let manifest = r#"{"manifest_version":"0.3","name":"x","version":"1","server":{"type":"node","entry_point":"i.js","mcp_config":{"command":"node"}}}"#;
    let files = [("manifest.json".to_string(), manifest.as_bytes().to_vec()), ("i.js".to_string(), Vec::new()), ("../../out".to_string(), Vec::new())];
    assert!(store.install_files(&files, &Value::Obj(Vec::new()), None).is_err());
    assert!(!dir.exists());
}
