//! `journal-parse.ts`, "My day"'s pure parts: the day key, which windows are never captured, a day's figures and reading
//! the model's answers. The local time zone is the caller's: `offset(t)` is the minutes ahead of UTC at the time `t`
//! (ms). Nothing calls it yet (SD2.2).

use crate::computer_safety::is_sensitive_window;
use crate::config_keep::parse_as_javascript;
use crate::json::Value;
use kesher_base::{date, js};

const ALWAYS_EXCLUDED: [&str; 13] =
    ["1password", "bitwarden", "keepass", "keepassxc", "lastpass", "dashlane", "nordpass", "enpass", "keeper", "lockapp", "logonui", "consent", "credentialuibroker"];
const PRIVATE_WINDOW: [&str; 5] = ["inprivate", "incognito", "private browsing", "גלישה בסתר", "פרטי"];
const MEETING: [&str; 8] = ["zoom meeting", "zoom workplace", "microsoft teams", "| microsoft teams", "meet.google", "google meet", "webex", "skype"];
/// The two patterns with a gap on one line: `discord.*voice`, `slack.*huddle`.
const MEETING_PAIRS: [(&str, &str); 2] = [("discord", "voice"), ("slack", "huddle")];

/// The local time as `(YYYY-MM-DD, HH:MM)`; none for a time JavaScript has no date for.
fn local(t: f64, offset: &dyn Fn(f64) -> i32) -> Option<(String, String)> {
    if !t.is_finite() || t.abs() > 8.64e15 {
        return None;
    }
    let iso = date::iso(t.trunc() + f64::from(offset(t)) * 60_000.0);
    let (day, time) = iso.split_once('T')?;
    Some((day.to_string(), time.get(..5)?.to_string()))
}

/// Local day key, `YYYY-MM-DD`.
pub fn day_key(t: f64, offset: &dyn Fn(f64) -> i32) -> String {
    local(t, offset).map_or_else(|| "NaN-NaN-NaN".into(), |l| l.0)
}

fn without_exe(app: &str) -> &str {
    match app.len().checked_sub(4).and_then(|at| app.get(at..).map(|end| (at, end))) {
        Some((at, end)) if end.eq_ignore_ascii_case(".exe") => &app[..at],
        _ => app,
    }
}

/// Why a window must not be captured, or `None` when it may be.
pub fn skip_reason(app: &str, title: &str, exclude: &[&str]) -> Option<&'static str> {
    let a = without_exe(app);
    if ALWAYS_EXCLUDED.iter().any(|x| a.eq_ignore_ascii_case(x)) {
        return Some("password-manager");
    }
    let lower = a.to_lowercase();
    if exclude.iter().map(|x| js::trim(x)).any(|x| !x.is_empty() && without_exe(x).to_lowercase() == lower) {
        return Some("excluded");
    }
    let lower = title.to_ascii_lowercase();
    if PRIVATE_WINDOW.iter().any(|w| lower.contains(w)) {
        return Some("private-window");
    }
    is_sensitive_window(title).then_some("sensitive")
}

fn is_meeting(window: &str) -> bool {
    let lower = window.to_ascii_lowercase();
    MEETING.iter().any(|w| lower.contains(w))
        || lower.split(['\n', '\r', '\u{2028}', '\u{2029}']).any(|line| MEETING_PAIRS.iter().any(|(a, b)| line.find(a).is_some_and(|at| line[at + a.len()..].contains(b))))
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `Math.round(n * 10) / 10`.
fn tenth(n: f64) -> Value {
    let x = n * 10.0;
    let down = x.floor();
    Value::number(if x - down >= 0.5 { down + 1.0 } else { down } / 10.0)
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// Time per app, focus and meetings from a day's captures (`Capture`s, in order): the TypeScript's `DayStats`.
pub fn day_stats(caps: &[Value], interval_sec: f64, offset: &dyn Fn(f64) -> i32) -> Value {
    let time = |c: &Value| c.get("t").and_then(Value::as_f64).unwrap_or(f64::NAN);
    let mut per: Vec<(&str, f64)> = Vec::new();
    let mut places: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut hours = [0.0f64; 24];
    // `(start, end, title)` of each meeting.
    let mut meetings: Vec<(f64, f64, &str)> = Vec::new();
    let mut switches = 0usize;
    let mut prev = "";
    let (mut run_app, mut run_start) = ("", 0.0);
    let (mut longest_app, mut longest) = ("", 0.0);
    let mut active = 0.0;
    for (i, c) in caps.iter().enumerate() {
        if c.get("idle") == Some(&Value::Bool(true)) {
            prev = "";
            continue;
        }
        let t = time(c);
        let until = caps.get(i + 1).map_or(interval_sec * 1000.0, |next| time(next) - t);
        let most = interval_sec * 1000.0 * 1.5;
        let dur = if until.is_nan() || most.is_nan() { f64::NAN } else { most.min(until) } / 60_000.0;
        active += dur;
        let app = Some(text(c, "app")).filter(|a| !a.is_empty()).unwrap_or("?");
        let at = *places.entry(app).or_insert_with(|| {
            per.push((app, 0.0));
            per.len() - 1
        });
        per[at].1 += dur;
        if let Some((_, hour)) = local(t, offset) {
            if let Some(slot) = hour.get(..2).and_then(|h| h.parse::<usize>().ok()).and_then(|h| hours.get_mut(h)) {
                *slot += dur;
            }
        }
        if !prev.is_empty() && app != prev {
            switches += 1;
        }
        if app != run_app {
            (run_app, run_start) = (app, t);
        }
        let len = (t + dur * 60_000.0 - run_start) / 60_000.0;
        if len > longest {
            (longest_app, longest) = (app, len);
        }
        prev = app;
        if is_meeting(&format!("{} {}", text(c, "app"), text(c, "title"))) {
            match meetings.last_mut() {
                Some(last) if t - last.1 < 5.0 * 60_000.0 => last.1 = t + dur * 60_000.0,
                _ => {
                    let title = Some(text(c, "title")).filter(|s| !s.is_empty()).unwrap_or(text(c, "app"));
                    meetings.push((t, t + dur * 60_000.0, title));
                }
            }
        }
    }
    // Stable, most minutes first, by the rounded figures.
    let mut apps: Vec<(&str, Value)> = per.into_iter().map(|(app, minutes)| (app, tenth(minutes))).collect();
    apps.sort_by(|a, b| b.1.as_f64().unwrap_or(0.0).total_cmp(&a.1.as_f64().unwrap_or(0.0)));
    let meetings = meetings.into_iter().filter(|m| m.1 - m.0 >= 2.0 * 60_000.0);
    object(vec![
        ("activeMinutes", tenth(active)),
        ("apps", Value::Arr(apps.into_iter().map(|(app, minutes)| object(vec![("app", Value::text(app)), ("minutes", minutes)])).collect())),
        ("switches", Value::number(switches as f64)),
        ("longestFocus", object(vec![("app", Value::text(longest_app)), ("minutes", tenth(longest))])),
        ("meetings", Value::Arr(meetings.map(|m| object(vec![("t0", Value::number(m.0)), ("t1", Value::number(m.1)), ("title", Value::text(m.2))])).collect())),
        ("hours", Value::Arr(hours.into_iter().map(tenth).collect())),
    ])
}

/// The object between the first `{` and the last `}`.
fn object_in(answer: &str) -> Option<Value> {
    let (start, end) = (answer.find('{')?, answer.rfind('}')?);
    parse_as_javascript(answer.get(start..=end)?)
}

fn list<'a>(v: Option<&'a Value>, key: &str) -> &'a [Value] {
    match v.and_then(|v| v.get(key)) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// Reads the model's JSON answer about a day, tolerating code fences and extra words:
/// `{observations, actions, entities}`.
pub fn parse_insights(answer: &str) -> Value {
    let j = object_in(answer);
    let having = |key: &str, field: &str, keep: fn(&str) -> bool| {
        Value::Arr(list(j.as_ref(), key).iter().filter(|x| x.get(field).and_then(Value::as_str).is_some_and(keep)).cloned().collect())
    };
    object(vec![
        ("observations", having("observations", "text", |_| true)),
        ("actions", having("actions", "text", |_| true)),
        ("entities", having("entities", "name", |name| js::len(js::trim(name)) > 1)),
    ])
}

/// `${value}`.
fn shown(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(other) => other.write(),
    }
}

/// A meeting's transcript (its `segments`) as text: one line per piece, with the local time and who spoke.
pub fn meeting_transcript(segments: &[Value], offset: &dyn Fn(f64) -> i32) -> String {
    let line = |x: &Value| {
        let time = x.get("t").and_then(Value::as_f64).and_then(|t| local(t, offset)).map_or_else(|| "Inval".into(), |l| l.1);
        let speaker = x.get("speaker").filter(|s| s.as_f64() != Some(0.0) && **s != Value::Null);
        let who = match (text(x, "who"), speaker) {
            ("me", _) => "Me: ".to_string(),
            (_, Some(n)) => format!("Speaker {}: ", shown(Some(n))),
            ("others", None) => "Others: ".to_string(),
            _ => String::new(),
        };
        format!("[{time}] {who}{}", shown(x.get("text")))
    };
    segments.iter().map(line).collect::<Vec<_>>().join("\n")
}

/// Reads the model's meeting write-up: `{summary, decisions, actions}`. An answer that is not JSON is the summary.
pub fn parse_meeting(answer: &str) -> Value {
    let out = |summary: &str, decisions: Vec<Value>, actions: Vec<Value>| {
        object(vec![("summary", Value::text(js::head(summary, 3000))), ("decisions", Value::Arr(decisions)), ("actions", Value::Arr(actions))])
    };
    let Some(j) = object_in(answer) else { return out(js::trim(answer), Vec::new(), Vec::new()) };
    let decisions = list(Some(&j), "decisions").iter().filter(|d| matches!(d, Value::Str(_))).take(30).cloned().collect();
    let action = |x: &Value| {
        let mut members = vec![("text", Value::text(x.get("text")?.as_str()?))];
        if let Some(who) = x.get("who").and_then(Value::as_str).filter(|w| !w.is_empty()) {
            members.push(("who", Value::text(who)));
        }
        Some(object(members))
    };
    let actions = list(Some(&j), "actions").iter().filter_map(action).collect();
    out(j.get("summary").and_then(Value::as_str).unwrap_or(""), decisions, actions)
}
