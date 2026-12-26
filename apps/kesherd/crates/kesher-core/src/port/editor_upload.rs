//! `POST /api/conversations/:id/files/piece` (K43), as packages/core/src/editor-upload.ts keeps one piece of a file the
//! editors opened and joins the pieces into `shared/`. Change both sides together. Exactly one side writes a piece: the
//! app asks kesherd first, and writes only when kesherd answered anything but 200 (then kesherd wrote nothing). A
//! refusal is a 200 with `{"refused":{"status","error"}}`, so the app never repeats a write that was already made.
//! The body is JSON (`name`, `upload`, `index`, `total`, `size`, `bytes` in base64), so a piece must fit the 1 MB body
//! of a moved route; a bigger piece, a name with a character beyond ASCII, or a folder that is not named is the app's.

use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

use crate::api::{Host, Json, Request, Response};

use super::{folder, Route};

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/conversations/:id/files/piece", handle: |req, host| piece(req, host).unwrap_or_else(Response::declined) }];

/// The extensions the editors take, as `EDITOR_UPLOAD_TYPES`.
const TYPES: [&str; 26] = [
    "glb", "gltf", "fbx", "obj", "stl", "ply", "bin", "mtl", "png", "jpg", "jpeg", "webp", "gif", "bmp", "wav", "mp3", "ogg", "opus", "flac", "m4a", "aac", "mp4", "webm", "mov", "m4v", "mkv",
];
const UPLOAD_MAX: f64 = 1024.0 * 1024.0 * 1024.0;
const CHUNK_MAX: usize = 16 * 1024 * 1024;
const CHUNKS_MAX: f64 = 256.0;

/// One writer at a time: two last pieces must not both join the file.
static WRITER: Mutex<()> = Mutex::new(());

/// A piece the app refuses, with its status.
struct Refused(u16, &'static str);

/// `cleanUploadName` for a name of ASCII only; `None` for any other, which the app cleans.
fn clean_name(name: &str) -> Option<String> {
    if !name.is_ascii() {
        return None;
    }
    let last = name.rsplit(['\\', '/']).next().unwrap_or("");
    let clean: String = if !last.is_empty() && last.bytes().all(|b| b == b'.') {
        String::new()
    } else {
        last.chars().map(|c| if c.is_ascii_alphanumeric() || " ._()-".contains(c) { c } else { '_' }).take(120).collect()
    };
    let clean = clean.trim_start_matches('.');
    Some(if clean.is_empty() { "file".into() } else { clean.into() })
}

/// The standard base64 alphabet with padding, as `Buffer.toString("base64")` writes it.
fn unbase64(text: &str) -> Option<Vec<u8>> {
    let value = |b: u8| match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    };
    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for (i, quad) in bytes.chunks(4).enumerate() {
        let last = (i + 1) * 4 == bytes.len();
        let pad = quad.iter().rev().take_while(|&&b| b == b'=').count();
        if pad > 2 || (pad > 0 && !last) {
            return None;
        }
        let mut n = 0u32;
        for &b in &quad[..4 - pad] {
            n = n << 6 | u32::from(value(b)?);
        }
        n <<= 6 * pad as u32;
        out.extend_from_slice(&n.to_be_bytes()[1..4 - pad]);
    }
    Some(out)
}

fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
}

fn refused(Refused(status, message): Refused) -> Response {
    let inner = Json::Obj(vec![("status".into(), Json::number(f64::from(status))), ("error".into(), Json::text(message))]);
    Response::ok(&Json::Obj(vec![("refused".into(), inner)]))
}

/// A whole number from a JSON number, as `Number.isInteger` sees it.
fn whole(value: Option<&Json>) -> Option<f64> {
    value.and_then(Json::as_f64).filter(|n| n.is_finite() && n.fract() == 0.0)
}

fn piece(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let root = folder(req)?;
    let body = req.json()?;
    let text = |key: &str| body.get(key).and_then(Json::as_str);
    let name = clean_name(text("name")?)?;
    let bytes = unbase64(text("bytes")?)?;
    let size = body.get("size").and_then(Json::as_f64).unwrap_or(f64::NAN);
    let id = text("upload").unwrap_or("");
    let (index, total) = (whole(body.get("index")), whole(body.get("total")));
    let _writer = WRITER.lock().ok()?;
    Some(match save(&root, &name, size, id, index, total, &bytes) {
        Ok(Some(done)) => Response::ok(&Json::Obj(vec![("done".into(), Json::Bool(true)), ("name".into(), Json::text(done))])),
        Ok(None) => Response::ok(&Json::Obj(vec![("done".into(), Json::Bool(false))])),
        Err(Some(why)) => refused(why),
        Err(None) => return None,
    })
}

/// `saveUploadPiece`, in its order. `Ok(Some(name))` the finished file, `Ok(None)` waiting; `Err(None)` when the app
/// must do it (nothing was written then).
fn save(root: &Path, name: &str, size: f64, id: &str, index: Option<f64>, total: Option<f64>, bytes: &[u8]) -> Result<Option<String>, Option<Refused>> {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).filter(|e| !e.is_empty() && TYPES.contains(&e.as_str()));
    if ext.is_none() {
        return Err(Some(Refused(415, "This kind of file cannot be opened in the editors (a model, picture, sound or video).")));
    }
    if !size.is_finite() || size <= 0.0 {
        return Err(Some(Refused(415, "The file is empty.")));
    }
    if size > UPLOAD_MAX {
        return Err(Some(Refused(415, "A file up to 1 GB.")));
    }
    if !(8..=40).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err(Some(Refused(400, "The upload id is not valid.")));
    }
    let total = total.filter(|t| (1.0..=CHUNKS_MAX).contains(t)).ok_or(Some(Refused(400, "Too many pieces.")))?;
    let index = index.filter(|i| *i >= 0.0 && *i < total).ok_or(Some(Refused(400, "This piece's place is not valid.")))?;
    if bytes.is_empty() {
        return Err(Some(Refused(400, "An empty piece.")));
    }
    if bytes.len() > CHUNK_MAX {
        return Err(Some(Refused(413, "A piece up to 16 MB.")));
    }
    let (tmp_root, dir) = (root.join(".upload-tmp"), root.join("shared"));
    // Nothing is written through a link; the app refuses it with the same words.
    if is_link(&tmp_root) || is_link(&dir) {
        return Err(Some(Refused(400, "The upload folder is a link.")));
    }
    let tmp = tmp_root.join(id);
    fs::create_dir_all(&tmp).map_err(|_| None)?;
    fs::write(tmp.join(format!("{:04}.part", index as u32)), bytes).map_err(|_| None)?;
    let mut have: Vec<String> = fs::read_dir(&tmp).map_err(|_| None)?.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|f| f.ends_with(".part")).collect();
    have.sort();
    if (have.len() as f64) < total {
        return Ok(None);
    }
    // From here the pieces are this side's: whatever happens, the folder of pieces goes.
    let joined = join(&dir, &tmp, &have, name, size);
    let _ = fs::remove_dir_all(&tmp);
    joined
}

fn join(dir: &Path, tmp: &Path, have: &[String], name: &str, size: f64) -> Result<Option<String>, Option<Refused>> {
    fs::create_dir_all(dir).map_err(|_| None)?;
    let mut final_name = name.to_string();
    let mut file = None;
    for i in 2.. {
        match fs::OpenOptions::new().write(true).create_new(true).open(dir.join(&final_name)) {
            Ok(f) => {
                file = Some(f);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let at = name.rfind('.').unwrap_or(name.len());
                final_name = format!("{} ({i}){}", &name[..at], &name[at..]);
            }
            Err(_) => return Err(None),
        }
    }
    let mut out = file.ok_or(None)?;
    let path = dir.join(&final_name);
    let written = have.iter().try_for_each(|f| out.write_all(&fs::read(tmp.join(f))?)).and_then(|()| out.flush());
    drop(out);
    // The file is made now: a failure from here is a refusal the app is told, never a second write.
    let ok = written.is_ok() && fs::metadata(&path).is_ok_and(|m| m.len() as f64 == size);
    if !ok {
        let _ = fs::remove_file(&path);
        return Err(Some(Refused(400, "The pieces do not add up to the file's size.")));
    }
    Ok(Some(final_name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned_as_the_app_does() {
        assert_eq!(clean_name("a/b\\c d.png").as_deref(), Some("c d.png"));
        assert_eq!(clean_name("..").as_deref(), Some("file"));
        assert_eq!(clean_name("..x.png").as_deref(), Some("x.png"));
        assert_eq!(clean_name("a:b*.mp4").as_deref(), Some("a_b_.mp4"));
        assert_eq!(clean_name("שלום.png"), None);
    }

    #[test]
    fn base64_reads_what_buffer_writes() {
        assert_eq!(unbase64("aGk=").unwrap(), b"hi");
        assert_eq!(unbase64("aGkh").unwrap(), b"hi!");
        assert_eq!(unbase64("aA==").unwrap(), b"h");
        assert!(unbase64("aG=k").is_none());
        assert!(unbase64("a").is_none());
    }
}
