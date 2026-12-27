//! `GET /api/claude/usage` (K95): the last reading of the Claude plan's usage, from `claude-code/quota.json`, as
//! `readClaudeQuota` (packages/core/src/claude-exec.ts) and the view of packages/core/src/routes/claude-usage.ts give it:
//! percents and reset times only, no other member of the file. Read-only; the check itself runs Claude and stays in the
//! app. Change both sides together. Declined, so the app reads it itself: a file not written as `JSON.stringify` writes
//! it, and one over 64 KiB.

use std::fs;
use std::io::ErrorKind;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::api::{Host, Json, Response};
use crate::store_files::{as_javascript, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/claude/usage", handle: |_, host| usage(host).unwrap_or_else(Response::declined) }];

const MAX_QUOTA: u64 = 64 * 1024;

fn usage(host: &dyn Host) -> Option<Response> {
    let file = host.data_dir()?.join("claude-code").join("quota.json");
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_millis() as f64;
    match fs::metadata(&file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Some(Response::ok(&Json::Obj(Vec::new()))),
        _ => Some(Response::ok(&view(&read_text(&file, MAX_QUOTA)?, now)?)),
    }
}

/// The page's view of the file's text; `{}` for a file without a reading time.
fn view(text: &str, now: f64) -> Option<Json> {
    let quota = Json::parse(text).filter(|v| v.write() == text && as_javascript(v))?;
    let mut out = Vec::new();
    if let Some(at @ Json::Num(_)) = quota.get("at") {
        out.push(("at".into(), at.clone()));
        for name in ["fiveHour", "sevenDay"] {
            if let Some(window) = quota.get(name).and_then(|w| window(w, now)) {
                out.push((name.into(), window));
            }
        }
    }
    Some(Json::Obj(out))
}

/// One window: the percent only until it resets.
fn window(saved: &Json, now: f64) -> Option<Json> {
    let used = saved.get("usedPercentage")?.as_f64()?;
    let resets = saved.get("resetsAt")?;
    let mut out = Vec::new();
    if resets.as_f64()? > now {
        // `+ 0.0`: JavaScript writes -0 as 0.
        out.push(("percent".into(), Json::number(used.clamp(0.0, 100.0).round() + 0.0)));
    }
    out.push(("resetsAt".into(), resets.clone()));
    Some(Json::Obj(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_percents_and_times_and_nothing_unusual() {
        let text = r#"{"fiveHour":{"usedPercentage":41.5,"resetsAt":2000,"token":"x"},"sevenDay":{"usedPercentage":140,"resetsAt":1000},"at":900,"account":"y"}"#;
        assert_eq!(view(text, 1000.0).unwrap().write(), r#"{"at":900,"fiveHour":{"percent":42,"resetsAt":2000},"sevenDay":{"resetsAt":1000}}"#);
        for empty in ["{}", "null", "[1]", r#"{"at":"900"}"#, r#"{"fiveHour":{"usedPercentage":1,"resetsAt":2000}}"#] {
            assert_eq!(view(empty, 1.0).unwrap().write(), "{}", "{empty}");
        }
        assert_eq!(view(r#"{"at":1,"fiveHour":{"usedPercentage":"5","resetsAt":2}}"#, 1.0).unwrap().write(), r#"{"at":1}"#);
        for left_to_the_app in ["", "{\"at\":1", "{ \"at\":1}", r#"{"at":1,"at":2}"#, r#"{"at":1.50}"#] {
            assert!(view(left_to_the_app, 1.0).is_none(), "{left_to_the_app}");
        }
    }
}
