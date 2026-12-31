//! R186 against the TypeScript's answers (packages/core/src/claude-plugin.identity.test.ts writes
//! `fixtures/claude_plugin.jsonl`). Made-up plugins only.

use kesher_core::claude_plugin::*;
use kesher_core::json::Value;

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn warned(key: &str, run: impl FnOnce(&mut dyn FnMut(String)) -> Value) -> Value {
    let mut warnings = Vec::new();
    let value = run(&mut |w| warnings.push(Value::Str(w)));
    object(vec![(key, value), ("warnings", Value::Arr(warnings))])
}

/// The plugin of the case, written to a folder and loaded; the folder shows as `{ROOT}`.
fn load(n: usize, input: &Value) -> Value {
    let dir = std::env::temp_dir().join(format!("kesher-plugin-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let root = dir.join("p");
    std::fs::create_dir_all(&root).unwrap();
    let Some(Value::Obj(files)) = input.get("files") else { panic!("no files") };
    for (rel, text) in files {
        let path = rel.split('/').fold(root.clone(), |p, part| p.join(part));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let text = text.as_str().unwrap();
        let text = text.strip_prefix('*').map_or_else(|| text.to_string(), |n| "x".repeat(n.parse().unwrap()));
        std::fs::write(path, text).unwrap();
    }
    let root = root.to_str().unwrap();
    let out = load_plugin(root, input.get("fallback").and_then(Value::as_str), input.get("inline")).write();
    let out = out.replace(&root.replace('\\', "\\\\"), "{ROOT}").replace("\\\\", "/");
    std::fs::remove_dir_all(dir).unwrap();
    Value::parse(&out).unwrap()
}

#[test]
fn the_same_as_the_typescript() {
    let mut seen = 0;
    for line in include_str!("fixtures/claude_plugin.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        seen += 1;
        let (op, input) = (case.get("op").and_then(Value::as_str).unwrap(), case.get("in").unwrap());
        let got = match op {
            "inlineParts" => inline_parts(input).unwrap_or(Value::Null),
            "inlineBig" => Value::Bool(inline_parts(&object(vec![("description", Value::Str("x".repeat(input.as_f64().unwrap() as usize)))])).is_some()),
            "summarize" => summarize_inline(Some(input)),
            "overlay" => warned("merged", |w| overlay_manifest(input.get("man").unwrap(), input.get("inline"), w)),
            "inside" => inside_plugin("/r/p", input.as_str().unwrap()).map_or(Value::Null, |p| {
                let p = p.replace('\\', "/");
                Value::Str(p.split_once(':').filter(|(drive, _)| drive.len() == 1).map_or(p.as_str(), |x| x.1).to_string())
            }),
            "hooks" => warned("hooks", |w| parse_hooks(input, "p", "/r/p", w)),
            "servers" => warned("servers", |w| parse_mcp_servers(input, w)),
            "root" => Value::Str(with_plugin_root(input.as_str().unwrap(), "/r/p")),
            "load" => load(seen, input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{op}: {}", input.write().chars().take(300).collect::<String>());
    }
    assert!(seen > 40);
}
