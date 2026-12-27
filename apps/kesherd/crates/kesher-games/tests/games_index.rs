//! K146: the project search, the Unity project menu and the web build server answer as the TypeScript
//! (tools/identity/fixtures/game-index.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use kesher_games::{index, unreal_assets, projects, web_builds::WebBuilds, web_serve};
use kesher_core::json::Value;

const ID: &str = "0123456789abcdef0123456789abcdef";

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn menu(i: &Value) -> Value {
    let found: Vec<projects::GameProject> = items(i, "found")
        .iter()
        .map(|p| projects::GameProject {
            kind: if text(p, "kind") == Some("unity") { "unity" } else { "godot" },
            name: text(p, "name").unwrap().into(),
            path: text(p, "path").unwrap().into(),
            engine: text(p, "engine").map(str::to_string),
        })
        .collect();
    let added: Vec<PathBuf> = items(i, "added").iter().filter_map(Value::as_str).map(PathBuf::from).collect();
    let list = projects::unity_project_menu(&found, &added, text(i, "active").map(Path::new));
    Value::Arr(
        list.into_iter()
            .map(|m| {
                let mut out = vec![("name", Value::Str(m.name)), ("path", Value::Str(m.path.to_string_lossy().into_owned()))];
                out.extend(m.engine.map(|e| ("engine", Value::Str(e))));
                out.extend([("added", Value::Bool(m.added)), ("active", Value::Bool(m.active))]);
                out.extend(m.parent.map(|p| ("parent", Value::Str(p))));
                object(out)
            })
            .collect(),
    )
}

/// One request over TCP: the status, the headers the fixture names and the body.
fn serve(port: u16, i: &Value, want: &Value) -> Value {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let range = text(i, "range").map_or_else(String::new, |r| format!("Range: {r}\r\n"));
    write!(stream, "{} {} HTTP/1.1\r\nHost: localhost\r\n{range}\r\n", text(i, "method").unwrap(), text(i, "path").unwrap().replace("ID", ID)).unwrap();
    let mut all = String::new();
    stream.read_to_string(&mut all).unwrap();
    let (head, body) = all.split_once("\r\n\r\n").unwrap();
    let mut lines = head.split("\r\n");
    let status: f64 = lines.next().unwrap().split(' ').nth(1).unwrap().parse().unwrap();
    let got: Vec<(&str, &str)> = lines.filter_map(|l| l.split_once(": ")).collect();
    let Some(Value::Obj(wanted)) = want.get("headers") else { panic!("headers") };
    let mut headers: Vec<(String, Value)> = Vec::new();
    for (name, _) in wanted {
        if let Some((_, v)) = got.iter().find(|(k, _)| k == name) {
            headers.push((name.clone(), Value::Str(v.replace(ID, "ID"))));
        }
    }
    object(vec![("status", Value::number(status)), ("headers", Value::Obj(headers)), ("body", Value::text(body))])
}

#[test]
fn search_menu_and_server_match_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-games-index-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let cases = golden::cases("game-index");
    let Some(Value::Obj(files)) = cases[0].1.get("in") else { panic!("files") };
    for (rel, body) in files {
        fs::create_dir_all(root.join(rel).parent().unwrap()).unwrap();
        fs::write(root.join(rel), body.as_str().unwrap()).unwrap();
    }
    let Some(Value::Obj(binary)) = cases[0].1.get("out") else { panic!("binary files") };
    for (rel, hex) in binary {
        let hex = hex.as_str().unwrap();
        let bytes: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
        fs::create_dir_all(root.join(rel).parent().unwrap()).unwrap();
        fs::write(root.join(rel), bytes).unwrap();
    }
    let root = fs::canonicalize(&root).unwrap();
    let (sources, mut assets) = index::read_index(&root);
    let builds = Arc::new(RwLock::new(WebBuilds::default()));
    builds.write().unwrap().register(&root.join("Assets"), "web", None, ID).unwrap();
    let server = web_serve::listen(builds, "127.0.0.1", 39217).unwrap();
    for (line, case) in &cases[1..] {
        let (i, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match text(case, "fn").unwrap() {
            "assetText" => Value::Str(unreal_assets::asset_text(&root, &mut assets, text(i, "rel").unwrap())),
            "search" => {
                let limit = i.get("limit").and_then(Value::as_f64).unwrap() as usize;
                let r = index::search(&sources, &assets, text(i, "query").unwrap(), text(i, "kind"), limit);
                let counts = Value::Arr(r.counts.iter().map(|c| Value::number(*c as f64)).collect());
                object(vec![("text", Value::Str(index::hits_text(&r))), ("counts", counts), ("files", Value::number(r.files as f64)), ("assets", Value::number(r.assets as f64))])
            }
            "definitions" => Value::Arr(index::definitions_of(&sources, text(i, "name").unwrap()).iter().map(|(p, l, s)| Value::Str(format!("{p}:{l} {s}"))).collect()),
            "menu" => menu(i),
            "serve" => serve(server.port(), i, want),
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
    let _ = fs::remove_dir_all(&root);
}
