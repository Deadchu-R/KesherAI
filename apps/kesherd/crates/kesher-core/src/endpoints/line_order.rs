//! `GET /v1/line-order`: the saved line in order ([`crate::line_order`]); empty without a saved state.

use crate::line_order::{line_reply, line_unreadable};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/line-order", accept);

fn accept(_: &Request) -> Reply {
    Reply::work(saved_line)
}

fn saved_line(status: &ServiceStatus) -> (u16, String) {
    match status.launcher.store().map(|store| store.line()) {
        Some(Ok(tasks)) => line_reply(&tasks),
        Some(Err(_)) => line_unreadable(),
        None => line_reply(&[]),
    }
}
