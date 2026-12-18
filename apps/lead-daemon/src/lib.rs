//! KesherAI lead daemon: a localhost-only HTTP service (axum on tokio) for the lead chat's router and its agents.
//!
//! - Binds to 127.0.0.1 only. Every `/v1/*` route needs `Authorization: Bearer <key>`; the key is a random 256-bit
//!   hex string kept in `<data_dir>/daemon.key` (owner-only on Unix), made on first start.
//! - Telemetry goes to `<data_dir>/telemetry.db` (SQLite, WAL, numbered migrations, see `db`).
//! - W3C trace context: an incoming `traceparent` is continued (or a new trace is started), the server span is
//!   logged in `requests`, a handoff is logged as a child span in `handoffs`, and the response carries `traceparent`.
//!
//! Tauri v2: call [`start`] from the app's `setup` hook with `tauri::async_runtime::block_on`, keeping the returned
//! [`Daemon`] in managed state (see README.md). The `kesher-lead-daemon` binary runs it on its own.

pub mod db;
pub mod trace;

use axum::{
    extract::{Path, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{from_fn_with_state, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::json;
use std::{
    io,
    net::{Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use trace::TraceContext;

/// The longest handoff summary accepted (context packs stay under 4 KB).
pub const MAX_SUMMARY_BYTES: usize = 4096;

/// Where the daemon keeps its files and which port it asks for (0 = any free port).
#[derive(Clone, Debug)]
pub struct DaemonConfig {
    pub data_dir: PathBuf,
    pub port: u16,
}

/// Shared state of the routes.
#[derive(Clone)]
pub struct AppState {
    db: Arc<Mutex<Connection>>,
    key: Arc<String>,
}

impl AppState {
    /// State over an open store and a bearer key.
    pub fn new(db: Connection, key: String) -> Self {
        AppState { db: Arc::new(Mutex::new(db)), key: Arc::new(key) }
    }
}

/// A running daemon.
pub struct Daemon {
    /// The bound address (always 127.0.0.1).
    pub addr: SocketAddr,
    /// The key file clients read their bearer key from.
    pub key_path: PathBuf,
    /// The server task; abort it to stop the daemon.
    pub task: tokio::task::JoinHandle<io::Result<()>>,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Compares two byte strings in time that does not depend on where they differ.
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Reads the key file, or makes a new random key (owner-only on Unix) when there is none.
pub fn load_or_create_key(path: &std::path::Path) -> io::Result<String> {
    if let Ok(text) = std::fs::read_to_string(path) {
        let key = text.trim().to_string();
        if key.len() >= 32 {
            return Ok(key);
        }
    }
    let key = trace::random_hex(32);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    use std::io::Write;
    opts.open(path)?.write_all(key.as_bytes())?;
    Ok(key)
}

/// Bearer-key check for the `/v1/*` routes.
async fn auth(State(s): State<AppState>, req: Request, next: Next) -> Response {
    let ok = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|k| ct_eq(k.trim().as_bytes(), s.key.as_bytes()));
    if !ok {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "missing or wrong bearer key" }))).into_response();
    }
    next.run(req).await
}

/// Continues or starts the W3C trace, hands it to the route, logs the request span and returns `traceparent`.
async fn trace_layer(State(s): State<AppState>, mut req: Request, next: Next) -> Response {
    let ctx = TraceContext::from_header(req.headers().get("traceparent").and_then(|v| v.to_str().ok()));
    let method = req.method().to_string();
    let path = req.uri().path().to_string();
    req.extensions_mut().insert(ctx.clone());
    let started_at_ms = now_ms();
    let t0 = Instant::now();
    let mut res = next.run(req).await;
    if let Ok(v) = HeaderValue::from_str(&ctx.header()) {
        res.headers_mut().insert("traceparent", v);
    }
    let row = db::RequestRow {
        trace_id: &ctx.trace_id,
        span_id: &ctx.span_id,
        parent_span_id: ctx.parent_span_id.as_deref(),
        method: &method,
        path: &path,
        status: res.status().as_u16(),
        started_at_ms,
        duration_ms: t0.elapsed().as_millis() as i64,
    };
    if let Ok(conn) = s.db.lock() {
        if let Err(e) = db::log_request(&conn, &row) {
            eprintln!("lead-daemon: request log failed: {e}");
        }
    }
    res
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "ok": true, "service": "kesher-lead-daemon", "version": env!("CARGO_PKG_VERSION") }))
}

/// A handoff from one agent to another, with its context-pack summary.
#[derive(Deserialize)]
struct HandoffIn {
    from: String,
    to: String,
    summary: String,
}

async fn handoff(State(s): State<AppState>, Extension(ctx): Extension<TraceContext>, Json(body): Json<HandoffIn>) -> Response {
    let (from, to) = (body.from.trim(), body.to.trim());
    if from.is_empty() || to.is_empty() || from.len() > 64 || to.len() > 64 || body.summary.len() > MAX_SUMMARY_BYTES {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "from/to must be 1-64 chars, summary at most 4096 bytes" }))).into_response();
    }
    let span = ctx.child();
    let logged = s.db.lock().map_err(|_| ()).and_then(|conn| {
        db::log_handoff(&conn, &span.trace_id, &span.span_id, span.parent_span_id.as_deref(), from, to, &body.summary, now_ms())
            .map_err(|e| eprintln!("lead-daemon: handoff log failed: {e}"))
    });
    if logged.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "could not log the handoff" }))).into_response();
    }
    Json(json!({ "trace_id": span.trace_id, "span_id": span.span_id, "traceparent": span.header() })).into_response()
}

async fn get_trace(State(s): State<AppState>, Path(trace_id): Path<String>) -> Response {
    if trace_id.len() != 32 || !trace_id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "trace_id must be 32 lowercase hex chars" }))).into_response();
    }
    let out = match s.db.lock() {
        Ok(conn) => db::trace_json(&conn, &trace_id).ok(),
        Err(_) => None,
    };
    match out {
        Some(j) => Json(j).into_response(),
        None => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "could not read the trace" }))).into_response(),
    }
}

/// The router: `/health` is open, `/v1/*` needs the bearer key; every request is traced and logged.
pub fn app(state: AppState) -> Router {
    let protected = Router::new()
        .route("/v1/handoff", post(handoff))
        .route("/v1/trace/{trace_id}", get(get_trace))
        .route_layer(from_fn_with_state(state.clone(), auth));
    Router::new()
        .route("/health", get(health))
        .merge(protected)
        .layer(from_fn_with_state(state.clone(), trace_layer))
        .with_state(state)
}

/// Opens the store, loads the key and serves on 127.0.0.1. Must run inside a tokio runtime (Tauri's is one).
pub async fn start(cfg: DaemonConfig) -> io::Result<Daemon> {
    std::fs::create_dir_all(&cfg.data_dir)?;
    let key_path = cfg.data_dir.join("daemon.key");
    let key = load_or_create_key(&key_path)?;
    let conn = db::open(&cfg.data_dir.join("telemetry.db")).map_err(io::Error::other)?;
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, cfg.port)).await?;
    let addr = listener.local_addr()?;
    std::fs::write(cfg.data_dir.join("daemon.port"), addr.port().to_string())?;
    let router = app(AppState::new(conn, key));
    let task = tokio::spawn(async move { axum::serve(listener, router).await });
    Ok(Daemon { addr, key_path, task })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    // `Request` above is `Request<Body>`; the builders (`post`, `get`) live on `http::Request<()>`.
    use axum::http::Request as HttpRequest;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    const KEY: &str = "0123456789abcdef0123456789abcdef";
    const TP: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

    fn state() -> (AppState, PathBuf) {
        let path = db::tests::temp_db("app");
        (AppState::new(db::open(&path).unwrap(), KEY.into()), path)
    }

    async fn body_json(res: Response) -> serde_json::Value {
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap()
    }

    fn handoff_req(auth: Option<&str>) -> Request {
        let mut b = HttpRequest::post("/v1/handoff").header("content-type", "application/json").header("traceparent", TP);
        if let Some(a) = auth {
            b = b.header("authorization", a);
        }
        b.body(Body::from(r#"{"from":"lead","to":"coder","summary":"fix the login bug"}"#)).unwrap()
    }

    #[tokio::test]
    async fn rejects_missing_or_wrong_key() {
        let (s, _) = state();
        let res = app(s.clone()).oneshot(handoff_req(None)).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
        let res = app(s).oneshot(handoff_req(Some("Bearer nope"))).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn health_is_open() {
        let (s, _) = state();
        let res = app(s).oneshot(HttpRequest::get("/health").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert!(res.headers().get("traceparent").is_some());
    }

    #[tokio::test]
    async fn trace_id_runs_through_request_and_handoff_logs() {
        let (s, path) = state();
        let auth = format!("Bearer {KEY}");
        let res = app(s.clone()).oneshot(handoff_req(Some(&auth))).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let tp = res.headers().get("traceparent").unwrap().to_str().unwrap().to_string();
        let (tid, server_span, _) = trace::parse_traceparent(&tp).unwrap();
        assert_eq!(tid, "4bf92f3577b34da6a3ce929d0e0e4736");
        let out = body_json(res).await;
        assert_eq!(out["trace_id"], tid);

        let res = app(s)
            .oneshot(HttpRequest::get(format!("/v1/trace/{tid}")).header("authorization", &auth).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let j = body_json(res).await;
        let req0 = &j["requests"][0];
        assert_eq!(req0["span_id"], server_span);
        assert_eq!(req0["parent_span_id"], "00f067aa0ba902b7");
        assert_eq!(req0["path"], "/v1/handoff");
        let h0 = &j["handoffs"][0];
        assert_eq!(h0["parent_span_id"], server_span);
        assert_eq!(h0["span_id"], out["span_id"]);
        assert_eq!(h0["to"], "coder");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[tokio::test]
    async fn listens_on_loopback_only() {
        let dir = db::tests::temp_db("start").parent().unwrap().to_path_buf();
        let d = start(DaemonConfig { data_dir: dir.clone(), port: 0 }).await.unwrap();
        assert_eq!(d.addr.ip(), std::net::IpAddr::V4(Ipv4Addr::LOCALHOST));
        let key = std::fs::read_to_string(&d.key_path).unwrap();
        assert_eq!(key.len(), 64);
        assert_eq!(load_or_create_key(&d.key_path).unwrap(), key);
        d.task.abort();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn constant_time_compare() {
        assert!(ct_eq(b"abc", b"abc"));
        assert!(!ct_eq(b"abc", b"abd"));
        assert!(!ct_eq(b"abc", b"abcd"));
    }
}
