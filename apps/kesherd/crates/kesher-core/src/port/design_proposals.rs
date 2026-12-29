//! A Gemini design's records (K50), `design-proposals/<id>/proposal.json` (packages/core/src/design-proposals.ts).
//! Change both sides together.
//!
//! `POST /api/design-proposals` reads the files behind `GET /api/design-proposals` (`readAll`). The app names the folder;
//! it asks once, while it holds no text yet, and does all the rest itself (its duplicate rules, the render queue, the
//! shapes of the list). Each file comes as its text, unread. A file left out here is read by the app.
//!
//! `/store/design-proposal/:id` is one record as a store kesherd can own (docs/KESHERD.md, "D2"). The app keeps every
//! rule (decisions, duplicates, renders, publishing) and sends the new text; kesherd writes it under the file's lock, as
//! `port/store_file.rs` does. It never makes the design's folder, and its other files stay the app's.

use std::fs;
use std::path::PathBuf;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{list_folder, read_text};

use super::store_file::{read_at, write_at, MAX_ITEM};
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/design-proposals", handle: |req, _| texts(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/store/design-proposal/:id", handle: |req, host| file(req, host).map_or_else(Response::declined, |f| read_at(&f, MAX_ITEM)) },
    Route { method: "POST", pattern: "/store/design-proposal/:id", handle: |req, host| file(req, host).map_or_else(Response::declined, |f| write_at(req, &f, false, MAX_ITEM)) },
];

const MAX_DESIGNS: usize = 5000;
const MAX_ONE: u64 = 4 * 1024 * 1024;
const MAX_ALL: usize = 32 * 1024 * 1024;

/// `^d-\d{8}-[0-9a-f]{6}$`, the ids design-proposals.ts makes.
fn design_id(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 17 && b.starts_with(b"d-") && b[2..10].iter().all(u8::is_ascii_digit) && b[10] == b'-' && b[11..].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
}

fn texts(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let dir = PathBuf::from(body.get("dir")?.as_str()?);
    if !dir.is_absolute() {
        return None;
    }
    let mut out = Vec::new();
    let mut bytes = 0;
    for (id, kind) in list_folder(&dir)? {
        if !design_id(&id) || !kind.is_dir() {
            continue;
        }
        let file = dir.join(&id).join("proposal.json");
        if !fs::symlink_metadata(&file).is_ok_and(|m| m.is_file()) {
            continue;
        }
        let Some(text) = read_text(&file, MAX_ONE) else { continue };
        bytes += text.len();
        if out.len() >= MAX_DESIGNS || bytes > MAX_ALL {
            return None;
        }
        out.push((id, Json::text(text)));
    }
    Some(Response::ok(&Json::Obj(vec![("texts".into(), Json::Obj(out))])))
}

/// One record's file, for an id the app makes.
fn file(req: &Request<'_>, host: &dyn Host) -> Option<PathBuf> {
    let id = req.param("id").filter(|id| design_id(id))?;
    Some(host.data_dir().filter(|d| d.is_dir())?.join("design-proposals").join(id).join("proposal.json"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    #[test]
    fn only_design_ids() {
        assert!(design_id("d-20261224-0a1b2c"));
        for bad in ["d-2026122-0a1b2c", "d-20261224-0A1B2C", "candidates", "d-20261224-0a1b2c7"] {
            assert!(!design_id(bad), "{bad}");
        }
    }

    fn call(host: &FakeHost, method: &str, id: &str, body: &str) -> Response {
        let head = protocol::parse_request(format!("{method} /store/design-proposal/{id} HTTP/1.1").as_bytes()).unwrap();
        let request = Request { head: &head, params: vec![("id", id.to_string())], body: body.into() };
        let route = ROUTES.iter().find(|r| r.method == method && r.pattern == "/store/design-proposal/:id").unwrap();
        (route.handle)(&request, host)
    }

    #[test]
    fn a_record_is_written_only_in_a_design_folder_that_is_there() {
        let dir = std::env::temp_dir().join(format!("kesherd-design-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        let id = "d-20261224-0a1b2c";
        let new = r#"{"was":null,"text":"{}"}"#;
        assert_eq!(call(&host, "POST", id, new).status, 503);
        std::fs::create_dir_all(dir.join("design-proposals").join(id)).unwrap();
        assert_eq!(call(&host, "POST", id, new).status, 200);
        assert_eq!(call(&host, "POST", id, new).status, 409);
        assert_eq!(call(&host, "GET", id, "").body, r#"{"text":"{}"}"#);
        for bad in ["..", "d-20261224-0A1B2C", "d-20261224-0a1b2c0", "candidates"] {
            assert_eq!(call(&host, "GET", bad, "").status, 503, "{bad}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
