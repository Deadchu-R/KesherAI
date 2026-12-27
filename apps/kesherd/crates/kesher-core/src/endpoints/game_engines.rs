//! `GET /v1/game-engines?engine=`: the editors of one engine installed here
//! ([`crate::games_api::EngineTools::editors`]).

use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/game-engines", accept);

fn accept(req: &Request) -> Reply {
    let Some(engine) = req.query_value("engine").filter(|e| ["godot", "unity", "unreal"].contains(&e.as_str())) else {
        return error_json(400, "engine is godot, unity or unreal");
    };
    Reply::work(move |status| {
        let Some(app) = status.app.as_deref() else { return (503, error_body("this kesherd has no app data folder")) };
        let Some(games) = status.games.as_deref() else { return (503, error_body("this kesherd has no game tools")) };
        (200, games.editors(&engine, app).write())
    })
}
