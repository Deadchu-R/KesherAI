//! CX6.2: the parts manifest, its floor and the kept versions give what the TypeScript gives
//! (tools/identity/fixtures/parts-manifest.ts).

mod golden;

use std::fs;

use kesher_core::json::Value;
use kesher_core::parts_manifest as m;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("{key}"))
}

fn installed(v: &Value) -> m::InstalledParts {
    let Some(Value::Obj(hashes)) = v.get("hashes") else { panic!("hashes") };
    let hashes = hashes.iter().map(|(k, h)| (k.clone(), h.as_str().unwrap().to_string())).collect();
    m::InstalledParts { version: text(v, "version").into(), shell: text(v, "shell").into(), hashes }
}

fn plan(p: &m::PartsPlan) -> Value {
    obj(vec![("action", Value::text(p.action)), ("changed", Value::Arr(p.changed.iter().map(m::ManifestPart::to_value).collect()))])
}

fn outcome(r: Result<Value, String>) -> Value {
    match r {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => obj(vec![("err", Value::Str(e))]),
    }
}

#[test]
fn the_parts_manifest_matches_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-parts-floor-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let mut checked = 0;
    for (line, case) in golden::cases("parts-manifest") {
        let input = case.get("in").expect("in");
        let got = match text(&case, "fn") {
            "build" => {
                let files: Vec<(&str, &str, &[u8])> = list(input.get("files").unwrap()).iter().map(|f| (list(f)[0].as_str().unwrap(), list(f)[1].as_str().unwrap(), list(f)[2].as_str().unwrap().as_bytes())).collect();
                outcome(m::build_manifest(text(input, "version"), text(input, "minShell"), &files).map(|x| x.to_value()))
            }
            "problem" => m::read_manifest(input).err().map_or(Value::Null, Value::Str),
            "sign" => {
                let manifest = m::read_manifest(input.get("manifest").unwrap()).unwrap();
                let signature = m::sign_manifest(&manifest, text(input, "seed")).unwrap();
                let key = case.get("out").unwrap().get("publicKey").unwrap().clone();
                obj(vec![("canonical", Value::Str(manifest.canonical())), ("signature", Value::Str(signature)), ("publicKey", key)])
            }
            "vet" => {
                let floor = input.get("floor").and_then(Value::as_str);
                match m::vet_manifest(text(input, "json"), text(input, "sig"), text(input, "key"), &installed(input.get("installed").unwrap()), floor) {
                    m::Verdict::Ok { manifest, plan: p } => {
                        // The TypeScript hands back the parsed text, extra members and its own order included.
                        let out = case.get("out").unwrap();
                        assert_eq!(m::read_manifest(out.get("manifest").unwrap()).unwrap(), manifest, "{line}");
                        assert_eq!(m::read_manifest(&obj(vec![("format", Value::number(1.0)), ("version", Value::text(&manifest.version)), ("minShell", Value::text(&manifest.min_shell)), ("parts", out.get("plan").unwrap().get("changed").unwrap().clone())])).map(|x| x.parts).unwrap_or_default(), p.changed, "{line}");
                        assert_eq!(out.get("plan").unwrap().get("action").and_then(Value::as_str), Some(p.action), "{line}");
                        checked += 1;
                        continue;
                    }
                    m::Verdict::Unverified => obj(vec![("ok", Value::Bool(false)), ("reason", Value::text("unverified"))]),
                    m::Verdict::Rollback { version, floor } => obj(vec![("ok", Value::Bool(false)), ("reason", Value::text("rollback")), ("version", Value::Str(version)), ("floor", Value::Str(floor))]),
                }
            }
            "matches" => {
                let part = input.get("part").unwrap();
                let size = part.get("size").and_then(Value::as_f64).unwrap() as u64;
                let part = m::ManifestPart { name: text(part, "name").into(), file: text(part, "file").into(), sha256: text(part, "sha256").into(), size };
                Value::Bool(m::part_matches(&part, text(input, "bytes").as_bytes()))
            }
            "plan" => plan(&m::plan_parts_update(&m::read_manifest(input.get("manifest").unwrap()).unwrap(), &installed(input.get("installed").unwrap()))),
            "floor" => Value::Str(m::raised_floor(list(input)[0].as_str(), list(input)[1].as_str().unwrap())),
            "kept" => Value::Arr(
                list(case.get("out").unwrap())
                    .iter()
                    .map(|step| {
                        let write = step.get("write").unwrap().clone();
                        if let Some(write) = write.as_str() {
                            fs::write(m::floor_file(&root), write).unwrap();
                        }
                        let before = m::read_parts_floor(&root).map_or(Value::Null, Value::Str);
                        let remember = text(step, "remember");
                        let out = outcome(m::remember_parts_floor(&root, remember).map(Value::Str));
                        obj(vec![("write", write), ("remember", Value::text(remember)), ("before", before), ("out", out)])
                    })
                    .collect(),
            ),
            "versions" => {
                let mut item = m::Versioned::default();
                let steps = list(case.get("out").unwrap()).iter().map(|step| {
                    let before = step.get("before").unwrap();
                    let entry = m::VersionEntry { rev: before.get("rev").and_then(Value::as_f64).unwrap(), at: text(before, "at").into(), content: vec![("text".into(), before.get("text").unwrap().clone())], ver: None };
                    let force = step.get("force") == Some(&Value::Bool(true));
                    let made = m::keep_version(&mut item, entry, force);
                    obj(vec![
                        ("before", before.clone()),
                        ("force", Value::Bool(force)),
                        ("made", Value::Bool(made)),
                        ("ver", Value::number(m::version_number(&item) as f64)),
                        ("numbers", Value::Arr(item.versions.iter().map(|v| Value::number(v.ver.unwrap() as f64)).collect())),
                        ("sealed", Value::Bool(item.sealed)),
                    ])
                });
                Value::Arr(steps.collect())
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    let _ = fs::remove_dir_all(&root);
    assert!(checked > 55, "{checked}");
}
