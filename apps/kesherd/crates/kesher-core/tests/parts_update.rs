//! parts_update.rs against the TypeScript (packages/core/src/parts-update.identity.test.ts writes the fixture). Every folder
//! made here is a made-up tree under the system temp folder, removed at the end.

mod golden;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::parts_update::*;

struct Temp(PathBuf);

impl Temp {
    fn new(tag: &str) -> Temp {
        let p = std::env::temp_dir().join(format!("kesher-parts-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        Temp(p)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn strings(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

fn put_pointer(dir: &Path, text: &str) {
    fs::create_dir_all(parts_root(dir)).unwrap();
    fs::write(pointer_file(dir), text).unwrap();
}

#[test]
fn same_as_typescript() {
    let cases = golden::cases("parts_update");
    assert!(cases.len() > 30);
    let temp = Temp::new("golden");
    for (n, (_, case)) in cases.iter().enumerate() {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let dir = temp.0.join(n.to_string());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "partDir" => Value::text(part_dir(input.get("name").and_then(Value::as_str).unwrap(), input.get("sha256").and_then(Value::as_str).unwrap())),
            "cleanSet" => clean_set(input).map_or(Value::Null, |s| set_only(&s)),
            "readPointer" => {
                put_pointer(&dir, input.as_str().unwrap());
                read_pointer(&dir).map_or(Value::Null, |p| pointer_value(&p))
            }
            "writePointer" => {
                let p = parse_pointer(&input.write()).expect("a pointer");
                write_pointer(&dir, &p).unwrap();
                Value::text(fs::read_to_string(pointer_file(&dir)).unwrap())
            }
            "pruneParts" => {
                let c = input;
                let pointer = c.get("pointer").unwrap();
                put_pointer(&dir, &pointer.as_str().map_or_else(|| pointer.write(), str::to_string));
                let Some(Value::Arr(names)) = c.get("names") else { panic!("names") };
                for name in names.iter().filter_map(Value::as_str) {
                    let path = parts_root(&dir).join(name);
                    if name.contains('.') {
                        fs::write(path, "x").unwrap();
                    } else {
                        fs::create_dir_all(path.join("inner")).unwrap();
                    }
                }
                let gone = prune_parts(&dir);
                let mut left: Vec<String> = fs::read_dir(parts_root(&dir)).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
                left.sort();
                Value::Obj(vec![("gone".into(), strings(&gone)), ("left".into(), strings(&left))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), out.write(), "case {n}: {}", case.write());
    }
}

/// `cleanSet` returns a set without `previous`: the pointer's value minus that member.
fn set_only(s: &PartsSet) -> Value {
    let Value::Obj(mut m) = pointer_value(&PartsPointer { set: s.clone(), previous: None, trial: None }) else { unreachable!() };
    m.retain(|(k, _)| k != "previous");
    Value::Obj(m)
}

#[test]
fn prune_stays_inside_the_parts_folder() {
    let temp = Temp::new("prune");
    let data = temp.0.join("data");
    let outside = temp.0.join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("precious.txt"), "keep").unwrap();
    fs::write(data.join("..").join("sibling.txt"), "keep").unwrap_or(());
    put_pointer(&data, "{}");
    fs::create_dir_all(parts_root(&data).join("staging-x")).unwrap();
    fs::write(parts_root(&data).join("staging-x").join("f"), "x").unwrap();
    assert_eq!(prune_parts(&data), vec!["staging-x".to_string()]);
    assert!(outside.join("precious.txt").exists());
    assert!(pointer_file(&data).exists());
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = !0u32;
    for b in data {
        crc ^= *b as u32;
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

/// A zip of stored (uncompressed) files.
fn stored_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
    let (mut out, mut central) = (Vec::new(), Vec::new());
    for (name, data) in files {
        let at = out.len() as u32;
        let (crc, len, nlen) = (crc32(data), data.len() as u32, name.len() as u16);
        for (buf, local) in [(&mut out, true), (&mut central, false)] {
            buf.extend_from_slice(if local { &[0x50, 0x4b, 3, 4] } else { &[0x50, 0x4b, 1, 2] });
            if !local {
                buf.extend_from_slice(&20u16.to_le_bytes());
            }
            buf.extend_from_slice(&20u16.to_le_bytes());
            buf.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
            buf.extend_from_slice(&crc.to_le_bytes());
            buf.extend_from_slice(&len.to_le_bytes());
            buf.extend_from_slice(&len.to_le_bytes());
            buf.extend_from_slice(&nlen.to_le_bytes());
            buf.extend_from_slice(&[0, 0]);
            if !local {
                buf.extend_from_slice(&[0u8; 10]);
                buf.extend_from_slice(&at.to_le_bytes());
            }
            buf.extend_from_slice(name.as_bytes());
            if local {
                buf.extend_from_slice(data);
            }
        }
    }
    let start = out.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&[0x50, 0x4b, 5, 6, 0, 0, 0, 0]);
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&start.to_le_bytes());
    out.extend_from_slice(&[0, 0]);
    out
}

#[test]
fn unpack_makes_a_complete_folder_and_keeps_it() {
    let temp = Temp::new("unpack");
    let sha = "ab".repeat(32);
    let part = ManifestPart { name: "core".into(), file: "core-1.zip".into(), sha256: sha.clone() };
    let zip = stored_zip(&[("index.js", b"console.log(1)"), ("lib/a.js", b"a")]);
    let name = unpack_part(&temp.0, &part, &zip).unwrap();
    assert_eq!(name, "core-abababababab");
    let dir = parts_root(&temp.0).join(&name);
    assert_eq!(fs::read(dir.join("lib").join("a.js")).unwrap(), b"a");
    assert_eq!(fs::read_to_string(dir.join(".complete")).unwrap(), sha);
    // The same zip again: the folder is kept (even with bytes that would not unpack).
    assert_eq!(unpack_part(&temp.0, &part, b"not a zip").unwrap(), name);
    let left: Vec<_> = fs::read_dir(parts_root(&temp.0)).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
    assert_eq!(left, vec![name]);
    let other = ManifestPart { name: "ui".into(), file: "ui-1.zip".into(), sha256: "cd".repeat(32) };
    assert!(unpack_part(&temp.0, &other, b"not a zip").is_err());
    assert!(!parts_root(&temp.0).join("ui-cdcdcdcdcdcd").exists());
}

#[test]
fn the_switch_is_off_by_default() {
    assert!(!enabled_for(None));
    assert!(!enabled_for(Some("")));
    assert!(!enabled_for(Some("true")));
    assert!(enabled_for(Some("1")));
}

#[test]
fn download_folder_and_versions() {
    let data = Path::new("data");
    assert_eq!(parts_download_dir(data, None), Path::new("data").join("parts").join("downloads"));
    assert_eq!(parts_download_dir(data, Some(Path::new("D:/i"))), Path::new("D:/i").join("kesher-parts"));
    assert!(compare_versions("v0.6.700", "0.6.698") > 0);
    assert_eq!(compare_versions("1.0", "1.0.0"), 0);
}

#[test]
fn updater_reads_the_last_result() {
    let temp = Temp::new("updater");
    let deps = |active: &str| PartsUpdaterDeps { data_dir: temp.0.clone(), shell_version: "0.6.690".into(), active_version: Some(active.into()) };
    // Parts older than the shell are not live.
    assert!(!PartsUpdater::new(deps("0.6.600")).state().from_parts);
    fs::create_dir_all(parts_root(&temp.0)).unwrap();
    fs::write(last_json(&temp.0), r#"{"version":"0.6.700","parts":["core"],"bytes":5,"at":"t","ok":true,"pending":true}"#).unwrap();
    let mut u = PartsUpdater::new(deps("0.6.699"));
    u.load();
    let s = u.state();
    assert_eq!((s.phase, s.fallback, s.last), ("failed", true, Some(("0.6.700".to_string(), false))));
    assert_eq!(s.error.as_deref(), Some("version 0.6.700 did not start; the previous version runs again"));
    assert_eq!(fs::read_to_string(last_json(&temp.0)).unwrap(), r#"{"version":"0.6.700","parts":["core"],"bytes":5,"at":"t","ok":false}"#);
    let mut ok = PartsUpdater::new(deps("0.6.700"));
    fs::write(last_json(&temp.0), r#"{"version":"0.6.700","parts":[],"bytes":0,"at":"t","ok":true,"pending":true}"#).unwrap();
    ok.load();
    assert_eq!((ok.state().phase, ok.state().last), ("done", Some(("0.6.700".to_string(), true))));
}

fn last_json(data: &Path) -> PathBuf {
    parts_root(data).join("last.json")
}
