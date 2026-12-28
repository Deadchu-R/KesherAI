//! GE4.4: the texture audit answers as the TypeScript does on made-up projects
//! (tools/identity/fixtures/game-texture-audit.ts writes the fixture).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::fs;
use std::io::Write;

use kesher_core::json::Value;
use kesher_games::game_texture_audit::*;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn num(x: f64) -> Value {
    Value::number(x)
}

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len() / 2).map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap()).collect()
}

fn size(found: Option<(u32, u32)>) -> Value {
    found.map_or(Value::Null, |(w, h)| Value::Arr(vec![num(w.into()), num(h.into())]))
}

fn audit_value(a: &Audit) -> Value {
    let issue = |i: &Issue| obj(vec![("path", Value::text(&*i.path)), ("kind", Value::text(i.kind)), ("text", Value::text(&*i.text))]);
    let picture = |p: &Picture| {
        obj(vec![("path", Value::text(&*p.path)), ("width", num(p.width.into())), ("height", num(p.height.into())), ("bytes", num(p.bytes as f64)), ("mb", num(p.mb))])
    };
    obj(vec![
        ("engine", Value::text(a.engine)),
        ("target", Value::text(a.target)),
        ("pictures", num(a.pictures as f64)),
        ("unreadable", num(a.unreadable as f64)),
        ("rawMB", num(a.raw_mb)),
        ("compressedMB", num(a.compressed_mb)),
        ("issues", Value::Arr(a.issues.iter().map(issue).collect())),
        ("heaviest", Value::Arr(a.heaviest.iter().map(picture).collect())),
        ("truncated", Value::Bool(a.truncated)),
    ])
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-texture-audit-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let mut checked = 0;
    for (line, case) in golden::cases("game-texture-audit") {
        let input = of(&case, "in");
        let got = match of(&case, "fn").as_str().unwrap() {
            "image" => size(image_size(&bytes(input.as_str().unwrap()))),
            "tga" => size(tga_size(&bytes(input.as_str().unwrap()))),
            "bytes" => {
                let (raw, compressed) = texture_bytes(items(input)[0].as_f64().unwrap() as u32, items(input)[1].as_f64().unwrap() as u32);
                obj(vec![("raw", num(raw)), ("compressed", num(compressed))])
            }
            "project" => {
                let dir = root.join(of(input, "name").as_str().unwrap());
                for file in items(of(input, "files")) {
                    let file = items(file);
                    let path = file[0].as_str().unwrap().split('/').fold(dir.clone(), |p, part| p.join(part));
                    fs::create_dir_all(path.parent().unwrap()).unwrap();
                    let mut handle = fs::File::create(path).unwrap();
                    handle.write_all(&bytes(file[1].as_str().unwrap())).unwrap();
                    handle.set_len(file[2].as_f64().unwrap() as u64).unwrap();
                }
                let dir_text = dir.to_str().unwrap();
                let run = |target: &str| {
                    let mut given = vec![("target", Value::text(target))];
                    if target.is_empty() {
                        given = vec![("project", Value::text("  "))];
                    }
                    let said = run_tool(&obj(given), Some(dir_text));
                    let error = said.is_err();
                    let output = said.unwrap_or_else(|e| e);
                    let target = if target.is_empty() { Value::Null } else { Value::text(target) };
                    obj(vec![("target", target), ("output", Value::Str(output)), ("error", Value::Bool(error))])
                };
                let audit = audit_textures(dir_text, "high").ok();
                obj(vec![
                    ("engine", engine_of(&dir).map_or(Value::Null, Value::text)),
                    ("runs", Value::Arr(["low", "mid", "desktop", "nonsense", ""].map(run).to_vec())),
                    ("audit", audit.as_ref().map_or(Value::Null, audit_value)),
                    ("words", audit.as_ref().map_or(Value::Null, |a| Value::Str(describe_audit(a)))),
                ])
            }
            "nowhere" => Value::Str(run_tool(&obj(vec![]), None).unwrap_err()),
            "spec" => obj(vec![("risk", Value::text("read")), ("spec", Value::parse(TOOL_SPEC).unwrap())]),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), of(&case, "out").write(), "{line}");
        checked += 1;
    }
    let _ = fs::remove_dir_all(&root);
    assert!(checked > 25, "{checked}");
}

#[cfg(unix)]
#[test]
fn links_are_not_followed() {
    let root = std::env::temp_dir().join(format!("kesher-texture-links-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let (project, outside) = (root.join("project"), root.join("outside"));
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(project.join("project.godot"), "x").unwrap();
    fs::write(outside.join("a.png"), "x").unwrap();
    std::os::unix::fs::symlink(&outside, project.join("folder")).unwrap();
    std::os::unix::fs::symlink(outside.join("a.png"), project.join("b.png")).unwrap();
    let audit = audit_textures(project.to_str().unwrap(), "mid").unwrap();
    assert_eq!((audit.pictures, audit.unreadable), (0, 0));
    let _ = fs::remove_dir_all(&root);
}
