//! K43, a file the editors bring in pieces (editor-upload.ts), as a library. The chat's folder is written by the app,
//! its agent and its programs, and a second writer gains nothing (docs/KESHERD.md), so the route stays in TypeScript and
//! the app asks nothing here.
#![allow(dead_code)] // the app does not call it yet

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use super::collab::label_char;
use super::Route;

pub(super) static ROUTES: &[Route] = &[];

const MAX_BYTES: f64 = 1024.0 * 1024.0 * 1024.0;
const MAX_PIECE: usize = 16 * 1024 * 1024;
const MAX_PIECES: f64 = 256.0;

/// A name made safe to store: no folders, letters, digits, spaces and `._()-`, at most 120 characters.
pub(super) fn clean_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let last = if last.chars().all(|c| c == '.') { "" } else { last };
    let kept: String = last.chars().map(|c| if label_char(c) || "()".contains(c) { c } else { '_' }).collect();
    let cut = String::from_utf16_lossy(&kept.encode_utf16().take(120).collect::<Vec<_>>());
    Some(cut.trim_start_matches('.')).filter(|n| !n.is_empty()).unwrap_or("file").to_string()
}

/// What an allowed extension is for.
fn kind(extension: &str) -> Option<&'static str> {
    Some(match extension {
        "glb" | "gltf" | "fbx" | "obj" | "stl" | "ply" => "model",
        "bin" | "mtl" => "part",
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" => "image",
        "wav" | "mp3" | "ogg" | "opus" | "flac" | "m4a" | "aac" => "audio",
        "mp4" | "webm" | "mov" | "m4v" | "mkv" => "video",
        _ => return None,
    })
}

/// The cleaned name and its kind, or why the file is refused.
pub(super) fn check(name: &str, size: f64) -> Result<(String, &'static str), &'static str> {
    let clean = clean_name(name);
    let extension = clean.rsplit_once('.').map_or("", |(_, e)| e).to_lowercase();
    let kind = kind(&extension).ok_or("This kind of file cannot be opened in the editors (a model, picture, sound or video).")?;
    if !size.is_finite() || size <= 0.0 {
        return Err("The file is empty.");
    }
    if size > MAX_BYTES {
        return Err("A file up to 1 GB.");
    }
    Ok((clean, kind))
}

/// One piece of a file, as the page sends it.
pub(super) struct Piece<'a> {
    pub folder: &'a Path,
    pub id: &'a str,
    pub index: f64,
    pub total: f64,
    pub name: &'a str,
    pub size: f64,
    pub bytes: &'a [u8],
}

/// Waiting for more pieces, or the finished file.
#[derive(Debug, PartialEq)]
pub(super) enum Saved {
    Waiting(usize),
    Done { path: PathBuf, name: String },
}

/// A refused piece (status and words for the page), or a disk error.
#[derive(Debug)]
pub(super) enum Refused {
    Page(u16, &'static str),
    Disk(io::Error),
}

impl From<io::Error> for Refused {
    fn from(e: io::Error) -> Self {
        Self::Disk(e)
    }
}

fn checked(p: &Piece<'_>) -> Result<String, Refused> {
    let (name, _) = check(p.name, p.size).map_err(|e| Refused::Page(415, e))?;
    let no = |words| Err(Refused::Page(400, words));
    if !(8..=40).contains(&p.id.len()) || !p.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return no("The upload id is not valid.");
    }
    if p.total.fract() != 0.0 || !(1.0..=MAX_PIECES).contains(&p.total) {
        return no("Too many pieces.");
    }
    if p.index.fract() != 0.0 || !(0.0..p.total).contains(&p.index) {
        return no("This piece's place is not valid.");
    }
    if p.bytes.is_empty() {
        return no("An empty piece.");
    }
    if p.bytes.len() > MAX_PIECE {
        return Err(Refused::Page(413, "A piece up to 16 MB."));
    }
    Ok(name)
}

/// A new file in `dir` under `name`, or under `name (2)`, `name (3)`… when that is taken.
fn fresh(dir: &Path, name: &str) -> io::Result<(PathBuf, fs::File)> {
    let (stem, extension) = name.rfind('.').map_or((name, ""), |at| name.split_at(at));
    let mut path = dir.join(name);
    let mut n = 2;
    loop {
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
        path = dir.join(format!("{stem} ({n}){extension}"));
        n += 1;
    }
}

/// Keeps one piece; with the last one, joins them in order into `shared/<name>` and checks the joined size.
pub(super) fn save_piece(p: &Piece<'_>) -> Result<Saved, Refused> {
    let name = checked(p)?;
    let tmp = p.folder.join(".upload-tmp").join(p.id);
    fs::create_dir_all(&tmp)?;
    fs::write(tmp.join(format!("{:04}.part", p.index as u32)), p.bytes)?;
    let mut have: Vec<PathBuf> = fs::read_dir(&tmp)?.filter_map(Result::ok).map(|e| e.path()).filter(|f| f.extension().is_some_and(|e| e == "part")).collect();
    have.sort();
    if (have.len() as f64) < p.total {
        return Ok(Saved::Waiting(have.len()));
    }
    let dir = p.folder.join("shared");
    fs::create_dir_all(&dir)?;
    let (path, mut out) = fresh(&dir, &name)?;
    let joined = have.iter().try_fold(0u64, |sum, part| {
        let bytes = fs::read(part)?;
        out.write_all(&bytes)?;
        Ok::<_, io::Error>(sum + bytes.len() as u64)
    });
    let _ = fs::remove_dir_all(&tmp);
    let joined = joined?;
    if joined as f64 != p.size {
        drop(out);
        fs::remove_file(&path)?;
        return Err(Refused::Page(400, "The pieces do not add up to the file's size."));
    }
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Saved::Done { path, name })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::Value;

    #[test]
    fn the_answers_are_those_of_the_typescript() {
        let dir = std::env::temp_dir().join(format!("kesherd-upload-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mut count = 0;
        for (function, input, out, line) in super::super::golden(include_str!("../../tests/fixtures/editor-upload.jsonl")) {
            count += 1;
            let t = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
            let n = |k: &str| input.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
            let s = |t: &str| Value::Str(t.to_string());
            let got = match function.as_str() {
                "name" => s(&clean_name(t("name"))),
                "check" => match check(t("name"), n("size")) {
                    Ok((name, kind)) => Value::Arr(vec![s(&name), s(kind)]),
                    Err(e) => s(e),
                },
                "piece" => {
                    let piece = Piece { folder: &dir, id: t("id"), index: n("index"), total: n("total"), name: t("name"), size: n("size"), bytes: t("bytes").as_bytes() };
                    match save_piece(&piece) {
                        Ok(Saved::Waiting(received)) => Value::number(received as f64),
                        Ok(Saved::Done { path, name }) => Value::Arr(vec![s(&name), s(&fs::read_to_string(path).expect("the file"))]),
                        Err(Refused::Page(status, words)) => Value::Arr(vec![Value::number(status.into()), s(words)]),
                        Err(Refused::Disk(e)) => panic!("{e}"),
                    }
                }
                other => panic!("unknown function {other}"),
            };
            assert_eq!(got.write(), out.write(), "{line}");
        }
        assert!(count > 40, "{count}");
        let _ = fs::remove_dir_all(dir);
    }
}
