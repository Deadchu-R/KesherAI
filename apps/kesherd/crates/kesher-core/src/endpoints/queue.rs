//! `POST /v1/downloads`: the app's download list while kesherd owns it ([`crate::queue`]). `op` is `take`, `follow`,
//! `add`, `act` or `release`.

use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use crate::json::Value;
use crate::net::https::Https;
use crate::protocol::{error_body, Request};
use crate::queue::{Net, Queue, LEASE};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/downloads", accept);

const MAX_BODY: usize = 1024 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, status| answer(body, status.app.as_deref())),
        _ => error_json(400, "a Content-Length of at most 1 MiB is required"),
    }
}

fn queue() -> Option<&'static Queue> {
    static QUEUE: OnceLock<Option<Queue>> = OnceLock::new();
    QUEUE
        .get_or_init(|| Https::system().ok().map(|https| Queue::new(Net { https, parts_min: crate::queue::PARALLEL_MIN_BYTES, scan_block: crate::queue::SCAN_BLOCK, backoff: Duration::from_secs(1), lease: LEASE })))
        .as_ref()
}

fn answer(body: &[u8], app: Option<&Path>) -> (u16, String) {
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is JSON")) };
    let Some(queue) = queue() else { return (503, error_body("no TLS on this system")) };
    let result = match body.get("op").and_then(Value::as_str) {
        Some("take") => match app {
            Some(app) => queue.take(app, &app.join("kesherd"), &body),
            None => return (503, error_body("the download list needs the app's data folder")),
        },
        Some("follow") => queue.follow(&body),
        Some("add") => queue.add(&body),
        Some("act") => queue.act(&body),
        Some("release") => {
            queue.release();
            Ok(Value::Obj(Vec::new()))
        }
        _ => return (400, error_body("no such operation")),
    };
    match result {
        Ok(value) => (200, value.write()),
        Err((status, message)) => (status, error_body(message)),
    }
}
