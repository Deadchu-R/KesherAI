//! GE5.1: the routes' answers and the checkpoints before a write, on made-up projects and a made-up editor.

use std::cell::Cell;
use std::fs;
use std::path::PathBuf;

use kesher_core::json::Value;
use kesher_games::checkpoints::{Checkpoints, DEFAULT_LIMITS};
use kesher_games::editor_routes::{godot, restore, Answer, GodotHost};
use kesher_games::godot_link::GodotLink;
use kesher_games::unity_moves::queue_unity_moves;
use kesher_games::unreal_link::SyncHost;
use kesher_games::write_checkpoints::{before_stand_in, Kept};

fn made(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("kesher-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    fs::canonicalize(root).unwrap()
}

fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

fn body(answer: Answer) -> (u16, String) {
    match answer {
        Answer::Json(status, value) => (status, value.write()),
        Answer::Png(_) => panic!("a picture"),
    }
}

#[test]
fn the_godot_routes_answer_as_the_app_without_an_editor() {
    let mut link = GodotLink::new(Box::new(|| "id".into()), Box::new(|| "now".into()));
    let mut started = 0;
    let mut spawn = |_: &std::path::Path, _: &[String], _: &std::path::Path| started += 1;
    let mut host = GodotHost { link: &mut link, editors: &[], spawn: &mut spawn, local: true };
    let ask = |method: &str, path: &str, input: &str, host: &mut GodotHost<'_>| body(godot(method, path, &json(input), host).unwrap());
    let none = r#"{"error":"The Godot editor is not connected. Open the project in Godot with the KesherAI Bridge addon (godot_connect adds it)."}"#;
    assert_eq!(ask("GET", "/api/godot", "{}", &mut host), (200, r#"{"connected":false,"latest":"0.1.4","editors":[]}"#.to_string()));
    for (method, path) in [("GET", "/api/godot/tree"), ("GET", "/api/godot/log"), ("GET", "/api/godot/screenshot"), ("POST", "/api/godot/play")] {
        assert_eq!(ask(method, path, "{}", &mut host), (409, none.to_string()), "{path}");
    }
    assert_eq!(ask("POST", "/api/godot/connect", r#"{"project":"relative"}"#, &mut host).0, 400);
    let game = made("routes-godot");
    fs::write(game.join("project.godot"), "config_version=5\n").unwrap();
    let input = Value::Obj(vec![("project".into(), Value::text(game.to_string_lossy()))]).write();
    host.local = false;
    assert_eq!(ask("POST", "/api/godot/connect", &input, &mut host).0, 403);
    assert!(!game.join("addons").exists());
    host.local = true;
    assert_eq!(ask("POST", "/api/godot/connect", &input, &mut host), (200, r#"{"ok":true,"opened":null}"#.to_string()));
    assert!(game.join("addons/kesher_bridge/plugin.cfg").is_file());
    assert!(godot("DELETE", "/api/godot", &json("{}"), &mut host).is_none());
    let _ = fs::remove_dir_all(game);
}

#[test]
fn a_write_is_kept_first_and_restored_through_the_route() {
    let root = made("routes-kept");
    let project = root.join("game");
    fs::create_dir_all(project.join("Assets")).unwrap();
    fs::create_dir_all(project.join("ProjectSettings")).unwrap();
    fs::create_dir_all(project.join("Content")).unwrap();
    fs::write(project.join("Assets/a.unity"), "scene").unwrap();
    fs::write(project.join("Content/a.uasset"), "old").unwrap();
    let next = Cell::new(0);
    let id = || {
        next.set(next.get() + 1);
        format!("id-{}", next.get())
    };
    let now = || ("2026-01-30T00:00:00.000Z".to_string(), 1_769_731_200_000.0);
    let store = || Checkpoints { dir: root.join("store"), limits: DEFAULT_LIMITS, id: &id, now: &now };
    let at = project.to_string_lossy().into_owned();

    // Queued Unity moves: the queue did not exist, so a restore removes it again.
    let kept = store();
    let moves = json(r#"[{"id":"1","name":"Cube","to":{"position":[1,2,3],"rotation":[0,0,0,1],"scale":[1,1,1]},"from":{"position":[0,0,0],"rotation":[0,0,0,1]}}]"#);
    queue_unity_moves(&at, "Assets/a.unity", &moves, &mut before_stand_in(&kept)).unwrap();
    let queue = project.join("KesherAI/pending-moves.json");
    assert!(queue.is_file());
    let stand_in = kept.list(None).remove(0);
    assert_eq!(stand_in.get("label").and_then(Value::as_str), Some("Stand-in: Assets/a.unity"));
    let answer = body(restore(&kept, stand_in.get("id").and_then(Value::as_str).unwrap(), None));
    assert_eq!(answer.0, 200, "{}", answer.1);
    assert!(!queue.exists());

    // A sync batch: kept, then changed; refused while Unreal has the project open.
    let mut told = Vec::new();
    let mut host = Kept { store: store(), tell: Box::new(|v| told.push(v.write())) };
    let file = project.join("Content/a.uasset");
    host.checkpoint(Value::Obj(vec![
        ("engine".into(), Value::text("unreal")),
        ("project".into(), Value::text(&at)),
        ("name".into(), Value::text("game")),
        ("files".into(), Value::Arr(vec![Value::text(file.to_string_lossy())])),
        ("count".into(), Value::number(2.0)),
    ]));
    host.event("play", true);
    let sync = host.store.list(None).remove(0);
    assert_eq!(sync.get("label").and_then(Value::as_str), Some("Sync: 2 change(s)"));
    let sync = sync.get("id").and_then(Value::as_str).unwrap().to_string();
    fs::write(&file, "new").unwrap();
    let open = project.join("game.uproject").to_string_lossy().into_owned();
    assert_eq!(body(restore(&host.store, &sync, Some(&open))).0, 409);
    assert_eq!(fs::read_to_string(&file).unwrap(), "new");
    assert_eq!(body(restore(&host.store, &sync, Some("/elsewhere/other.uproject"))).0, 200);
    assert_eq!(fs::read_to_string(&file).unwrap(), "old");
    assert_eq!(body(restore(&host.store, "no", None)), (404, r#"{"error":"No such checkpoint."}"#.to_string()));
    drop(host);
    assert_eq!(told, [r#"{"event":"play","playing":true}"#]);
    let _ = fs::remove_dir_all(root);
}
