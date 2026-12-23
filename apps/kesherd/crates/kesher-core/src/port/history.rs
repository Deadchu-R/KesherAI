//! `GET /api/history`, `/api/history/changes` and `/api/history/:kind/:id` (K6), as
//! packages/core/src/routes/history.ts answers them from `history.db`; read-only. Change both sides together. Whatever
//! the app would refuse, or read otherwise, is declined, so the app answers it itself.

use crate::api::{Host, Json, Request, Response};
use crate::json::Wire;
use crate::store::api::{HistoryChangesQuery, HistoryKind, HistoryQuery, HistoryStore};
use crate::store::history::SqliteHistory;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/history", handle: |req, host| list(req, host).unwrap_or_else(|no| no) },
    Route { method: "GET", pattern: "/api/history/changes", handle: |req, host| changes(req, host).unwrap_or_else(|no| no) },
    Route { method: "GET", pattern: "/api/history/:kind/:id", handle: |req, host| item(req, host).unwrap_or_else(|no| no) },
];

fn open(host: &dyn Host) -> Result<SqliteHistory, Response> {
    let dir = host.data_dir().ok_or_else(Response::declined)?;
    SqliteHistory::open_read(&dir.join("history.db")).map_err(|_| Response::declined())
}

fn kind_of(text: &str) -> Result<HistoryKind, Response> {
    HistoryKind::from_value(&Json::text(text)).ok_or_else(Response::declined)
}

/// A number of the query: absent, or plain digits (empty is JavaScript's 0). Anything else `Number()` reads its own way.
fn number(req: &Request<'_>, name: &str) -> Result<Option<usize>, Response> {
    match req.query(name)? {
        None => Ok(None),
        Some(text) if text.is_empty() => Ok(Some(0)),
        Some(text) if text.len() <= 15 && text.bytes().all(|b| b.is_ascii_digit()) => text.parse().map(Some).map_err(|_| Response::declined()),
        Some(_) => Err(Response::declined()),
    }
}

/// `{"backend":"sqlite", …the members}`.
fn with_backend(members: Vec<(String, Json)>) -> Response {
    let mut all = vec![("backend".to_string(), Json::text("sqlite"))];
    all.extend(members);
    Response::ok(&Json::Obj(all))
}

fn list(req: &Request<'_>, host: &dyn Host) -> Result<Response, Response> {
    let kind = req.query("kind")?.map(|k| kind_of(&k)).transpose()?;
    let q = req.query("q")?;
    // The app cuts a longer one by UTF-16 units.
    if q.as_ref().is_some_and(|q| q.encode_utf16().count() > 200) {
        return Err(Response::declined());
    }
    let query = HistoryQuery { kind, q, before: req.query("before")?, limit: number(req, "limit")? };
    let items = open(host)?.list(&query).map_err(|_| Response::declined())?;
    Ok(with_backend(vec![("items".into(), items.to_value())]))
}

fn changes(req: &Request<'_>, host: &dyn Host) -> Result<Response, Response> {
    let since = number(req, "since")?.unwrap_or(0) as u64;
    let query = HistoryChangesQuery { since, limit: number(req, "limit")?, max_bytes: None };
    let page = open(host)?.changes(&query).map_err(|_| Response::declined())?;
    match page.to_value() {
        Json::Obj(members) => Ok(with_backend(members)),
        _ => Err(Response::declined()),
    }
}

fn item(req: &Request<'_>, host: &dyn Host) -> Result<Response, Response> {
    let kind = kind_of(req.param("kind").unwrap_or_default())?;
    let found = open(host)?.get(kind, req.param("id").unwrap_or_default()).map_err(|_| Response::declined())?;
    let item = found.ok_or_else(|| Response::error(404, "Not in the history."))?;
    Ok(Response::ok(&item.to_value()))
}
