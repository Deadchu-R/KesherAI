//! `GET /v1/game-engines?engine=`: the editors of one engine installed here ([`crate::games::engine_find`]).

use crate::games::engine_find;
use crate::games::unity_hub::Editor;
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/game-engines", accept);

fn object(members: &[(&str, Value)]) -> Value {
    Value::Obj(members.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())
}

/// One editor as `unity-hub.ts` `findUnityEditors` gives it: a template without a version has no member for it.
fn unity_editor(e: &Editor) -> Value {
    let templates = e.templates.iter().map(|t| {
        let mut members = vec![("id", Value::text(&t.id))];
        if !t.version.is_empty() {
            members.push(("version", Value::text(&t.version)));
        }
        members.extend([("file", Value::text(&t.file)), ("kind", Value::text(t.kind))]);
        object(&members)
    });
    object(&[("version", Value::text(&e.version)), ("exePath", Value::text(&e.exe)), ("templates", Value::Arr(templates.collect()))])
}

fn accept(req: &Request) -> Reply {
    let Some(engine) = req.query_value("engine").filter(|e| ["godot", "unity", "unreal"].contains(&e.as_str())) else {
        return error_json(400, "engine is godot, unity or unreal");
    };
    Reply::work(move |status| {
        let Some(app) = status.app.as_deref() else { return (503, error_body("this kesherd has no app data folder")) };
        let (mut godot, mut unity, mut unreal) = (Vec::new(), Vec::new(), Vec::new());
        match engine.as_str() {
            "godot" => godot.extend(engine_find::godot(app).iter().map(|e| {
                object(&[("path", Value::text(&*e.path.to_string_lossy())), ("csharp", Value::Bool(e.csharp)), ("version", Value::text(&e.version))])
            })),
            "unity" => unity.extend(engine_find::unity().iter().map(unity_editor)),
            _ => unreal.extend(engine_find::unreal_here().iter().map(|e| e.to_value())),
        }
        (200, object(&[("godot", Value::Arr(godot)), ("unity", Value::Arr(unity)), ("unreal", Value::Arr(unreal))]).write())
    })
}
