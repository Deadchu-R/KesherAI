//! `GET /v1/lsp/messages?session=&wait=`: what a language server said, waiting up to `wait` seconds for it
//! ([`crate::lsp`]).

use std::time::Duration;

use crate::json::Value;
use crate::lsp::SERVERS;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/lsp/messages", accept);

/// The longest wait of one request, which holds one of the server's connections.
const MAX_WAIT: u64 = 10;

fn accept(req: &Request) -> Reply {
    let Some(session) = req.query_value("session").and_then(|v| v.parse::<u64>().ok()) else {
        return error_json(400, "session is the server's number");
    };
    let wait = req.query_value("wait").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0).min(MAX_WAIT);
    Reply::work(move |_| {
        let Some((messages, open)) = SERVERS.receive(session, Duration::from_secs(wait)) else {
            return (404, error_body("no such language server"));
        };
        let messages = messages.into_iter().map(|m| Value::Obj(vec![("json".into(), Value::text(m))])).collect();
        (200, Value::Obj(vec![("messages".into(), Value::Arr(messages)), ("open".into(), Value::Bool(open))]).write())
    })
}
