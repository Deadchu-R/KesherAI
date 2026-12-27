//! `GET /v1/uasset`: one Unreal package's header (K20). The game tools read it ([`crate::games_api::ProjectContent`]);
//! the app's `parseUassetHeader` is the fallback when kesherd is off or answers 503.

use std::path::PathBuf;

use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/uasset", accept);

fn accept(req: &Request) -> Reply {
    let Some(file) = req.query_value("file").map(PathBuf::from).filter(|p| p.is_absolute()) else {
        return error_json(400, "file must be a full path");
    };
    Reply::work(move |status| match status.games.as_deref() {
        Some(games) => games.asset_header(&file),
        None => (503, error_body("this kesherd has no game tools")),
    })
}
