//! `GET /api/journal/meetings/:day` and `/api/journal/actions` (K52): `Journal.meetings` and `Journal.openActions`
//! (packages/core/src/journal.ts), from the days' files; read-only. The app first checks who asks. Change both sides
//! together. Declined: a file that is there and cannot be read as the app would, and a value of another kind.

use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::list_folder;

use super::journal_days::{is_day, list, text_of};
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/journal/meetings/:day", handle: |req, host| meetings(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/journal/actions", handle: |_, host| actions(host).unwrap_or_else(Response::declined) },
];

/// The days whose open actions are listed, newest first.
const DAYS: usize = 30;

/// Declines half an emoji: the parser cannot keep it as JavaScript does.
fn answer(items: Vec<(f64, Json)>) -> Option<Response> {
    let body = Json::Arr(items.into_iter().map(|(_, item)| item).collect());
    (!body.write().contains('\u{fffd}')).then(|| Response::ok(&body))
}

fn day_meetings(folder: &Path) -> Option<Vec<(f64, Json)>> {
    let mut found = Vec::new();
    // In name order, as the app lists them: it decides between equal start times.
    for (name, _) in list_folder(folder)? {
        let id = name.strip_suffix(".json").unwrap_or(&name);
        // `^[a-f0-9-]{36}$`: any other name is no meeting.
        if id.len() != 36 || !id.bytes().all(|b| matches!(b, b'a'..=b'f' | b'0'..=b'9' | b'-')) {
            continue;
        }
        // The app reads `<id>.json` for a name without it too.
        if id.len() == name.len() {
            return None;
        }
        let meeting = Json::parse(&text_of(&folder.join(&name))??)?;
        let t0 = meeting.get("t0")?.as_f64()?;
        found.push((t0, meeting));
    }
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    Some(found)
}

fn meetings(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let day = req.param("day")?;
    if !is_day(day) {
        return None;
    }
    answer(day_meetings(&host.data_dir()?.join("journal").join(day).join("meetings"))?)
}

fn actions(host: &dyn Host) -> Option<Response> {
    let journal = host.data_dir()?.join("journal");
    let days: Vec<String> = list_folder(&journal)?.into_iter().map(|(name, _)| name).filter(|name| is_day(name)).collect();
    let mut open = Vec::new();
    for day in days.iter().rev().take(DAYS) {
        let dir = journal.join(day);
        if !dir.is_dir() {
            continue;
        }
        let Some(text) = text_of(&dir.join("insights.json"))? else { continue };
        let all = Json::parse(&text)?;
        for action in list(&all, "actions")? {
            let Json::Obj(members) = action else { return None };
            if action.get("state").and_then(Json::as_str) != Some("open") {
                continue;
            }
            let t = action.get("t")?.as_f64()?;
            let mut members: Vec<_> = members.iter().filter(|(key, _)| key != "day").cloned().collect();
            members.push(("day".into(), Json::text(day.as_str())));
            open.push((t, Json::Obj(members)));
        }
    }
    open.sort_by(|a, b| b.0.total_cmp(&a.0));
    answer(open)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    /// A fresh folder under the temp dir, unique to this test run.
    fn temp_dir() -> PathBuf {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("kesher-journal-reads-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_meeting(dir: &Path, id: &str, t0: f64) {
        let body = format!(r#"{{"t0":{t0},"title":"{id}"}}"#);
        std::fs::write(dir.join(format!("{id}.json")), body).unwrap();
    }

    #[test]
    fn answer_empty_is_an_empty_array() {
        let response = answer(Vec::new()).unwrap();
        assert_eq!(response.status, 200);
        assert_eq!(response.body, "[]");
    }

    #[test]
    fn answer_keeps_the_items_in_the_order_given() {
        let items = vec![(2.0, Json::number(2.0)), (1.0, Json::number(1.0)), (3.0, Json::number(3.0))];
        let response = answer(items).unwrap();
        assert_eq!(response.body, "[2,1,3]");
    }

    #[test]
    fn day_meetings_reads_and_sorts_by_start_time() {
        let dir = temp_dir();
        // Written newest first on purpose: the answer must come back oldest first.
        write_meeting(&dir, "01234567-89ab-cdef-0123-456789abcdef", 200.0);
        write_meeting(&dir, "ffffffff-ffff-ffff-ffff-ffffffffffff", 100.0);
        let found = day_meetings(&dir).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].0, 100.0);
        assert_eq!(found[1].0, 200.0);
        assert_eq!(found[0].1.get("title").and_then(Json::as_str), Some("ffffffff-ffff-ffff-ffff-ffffffffffff"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn day_meetings_missing_folder_is_empty() {
        let dir = std::env::temp_dir().join(format!("kesher-journal-reads-missing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(day_meetings(&dir).unwrap(), Vec::new());
    }
}
