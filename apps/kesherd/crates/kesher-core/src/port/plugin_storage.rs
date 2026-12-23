//! `GET /api/plugins/:id/storage/:key` (K92), a plugin page's saved value, as packages/core/src/routes/plugins.ts
//! answers it; read-only, the app writes. Change both sides together. A bad name is the app's to refuse, and a file not
//! written as `JSON.stringify` writes it is the app's to read.

use crate::api::{Host, Json, Request, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/plugins/:id/storage/:key", handle: |req, host| value(req, host).unwrap_or_else(Response::declined) }];

/// 1 to `max` of the bytes that pass.
fn made_of(text: &str, max: usize, fits: fn(u8) -> bool) -> bool {
    !text.is_empty() && text.len() <= max && text.bytes().all(fits)
}

fn value(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let id = req.param("id")?;
    let key = req.param("key")?;
    // `^[a-z0-9-]+$` and `^[\w.-]{1,80}$`: neither lets the path leave the folder.
    let plain_id = made_of(id, 200, |b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    let plain_key = made_of(key, 80, |b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'));
    if !plain_id || !plain_key {
        return None;
    }
    let file = host.data_dir()?.join("plugin-data").join(id).join("storage").join(format!("{key}.json"));
    // A file that is not there reads as `null`, as in the app; one that cannot be read is left to it.
    let value = match std::fs::metadata(&file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Json::Null,
        _ => parse_json(&file)?,
    };
    Some(Response::ok(&Json::Obj(vec![("value".into(), value)])))
}
