//! `capability_gateway` gives what packages/core/src/capability-gateway.ts gives. The steps are minted again here, in
//! a folder of this run.

use std::path::Path;

use kesher_base::json::Value;
use kesher_core::capability_gateway::*;

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or(&Value::Null)
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    get(v, key).as_str().unwrap_or("")
}

fn list(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::text).collect())
}

fn nonce(text: &str) -> [u8; 16] {
    let abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let (mut out, mut bits, mut have, mut n) = ([0; 16], 0u32, 0, 0);
    for c in text.chars() {
        bits = (bits << 6) | abc.find(c).unwrap() as u32;
        have += 6;
        if have >= 8 && n < 16 {
            have -= 8;
            out[n] = (bits >> have) as u8;
            n += 1;
        }
    }
    out
}

const NOW: f64 = 1_800_000_000_000.0;

#[test]
fn same_as_typescript() {
    let dir = std::env::temp_dir().join(format!("capability-gateway-{}", std::process::id()));
    let ws = dir.join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(dir.join("secret"), "x").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&dir, ws.join("out")).unwrap();
    // A junction: the same escape on Windows, made without the right to create symlinks.
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(ws.join("out")).arg(&dir).status().unwrap().success());
    let root = ws.to_str().unwrap().to_string();
    let minter = CapabilityMinter::from_seed(&[7; 32]).unwrap();
    let mut gateway = CapabilityGateway::new(&minter.public_key, &Disk, Some(root.clone()), None, Vec::new()).unwrap();
    let mint = |m: &CapabilityMinter, args: Option<&Value>, root: &str, at: f64| {
        m.mint("read", args, root, at, CAPABILITY_TTL_MS, [1; 16]).unwrap().0
    };
    let object = |path: &str| Value::Obj(vec![("path".into(), Value::text(path))]);
    let good = mint(&minter, Some(&object("a")), &root, NOW);
    for (n, line) in include_str!("fixtures/capability_gateway.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let expected = get(&case, "expected");
        let got = match text(&case, "op") {
            "ttl" => Value::number(CAPABILITY_TTL_MS),
            "json" => {
                let value = get(&case, "value");
                // `args ?? {}`: null hashes as no arguments.
                list(vec![canonical_json(value), args_hash(Some(value))])
            }
            "paths" => {
                let args = get(&case, "args");
                Value::Arr(vec![list(path_arguments(args, &[])), list(path_arguments(args, &["url".into()]))])
            }
            "mint" => {
                let now = get(&case, "now").as_f64().unwrap();
                let made = minter.mint(text(&case, "tool"), case.get("args"), text(&case, "root"), now, CAPABILITY_TTL_MS, nonce(text(&case, "nonce")));
                Value::Obj(match made {
                    Ok((token, _)) => vec![
                        ("token".into(), Value::text(token)),
                        ("publicKey".into(), Value::text(minter.public_key.clone())),
                    ],
                    Err(e) => vec![("error".into(), Value::text(e))],
                })
            }
            "step" => {
                let empty = Value::Obj(Vec::new());
                let token = match text(&case, "made") {
                    "short" => "abc".into(),
                    "three" => format!("{good}.x"),
                    "chars" => format!("a+.{}", good.split('.').nth(1).unwrap()),
                    "long" => "a".repeat(8193),
                    "signature" => format!("{}.AAAA", good.split('.').next().unwrap()),
                    "stranger" => mint(&CapabilityMinter::from_seed(&[8; 32]).unwrap(), Some(&empty), &root, NOW),
                    "expired" => mint(&minter, Some(&empty), &root, NOW - CAPABILITY_TTL_MS - 1.0),
                    "root" => mint(&minter, Some(&empty), dir.to_str().unwrap(), NOW),
                    "dots" => mint(&minter, Some(&object("../secret")), &root, NOW),
                    "link" => mint(&minter, Some(&object("out/secret")), &root, NOW),
                    "url" => mint(&minter, Some(&object("file:///etc/passwd")), &root, NOW),
                    _ => good.clone(),
                };
                let result = gateway.authorize(&token, text(&case, "tool"), case.get("args"), &|| NOW);
                let (reason, detail) = match result {
                    Ok(_) => ("ok", None),
                    Err(r) => (r.reason, r.detail.filter(|_| r.reason == "tool-mismatch")),
                };
                assert_eq!(detail.map_or(Value::Null, Value::text).write(), get(&case, "detail").write(), "case {n}");
                Value::text(reason)
            }
            other => panic!("unknown op {other}"),
        };
        assert_eq!(got.write(), expected.write(), "case {n}: {line}");
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_saved_nonce_stays_spent() {
    let dir = std::env::temp_dir().join(format!("capability-nonces-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (key_file, nonce_file) = (dir.join("key"), dir.join("nonces"));
    let minter = CapabilityMinter::from_file(&Disk, &key_file).unwrap();
    assert_eq!(CapabilityMinter::from_file(&Disk, &key_file).unwrap().public_key, minter.public_key);
    let root = dir.to_str().unwrap();
    let token = minter.mint("t", None, root, NOW, CAPABILITY_TTL_MS, random().unwrap()).unwrap().0;
    let gateway = |file: &Path| CapabilityGateway::new(&minter.public_key, &Disk, None, Some(file), Vec::new()).unwrap().authorize(&token, "t", None, &|| NOW).map_err(|r| r.reason);
    assert!(gateway(&nonce_file).is_ok());
    assert_eq!(gateway(&nonce_file).unwrap_err(), "replayed");
    assert_eq!(gateway(&dir.join("none/nonces")).unwrap_err(), "store-error");
    std::fs::remove_dir_all(&dir).unwrap();
}
