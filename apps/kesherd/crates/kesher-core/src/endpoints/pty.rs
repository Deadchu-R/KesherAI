//! `GET /v1/pty`: a program in a pseudo-terminal over a WebSocket ([`crate::pty`]), only with `--allow-pty`.

use std::io::Write;
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::Ordering;

use crate::protocol::{error_body, json_response, Request};
use crate::pty::{PtyRequest, PtySession, MAX_SESSIONS};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::{close_socket, ServiceStatus};
use crate::websocket::{upgrade, upgrade_response};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/pty", accept);

fn accept(req: &Request) -> Reply {
    match upgrade(req) {
        Ok(accept) => match PtyRequest::from_request(req) {
            Ok(request) => Reply::stream(move |stream, _, status| serve_pty(stream, &accept, &request, status)),
            Err(message) => error_json(400, message),
        },
        Err((code, message)) => error_json(code, message),
    }
}

/// Runs `/v1/pty`: refused unless allowed and below the session limit; the program starts before the upgrade, so a
/// failure is a plain HTTP answer. The session ends with this function.
fn serve_pty(stream: &mut TcpStream, accept: &str, request: &PtyRequest, status: &ServiceStatus) {
    let refuse = |stream: &mut TcpStream, code, message| {
        let _ = stream.write_all(json_response(code, &error_body(message)).as_bytes());
    };
    if !status.pty {
        return refuse(stream, 403, "terminals are off (kesherd --allow-pty)");
    }
    if status.ptys.fetch_add(1, Ordering::SeqCst) >= MAX_SESSIONS {
        refuse(stream, 503, "too many terminals");
    } else {
        match PtySession::spawn(request) {
            Ok(session) => {
                if stream.write_all(upgrade_response(accept).as_bytes()).is_ok() {
                    match session.serve(stream) {
                        Ok(code) => {
                            let _ = close_socket(stream, Some(code.unwrap_or(1000)));
                        }
                        Err(_) => {
                            let _ = stream.shutdown(Shutdown::Both);
                        }
                    }
                }
            }
            Err(message) => refuse(stream, 400, message),
        }
    }
    status.ptys.fetch_sub(1, Ordering::SeqCst);
}
