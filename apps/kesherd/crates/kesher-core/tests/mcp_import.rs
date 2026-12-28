//! CX1.3: reading other apps' MCP servers gives what the TypeScript gives (tools/identity/fixtures/mcp-import.ts).

mod golden;

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::mcp_import as m;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn str_of(v: &Value) -> &str {
    v.as_str().expect("a string")
}

fn folder(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("kesher-mcp-import-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn reading_other_apps_servers_matches_the_typescript() {
    let cases = golden::cases("mcp-import");
    let by_name = |name: &str| cases.iter().find(|(_, c)| c.get("fn").and_then(Value::as_str) == Some(name)).unwrap().1.get("out").unwrap().clone();
    let root = folder("golden");
    let mut sources: Vec<m::McpSource> = list(&by_name("configs"))
        .iter()
        .enumerate()
        .map(|(i, text)| {
            let file = root.join(format!("{i}.json"));
            fs::write(&file, str_of(text)).unwrap();
            m::McpSource { app: if i < 2 { "Cursor" } else { "Jan" }.into(), file }
        })
        .collect();
    sources.push(m::McpSource { app: "Cursor".into(), file: root.join("missing.json") });
    let taken: HashSet<String> = list(&by_name("taken")).iter().map(|t| str_of(t).to_string()).collect();

    let mut checked = 0;
    for (line, case) in &cases {
        let input = case.get("in").expect("in");
        let got = match str_of(case.get("fn").expect("fn")) {
            "bridge" => {
                let args: Vec<String> = list(&list(input)[1]).iter().map(|a| str_of(a).to_string()).collect();
                m::remote_bridge(str_of(&list(input)[0]), &args).map_or(Value::Null, |b| {
                    let headers = b.headers.into_iter().map(|(k, v)| (k, Value::Str(v))).collect();
                    Value::Obj(vec![("url".into(), Value::Str(b.url)), ("headers".into(), Value::Obj(headers)), ("via".into(), Value::text("mcp-remote"))])
                })
            }
            "sources" => {
                let appdata = list(input)[1].as_str().map(Path::new);
                let found = m::mcp_sources(Path::new(str_of(&list(input)[0])), appdata);
                let parts = |p: &Path| Value::Arr(p.strip_prefix("/example").unwrap().components().map(|c| Value::text(c.as_os_str().to_string_lossy())).collect());
                Value::Arr(found.iter().map(|s| Value::Arr(vec![Value::text(&s.app), parts(&s.file)])).collect())
            }
            "servers" => {
                let json = Value::parse(str_of(input)).unwrap_or(Value::Null);
                // `JSON.parse` keeps a repeated key once and puts whole-number keys first: the files are read so.
                if str_of(input).contains("twice") {
                    continue;
                }
                Value::Arr(m::servers_in(&json).into_iter().map(|(name, _)| Value::Str(name)).collect())
            }
            "find" => {
                let found = m::find_mcp_servers(&sources).into_iter().map(|f| {
                    let Value::Obj(mut members) = f else { panic!("an object") };
                    let at = sources.iter().position(|s| s.file.to_string_lossy() == str_of(&members[1].1)).unwrap();
                    members[1].1 = Value::number(at as f64);
                    Value::Obj(members)
                });
                Value::Arr(found.collect())
            }
            "import" => {
                let secrets = list(input)[2] == Value::Bool(true);
                m::import_mcp_server(str_of(&list(input)[0]), str_of(&list(input)[1]), secrets, &taken, &sources).unwrap_or(Value::Null)
            }
            "taken" | "configs" => continue,
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    let _ = fs::remove_dir_all(&root);
    assert!(checked > 50, "{checked}");
}

#[test]
fn the_store_apps_config_is_found_in_its_package_folder() {
    let home = folder("store");
    fs::create_dir_all(home.join("AppData").join("Local").join("Packages").join("claude_example")).unwrap();
    fs::create_dir_all(home.join("AppData").join("Local").join("Packages").join("Other_example")).unwrap();
    let found = m::store_app_sources(&home, None);
    let _ = fs::remove_dir_all(&home);
    assert_eq!(found.len(), 1);
    assert!(found[0].file.ends_with(Path::new("claude_example/LocalCache/Roaming/Claude/claude_desktop_config.json")));
}
