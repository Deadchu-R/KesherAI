//! The listening server of web builds (K146), as `WebBuildServer.listen` of web-build-server.ts: a second port of its
//! own, never KesherAI's origin, that answers what [`web_builds::answer`] says and nothing else. Library only: the
//! app's server still serves the games.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::Duration;

use super::web_builds::{answer, Body, WebBuilds};
use kesher_core::protocol::parse_request;
use kesher_core::server::read_head;

/// How many ports after the preferred one are tried before the system picks one.
const PORT_TRIES: u16 = 10;
/// The most requests answered at once.
const MAX_ACTIVE: usize = 32;

/// A running game server; dropping it stops it.
pub struct WebServer {
    address: SocketAddr,
    stop: Arc<AtomicBool>,
}

impl WebServer {
    /// The port it got.
    pub fn port(&self) -> u16 {
        self.address.port()
    }
}

impl Drop for WebServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wakes the accept loop.
        let ip = if self.address.ip().is_unspecified() { [127, 0, 0, 1].into() } else { self.address.ip() };
        let _ = TcpStream::connect_timeout(&SocketAddr::new(ip, self.address.port()), Duration::from_secs(1));
    }
}

fn bind(host: &str, preferred: u16) -> io::Result<TcpListener> {
    for port in (0..PORT_TRIES).filter_map(|i| preferred.checked_add(i)) {
        match TcpListener::bind((host, port)) {
            Ok(listener) => return Ok(listener),
            Err(e) if matches!(e.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied) => {}
            Err(e) => return Err(e),
        }
    }
    TcpListener::bind((host, 0))
}

/// Starts serving the registered builds on `host` ("127.0.0.1", or "0.0.0.0" when other devices may connect).
pub fn listen(builds: Arc<RwLock<WebBuilds>>, host: &str, preferred: u16) -> io::Result<WebServer> {
    let listener = bind(host, preferred)?;
    let server = WebServer { address: listener.local_addr()?, stop: Arc::new(AtomicBool::new(false)) };
    let stop = server.stop.clone();
    let active = Arc::new(AtomicUsize::new(0));
    thread::spawn(move || {
        for stream in listener.incoming() {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            let Ok(stream) = stream else { continue };
            if active.fetch_add(1, Ordering::SeqCst) >= MAX_ACTIVE {
                active.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            let (builds, active) = (builds.clone(), active.clone());
            thread::spawn(move || {
                let _ = handle(stream, &builds);
                active.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    Ok(server)
}

fn handle(mut stream: TcpStream, builds: &RwLock<WebBuilds>) -> io::Result<()> {
    // A stalled phone cannot keep a socket open for ever.
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    let Ok((head, _)) = read_head(&mut stream) else { return Ok(()) };
    let Ok(request) = parse_request(&head) else { return Ok(()) };
    let url = if request.query.is_empty() { request.path.clone() } else { format!("{}?{}", request.path, request.query) };
    let range = request.headers.iter().find(|(name, _)| name == "range").map(|(_, v)| v.as_str());
    let found = answer(&builds.read().unwrap_or_else(|e| e.into_inner()), &request.method, &url, range);
    let mut out = format!("HTTP/1.1 {} {}\r\nconnection: close\r\n", found.status, reason(found.status));
    for (name, value) in &found.headers {
        out.push_str(&format!("{name}: {value}\r\n"));
    }
    if let (Body::Text(text), false) = (&found.body, found.headers.contains_key("content-length")) {
        if request.method != "HEAD" {
            out.push_str(&format!("content-length: {}\r\n", text.len()));
        }
    }
    out.push_str("\r\n");
    stream.write_all(out.as_bytes())?;
    if request.method == "HEAD" {
        return Ok(());
    }
    match found.body {
        Body::Text(text) => stream.write_all(text.as_bytes()),
        Body::File(path, range) => {
            let mut file = File::open(path)?;
            match range {
                Some((start, last)) => {
                    file.seek(SeekFrom::Start(start))?;
                    io::copy(&mut file.take(last - start + 1), &mut stream).map(drop)
                }
                None => io::copy(&mut file, &mut stream).map(drop),
            }
        }
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        302 => "Found",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        _ => "Error",
    }
}
