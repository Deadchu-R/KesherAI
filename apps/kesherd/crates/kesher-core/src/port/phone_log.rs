//! `GET /api/phone/logs` and `/:name?as=json` (K88), as packages/core/src/routes/phone-log.ts answers them from
//! `phone-logs/`; read-only. Change both sides together. The app refuses any caller but this computer before it asks;
//! the plain-text form of one log stays in the app.

use std::fs;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{list_folder, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/phone/logs", handle: |_, host| list(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/phone/logs/:name", handle: |req, host| one(req, host).unwrap_or_else(Response::declined) },
];

/// The app writes at most `PHONE_LOG_MAX` characters; a larger file is left to it.
const MAX_LOG: u64 = 2 * 1024 * 1024;

/// `^phone-[\dT-]+\.txt$`.
fn is_log(name: &str) -> bool {
    name.strip_prefix("phone-")
        .and_then(|rest| rest.strip_suffix(".txt"))
        .is_some_and(|middle| !middle.is_empty() && middle.bytes().all(|b| b.is_ascii_digit() || b == b'T' || b == b'-'))
}

/// The first line, cut at 200 UTF-16 units as `slice(0, 200)` cuts it (`None` when that would split a character).
fn head_of(text: &str) -> Option<String> {
    let line = text.split('\n').next().unwrap_or("");
    let units: Vec<u16> = line.encode_utf16().take(200).collect();
    String::from_utf16(&units).ok()
}

fn list(host: &dyn Host) -> Option<Response> {
    let dir = host.data_dir()?.join("phone-logs");
    let mut out = Vec::new();
    // Newest first.
    for (name, kind) in list_folder(&dir)?.into_iter().rev() {
        if !is_log(&name) {
            continue;
        }
        if !kind.is_file() {
            return None;
        }
        let head = head_of(&read_text(&dir.join(&name), MAX_LOG)?)?;
        out.push(Json::Obj(vec![("name".into(), Json::text(&name)), ("head".into(), Json::text(&head))]));
    }
    Some(Response::ok(&Json::Obj(vec![("logs".into(), Json::Arr(out))])))
}

fn one(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    if req.query("as").ok()?.as_deref() != Some("json") {
        return None;
    }
    let name = req.param("name").filter(|n| is_log(n))?;
    let file = host.data_dir()?.join("phone-logs").join(name);
    if !fs::symlink_metadata(&file).ok()?.is_file() {
        return None;
    }
    Some(Response::ok(&Json::Obj(vec![("text".into(), Json::text(&read_text(&file, MAX_LOG)?))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_log_name_is_read() {
        assert!(is_log("phone-2026-12-23T10-00-00-000.txt"));
        for bad in ["phone-.txt", "phone-../x.txt", "phone-1.txt.bak", "other-1.txt"] {
            assert!(!is_log(bad), "{bad}");
        }
        assert_eq!(head_of("a\nb").as_deref(), Some("a"));
        assert_eq!(head_of(&format!("{}😀", "x".repeat(199))), None);
    }
}
