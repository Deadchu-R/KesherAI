//! The built web files (K5): `GET /web/<path>` answers a file of the folder `--web-dir` names. Without the option there
//! is nothing here. What is exposed: only files inside that folder, to a caller that already passed the loopback,
//! browser-origin and token checks of [`crate::routing::route`]. No folder lists, no names starting with a dot, and a
//! link that leads out of the folder is refused.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};

use crate::protocol::{error_body, json_response};

/// The URL path the files are served under.
pub const PREFIX: &str = "/web/";
/// The biggest file served.
pub(crate) const MAX_FILE: u64 = 32 * 1024 * 1024;

/// `%XX` decoded; `None` for a bad escape or text that is not UTF-8.
pub(crate) fn decode(path: &str) -> Option<String> {
    let mut bytes = path.bytes();
    let mut out = Vec::with_capacity(path.len());
    while let Some(b) = bytes.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        let digit = |b: Option<u8>| char::from(b?).to_digit(16);
        let (high, low) = (digit(bytes.next())?, digit(bytes.next())?);
        out.push((high * 16 + low) as u8);
    }
    String::from_utf8(out).ok()
}

/// The file a request path names inside `root`, when it is one that may be served. An empty path, or one ending in `/`,
/// means its `index.html`.
pub fn resolve(root: &Path, request_path: &str) -> Option<PathBuf> {
    let mut rest = decode(request_path.strip_prefix(PREFIX)?)?;
    if rest.is_empty() || rest.ends_with('/') {
        rest.push_str("index.html");
    }
    resolve_in(root, &rest)
}

/// The same rules for a decoded path inside `root`.
pub(crate) fn resolve_in(root: &Path, rest: &str) -> Option<PathBuf> {
    let mut path = root.to_path_buf();
    for part in rest.split('/') {
        // `..`, hidden names, and what Windows reads as another path: separators, streams, dropped last dots and spaces.
        if part.is_empty() || part.starts_with('.') || part.ends_with(['.', ' ']) || part.contains(['\\', ':', '\0']) {
            return None;
        }
        path.push(part);
    }
    let real = fs::canonicalize(&path).ok()?;
    let inside = real.starts_with(fs::canonicalize(root).ok()?);
    (inside && real.is_file()).then_some(real)
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn open(root: &Path, request_path: &str) -> Option<(File, u64, &'static str)> {
    let path = resolve(root, request_path)?;
    let file = File::open(&path).ok()?;
    let length = file.metadata().ok()?.len();
    (length <= MAX_FILE).then(|| (file, length, content_type(&path)))
}

/// Writes the file, or a 404.
pub(crate) fn send(stream: &mut TcpStream, root: &Path, request_path: &str) {
    let Some((file, length, kind)) = open(root, request_path) else {
        let _ = stream.write_all(json_response(404, &error_body("no such endpoint")).as_bytes());
        return;
    };
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {length}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(head.as_bytes()).is_ok() {
        let _ = io::copy(&mut file.take(length), stream);
    }
}
