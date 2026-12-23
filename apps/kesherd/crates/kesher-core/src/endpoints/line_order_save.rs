//! `POST /v1/line-order`: keeps the line (when there is a saved state) and orders it ([`crate::line_order`]).

use crate::line_order::{line_reply, parse_line, MAX_BODY};
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/line-order", accept);

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, save_line),
        _ => error_json(400, "a Content-Length of at most 1 MiB is required"),
    }
}

fn save_line(body: &[u8], status: &ServiceStatus) -> (u16, String) {
    let tasks = match parse_line(body) {
        Ok(tasks) => tasks,
        Err(message) => return (400, error_body(message)),
    };
    // A failed save must not cost the caller the order.
    if let Some(Err(e)) = status.launcher.store().map(|store| store.save_line(&tasks)) {
        eprintln!("kesherd: the task line was not saved: {e}");
    }
    line_reply(&tasks)
}
