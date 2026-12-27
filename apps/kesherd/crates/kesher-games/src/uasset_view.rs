//! `GET /v1/uasset`: one Unreal package's header as JSON, the part of `unrealAssetView` (game-inspector.ts) that needs
//! no project index: what it is, its engine, flags, problems and exports. The same answer as `uassetSummary` and
//! `parseUassetHeader` give in TypeScript; a member with no value is `""`.

use std::path::Path;

use kesher_core::json::Value;

use super::uasset::{uasset_summary, UassetHeader};
use super::unreal_assets::read_header;

/// The most exports sent (`MAX_LIST`).
const MAX_LIST: usize = 500;

fn n(x: impl Into<f64>) -> Value {
    Value::number(x.into())
}

fn texts(list: &[String]) -> Value {
    Value::Arr(list.iter().map(Value::text).collect())
}

/// The view of a header read from the file `name` (without its extension) with `size` bytes.
pub fn view(h: &UassetHeader, name: &str, size: u64) -> Value {
    let sum = uasset_summary(h, Some(name));
    let text = |v: Option<String>| Value::text(v.unwrap_or_default());
    let problems = if h.ok { h.problems.clone() } else { vec![h.error.clone().unwrap_or_else(|| "Not readable.".to_string())] };
    let exports = h.exports.iter().take(MAX_LIST).map(|e| {
        Value::Obj(vec![
            ("name".into(), Value::text(&e.object_name)),
            ("className".into(), Value::text(&e.class_name)),
            ("superName".into(), Value::text(e.super_name.clone().unwrap_or_default())),
            ("top".into(), Value::Bool(e.outer == 0)),
            ("size".into(), n(e.serial_size as f64)),
        ])
    });
    Value::Obj(vec![
        ("name".into(), Value::text(sum.name.unwrap_or_else(|| name.to_string()))),
        ("className".into(), text(sum.class_name)),
        ("kind".into(), text(sum.kind)),
        ("parent".into(), text(sum.parent)),
        ("engine".into(), text(h.engine.clone())),
        ("size".into(), n(size as f64)),
        ("unversioned".into(), Value::Bool(h.unversioned)),
        ("cooked".into(), Value::Bool(h.cooked)),
        ("thumbnails".into(), n(h.thumbnails as f64)),
        ("problems".into(), texts(&problems)),
        ("warnings".into(), texts(&h.warnings)),
        ("exportCount".into(), n(h.exports.len() as f64)),
        ("exports".into(), Value::Arr(exports.collect())),
    ])
}

/// The status and body for `file`: 404 for a missing file, a link or a file that cannot be read.
pub fn answer(file: &Path) -> (u16, String) {
    let not_found = || (404, r#"{"error":"the file cannot be read"}"#.to_string());
    let Ok(meta) = std::fs::symlink_metadata(file) else { return not_found() };
    if !meta.is_file() {
        return not_found();
    }
    let Some(header) = read_header(file, meta.len()) else { return not_found() };
    let name = file.file_name().and_then(|s| s.to_str()).unwrap_or_default();
    let stem = name.rfind('.').filter(|at| at + 1 < name.len()).map_or(name, |at| &name[..at]);
    (200, view(&header, stem, meta.len()).write())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_file_is_404_and_junk_is_a_problem() {
        let dir = std::env::temp_dir().join(format!("kesherd-uasset-view-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(answer(&dir.join("none.uasset")).0, 404);
        assert_eq!(answer(&dir).0, 404);
        let junk = dir.join("BP_Junk.uasset");
        std::fs::write(&junk, b"not a package\r\n").unwrap();
        let (status, body) = answer(&junk);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(status, 200);
        let v = Value::parse(&body).unwrap();
        assert_eq!(v.get("name").and_then(Value::as_str), Some("BP_Junk"));
        assert_eq!(v.get("exportCount").and_then(Value::as_f64), Some(0.0));
        assert!(matches!(v.get("problems"), Some(Value::Arr(p)) if p.len() == 1));
    }
}
