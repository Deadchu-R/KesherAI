//! `POST /api/design-proposals` (K50): the `proposal.json` files behind `GET /api/design-proposals` (`readAll` in
//! packages/core/src/design-proposals.ts); read-only. The app names the folder; it asks once, while it holds no text
//! yet, and does all the rest itself (its duplicate rules, the render queue, the shapes of the list). Each file comes as
//! its text, unread. A file left out here is read by the app. Change both sides together.

use std::fs;
use std::path::PathBuf;

use crate::api::{Json, Request, Response};
use crate::store_files::{list_folder, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/design-proposals", handle: |req, _| texts(req).unwrap_or_else(Response::declined) }];

const MAX_DESIGNS: usize = 5000;
const MAX_ONE: u64 = 4 * 1024 * 1024;
const MAX_ALL: usize = 32 * 1024 * 1024;

/// `^d-\d{8}-[0-9a-f]{6}$`.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_design_ids() {
        assert!(design_id("d-20261224-0a1b2c"));
        for bad in ["d-2026122-0a1b2c", "d-20261224-0A1B2C", "candidates", "d-20261224-0a1b2c7"] {
            assert!(!design_id(bad), "{bad}");
        }
    }
}
