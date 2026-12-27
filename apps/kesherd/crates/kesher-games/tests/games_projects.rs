//! K146: project finding and web builds answer as the TypeScript does on a made-up home folder
//! (tools/identity/fixtures/game-projects.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use kesher_games::projects::*;
use kesher_games::web_builds::*;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

fn word(s: &str) -> Value {
    Value::Str(s.to_string())
}

fn words<I: IntoIterator<Item = String>>(v: I) -> Value {
    Value::Arr(v.into_iter().map(Value::Str).collect())
}

fn write(home: &Path, files: &[Value]) {
    for file in files {
        let Value::Arr(pair) = file else { panic!("not a pair") };
        let path = home.join(pair[0].as_str().unwrap());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, pair[1].as_str().unwrap()).unwrap();
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let home = std::env::temp_dir().join(format!("kesher-projects-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).unwrap();
    let home = std::fs::canonicalize(home).unwrap();
    let rel = |p: &Path| p.strip_prefix(&home).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_default();
    let shooter: PathBuf = home.join("Projects/Shooter");
    let mut builds = WebBuilds::default();
    let id = "0123456789abcdef0123456789abcdef";
    let mut wrong = Vec::new();
    for (n, (_, case)) in golden::cases("games-projects").into_iter().enumerate() {
        let out = || case.get("out").cloned().unwrap_or(Value::Null);
        let (got, want) = match text(&case, "fn") {
            "files" => {
                write(&home, items(case.get("files")));
                let listed = home.join("Elsewhere/Listed").to_string_lossy().replace('\\', "\\\\");
                let godot = home.join("Elsewhere/Godot2").to_string_lossy().into_owned();
                let gone = home.join("gone").to_string_lossy().replace('\\', "\\\\");
                for (file, body) in [
                    (".config/UnityHub/projects-v1.json", format!(r#"{{"data":{{"a":{{"path":"{listed}","title":"Listed game","version":"2022.3.1f1"}},"b":{{"path":"{gone}"}}}}}}"#)),
                    (".local/share/godot/projects.cfg", format!("[{godot}]\nfavorite=false\n")),
                ] {
                    std::fs::create_dir_all(home.join(file).parent().unwrap()).unwrap();
                    std::fs::write(home.join(file), body).unwrap();
                }
                for (i, dir) in items(case.get("times")).iter().enumerate() {
                    let at = UNIX_EPOCH + Duration::from_secs(1_700_000_000 + i as u64 * 100);
                    std::fs::File::open(home.join(dir.as_str().unwrap())).unwrap().set_modified(at).unwrap();
                }
                continue;
            }
            "projects" => {
                let found = find_game_projects(&Known::default(), &home, None);
                let row = |p: &GameProject| Value::Arr(vec![word(p.kind), word(&p.name), word(&rel(&p.path)), p.engine.as_deref().map_or(Value::Null, word)]);
                (Value::Arr(found.iter().map(row).collect()), out())
            }
            "find" => {
                let found = find_scripts(&[shooter.clone(), home.join("notes/readme.md")], text(&case, "q"), 40);
                (Value::Arr(found.iter().map(|s| words([rel(&s.path), s.rel.clone(), rel(&s.root)])).collect()), out())
            }
            "unity" => {
                let (scripts, folders, partial) = list_unity_scripts(&shooter, std::time::Instant::now() + Duration::from_secs(30)).unwrap();
                let got = Value::Obj(vec![("scripts".into(), words(scripts)), ("folders".into(), Value::number(folders as f64)), ("partial".into(), Value::Bool(partial))]);
                (got, out())
            }
            "type" => {
                let (kind, encoding) = type_of(text(&case, "file"));
                (Value::Arr(vec![word(kind), encoding.map_or(Value::Null, word)]), out())
            }
            "range" => {
                let got = match parse_range(Some(text(&case, "header")), 1000) {
                    Range::None => Value::Null,
                    Range::Invalid => word("invalid"),
                    Range::Bytes(a, b) => Value::Arr(vec![Value::number(a as f64), Value::number(b as f64)]),
                };
                (got, out())
            }
            "route" => {
                let of = |kind: &str, host: String| Value::Obj(vec![("kind".into(), word(kind)), ("hostname".into(), Value::Str(host))]);
                let got = match game_route(Some(text(&case, "host"))) {
                    None => Value::Null,
                    Some(Route::Direct(h)) => of("direct", h),
                    Some(Route::Tailscale(h)) => of("tailscale", h),
                    Some(Route::Tunnel) => Value::Obj(vec![("kind".into(), word("tunnel"))]),
                };
                (got, out())
            }
            "preset" => (godot_web_preset(text(&case, "text")).map_or(Value::Null, Value::Str), out()),
            "args" => (
                Value::Arr(vec![words(unity_web_build_args("/p", "/p/out")), words(godot_web_export_args("/p", "/p/out", "Web")), words([UNREAL_WEB_NOTE.0.to_string(), UNREAL_WEB_NOTE.1.to_string()])]),
                Value::Arr(["unity", "godot", "note"].iter().map(|k| case.get(k).unwrap().clone()).collect()),
            ),
            "page" => (Value::Str(player_page("abc", text(&case, "lang"))), out()),
            "register" => {
                write(&home, items(case.get("files")));
                let b = builds.register(&home, "out", None, id).unwrap();
                let errors = items(case.get("errors")).iter().map(|pair| {
                    let folder = items(Some(pair))[0].as_str().unwrap().to_string();
                    let said = builds.register(&home, &folder, None, "f").map_or_else(|e| e, |_| "ok".to_string());
                    words([folder, said])
                });
                (Value::Arr(vec![Value::Bool(b.threads), Value::Arr(errors.collect())]), Value::Arr(vec![case.get("threads").unwrap().clone(), case.get("errors").unwrap().clone()]))
            }
            "answer" => {
                let url = text(&case, "url").replacen("ID", id, 1);
                let a = answer(&builds, text(&case, "method"), &url, case.get("range").and_then(Value::as_str));
                let mask = |s: &str| s.replace(id, "ID");
                let body = match &a.body {
                    Body::Text(t) => mask(t),
                    Body::File(..) => String::new(),
                };
                let mut want: Vec<(String, String)> = match case.get("headers") {
                    Some(Value::Obj(h)) => h.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect(),
                    _ => Vec::new(),
                };
                want.sort();
                let headers: Vec<(String, String)> = a.headers.iter().map(|(k, v)| (k.to_string(), mask(v))).collect();
                let shown = |status: f64, headers: &[(String, String)], body: &str| {
                    let headers = Value::Obj(headers.iter().map(|(k, v)| (k.clone(), word(v))).collect());
                    Value::Arr(vec![Value::number(status), headers, word(body)])
                };
                (shown(f64::from(a.status), &headers, &body), shown(case.get("status").and_then(Value::as_f64).unwrap(), &want, text(&case, "body")))
            }
            other => panic!("unknown function {other}"),
        };
        if got != want {
            wrong.push(format!("case {n} {}: rust {:.500}\n  ts {:.500}", text(&case, "fn"), got.write(), want.write()));
        }
    }
    std::fs::remove_dir_all(&home).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
