//! `POST /api/bank/records` (K53): the generated assets' records, as `AssetStore.list` (packages/core/src/assets.ts)
//! reads them for the bank behind `GET /api/bank`; read-only. The app names the assets folder and orders the records.
//! Only what the bank uses of a record is answered. Change both sides together. A record the app might read otherwise is
//! declined.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::api::{Json, Request, Response};
use crate::store_files::{list_folder, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/bank/records", handle: |req, _| records(req).unwrap_or_else(Response::declined) }];

const MAX_RECORDS: usize = 40_000;
const MAX_ONE: u64 = 1024 * 1024;
/// The app waits 11 s.
const MAX_TIME: Duration = Duration::from_secs(10);

/// `EXTENSIONS` of assets.ts.
pub(super) fn extension(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "video/mp4" => "mp4",
        "audio/wav" => "wav",
        "audio/mpeg" => "mp3",
        "audio/flac" => "flac",
        "audio/ogg" => "ogg",
        "model/gltf-binary" => "glb",
        "text/plain" => "txt",
        "text/markdown" => "md",
        "application/pdf" => "pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => "docx",
        _ => "bin",
    }
}

/// `^[0-9a-f-]{36}$`.
pub(super) fn asset_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|b| b == b'-' || b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// One record with its file's size; `Some(None)` when the app would not show it.
fn record(dir: &Path, id: &str) -> Option<Option<Json>> {
    let file = dir.join(format!("{id}.json"));
    if !fs::symlink_metadata(&file).ok()?.is_file() {
        return None;
    }
    let asset = Json::parse(&read_text(&file, MAX_ONE)?)?;
    // The file's name is made from the record's id.
    if asset.get("id")?.as_str()? != id {
        return None;
    }
    let mime = asset.get("mimeType")?.as_str()?;
    let created = asset.get("createdAt")?.as_str()?;
    let size = match fs::metadata(dir.join(format!("{id}.{}", extension(mime)))) {
        Ok(meta) if meta.is_file() => meta.len(),
        Err(e) if e.kind() == ErrorKind::NotFound => return Some(None),
        _ => return None,
    };
    let mut out = vec![
        ("id".to_string(), Json::text(id)),
        ("mimeType".to_string(), Json::text(mime)),
        ("createdAt".to_string(), Json::text(created)),
        ("size".to_string(), Json::number(size as f64)),
    ];
    match asset.get("sourceModelId") {
        None | Some(Json::Null) => {}
        Some(Json::Str(s)) => out.push(("sourceModelId".into(), Json::text(s.as_str()))),
        Some(_) => return None,
    }
    let mut meta = Vec::new();
    match asset.get("meta") {
        None | Some(Json::Null) => {}
        Some(m @ Json::Obj(_)) => {
            for key in ["prompt", "use"] {
                if let Some(text) = m.get(key).and_then(Json::as_str) {
                    meta.push((key.to_string(), Json::text(text)));
                }
            }
        }
        Some(_) => return None,
    }
    out.push(("meta".into(), Json::Obj(meta)));
    Some(Some(Json::Obj(out)))
}

fn records(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let dir = PathBuf::from(body.get("dir")?.as_str()?);
    if !dir.is_absolute() {
        return None;
    }
    let deadline = Instant::now() + MAX_TIME;
    let mut out = Vec::new();
    for (name, _) in list_folder(&dir)? {
        let Some(id) = name.strip_suffix(".json").filter(|id| asset_id(id)) else { continue };
        if out.len() >= MAX_RECORDS || Instant::now() > deadline {
            return None;
        }
        if let Some(row) = record(&dir, id)? {
            out.push(row);
        }
    }
    Some(Response::ok(&Json::Obj(vec![("records".into(), Json::Arr(out))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_asset_ids() {
        assert!(asset_id("0f8fad5b-d9cb-469f-a165-70867728950e"));
        assert!(!asset_id("0F8FAD5B-D9CB-469F-A165-70867728950E") && !asset_id("abc"));
    }
}
