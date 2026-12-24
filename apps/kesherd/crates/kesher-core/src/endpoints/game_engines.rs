//! `GET /v1/game-engines?engine=`: the editors of one engine installed here ([`crate::games::engine_find`]).

use crate::games::engine_find;
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/game-engines", accept);

fn object(members: &[(&str, Value)]) -> Value {
    Value::Obj(members.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())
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
            "unity" => unity.extend(engine_find::unity().iter().map(|e| object(&[("version", Value::text(&e.version)), ("exePath", Value::text(&e.exe))]))),
            _ => unreal.extend(engine_find::unreal_here().iter().map(|e| e.to_value())),
        }
        (200, object(&[("godot", Value::Arr(godot)), ("unity", Value::Arr(unity)), ("unreal", Value::Arr(unreal))]).write())
    })
}
