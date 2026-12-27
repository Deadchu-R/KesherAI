//! `GET /v1/code-intel`: parses the query, then [`crate::tools_api::CodeReader::code_intel`] reads the project.

use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::tools_api::CodeIntelRequest;

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/code-intel", accept);

fn accept(req: &Request) -> Reply {
    let request = match CodeIntelRequest::from_request(req) {
        Ok(request) => request,
        Err(message) => return error_json(400, message),
    };
    Reply::work(move |status| {
        let Some(tools) = status.tools.as_deref() else { return (503, error_body("this kesherd has no agent tools")) };
        tools.code_intel(&request)
    })
}
