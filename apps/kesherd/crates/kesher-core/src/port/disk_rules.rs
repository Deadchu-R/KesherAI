//! `GET /api/pc-health/disk/rules` (K80): the imported cleaning rules as the page lists them, from
//! `disk-imported-rules.json`, as `importedRulesView` of packages/core/src/disk-import-rules.ts makes it; read-only.
//! Change both sides together. Declined, so the app answers from its memory: a file that is not written as
//! `JSON.stringify` writes it (half written included) or has another shape, and a file over 16 MB.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use crate::api::{Host, Json, Response};
use crate::store_files::{as_javascript, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/pc-health/disk/rules", handle: |_, host| rules(host).unwrap_or_else(Response::declined) }];

/// `MAX_RULES_BYTES`: the largest rules file the app takes.
const MAX_RULES_BYTES: u64 = 2 * 1024 * 1024;
const MAX_KEPT: u64 = 16 * 1024 * 1024;

fn rules(host: &dyn Host) -> Option<Response> {
    Some(Response::ok(&view(&kept(&host.data_dir()?.join("disk-imported-rules.json"))?)?))
}

/// The kept list; `null` when none was ever imported.
fn kept(file: &Path) -> Option<Json> {
    match fs::metadata(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Some(Json::Null),
        _ => {
            let text = read_text(file, MAX_KEPT)?;
            Json::parse(&text).filter(|v| v.write() == text && as_javascript(v))
        }
    }
}

fn view(kept: &Json) -> Option<Json> {
    let max = ("maxBytes".to_string(), Json::Num(MAX_RULES_BYTES.to_string()));
    if matches!(kept, Json::Null) {
        return Some(Json::Obj(vec![("imported".into(), Json::Bool(false)), max]));
    }
    let text = |from: &Json, key: &str| from.get(key).filter(|v| v.as_str().is_some()).map(|v| (key.to_string(), v.clone()));
    let list = |from: &Json, key: &str| match from.get(key) {
        Some(Json::Arr(items)) => Some(items.clone()),
        _ => None,
    };
    let (rules, skipped) = (list(kept, "rules")?, list(kept, "skipped")?);
    let total = kept.get("total").filter(|v| matches!(v, Json::Num(_)))?.clone();
    let shown = rules.iter().take(100).map(|rule| {
        let targets = Json::Num(list(rule, "targets")?.len().to_string());
        Some(Json::Obj(vec![text(rule, "id")?, text(rule, "name")?, text(rule, "source")?, ("targets".into(), targets)]))
    });
    Some(Json::Obj(vec![
        ("imported".into(), Json::Bool(true)),
        text(kept, "at")?,
        text(kept, "name")?,
        ("total".into(), total),
        ("count".into(), Json::Num(rules.len().to_string())),
        ("skipped".into(), Json::Num(skipped.len().to_string())),
        ("skippedList".into(), Json::Arr(skipped.into_iter().take(50).collect())),
        ("rules".into(), Json::Arr(shown.collect::<Option<_>>()?)),
        max,
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_the_kept_rules_and_leaves_another_shape_to_the_app() {
        let of = |text: &str| view(&Json::parse(text).unwrap()).map(|v| v.write());
        assert_eq!(of("null").unwrap(), r#"{"imported":false,"maxBytes":2097152}"#);
        let kept = r#"{"at":"t","name":"n","total":2,"rules":[{"id":"i","name":"a","source":"winapp2","targets":[{},{}]}],"skipped":[{"name":"b","reason":"r"}]}"#;
        assert_eq!(
            of(kept).unwrap(),
            r#"{"imported":true,"at":"t","name":"n","total":2,"count":1,"skipped":1,"skippedList":[{"name":"b","reason":"r"}],"rules":[{"id":"i","name":"a","source":"winapp2","targets":2}],"maxBytes":2097152}"#
        );
        for other in ["{}", r#"{"at":"t","name":"n","total":1,"rules":[{}],"skipped":[]}"#, "[1]"] {
            assert!(of(other).is_none(), "{other}");
        }
    }
}
