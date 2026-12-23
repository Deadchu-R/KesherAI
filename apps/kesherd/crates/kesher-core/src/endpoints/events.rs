//! `GET /v1/events`: server-sent events, one `hello`, then heartbeats until the client leaves.

use std::io::Write;
use std::net::TcpStream;
use std::thread;
use std::time::Duration;

use crate::protocol::{heartbeat_json, hello_json, sse_event, Request};
use crate::routing::{Endpoint, Reply};
use crate::server::now_ms;

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/events", accept);

fn accept(_: &Request) -> Reply {
    Reply::stream(|stream, heartbeat, _| serve_events(stream, heartbeat))
}

fn serve_events(stream: &mut TcpStream, heartbeat: Duration) {
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
    let mut out = String::from(head);
    out.push_str(&sse_event("hello", &hello_json()));
    if stream.write_all(out.as_bytes()).is_err() {
        return;
    }
    let mut seq = 0u64;
    loop {
        thread::sleep(heartbeat);
        seq += 1;
        if stream.write_all(sse_event("heartbeat", &heartbeat_json(seq, now_ms())).as_bytes()).is_err() {
            return;
        }
    }
}
