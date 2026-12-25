//! `GET /api/study/prefs`, `/grades`, `/timetable`, `/goal` and `/recordings` (K57), as packages/core/src/routes/study.ts answers them from
//! `study/_prefs.json`, `_grades.json` and `_timetable.json`; read-only. The app cleans a file as it reads it
//! (`cleanStudyPrefs`, `cleanGrades`, `cleanTimetable` in packages/shared): kesherd answers only a file that the
//! cleaner would leave exactly as it is (the form the app writes), and declines the rest. Change both sides together.

use std::collections::HashSet;

use crate::api::{Host, Json, Response};
use crate::store_files::{is_id, read_json};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/study/prefs", handle: |_, host| answer(host, "_prefs.json", PREFS, prefs) },
    Route { method: "GET", pattern: "/api/study/grades", handle: |_, host| answer(host, "_grades.json", r#"{"rows":[]}"#, grades) },
    Route { method: "GET", pattern: "/api/study/timetable", handle: |_, host| answer(host, "_timetable.json", r#"{"slots":[]}"#, timetable) },
    Route { method: "GET", pattern: "/api/study/goal", handle: |_, host| goal(answer(host, "_goal.json", r#"{"on":false,"targets":{"minutes":30}}"#, goal_file)) },
    Route { method: "GET", pattern: "/api/study/recordings", handle: |_, host| answer(host, "_recordings.json", r#"{"keep":true,"deleteAfter":"never"}"#, recordings) },
];

const PREFS: &str = r#"{"simple":false,"welcomed":false,"easyRead":false,"path":true,"readFont":false,"setupStep":0,"setupSkipped":[],"checklistHidden":false}"#;
/// `STUDY_FIELDS`' ids and `SETUP_STEPS` (packages/shared); one missing here is only declined.
const FIELDS: [&str; 12] = ["nursing", "medicine", "law", "engineering", "cs", "math", "psychology", "economics", "biology", "education", "humanities", "gamedev"];
const STEPS: [&str; 4] = ["field", "courses", "model", "lecture"];

/// The file as it is when `clean` holds; what the app gives for no file.
fn answer(host: &dyn Host, name: &str, empty: &str, clean: fn(&Json) -> bool) -> Response {
    let Some(dir) = host.data_dir() else { return Response::declined() };
    let file = dir.join("study").join(name);
    if matches!(std::fs::metadata(&file), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
        return Response { status: 200, body: empty.to_string(), file: None, bytes: None };
    }
    match read_json(&file) {
        Some(value) if clean(&value) => Response::ok(&value),
        _ => Response::declined(),
    }
}

/// The goal without `lastReminded`, which the route does not send.
fn goal(mut response: Response) -> Response {
    if response.status == 200 {
        if let Some(Json::Obj(mut members)) = Json::parse(&response.body) {
            members.retain(|(k, _)| k != "lastReminded");
            response = Response::ok(&Json::Obj(members));
        }
    }
    response
}

/// `_goal.json` as `StudyStore.goal` leaves it: the kinds in `GOAL_KINDS`' order, each a whole number in its range.
fn goal_file(v: &Json) -> bool {
    let target = |hi: f64| move |v: &Json| whole(v, 1.0, hi);
    let (cards, minutes, other) = (target(2000.0), target(600.0), target(50.0));
    let targets = |v: &Json| {
        let rules: &[Rule<'_>] = &[("minutes", false, &minutes), ("cards", false, &cards), ("lectures", false, &other), ("videos", false, &other), ("quizzes", false, &other), ("summaries", false, &other)];
        object(v, rules)
    };
    let time = |v: &Json| {
        v.as_str().and_then(|s| s.split_once(':')).is_some_and(|(h, m)| (1..=2).contains(&h.len()) && m.len() == 2 && h.bytes().chain(m.bytes()).all(|b| b.is_ascii_digit()))
    };
    let text = |v: &Json| v.as_str().is_some();
    object(v, &[("on", true, &boolean), ("targets", true, &targets), ("remind", false, &time), ("phone", false, &yes), ("lastReminded", false, &text)])
}

/// `_recordings.json` as `recordingSettings` leaves it.
fn recordings(v: &Json) -> bool {
    let after = |v: &Json| matches!(v.as_str(), Some("never" | "30" | "90" | "semester"));
    object(v, &[("keep", true, &boolean), ("deleteAfter", true, &after), ("asked", false, &yes)])
}

/// A member's check: its name, whether it must be there, and what its value may be.
type Rule<'a> = (&'a str, bool, &'a dyn Fn(&Json) -> bool);

/// An object with these members only, in this order.
fn object(v: &Json, rules: &[Rule<'_>]) -> bool {
    let Json::Obj(members) = v else { return false };
    let mut left = members.iter().peekable();
    for (name, required, check) in rules {
        match left.next_if(|(k, _)| k == name) {
            Some((_, value)) if check(value) => {}
            Some(_) => return false,
            None if *required => return false,
            None => {}
        }
    }
    left.next().is_none()
}

fn list(v: &Json, max: usize, check: impl Fn(&Json) -> bool) -> bool {
    matches!(v, Json::Arr(items) if items.len() <= max && items.iter().all(check))
}

fn boolean(v: &Json) -> bool {
    matches!(v, Json::Bool(_))
}

fn yes(v: &Json) -> bool {
    *v == Json::Bool(true)
}

fn number(v: &Json, lo: f64, hi: f64) -> bool {
    matches!(v, Json::Num(_)) && v.as_f64().is_some_and(|n| n >= lo && n <= hi)
}

fn whole(v: &Json, lo: f64, hi: f64) -> bool {
    number(v, lo, hi) && v.as_f64().is_some_and(|n| n.fract() == 0.0)
}

fn positive(v: &Json) -> bool {
    number(v, f64::MIN_POSITIVE, f64::MAX)
}

/// `num(v, lo, hi)`: in range, at most one decimal.
fn tenth(v: &Json, lo: f64, hi: f64) -> bool {
    number(v, lo, hi) && v.as_f64().is_some_and(|n| (n * 10.0 + 0.5).floor() / 10.0 == n)
}

fn one_of(v: &Json, allowed: &[&str]) -> bool {
    v.as_str().is_some_and(|s| allowed.contains(&s))
}

fn id(v: &Json, max: usize) -> bool {
    v.as_str().is_some_and(|s| is_id(s, max))
}

/// One trimmed line of at most `max` UTF-16 units (JavaScript's `trim`).
fn line(v: &Json, max: usize) -> bool {
    let space = |c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}');
    v.as_str().is_some_and(|s| !s.contains(['\r', '\n']) && s.trim_matches(space) == s && s.encode_utf16().count() <= max)
}

fn named(v: &Json, max: usize) -> bool {
    line(v, max) && v.as_str() != Some("")
}

fn prefs(v: &Json) -> bool {
    object(v, &[
        ("simple", true, &boolean),
        ("welcomed", true, &boolean),
        ("easyRead", true, &boolean),
        ("path", true, &boolean),
        ("readFont", true, &boolean),
        ("field", false, &|v| one_of(v, &FIELDS)),
        ("year", false, &|v| whole(v, 1.0, 7.0)),
        ("setupStep", true, &|v| whole(v, 0.0, 3.0)),
        ("setupSkipped", true, &|v| {
            let Json::Arr(items) = v else { return false };
            let mut seen = HashSet::new();
            items.iter().all(|s| one_of(s, &STEPS) && seen.insert(s.write()))
        }),
        ("checklistHidden", true, &boolean),
    ])
}

fn grades(v: &Json) -> bool {
    let percent = |v: &Json| tenth(v, 0.0, 100.0);
    let part = |p: &Json| object(p, &[("name", true, &|v| line(v, 60)), ("weight", true, &percent), ("score", false, &percent)]);
    let row = |r: &Json| {
        object(r, &[
            ("id", true, &|v| id(v, 40)),
            ("courseId", false, &|v| id(v, 80)),
            ("name", true, &|v| named(v, 120)),
            ("credits", true, &|v| tenth(v, 0.0, 30.0)),
            ("parts", true, &|v| list(v, 10, part)),
            ("final", false, &percent),
            ("minExam", false, &percent),
            ("want", false, &percent),
            ("kind", false, &|v| id(v, 40)),
            ("binary", false, &yes),
            ("passed", false, &boolean),
        ]) && (r.get("passed").is_none() || r.get("binary").is_some())
    };
    let kind = |k: &Json| object(k, &[("id", true, &|v| id(v, 40)), ("name", true, &|v| named(v, 60)), ("need", true, &|v| tenth(v, 0.0, 400.0))]);
    object(v, &[
        ("rows", true, &|v| list(v, 200, row)),
        ("target", false, &percent),
        ("remaining", false, &|v| tenth(v, 0.0, 400.0)),
        ("kinds", false, &|v| list(v, 12, kind) && *v != Json::Arr(Vec::new())),
        ("total", false, &|v| tenth(v, 0.0, 600.0)),
        ("pass", false, &percent),
        ("moedRule", false, &|v| one_of(v, &["last", "best"])),
        ("t", false, &positive),
    ])
}

/// `HH:MM`.
fn time(v: &Json) -> bool {
    let Some([h, i, b':', m, n]) = v.as_str().map(str::as_bytes) else { return false };
    [h, i, m, n].iter().all(|d| d.is_ascii_digit()) && (*h < b'2' || (*h == b'2' && *i < b'4')) && *m < b'6'
}

fn slot(s: &Json) -> bool {
    object(s, &[
        ("id", true, &|v| id(v, 40)),
        ("courseId", true, &|v| id(v, 80)),
        ("day", true, &|v| whole(v, 0.0, 6.0)),
        ("start", true, &time),
        ("end", true, &time),
        ("room", false, &|v| named(v, 40)),
        ("kind", false, &|v| one_of(v, &["lecture", "practice", "lab"])),
    ]) && s.get("start").and_then(Json::as_str) < s.get("end").and_then(Json::as_str)
}

/// `slot@YYYY-MM-DD` → a mark, the latest dates first.
fn attendance(v: &Json) -> bool {
    let Json::Obj(marks) = v else { return false };
    let mut before: Option<&str> = None;
    !marks.is_empty()
        && marks.len() <= 2000
        && marks.iter().all(|(key, mark)| {
            let Some((slot, date)) = key.split_once('@') else { return false };
            let shaped = date.len() == 10 && date.bytes().zip(b"0000-00-00").all(|(b, p)| if *p == b'0' { b.is_ascii_digit() } else { b == *p });
            let ordered = before.is_none_or(|b| b >= date);
            before = Some(date);
            is_id(slot, 40) && shaped && ordered && one_of(mark, &["here", "absent", "excused", "cancelled"])
        })
}

/// A course's id → `{absences}` or `{percent}`.
fn limits(v: &Json) -> bool {
    let Json::Obj(courses) = v else { return false };
    !courses.is_empty()
        && courses.len() <= 100
        && courses.iter().all(|(course, rule)| {
            is_id(course, 80)
                && course != "__proto__"
                && (object(rule, &[("absences", true, &|v| whole(v, 0.0, 50.0))]) || object(rule, &[("percent", true, &|v| whole(v, 1.0, 100.0))]))
        })
}

fn timetable(v: &Json) -> bool {
    object(v, &[
        ("slots", true, &|v| list(v, 80, slot)),
        ("remind", false, &yes),
        ("phone", false, &yes),
        ("lastReminded", false, &|v| v.as_str().is_some_and(|s| s.encode_utf16().count() <= 80)),
        ("t", false, &positive),
        ("trackSince", false, &positive),
        ("attendance", false, &attendance),
        ("limits", false, &limits),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> Json {
        Json::parse(text).unwrap()
    }

    #[test]
    fn numbers_in_range() {
        assert!(number(&json("5"), 0.0, 10.0) && whole(&json("3"), 1.0, 7.0) && positive(&json("0.5")) && tenth(&json("12.3"), 0.0, 100.0));
        assert!(!number(&json("10.5"), 0.0, 10.0) && !whole(&json("8"), 1.0, 7.0) && !positive(&json("0")) && !tenth(&json("12.25"), 0.0, 100.0));
        assert!(!number(&json("\"5\""), 0.0, 10.0) && !whole(&json("\"3\""), 1.0, 7.0) && !positive(&json("true")) && !tenth(&json("[1]"), 0.0, 100.0));
    }

    #[test]
    fn texts_in_limit() {
        assert!(one_of(&json("\"a\""), &["a", "b"]) && line(&json("\"abc\""), 5) && named(&json("\"abc\""), 5));
        assert!(!one_of(&json("\"c\""), &["a", "b"]) && !line(&json("\"abcdef\""), 5) && !named(&json("\"\""), 5));
        assert!(!one_of(&json("1"), &["a", "b"]) && !line(&json("1"), 5) && !named(&json("1"), 5));
    }

    #[test]
    fn time_of_day() {
        assert!(time(&json("\"09:30\"")) && time(&json("\"23:59\"")));
        assert!(!time(&json("\"24:00\"")) && !time(&json("\"09:60\"")));
        assert!(!time(&json("12")));
    }
}
