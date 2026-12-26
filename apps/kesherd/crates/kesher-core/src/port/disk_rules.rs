//! `GET /api/pc-health/disk/rules` (K80): the view of the imported cleaning rules, as `rulesView` of
//! packages/core/src/routes/disk-manager.ts builds it from `disk-imported-rules.json`; read-only, the app still imports
//! and clears the rules. Change both sides together. Declined, so the app answers: a file that is not the shape the app
//! writes, a file over 4 MB, and anything JavaScript would write differently.

use std::fs;
use std::io::ErrorKind;

use crate::api::{Host, Json, Response};
use crate::store_files::{as_javascript, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/pc-health/disk/rules", handle: |_, host| rules(host).unwrap_or_else(Response::declined) }];

/// `MAX_RULES_BYTES` of disk-import-rules.ts.
const MAX_RULES_BYTES: &str = "2097152";
const MAX_FILE: u64 = 4 * 1024 * 1024;

fn rules(host: &dyn Host) -> Option<Response> {
    let file = host.data_dir()?.join("disk-imported-rules.json");
    let text = match fs::metadata(&file) {
        Err(e) if e.kind() == ErrorKind::NotFound => "null".to_string(),
        _ => read_text(&file, MAX_FILE)?,
    };
    let value = Json::parse(&text).filter(as_javascript)?;
    Some(Response::ok(&view(&value)?))
}

fn count(n: usize) -> Json {
    Json::number(n as f64)
}

/// The view of the saved file (`null` for none); `None` for any shape the app would not have written.
fn view(file: &Json) -> Option<Json> {
    let max = ("maxBytes".to_string(), Json::Num(MAX_RULES_BYTES.into()));
    if *file == Json::Null {
        return Some(Json::Obj(vec![("imported".into(), Json::Bool(false)), max]));
    }
    let (Json::Arr(rules), Json::Arr(skipped)) = (file.get("rules")?, file.get("skipped")?) else { return None };
    let Json::Num(_) = file.get("total")? else { return None };
    let mut listed = Vec::new();
    for rule in rules.iter().take(100) {
        let Json::Arr(targets) = rule.get("targets")? else { return None };
        listed.push(Json::Obj(vec![
            ("id".into(), Json::text(rule.get("id")?.as_str()?)),
            ("name".into(), Json::text(rule.get("name")?.as_str()?)),
            ("source".into(), Json::text(rule.get("source")?.as_str()?)),
            ("targets".into(), count(targets.len())),
        ]));
    }
    Some(Json::Obj(vec![
        ("imported".into(), Json::Bool(true)),
        ("at".into(), Json::text(file.get("at")?.as_str()?)),
        ("name".into(), Json::text(file.get("name")?.as_str()?)),
        ("total".into(), file.get("total")?.clone()),
        ("count".into(), count(rules.len())),
        ("skipped".into(), count(skipped.len())),
        ("skippedList".into(), Json::Arr(skipped.iter().take(50).cloned().collect())),
        ("rules".into(), Json::Arr(listed)),
        max,
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn none_or_a_saved_file() {
        assert_eq!(view(&Json::Null).unwrap().write(), "{\"imported\":false,\"maxBytes\":2097152}");
        let file = Json::parse("{\"at\":\"t\",\"name\":\"n\",\"total\":3,\"rules\":[{\"id\":\"a\",\"name\":\"A\",\"source\":\"s\",\"targets\":[1,2],\"x\":1}],\"skipped\":[{\"id\":\"b\"}]}").unwrap();
        assert_eq!(
            view(&file).unwrap().write(),
            "{\"imported\":true,\"at\":\"t\",\"name\":\"n\",\"total\":3,\"count\":1,\"skipped\":1,\"skippedList\":[{\"id\":\"b\"}],\"rules\":[{\"id\":\"a\",\"name\":\"A\",\"source\":\"s\",\"targets\":2}],\"maxBytes\":2097152}"
        );
        for left_to_the_app in ["1", "{}", "{\"at\":\"t\",\"name\":\"n\",\"total\":1,\"rules\":[{\"id\":\"a\"}],\"skipped\":[]}"] {
            assert!(view(&Json::parse(left_to_the_app).unwrap()).is_none(), "{left_to_the_app}");
        }
    }
}
