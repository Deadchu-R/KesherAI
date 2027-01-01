//! `/v1/line-order`: the task inbox's line order (`lineOrder` in packages/shared/src/dispatch-order.ts, the fallback):
//! which waiting task goes first. The app sends each task's ordering keys, never its text; kesherd keeps the last line
//! in its saved state ([`crate::state`]) and answers the ids, next first. The same rules on both sides: change them
//! together.

use std::cmp::Ordering;

use crate::protocol::{error_body, json_string};
use crate::json::{Bad, Json};

/// The longest request body read.
pub const MAX_BODY: usize = 1024 * 1024;
/// The most tasks in one line.
const MAX_TASKS: usize = 5000;

/// The categories in their order: `TASK_CATEGORIES` in packages/shared/src/task-category.ts.
pub(crate) const CATEGORIES: [&str; 20] =
    ["0a", "0b", "redesign", "0c", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "engines", "models", "editors", "study", "platform", "future"];

/// One waiting task, as the order needs it (`LineInput`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LineTask {
    /// The task's id.
    pub id: String,
    /// Its category; none or an unknown one goes after every category.
    pub category: Option<String>,
    /// The category is only a keyword guess.
    pub guessed: bool,
    /// The user's "Queue" tap.
    pub tapped: bool,
    /// Marked urgent.
    pub urgent: bool,
    /// The dispatcher's rank.
    pub rank: Option<f64>,
    /// When it came into the queue (ms).
    pub added_at: Option<f64>,
}

/// Days from 1970-01-01 to a date of the proleptic Gregorian calendar (month 1 to 12).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

/// The date written in a task id (`idDate`): the first `20yymmdd`, at 00:00 UTC. A month or day past its range rolls
/// over, as `Date.UTC` does.
pub(crate) fn id_date(id: &str) -> Option<f64> {
    let digits = id.as_bytes().windows(8).find(|w| w.starts_with(b"20") && w.iter().all(u8::is_ascii_digit))?;
    let number = |part: &[u8]| part.iter().fold(0i64, |n, d| n * 10 + i64::from(d - b'0'));
    let (year, month, day) = (number(&digits[..4]), number(&digits[4..6]) - 1, number(&digits[6..]));
    let days = days_from_civil(year + month.div_euclid(12), month.rem_euclid(12) + 1, 1) + day - 1;
    Some((days * 86_400_000) as f64)
}

/// `a - b || next` of the TypeScript: two missing values (infinity) are equal.
fn number_order(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

/// The places (indexes into `tasks`) in line order, next first: the category, a named one before a guessed one, the
/// user's tap, urgent, the dispatcher's rank, the oldest, then the order given.
pub fn line_order(tasks: &[LineTask]) -> Vec<usize> {
    let keys: Vec<_> = tasks
        .iter()
        .map(|t| {
            let category = t.category.as_deref().and_then(|c| CATEGORIES.iter().position(|x| *x == c)).unwrap_or(CATEGORIES.len());
            let at = t.added_at.or_else(|| id_date(&t.id)).unwrap_or(f64::INFINITY);
            (category, t.guessed, !t.tapped, !t.urgent, t.rank.unwrap_or(f64::INFINITY), at)
        })
        .collect();
    let mut order: Vec<usize> = (0..tasks.len()).collect();
    // A stable sort: equal keys keep the order given.
    order.sort_by(|&a, &b| {
        let (x, y) = (&keys[a], &keys[b]);
        (x.0, x.1, x.2, x.3).cmp(&(y.0, y.1, y.2, y.3)).then_with(|| number_order(x.4, y.4)).then_with(|| number_order(x.5, y.5))
    });
    order
}

/// A boolean, or false for any other value.
fn flag(json: &mut Json<'_>) -> Result<bool, Bad> {
    let yes = json.peek() == Some(b't');
    json.skip()?;
    Ok(yes)
}

/// A number, or `None` for any other value.
fn optional_number(json: &mut Json<'_>) -> Result<Option<f64>, Bad> {
    if matches!(json.peek(), Some(b'-' | b'0'..=b'9')) {
        return json.number().map(Some);
    }
    json.skip()?;
    Ok(None)
}

fn task(json: &mut Json<'_>) -> Result<LineTask, Bad> {
    let mut t = LineTask::default();
    json.object(&mut |json, key| {
        match key {
            "id" => t.id = json.text()?.map(|s| s.into_owned()).unwrap_or_default(),
            "category" => t.category = json.text()?.map(|s| s.into_owned()),
            "guessed" => t.guessed = flag(json)?,
            "tapped" => t.tapped = flag(json)?,
            "urgent" => t.urgent = flag(json)?,
            "rank" => t.rank = optional_number(json)?,
            "addedAt" => t.added_at = optional_number(json)?,
            _ => json.skip()?,
        }
        Ok(())
    })?;
    Ok(t)
}

/// The tasks of a request body, `{"tasks":[…]}`; the error is the fixed text of a 400.
pub fn parse_line(body: &[u8]) -> Result<Vec<LineTask>, &'static str> {
    let mut json = Json { b: body, at: 0, depth: 0 };
    let mut tasks = None;
    let mut bad = false;
    let parsed = json.object(&mut |json, key| {
        if key != "tasks" {
            return json.skip();
        }
        let mut list = Vec::new();
        json.array(&mut |json| {
            let t = task(json)?;
            bad |= t.id.is_empty() || list.len() >= MAX_TASKS;
            if !bad {
                list.push(t);
            }
            Ok(())
        })?;
        tasks = Some(list);
        Ok(())
    });
    if parsed.is_err() || json.peek().is_some() || bad {
        return Err("the body must be {\"tasks\":[…]} with at most 5000 tasks, each with an id");
    }
    tasks.ok_or("tasks is missing")
}

/// The status and body with `tasks` in line order.
pub fn line_reply(tasks: &[LineTask]) -> (u16, String) {
    let ids: Vec<String> = line_order(tasks).into_iter().map(|i| format!("{{\"id\":{}}}", json_string(&tasks[i].id))).collect();
    (200, format!("{{\"order\":[{}]}}", ids.join(",")))
}

/// The answer when the saved line cannot be read.
pub fn line_unreadable() -> (u16, String) {
    (503, error_body("the saved line cannot be read"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(body: &str) -> String {
        line_reply(&parse_line(body.as_bytes()).unwrap()).1
    }

    #[test]
    fn dates_in_ids_roll_over_like_date_utc() {
        assert_eq!(id_date("t-20261128-06"), Some(1_795_824_000_000.0));
        assert_eq!(id_date("x-20260001"), id_date("y-20251201"));
        assert_eq!(id_date("x-20260230"), id_date("y-20260302"));
        assert_eq!(id_date("x-20261300"), id_date("y-20261231"));
        assert_eq!(id_date("12026112806"), Some(1_795_824_000_000.0), "the first 20 and six digits after it");
        assert_eq!(id_date("t-2026112"), None);
    }

    #[test]
    fn orders_by_category_then_the_marks() {
        let body = r#"{"tasks":[{"id":"none"},{"id":"one","category":"1"},{"id":"a-guess","category":"0a","guessed":true},
            {"id":"a-old","category":"0a","addedAt":1},{"id":"a-new","category":"0a","addedAt":2},{"id":"a-rank","category":"0a","rank":1},
            {"id":"a-urgent","category":"0a","urgent":true},{"id":"a-tap","category":"0a","tapped":true}]}"#;
        let want = ["a-tap", "a-urgent", "a-rank", "a-old", "a-new", "a-guess", "one", "none"].map(|id| format!("{{\"id\":\"{id}\"}}"));
        assert_eq!(ids(body), format!("{{\"order\":[{}]}}", want.join(",")));
    }

    /// The same answers as the TypeScript: line-order-cases.json is written and checked by
    /// packages/shared/src/dispatch-order-kesherd.test.ts.
    #[test]
    fn orders_the_shared_cases_like_the_typescript() {
        let text = include_str!("line-order-cases.json");
        let mut json = Json { b: text.as_bytes(), at: 0, depth: 0 };
        let mut cases = 0;
        let read = json.array(&mut |json| {
            let (mut tasks, mut want) = (Vec::new(), Vec::new());
            json.object(&mut |json, key| match key {
                "tasks" => json.array(&mut |json| task(json).map(|t| tasks.push(t))),
                "order" => json.array(&mut |json| json.string().map(|id| want.push(id.into_owned()))),
                _ => json.skip(),
            })?;
            let got: Vec<&str> = line_order(&tasks).into_iter().map(|i| tasks[i].id.as_str()).collect();
            assert_eq!(got, want, "case {cases}");
            cases += 1;
            Ok(())
        });
        assert!(read.is_ok() && cases > 40, "{cases}");
    }

    #[test]
    fn refuses_a_bad_body() {
        for body in ["", "[]", "{}", r#"{"tasks":{}}"#, r#"{"tasks":[{}]}"#, r#"{"tasks":[]} x"#] {
            assert!(parse_line(body.as_bytes()).is_err(), "{body}");
        }
        assert_eq!(ids(r#"{"tasks":[]}"#), r#"{"order":[]}"#);
    }
}
