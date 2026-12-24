//! `GET /api/chat-reports` (K46): one row for each saved report, from `chat-reports/<id>/report.json`, which the lists of
//! reports and of uploaded chats are made of (`list` and `chats` in packages/core/src/chat-report.ts); read-only. The app
//! orders the rows and makes both lists. Change both sides together. A report that cannot be read as the app would read
//! it leaves the list to the app.

use crate::api::{Host, Json, Response};
use crate::store_files::{list_folder, parse_json};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/chat-reports", handle: |_, host| reports(host).unwrap_or_else(Response::declined) }];

/// The most reports.
const MAX: usize = 5000;

fn reports(host: &dyn Host) -> Option<Response> {
    let dir = host.data_dir()?.join("chat-reports");
    let mut rows = Vec::new();
    for (id, _) in list_folder(&dir)? {
        // `^[\w-]{8,64}$`: any other name is no report.
        if !(8..=64).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            continue;
        }
        let file = dir.join(&id).join("report.json");
        if std::fs::metadata(&file).is_err_and(|e| matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory)) {
            continue;
        }
        if rows.len() >= MAX {
            return None;
        }
        rows.push(row(&parse_json(&file)?)?);
    }
    Some(Response::ok(&Json::Obj(vec![("reports".into(), Json::Arr(rows))])))
}

/// The members the two lists use, each only when the report has it.
fn row(report: &Json) -> Option<Json> {
    let numbers = report.get("numbers")?;
    let Json::Obj(_) = numbers else { return None };
    report.get("createdAt")?.as_str()?;
    let Json::Arr(people) = numbers.get("people")? else { return None };
    let mut out: Vec<(String, Json)> = ["id", "title", "kind", "status", "createdAt", "source", "hasChat"].iter().filter_map(|k| Some((k.to_string(), report.get(k)?.clone()))).collect();
    out.extend(["messages", "from", "to"].iter().filter_map(|k| Some((k.to_string(), numbers.get(k)?.clone()))));
    out.push(("people".into(), Json::number(people.len() as f64)));
    Some(Json::Obj(out))
}
