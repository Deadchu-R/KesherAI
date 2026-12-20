//! The 127.0.0.1 HTTP plane, kept compatible with the Node server's: the app, the phone bridge and scripts that call
//! `GET /api/health` on 127.0.0.1 get the same `{ "ok": true }` answer. kesherd's own routes live under `/api/kesherd/`.
//!
//! Only loopback is bound, and a request whose Host is not a loopback name (DNS rebinding) or whose Origin is another
//! site (a web page posting cross-site) is refused, like `isLocalRequest`/`allowedOrigin` in packages/core.

use crate::store::{Hit, Store};
use crate::ttl::Pool;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

const MAX_BODY: usize = 1 << 20;

pub struct App {
    pub store: Mutex<Store>,
    pub pool: Arc<Pool>,
    pub started: Instant,
}

pub struct Request {
    pub method: String,
    pub path: String,
    pub query: String,
    pub host: String,
    pub origin: Option<String>,
    pub body: Vec<u8>,
}

/// Is `host` (a Host header, maybe with a port) a loopback name?
fn loopback_host(host: &str) -> bool {
    let name = if let Some(rest) = host.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host)
    };
    matches!(name.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "::1")
}

fn loopback_origin(origin: &str) -> bool {
    origin.strip_prefix("http://").map(loopback_host).unwrap_or(false)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() => match ((b[i + 1] as char).to_digit(16), (b[i + 2] as char).to_digit(16)) {
                (Some(h), Some(l)) => {
                    out.push((h * 16 + l) as u8);
                    i += 2;
                }
                _ => out.push(b'%'),
            },
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn query_param(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
        (percent_decode(k) == key).then(|| percent_decode(v))
    })
}

fn read_request(stream: &TcpStream) -> Result<Request, String> {
    let mut r = BufReader::new(stream);
    let mut line = String::new();
    r.read_line(&mut line).map_err(|e| e.to_string())?;
    let mut parts = line.split_whitespace();
    let method = parts.next().ok_or("empty request")?.to_string();
    let target = parts.next().ok_or("no path")?.to_string();
    let (path, query) = target.split_once('?').map(|(p, q)| (p.to_string(), q.to_string())).unwrap_or((target, String::new()));
    let (mut host, mut origin, mut len) = (String::new(), None, 0usize);
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).map_err(|e| e.to_string())? == 0 {
            break;
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            let v = v.trim();
            match k.trim().to_ascii_lowercase().as_str() {
                "host" => host = v.to_string(),
                "origin" => origin = Some(v.to_string()),
                "content-length" => len = v.parse().map_err(|_| "bad content-length")?,
                _ => {}
            }
        }
    }
    if len > MAX_BODY {
        return Err("body too large".into());
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body).map_err(|e| e.to_string())?;
    Ok(Request { method, path, query, host, origin, body })
}

fn write_json(mut stream: &TcpStream, status: u16, v: &Value) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let body = v.to_string();
    let _ = write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

fn hits(h: Vec<Hit>) -> Value {
    Value::Array(h.into_iter().map(|x| json!({ "id": x.id, "kind": x.kind, "body": x.body, "score": x.score })).collect())
}

fn vector_of(v: &Value) -> Option<Vec<f32>> {
    v.as_array()?.iter().map(|x| x.as_f64().map(|f| f as f32)).collect()
}

fn bad(msg: impl Into<String>) -> (u16, Value) {
    (400, json!({ "ok": false, "error": msg.into() }))
}

fn lock(app: &App) -> MutexGuard<'_, Store> {
    app.store.lock().unwrap_or_else(|p| p.into_inner())
}

/// Answers one request: (status, JSON body). Kept apart from the socket so tests call it directly.
pub fn route(app: &App, req: &Request) -> (u16, Value) {
    if !loopback_host(&req.host) || req.origin.as_deref().is_some_and(|o| !loopback_origin(o)) {
        return (403, json!({ "ok": false, "error": "kesherd answers on 127.0.0.1 only" }));
    }
    let store = || lock(app);
    let body = || serde_json::from_slice::<Value>(&req.body).unwrap_or(Value::Null);
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/api/health") => (200, json!({ "ok": true, "daemon": "kesherd", "version": env!("CARGO_PKG_VERSION") })),
        ("GET", "/api/kesherd/status") => {
            let s = store();
            let (notes, vectors) = s.counts().unwrap_or((0, 0));
            (200, json!({
                "ok": true,
                "uptimeSeconds": app.started.elapsed().as_secs(),
                "journalMode": s.journal_mode(),
                "notes": notes,
                "vectors": vectors,
                "models": app.pool.list(Instant::now()).len(),
            }))
        }
        ("GET", "/api/kesherd/models") => {
            let list: Vec<Value> = app
                .pool
                .list(Instant::now())
                .into_iter()
                .map(|m| json!({ "name": m.name, "bytes": m.bytes, "idleSeconds": m.idle.as_secs(), "ttlSeconds": m.ttl.as_secs(), "uses": m.uses }))
                .collect();
            (200, json!({ "ok": true, "models": list }))
        }
        ("POST", "/api/kesherd/models/load") => {
            let b = body();
            let Some(name) = b["name"].as_str() else { return bad("name is required") };
            let ttl = b["ttlSeconds"].as_u64().map(Duration::from_secs);
            match app.pool.acquire(name, ttl) {
                Ok(cold) => (200, json!({ "ok": true, "name": name, "cold": cold })),
                Err(err) => bad(err),
            }
        }
        ("POST", "/api/kesherd/models/unload") => {
            let b = body();
            let Some(name) = b["name"].as_str() else { return bad("name is required") };
            (200, json!({ "ok": true, "unloaded": app.pool.unload(name) }))
        }
        ("POST", "/api/kesherd/notes") => {
            let b = body();
            let Some(text) = b["body"].as_str() else { return bad("body is required") };
            let kind = b["kind"].as_str().unwrap_or("note");
            let vector = if b["vector"].is_null() { None } else { Some(vector_of(&b["vector"]).unwrap_or_default()) };
            if vector.as_ref().is_some_and(|v| v.is_empty()) {
                return bad("vector must be a non-empty list of numbers");
            }
            match store().add(kind, text, vector.as_deref()) {
                Ok(id) => (200, json!({ "ok": true, "id": id })),
                Err(err) => bad(err),
            }
        }
        ("GET", "/api/kesherd/search") => {
            let q = query_param(&req.query, "q").unwrap_or_default();
            let limit = query_param(&req.query, "limit").and_then(|l| l.parse().ok()).unwrap_or(10usize).min(100);
            match store().search_text(&q, limit) {
                Ok(h) => (200, json!({ "ok": true, "hits": hits(h) })),
                Err(err) => bad(err),
            }
        }
        ("POST", "/api/kesherd/search/vector") => {
            let b = body();
            let Some(v) = vector_of(&b["vector"]) else { return bad("vector is required") };
            let k = b["k"].as_u64().unwrap_or(10).min(100) as usize;
            match store().search_vector(&v, k) {
                Ok(h) => (200, json!({ "ok": true, "hits": hits(h) })),
                Err(err) => bad(err),
            }
        }
        _ => (404, json!({ "ok": false, "error": "not found" })),
    }
}

fn handle(app: &App, stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    match read_request(&stream) {
        Ok(req) => {
            let (status, v) = route(app, &req);
            write_json(&stream, status, &v);
        }
        Err(err) => write_json(&stream, 400, &json!({ "ok": false, "error": err })),
    }
}

/// Binds 127.0.0.1:`port` and serves until the process ends (one thread per connection).
pub fn serve(app: Arc<App>, port: u16) -> std::io::Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    eprintln!("kesherd: listening on http://127.0.0.1:{}", listener.local_addr()?.port());
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let app = app.clone();
        thread::spawn(move || handle(&app, stream));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ttl::{Loaded, Loader};

    struct Fake;
    impl Loader for Fake {
        fn load(&self, _: &str) -> Result<Loaded, String> {
            Ok(Loaded { bytes: 1, handle: Box::new(()) })
        }
    }

    fn app(name: &str) -> App {
        let p = std::env::temp_dir().join(format!("kesherd-http-{}-{name}.db", std::process::id()));
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", p.display()));
        }
        App { store: Mutex::new(Store::open(&p).unwrap()), pool: Arc::new(Pool::new(Box::new(Fake), Duration::from_secs(300))), started: Instant::now() }
    }

    fn req(method: &str, target: &str, body: Value) -> Request {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        Request { method: method.into(), path: path.into(), query: query.into(), host: "127.0.0.1:7420".into(), origin: None, body: body.to_string().into_bytes() }
    }

    #[test]
    fn health_keeps_the_node_servers_shape_and_foreign_hosts_are_refused() {
        let a = app("health");
        let (s, v) = route(&a, &req("GET", "/api/health", Value::Null));
        assert_eq!((s, v["ok"].as_bool()), (200, Some(true)));
        let mut r = req("GET", "/api/health", Value::Null);
        r.host = "evil.example:7420".into();
        assert_eq!(route(&a, &r).0, 403);
        let mut r = req("POST", "/api/kesherd/models/load", json!({ "name": "m" }));
        r.origin = Some("https://evil.example".into());
        assert_eq!(route(&a, &r).0, 403);
        assert!(loopback_host("[::1]:7420") && loopback_host("localhost") && !loopback_host("127.0.0.1.evil.example"));
    }

    #[test]
    fn notes_models_and_search_round_trip() {
        let a = app("roundtrip");
        assert_eq!(route(&a, &req("GET", "/api/kesherd/status", Value::Null)).1["journalMode"], "wal");
        assert_eq!(route(&a, &req("POST", "/api/kesherd/notes", json!({ "body": "deploy notes", "vector": [1, 0] }))).0, 200);
        let (_, v) = route(&a, &req("GET", "/api/kesherd/search?q=deploy%20notes", Value::Null));
        assert_eq!(v["hits"][0]["body"], "deploy notes");
        let (_, v) = route(&a, &req("POST", "/api/kesherd/search/vector", json!({ "vector": [0.9, 0.1], "k": 1 })));
        assert_eq!(v["hits"][0]["body"], "deploy notes");
        assert_eq!(route(&a, &req("POST", "/api/kesherd/models/load", json!({ "name": "m" }))).1["cold"], true);
        assert_eq!(route(&a, &req("POST", "/api/kesherd/models/load", json!({ "name": "m" }))).1["cold"], false);
        assert_eq!(route(&a, &req("GET", "/api/kesherd/models", Value::Null)).1["models"][0]["name"], "m");
        assert_eq!(percent_decode("a%2Fb+c%"), "a/b c%");
    }
}
