//! The approval card of the Wear OS app (packages/core/src/watch-card.ts): a phone message of an ask mapped to what the
//! watch shows. Deny comes first; anything else needs a hold; a yes of a high-risk ask never reaches the card.
//! The message and the card are JSON values, as they are sent. Library only: the app still builds the card.

use kesher_base::js::head;

use crate::engines::js::truthy;
use crate::json::Value;

/// desktop-risk.ts `SUMMARY_MAX`.
const SUMMARY_MAX: usize = 80;
/// How long an acknowledged card keeps the watch app trusted (`WATCH_ACK_TTL_MS`).
pub const WATCH_ACK_TTL_MS: f64 = 24.0 * 60.0 * 60.0 * 1000.0;
/// The Data Layer message paths (`WATCH_PATHS`), by name.
pub const WATCH_PATHS: [(&str, &str); 7] = [
    ("card", "/kesher/approval"),
    ("clear", "/kesher/approval/clear"),
    ("answer", "/kesher/answer"),
    ("seen", "/kesher/answer/seen"),
    ("status", "/kesher/status"),
    ("answered", "/kesher/answered"),
    ("state", "/kesher/state"),
];

/// `[\w-]{32}`.
fn code(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn api(path: &str) -> Option<&str> {
    path.strip_prefix('/').unwrap_or(path).strip_prefix("api/")
}

/// `isWatchAnswerPath`: one of the computer's one-time ask addresses.
pub fn is_watch_answer_path(path: &str) -> bool {
    let Some(rest) = api(path) else { return false };
    if let Some(rest) = rest.strip_prefix("quick-approve/") {
        return rest.strip_suffix("?d=allow").or_else(|| rest.strip_suffix("?d=deny")).is_some_and(code);
    }
    ["quick-run/", "quick-cancel/", "quick-answer/", "quick-install/", "quick-stop/"].iter().any(|p| rest.strip_prefix(p).is_some_and(code))
}

fn is_stop(path: &str) -> bool {
    api(path).is_some_and(|r| r.starts_with("quick-stop/"))
}

fn is_deny(path: &str) -> bool {
    path.ends_with("?d=deny") || api(path).is_some_and(|r| r.starts_with("quick-cancel/"))
}

/// `^#\/[\w\-./?=&%:]{0,200}$`.
fn app_page(path: &str) -> bool {
    path.strip_prefix("#/").is_some_and(|r| r.len() <= 200 && r.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-./?=&%:".contains(&b)))
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// `watchCardOf`: the card of a phone message, or nothing when it is not an ask with buttons. A cut that would split a
/// surrogate pair leaves the character out.
pub fn watch_card_of(m: &Value, now: f64) -> Option<Value> {
    let Some(Value::Arr(actions)) = m.get("actions") else { return None };
    if text(m, "t") != Some("show") || actions.is_empty() {
        return None;
    }
    let path_of = |a: &Value| text(a, "path").unwrap_or("").to_string();
    if text(m, "ch") != Some("waiting") && !actions.iter().any(|a| is_stop(&path_of(a))) {
        return None;
    }
    let high = text(m, "risk") == Some("high");
    let first = &actions[..actions.len().min(3)];
    let off_watch = |a: &Value| a.get("watch") == Some(&Value::Bool(false));
    // (rank, kind, button)
    let mut all: Vec<(u8, &str, Value)> = first
        .iter()
        .filter(|a| !off_watch(a) && is_watch_answer_path(&path_of(a)))
        .map(|a| {
            let path = path_of(a);
            let deny = is_deny(&path);
            let kind = if deny { "deny" } else if is_stop(&path) { "stop" } else { "approve" };
            let button = Value::Obj(vec![
                ("kind".into(), Value::text(kind)),
                ("label".into(), Value::text(head(text(a, "label").unwrap_or(""), 20))),
                ("path".into(), Value::text(path)),
                ("hold".into(), Value::Bool(!deny)),
            ]);
            (u8::from(!deny), kind, button)
        })
        .collect();
    all.sort_by_key(|(rank, ..)| *rank);
    let total = all.len();
    let buttons: Vec<Value> = all.into_iter().filter(|(_, kind, _)| !high || *kind == "deny").map(|(.., b)| b).collect();
    let phone_only = first.iter().any(off_watch) || buttons.len() < total;
    if buttons.is_empty() {
        return None;
    }
    let question = text(m, "q").unwrap_or("");
    let q = if question.chars().count() > SUMMARY_MAX {
        format!("{}…", question.chars().take(SUMMARY_MAX - 1).collect::<String>())
    } else {
        question.to_string()
    };
    let mut card = vec![("v".to_string(), Value::number(1.0))];
    let mut put = |key: &str, value: Value| card.push((key.to_string(), value));
    if let Some(id) = m.get("id") {
        put("id", id.clone());
    }
    let title = text(m, "title").unwrap_or("KesherAI");
    put("title", Value::text(head(title, 60)));
    if !q.is_empty() {
        put("q", Value::Str(q));
    }
    put("risk", Value::text(if high { "high" } else { "normal" }));
    if phone_only {
        put("phoneOnly", Value::Bool(true));
    }
    if let Some(open) = text(m, "path").filter(|p| app_page(p)) {
        put("open", Value::text(open));
    }
    if let Some(ttl) = m.get("ttl").filter(|t| truthy(t)).and_then(Value::as_f64) {
        put("expiresAt", Value::number(now + ttl));
    }
    put("buttons", Value::Arr(buttons));
    Some(Value::Obj(card))
}

/// `cardReplacesBridge`: whether the phone's own notification stays off the watch for one ask card.
pub fn card_replaces_bridge(has_card: bool, last_ack_at: f64, now: f64, watch_notif: Option<bool>) -> bool {
    has_card && watch_notif != Some(false) && last_ack_at > 0.0 && now - last_ack_at >= 0.0 && now - last_ack_at <= WATCH_ACK_TTL_MS
}
