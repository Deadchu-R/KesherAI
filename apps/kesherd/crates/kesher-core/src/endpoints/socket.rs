//! `GET /v1/socket`: the WebSocket, `hello` and heartbeats out, calls in.

use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use crate::protocol::{heartbeat_json, hello_json, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::{close_socket, now_ms, ServiceStatus};
use crate::websocket::{
    event_json, parse_call, pong_frame, pong_json, refused_json, text_frame, upgrade, upgrade_response, Decoder, Incoming, CLOSE_POLICY,
};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/socket", accept);

fn accept(req: &Request) -> Reply {
    match upgrade(req) {
        Ok(accept) => Reply::stream(move |stream, heartbeat, status| {
            if stream.write_all(upgrade_response(&accept).as_bytes()).is_ok() {
                let _ = serve_socket(stream, heartbeat, status);
            }
        }),
        Err((code, message)) => error_json(code, message),
    }
}

/// The answer to one text message on `/v1/socket`, or the code to close with when it is not a call.
fn answer(text: &str, status: &ServiceStatus) -> Result<String, u16> {
    let call = parse_call(text).ok_or(CLOSE_POLICY)?;
    Ok(match call.name.as_str() {
        "ping" => event_json("pong", &pong_json(call.id)),
        "status" => event_json("status-reply", &status.reply_json(call.id)),
        _ => event_json("refused", &refused_json(call.id, "no such call")),
    })
}

/// Runs `/v1/socket` after the upgrade: `hello`, then heartbeats and answers to calls, until either side closes. One
/// thread does both directions: it waits for the client's bytes, at most until the next heartbeat.
fn serve_socket(stream: &mut TcpStream, heartbeat: Duration, status: &ServiceStatus) -> std::io::Result<()> {
    stream.write_all(&text_frame(&event_json("hello", &hello_json())))?;
    let mut decoder = Decoder::default();
    let mut chunk = [0u8; 1024];
    let mut seq = 0u64;
    let mut next_beat = Instant::now() + heartbeat;
    loop {
        let wait = next_beat.saturating_duration_since(Instant::now());
        if wait.is_zero() {
            seq += 1;
            stream.write_all(&text_frame(&event_json("heartbeat", &heartbeat_json(seq, now_ms()))))?;
            next_beat = Instant::now() + heartbeat;
            continue;
        }
        // Under a millisecond some systems round the timeout down to "none".
        stream.set_read_timeout(Some(wait.max(Duration::from_millis(1))))?;
        match stream.read(&mut chunk) {
            Ok(0) => return Ok(()),
            Ok(n) => decoder.push(&chunk[..n]),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => continue,
            Err(e) => return Err(e),
        }
        loop {
            let reply = match decoder.next_message() {
                Ok(None) => break,
                Ok(Some(Incoming::Ping(payload))) => pong_frame(&payload),
                Ok(Some(Incoming::Close(code))) => return close_socket(stream, code),
                Ok(Some(Incoming::Text(text))) => match answer(&text, status) {
                    Ok(message) => text_frame(&message),
                    Err(code) => return close_socket(stream, Some(code)),
                },
                Err(code) => return close_socket(stream, Some(code)),
            };
            stream.write_all(&reply)?;
        }
    }
}
