//! `POST /api/images/info`: what `GET /api/images/:id/info` (packages/core/src/routes/image-edit.ts) says about a stored
//! picture, read from its record and its file's header. No pixel is decoded, so a picture of any claimed size costs a
//! few short reads. The app names the assets folder. Change both sides together.
//!
//! The picture's edits stay in TypeScript: a resize is `sharp`'s, whose pixels another library does not reproduce, and a
//! new version is written by the app's asset store (one writer). Anything unusual is declined and the app answers.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::api::{Json, Request, Response};
use crate::store_files::read_text;

use super::asset_records::{asset_id, extension};
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/images/info", handle: |req, _| info(req).unwrap_or_else(Response::declined) }];

const MAX_RECORD: u64 = 1024 * 1024;
/// Node's `readFile` refuses a file from 2 GiB on.
const MAX_FILE: u64 = i32::MAX as u64;
/// A JPEG with more segments than this before its frame is left to the app.
const MAX_SEGMENTS: usize = 4096;

/// Up to `N` bytes at `at`, and how many there were.
fn at<const N: usize>(file: &mut File, at: u64) -> Option<([u8; N], usize)> {
    file.seek(SeekFrom::Start(at)).ok()?;
    let (mut out, mut got) = ([0; N], 0);
    while got < N {
        match file.read(&mut out[got..]).ok()? {
            0 => break,
            n => got += n,
        }
    }
    Some((out, got))
}

/// `imageSize` of image-ops.ts: a PNG's, GIF's or JPEG's size from its header. `Some(None)` where the app finds none.
fn size(file: &mut File, len: u64) -> Option<Option<(u32, u32)>> {
    let (head, _) = at::<24>(file, 0)?;
    let be16 = |b: &[u8]| u32::from(u16::from_be_bytes([b[0], b[1]]));
    let le16 = |b: &[u8]| u32::from(u16::from_le_bytes([b[0], b[1]]));
    let be32 = |b: &[u8]| u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
    if len > 24 && head[..4] == [0x89, b'P', b'N', b'G'] {
        return Some(Some((be32(&head[16..]), be32(&head[20..]))));
    }
    if len > 10 && head.starts_with(b"GIF") {
        return Some(Some((le16(&head[6..]), le16(&head[8..]))));
    }
    if len > 4 && head.starts_with(&[0xff, 0xd8]) {
        let mut i = 2;
        for _ in 0..MAX_SEGMENTS {
            if i + 9 >= len {
                return Some(None);
            }
            let (seg, got) = at::<9>(file, i)?;
            if got < 9 {
                return None;
            }
            if seg[0] != 0xff {
                return Some(None);
            }
            if matches!(seg[1], 0xc0..=0xcf) && !matches!(seg[1], 0xc4 | 0xc8 | 0xcc) {
                return Some(Some((be16(&seg[7..]), be16(&seg[5..]))));
            }
            i += 2 + u64::from(be16(&seg[2..]));
        }
        return None;
    }
    Some(None)
}

/// A record's text as both sides read it: the reader here turns half a surrogate pair into U+FFFD.
fn text(value: &Json) -> Option<&str> {
    value.as_str().filter(|s| !s.contains('\u{fffd}'))
}

/// The route's answer for one asset of `dir`; `None` for everything the app must say itself.
fn picture(dir: &Path, id: &str) -> Option<Json> {
    let record = dir.join(format!("{id}.json"));
    if !asset_id(id) || !fs::symlink_metadata(&record).ok()?.is_file() {
        return None;
    }
    let asset = Json::parse(&read_text(&record, MAX_RECORD)?)?;
    if text(asset.get("id")?)? != id || text(asset.get("kind")?)? != "image" {
        return None;
    }
    let mime = text(asset.get("mimeType")?)?;
    let path = dir.join(format!("{id}.{}", extension(mime)));
    // Asked before opening, which would wait on a pipe.
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return None;
    }
    let mut file = File::open(&path).ok()?;
    let mut out = vec![("id".to_string(), Json::text(id)), ("mimeType".to_string(), Json::text(mime)), ("bytes".to_string(), Json::number(meta.len() as f64))];
    if let Some((width, height)) = size(&mut file, meta.len())? {
        out.push(("width".into(), Json::number(f64::from(width))));
        out.push(("height".into(), Json::number(f64::from(height))));
    }
    match asset.get("sourceModelId") {
        None | Some(Json::Null) => {}
        Some(model) => {
            let model = text(model)?;
            if !model.is_empty() {
                out.push(("model".into(), Json::text(model)));
            }
        }
    }
    let made = match asset.get("meta") {
        None | Some(Json::Null) => None,
        Some(m @ Json::Obj(_)) => Some(m),
        Some(_) => return None,
    };
    let member = |key: &str| made.and_then(|m| m.get(key));
    let string = |key: &str| match member(key) {
        Some(value @ Json::Str(_)) => text(value).map(Some),
        _ => Some(None),
    };
    if let Some(prompt) = string("prompt")? {
        out.push(("prompt".into(), Json::text(prompt)));
    }
    let version = match member("version") {
        Some(n @ Json::Num(_)) => n.clone(),
        _ => Json::number(1.0),
    };
    out.push(("version".into(), version));
    if let Some(parent) = string("parent")? {
        out.push(("parent".into(), Json::text(parent)));
    }
    Some(Json::Obj(out))
}

fn info(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let dir = PathBuf::from(body.get("dir")?.as_str()?);
    if !dir.is_absolute() {
        return None;
    }
    Some(Response::ok(&picture(&dir, body.get("id")?.as_str()?)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

    fn size_of(name: &str, bytes: &[u8]) -> Option<Option<(u32, u32)>> {
        let path = std::env::temp_dir().join(format!("kesher-image-edit-{}-{name}", std::process::id()));
        fs::write(&path, bytes).unwrap();
        let out = size(&mut File::open(&path).unwrap(), bytes.len() as u64);
        fs::remove_file(&path).unwrap();
        out
    }

    #[test]
    fn sizes_come_from_the_header_alone() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\xff\xff\xff\xff\0\0\0\x02\x08".to_vec();
        assert_eq!(size_of("png", &png), Some(Some((u32::MAX, 2))));
        png.truncate(24);
        assert_eq!(size_of("cut", &png), Some(None));
        assert_eq!(size_of("gif", b"GIF89a\x03\x00\x04\x00\x00"), Some(Some((3, 4))));
        assert_eq!(size_of("jpeg", b"\xff\xd8\xff\xe0\x00\x04ab\xff\xc2\x00\x0b\x08\x00\x07\x00\x09\x00"), Some(Some((9, 7))));
        assert_eq!(size_of("text", b"not a picture at all, only text"), Some(None));
        let many = [&[0xffu8, 0xd8][..], &[0xff, 0xe0, 0, 2].repeat(MAX_SEGMENTS + 4)].concat();
        assert_eq!(size_of("segments", &many), None, "left to the app");
    }

    #[test]
    fn only_a_plain_picture_record_is_answered() {
        let dir = std::env::temp_dir().join(format!("kesher-image-records-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let answer = |record: &str| {
            fs::write(dir.join(format!("{ID}.json")), record.replace("ID", ID)).unwrap();
            picture(&dir, ID).map(|j| j.write())
        };
        fs::write(dir.join(format!("{ID}.png")), b"x").unwrap();
        let plain = answer(r#"{"id":"ID","kind":"image","mimeType":"image/png","meta":{"prompt":"a cat","version":2}}"#);
        assert_eq!(plain.unwrap(), format!(r#"{{"id":"{ID}","mimeType":"image/png","bytes":1,"prompt":"a cat","version":2}}"#));
        for left in [r#"{"id":"ID","kind":"video","mimeType":"image/png"}"#, r#"{"id":"ID","kind":"image","mimeType":"image/webp"}"#, r#"{"id":"ID","kind":"image","mimeType":"image/png","meta":[1]}"#, r#"{"id":"ID","kind":"image","mimeType":"image/png","meta":{"prompt":"\ud800"}}"#, "{"] {
            assert_eq!(answer(left), None, "{left}");
        }
        assert_eq!(picture(&dir, "../../../../../../../../../etc/passwd"), None);
        fs::remove_dir_all(&dir).unwrap();
    }
}
