//! `GET /api/training/datasets` (K101), as `Training.datasets` (packages/core/src/training.ts) reads the datasets
//! folder; read-only. Change both sides together. The rest of the training routes asks running programs and stays in
//! the app; a folder entry it would fail on, or names it might order otherwise, are declined.

use std::fs;

use crate::api::{Host, Json, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/training/datasets", handle: |_, host| datasets(host).unwrap_or_else(Response::declined) }];

fn datasets(host: &dyn Host) -> Option<Response> {
    let dir = host.data_dir()?.join("training").join("datasets");
    let mut names = Vec::new();
    match fs::read_dir(&dir) {
        Ok(entries) => {
            for entry in entries {
                // Node's order of names beyond ASCII differs between systems.
                let name = entry.ok()?.file_name().into_string().ok().filter(|n| n.is_ascii())?;
                if name.ends_with(".jsonl") {
                    names.push(name);
                }
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return None,
    }
    // Node sorts by bytes on Linux; NTFS, which Windows lists from, ignores case.
    if cfg!(windows) {
        names.sort_by_key(|n| n.to_ascii_uppercase());
    } else {
        names.sort();
    }
    let mut out = Vec::new();
    for name in names {
        let file = dir.join(&name);
        let meta = fs::metadata(&file).ok().filter(|m| m.is_file())?;
        let examples = fs::read(&file).ok()?.split(|b| *b == b'\n').filter(|line| !line.is_empty()).count();
        out.push(Json::Obj(vec![
            ("name".into(), Json::text(name.strip_suffix(".jsonl")?)),
            ("file".into(), Json::text(file.to_str()?)),
            ("examples".into(), Json::number(examples as f64)),
            ("bytes".into(), Json::number(meta.len() as f64)),
        ]));
    }
    Some(Response::ok(&Json::Arr(out)))
}
