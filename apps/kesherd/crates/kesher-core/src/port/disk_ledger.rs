//! `GET /api/pc-health/disk/log` (K80): the newest 60 entries of the disk fix ledger, as `readLedger` of
//! packages/core/src/disk-fix.ts reads `disk-fix-log.jsonl`; read-only. Change both sides together. Declined, so the app
//! reads it itself: any line that is not an entry written as `JSON.stringify` writes it, and a file over 16 MB.

use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use crate::api::{Host, Json, Response};
use crate::store_files::{as_javascript, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/pc-health/disk/log", handle: |_, host| log(host).unwrap_or_else(Response::declined) }];

const LIMIT: usize = 60;
const MAX_LEDGER: u64 = 16 * 1024 * 1024;

fn log(host: &dyn Host) -> Option<Response> {
    let text = ledger_text(&host.data_dir()?.join("disk-fix-log.jsonl"))?;
    Some(Response::ok(&Json::Obj(vec![("log".into(), Json::Arr(entries(&text)?))])))
}

/// The ledger's text; empty when there is none yet.
fn ledger_text(file: &Path) -> Option<String> {
    match fs::metadata(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Some(String::new()),
        _ => read_text(file, MAX_LEDGER),
    }
}

/// Newest first; a later `undone` or `purged` line marks the entry's `state`.
fn entries(text: &str) -> Option<Vec<Json>> {
    let mut by_id: HashMap<String, Json> = HashMap::new();
    let mut order = Vec::new();
    for line in text.split('\n').filter(|line| !line.is_empty()) {
        let entry = Json::parse(line).filter(|v| v.write() == line && as_javascript(v))?;
        let id = entry.get("id")?.as_str()?.to_string();
        match entry.get("event") {
            None => {
                order.push(id.clone());
                by_id.insert(id, entry);
            }
            Some(event) => {
                let state = event.as_str().filter(|e| matches!(*e, "undone" | "purged"))?;
                if let Some(Json::Obj(members)) = by_id.get_mut(&id) {
                    match members.iter_mut().find(|(key, _)| key == "state") {
                        Some((_, old)) => *old = Json::text(state),
                        None => members.push(("state".into(), Json::text(state))),
                    }
                }
            }
        }
    }
    order.iter().rev().take(LIMIT).map(|id| by_id.get(id).cloned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_first_with_later_events_and_nothing_unusual() {
        let text = "{\"id\":\"a@1\",\"bytes\":5}\n{\"id\":\"b@2\"}\n{\"id\":\"a@1\",\"event\":\"undone\"}\n{\"id\":\"gone\",\"event\":\"purged\"}\n";
        let out = Json::Arr(entries(text).unwrap()).write();
        assert_eq!(out, "[{\"id\":\"b@2\"},{\"id\":\"a@1\",\"bytes\":5,\"state\":\"undone\"}]");
        for left_to_the_app in ["{\"id\":\"a\"", "{ \"id\":\"a\"}", "{\"id\":1}", "null", "{\"id\":\"a\",\"event\":\"\"}"] {
            assert!(entries(left_to_the_app).is_none(), "{left_to_the_app}");
        }
        let many: String = (0..70).map(|n| format!("{{\"id\":\"{n}\"}}\n")).collect();
        assert_eq!(entries(&many).unwrap().len(), LIMIT);
    }
}
