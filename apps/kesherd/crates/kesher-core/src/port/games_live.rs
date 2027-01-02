//! The Godot routes that ask the connected editor (routes/godot.ts, GE5.1). They answer only while this kesherd holds
//! the `games.owner` lock, which is also the only time an editor can be connected; otherwise they are left to the app.
//! `POST /api/godot/connect` is not here: it writes into a project and starts a program.

use crate::api::{Host, Json, Request, Response};
use crate::games_api::EditorAnswer;

use super::{games_owner, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/godot", handle: |r, h| editor(r, h, "GET", "/api/godot") },
    Route { method: "GET", pattern: "/api/godot/tree", handle: |r, h| editor(r, h, "GET", "/api/godot/tree") },
    Route { method: "GET", pattern: "/api/godot/log", handle: |r, h| editor(r, h, "GET", "/api/godot/log") },
    Route { method: "GET", pattern: "/api/godot/screenshot", handle: |r, h| editor(r, h, "GET", "/api/godot/screenshot") },
    Route { method: "POST", pattern: "/api/godot/play", handle: |r, h| editor(r, h, "POST", "/api/godot/play") },
];

fn editor(request: &Request<'_>, host: &dyn Host, method: &str, path: &str) -> Response {
    let (Some(data), Some(games)) = (host.data_dir().filter(|d| games_owner::holds(d)), host.games()) else {
        return Response::declined();
    };
    let body = request.json().unwrap_or(Json::Obj(Vec::new()));
    match games.editor_route(method, path, &body, data) {
        Some(EditorAnswer::Json(status, value)) => Response { status, ..Response::ok(&value) },
        Some(EditorAnswer::Png(bytes)) => Response { status: 200, body: String::new(), file: None, bytes: Some(Box::new(("image/png", bytes))) },
        None => Response::declined(),
    }
}
