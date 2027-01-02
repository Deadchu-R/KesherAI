//! The upgrade of `GET /api/godot/ws` and `GET /api/unreal/ws` (routes/godot.ts, routes/unreal.ts, GE5.1). The editors'
//! addons send the token of [`kesher_core::editor_token`] in its header, which the app does not ask for; the other
//! checks are the app's for these two paths: this computer only (a loopback address, no
//! tunnel or proxy header, this computer's name in `Host`, as `isLocalRequest`) and no other website's page (as
//! `allowedOrigin`). Stricter than it: the path written any other way and the phone app's origins are refused (a
//! header given twice never gets here: `protocol::parse_request` refuses it). Change it with the TypeScript.

use std::io::Write;
use std::net::{IpAddr, TcpStream};
use std::sync::Arc;

use kesher_core::auth::same_bytes;
use kesher_core::editor_token::TOKEN_HEADER;
use kesher_core::protocol::{error_body, json_response, Request};
use kesher_core::websocket::{upgrade, upgrade_response};

use super::editor_link::EditorLink;

/// Which editor's path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Socket {
    /// The KesherAI Bridge addon.
    Godot,
    /// The KesherAI Bridge plugin.
    Unreal,
}

impl Socket {
    /// Its path.
    pub fn path(self) -> &'static str {
        match self {
            Socket::Godot => "/api/godot/ws",
            Socket::Unreal => "/api/unreal/ws",
        }
    }
}

/// The headers a tunnel or proxy adds (`request-origin.ts`).
const FORWARDED: [&str; 9] = ["cf-connecting-ip", "cf-ray", "x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-proto", "tailscale-user-login", "tailscale-headers-info", "tailscale-funnel-request"];

/// `localHost`: whether `Host` names this computer (`computer` is its own name, empty when not known).
fn local_host(host: &str, computer: &str) -> bool {
    let name = match host.rsplit_once(':') {
        Some((name, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => host,
    };
    let name = name.strip_prefix('[').unwrap_or(name);
    let name = name.strip_suffix(']').unwrap_or(name).to_lowercase();
    let computer = computer.to_lowercase();
    name == "localhost" || name.ends_with(".localhost") || name == "127.0.0.1" || name == "::1" || (!computer.is_empty() && (name == computer || name == format!("{computer}.local")))
}

/// libwebsockets (Unreal) sends the address it connects to as its `Origin`, often with no scheme or port.
fn loopback_origin(origin: &str) -> bool {
    let origin = origin.to_ascii_lowercase();
    let rest = ["https://", "http://", "wss://", "ws://"].iter().find_map(|scheme| origin.strip_prefix(scheme)).unwrap_or(&origin);
    ["127.0.0.1", "localhost", "[::1]", "::1"].iter().any(|name| {
        rest.strip_prefix(name).is_some_and(|end| end.is_empty() || end.strip_prefix(':').is_some_and(|port| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit())))
    })
}

/// Whether this request may become that editor's socket: its `Sec-WebSocket-Accept`, or the status and message.
pub fn check(socket: Socket, head: &Request, peer: IpAddr, computer: &str) -> Result<String, (u16, &'static str)> {
    if head.method != "GET" || head.path != socket.path() {
        return Err((404, "no such endpoint"));
    }
    let local_only = match socket {
        Socket::Godot => "The Godot editor connects from this computer only.",
        Socket::Unreal => "The Unreal Editor connects from this computer only.",
    };
    let host = head.header("host");
    if !peer.to_canonical().is_loopback() || FORWARDED.iter().any(|h| head.header(h).is_some()) || host.is_some_and(|h| !local_host(h, computer)) {
        return Err((403, local_only));
    }
    let origin = head.header("origin");
    let allowed = origin.is_some_and(|o| host.is_some_and(|h| o == format!("http://{h}") || o == format!("https://{h}")) || (socket == Socket::Unreal && loopback_origin(o)));
    if !allowed && (origin.is_some() || head.header("sec-fetch-site") == Some("cross-site")) {
        return Err((403, "Requests from other websites are not allowed."));
    }
    upgrade(head)
}

/// Whether the editor sent `token`; an empty token lets nothing in.
fn has_token(head: &Request, token: &str) -> bool {
    !token.is_empty() && head.header(TOKEN_HEADER).is_some_and(|sent| same_bytes(sent.trim().as_bytes(), token.as_bytes()))
}

/// Answers the upgrade on `stream` and gives an accepted one to the editor's link; a refused one gets its error.
/// `received` is what was read after the request's head.
///
/// # Errors
/// The request is refused, or the answer cannot be written.
pub fn take(socket: Socket, head: &Request, mut stream: TcpStream, received: &[u8], link: &Arc<EditorLink>, computer: &str, token: &str) -> Result<u64, String> {
    let error = |e: std::io::Error| e.to_string();
    let peer = stream.peer_addr().map_err(error)?.ip();
    let checked = check(socket, head, peer, computer).and_then(|accept| if has_token(head, token) { Ok(accept) } else { Err((401, "a valid editor token is required")) });
    match checked {
        Ok(accept) => {
            stream.write_all(upgrade_response(&accept).as_bytes()).map_err(error)?;
            link.attach(stream, received)
        }
        Err((status, message)) => {
            let _ = stream.write_all(json_response(status, &error_body(message)).as_bytes());
            Err(message.to_string())
        }
    }
}
