//! `POST /api/pc-health/disk/growth` (K80): the comparison behind `GET /api/pc-health/disk/growth`, `fastestGrowing` and
//! `growthBetween` of packages/core/src/disk-snapshots.ts over the folder sizes of two kept scans; read-only. The app
//! says which drive, how many days back and which store it uses. Change both sides together.
//!
//! Declined, so the app compares them itself: a store that cannot be read, or is shaped otherwise, and (Windows) a path
//! with a capital letter beyond ASCII, which the two sides might lower otherwise.

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/pc-health/disk/growth", handle: |req, host| growth(req, host).unwrap_or_else(Response::declined) }];

const MIN_BYTES: i64 = 256 * 1024 * 1024;
const LIMIT: usize = 10;
/// More folders in one scan than this are left to the app.
const MAX_ROWS: usize = 500_000;

#[derive(Clone, Copy)]
struct Scan {
    id: i64,
    at: i64,
    bytes: i64,
}

struct Row {
    path: String,
    depth: i64,
    bytes: i64,
}

struct Grown<'a> {
    row: &'a Row,
    key: String,
    grew: i64,
    is_new: bool,
}

/// A path as it is compared; `None` when JavaScript might lower it otherwise.
fn key(path: &str, caseless: bool) -> Option<String> {
    if !caseless {
        return Some(path.to_string());
    }
    if path.chars().any(|c| !c.is_ascii() && !c.to_lowercase().eq([c])) {
        return None;
    }
    Some(path.to_ascii_lowercase())
}

/// The folders that grew the most; a parent that one of its listed children mostly explains is left out.
fn between<'a>(older: &[Row], newer: &'a [Row], caseless: bool) -> Option<Vec<Grown<'a>>> {
    let mut was = HashMap::new();
    for r in older {
        was.insert(key(&r.path, caseless)?, r.bytes);
    }
    let mut grown = Vec::new();
    for row in newer {
        let key = key(&row.path, caseless)?;
        let old = was.get(&key);
        let grew = row.bytes.checked_sub(old.copied().unwrap_or(0))?;
        if grew >= MIN_BYTES && row.depth > 0 {
            grown.push(Grown { row, grew, is_new: old.is_none(), key });
        }
    }
    // Deepest first: a child is decided before its parent looks at it. Both sorts keep the order of equals.
    grown.sort_by_key(|g| std::cmp::Reverse(g.row.depth));
    let mut kept: Vec<Grown<'a>> = Vec::new();
    for g in grown {
        let explained = kept.iter().any(|c| {
            c.key.starts_with(&g.key) && matches!(c.key.as_bytes().get(g.key.len()), Some(b'/' | b'\\')) && c.grew as f64 >= g.grew as f64 * 0.8
        });
        if !explained {
            kept.push(g);
        }
    }
    kept.sort_by_key(|g| std::cmp::Reverse(g.grew));
    kept.truncate(LIMIT);
    Some(kept)
}

/// The newest scan, and the newest one at least `days` older (or the oldest there is); `scans` oldest first.
fn pick(scans: &[Scan], days: f64) -> Option<(Scan, Scan)> {
    let (to, before) = scans.split_last()?;
    let limit = to.at as f64 - days * 86_400_000.0;
    let from = before.iter().rev().find(|s| s.at as f64 <= limit).or_else(|| before.first())?;
    Some((*from, *to))
}

fn scan_json(s: Scan) -> Json {
    let number = |n: i64| Json::number(n as f64);
    Json::Obj(vec![("id".into(), number(s.id)), ("at".into(), number(s.at)), ("bytes".into(), number(s.bytes))])
}

fn answer(found: Option<(Scan, Scan, Vec<Grown<'_>>)>) -> Response {
    let growth = found.map_or(Json::Null, |(from, to, items)| {
        let items = items.into_iter().map(|g| {
            Json::Obj(vec![
                ("path".into(), Json::text(g.row.path.clone())),
                ("depth".into(), Json::number(g.row.depth as f64)),
                ("grew".into(), Json::number(g.grew as f64)),
                ("bytes".into(), Json::number(g.row.bytes as f64)),
                ("isNew".into(), Json::Bool(g.is_new)),
            ])
        });
        Json::Obj(vec![("from".into(), scan_json(from)), ("to".into(), scan_json(to)), ("items".into(), Json::Arr(items.collect()))])
    });
    Response::ok(&Json::Obj(vec![("growth".into(), growth)]))
}

struct Ask {
    root: String,
    days: f64,
    caseless: bool,
}

fn compare(ask: &Ask, scans: &[Scan], rows: impl Fn(i64) -> Option<Vec<Row>>) -> Option<Response> {
    let Some((from, to)) = pick(scans, ask.days) else { return Some(answer(None)) };
    let (older, newer) = (rows(from.id)?, rows(to.id)?);
    let items = between(&older, &newer, ask.caseless)?;
    Some(answer(Some((from, to, items))))
}

fn from_sqlite(file: &Path, ask: &Ask) -> Option<Response> {
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    db.busy_timeout(Duration::from_secs(2)).ok()?;
    let mut statement = db.prepare("SELECT id, at, bytes FROM scans WHERE root = ?1 ORDER BY at, id").ok()?;
    let scans = statement.query_map([&ask.root], |r| Ok(Scan { id: r.get(0)?, at: r.get(1)?, bytes: r.get(2)? })).ok()?;
    let scans = scans.collect::<Result<Vec<_>, _>>().ok()?;
    compare(ask, &scans, |id| {
        let mut statement = db.prepare("SELECT path, depth, bytes FROM dir_nodes WHERE scan_id = ?1").ok()?;
        let rows = statement.query_map([id], |r| Ok(Row { path: r.get(0)?, depth: r.get(1)?, bytes: r.get(2)? })).ok()?;
        let rows = rows.take(MAX_ROWS + 1).collect::<Result<Vec<_>, _>>().ok()?;
        (rows.len() <= MAX_ROWS).then_some(rows)
    })
}

/// A whole number as JSON holds it.
fn whole(value: &Json) -> Option<i64> {
    let n = value.as_f64()?;
    (n.fract() == 0.0 && n.abs() < 9e15).then_some(n as i64)
}

/// The store of a runtime without SQLite (`JsonStore`): rows as `[path, depth, bytes, files]`.
fn from_json(file: &Path, ask: &Ask) -> Option<Response> {
    let stored = parse_json(file)?;
    let Json::Arr(list) = stored.get("scans")? else { return None };
    let mut scans = Vec::new();
    for s in list {
        if s.get("root")?.as_str()? == ask.root {
            scans.push(Scan { id: whole(s.get("id")?)?, at: whole(s.get("at")?)?, bytes: whole(s.get("bytes")?)? });
        }
    }
    scans.sort_by_key(|s| (s.at, s.id));
    compare(ask, &scans, |id| {
        let scan = list.iter().find(|s| s.get("id").and_then(whole) == Some(id))?;
        let Json::Arr(rows) = scan.get("rows")? else { return None };
        rows.iter()
            .map(|r| match r {
                Json::Arr(r) => Some(Row { path: r.first()?.as_str()?.to_string(), depth: whole(r.get(1)?)?, bytes: whole(r.get(2)?)? }),
                _ => None,
            })
            .collect()
    })
}

fn growth(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = req.json()?;
    let ask = Ask {
        root: body.get("root")?.as_str()?.to_string(),
        days: body.get("days")?.as_f64()?,
        caseless: matches!(body.get("caseless")?, Json::Bool(true)),
    };
    let dir = host.data_dir()?;
    match body.get("store")?.as_str()? {
        "sqlite" => from_sqlite(&dir.join("disk-snapshots.db"), &ask),
        "json" => from_json(&dir.join("disk-snapshots.json"), &ask),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: i64 = 1024 * 1024 * 1024;

    fn row(path: &str, depth: i64, bytes: i64) -> Row {
        Row { path: path.into(), depth, bytes }
    }

    #[test]
    fn a_parent_a_child_explains_is_left_out() {
        let older = [row("C:\\", 0, GB), row("C:\\Users", 1, GB), row("C:\\Users\\a", 2, GB)];
        let newer = [row("C:\\", 0, 9 * GB), row("C:\\USERS", 1, 3 * GB), row("C:\\Users\\a", 2, 3 * GB), row("C:\\new", 1, GB)];
        let got = between(&older, &newer, true).unwrap();
        assert_eq!(got.iter().map(|g| (g.row.path.as_str(), g.grew, g.is_new)).collect::<Vec<_>>(), [("C:\\Users\\a", 2 * GB, false), ("C:\\new", GB, true)]);
        assert!(between(&older, &[row("C:\\É", 1, GB)], true).is_none());
    }

    #[test]
    fn the_scan_to_compare_with() {
        let scans: Vec<Scan> = [0, 5, 9, 10].iter().enumerate().map(|(id, day)| Scan { id: id as i64, at: day * 86_400_000, bytes: 0 }).collect();
        assert_eq!(pick(&scans, 1.0).unwrap().0.id, 2);
        assert_eq!(pick(&scans, 5.0).unwrap().0.id, 1);
        assert_eq!(pick(&scans, 90.0).unwrap().0.id, 0);
        assert!(pick(&scans[..1], 1.0).is_none());
    }
}
