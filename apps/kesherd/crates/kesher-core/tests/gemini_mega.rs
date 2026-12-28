//! MD6.2: the mega chat is cut, remembered and saved as the TypeScript does it (tools/identity/fixtures/gemini-mega.ts
//! writes the fixture; made-up data only).

mod golden;
mod same;

use std::collections::HashSet;

use kesher_core::gemini_mega as g;
use kesher_core::json::Value;
use same::{flag, list, num, object, s, strings, text};

fn kind_of(line: &str) -> Option<(g::Kind, Option<f64>)> {
    if line.starts_with("KesherAI research:") {
        return Some((g::Kind::Research, None));
    }
    if line.starts_with("KesherAI plan:") {
        return Some((g::Kind::Plan, None));
    }
    let rest = line.strip_prefix("KesherAI#")?;
    let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    Some((g::Kind::Research, Some(rest[..digits].parse().ok()?)))
}

fn read(input: &Value, writing: bool) -> Vec<g::Segment> {
    let labels: HashSet<String> = input.get("labels").map(|_| strings(input, "labels")).unwrap_or_else(|| vec!["sidebar title".to_string()]).into_iter().collect();
    g::mega_segments(text(input, "text"), &kind_of, &|a| a.starts_with("Scheduled"), &labels, writing)
}

fn segments(items: &[g::Segment]) -> Value {
    Value::Arr(items.iter().map(g::Segment::to_value).collect())
}

fn pending(items: &[g::Pending]) -> Value {
    Value::Arr(items.iter().map(g::Pending::to_value).collect())
}

fn due(s: &g::Segment) -> Option<f64> {
    (s.id == Some(7.0)).then_some(1_700_000_100_000.0)
}

fn run(input: &Value) -> Value {
    let memo = input.get("memo").map(|m| g::Memo::from_value(m).expect("a memo"));
    let now = num(input, "now");
    let segs = read(input, false);
    let fresh = g::new_mega_segments(&segs, memo.as_ref());
    let handled: HashSet<String> = fresh.iter().map(|s| s.prompt_key.clone()).collect();
    let before = memo.as_ref().map_or(&[][..], |m| &m.pending);
    let waiting = g::mega_pending(&segs, before, &handled, now, &due);
    let next = g::next_mega_memo(memo.as_ref(), &segs, &fresh, waiting.clone(), now);
    object(vec![
        ("fresh", segments(&fresh)),
        ("pending", pending(&waiting)),
        ("next", next.to_value()),
        ("texts", Value::Arr(fresh.iter().map(|x| Value::Str(g::segment_text(x))).collect())),
        ("fromHere", g::mega_from_here(&segs, now).to_value()),
    ])
}

#[test]
fn the_mega_chat_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("gemini-mega") {
        let input = case.get("in").expect("in");
        let got = match text(&case, "fn") {
            "segments" => segments(&read(input, flag(input, "writing"))),
            "tail" => segments(&g::mega_tail(&read(input, false), num(input, "k") as usize)),
            "text" => s(g::mega_text(text(input, "text"), num(input, "max") as usize)),
            "isMega" => Value::Bool(g::is_mega_chat(text(input, "id"), text(input, "title"), &strings(input, "ids"))),
            "run" => run(input),
            "pending" => {
                let before = object(vec![
                    ("lastIndex", Value::number(0.0)),
                    ("lastHash", s("")),
                    ("known", Value::Arr(Vec::new())),
                    ("pending", Value::Arr(list(input, "before").to_vec())),
                    ("readAt", Value::number(0.0)),
                ]);
                let before = g::Memo::from_value(&before).expect("a memo").pending;
                let handled = strings(input, "handled").into_iter().collect();
                pending(&g::mega_pending(&read(input, false), &before, &handled, num(input, "now"), &due))
            }
            "slug" => s(&g::board_slug(text(input, "html"), text(input, "fallback"))),
            "boards" => Value::Arr(
                g::design_boards(input.as_str().expect("a report"))
                    .into_iter()
                    .map(|b| object(vec![("slug", s(&b.slug)), ("html", s(&b.html)), ("partial", Value::Bool(b.partial)), ("tooBig", Value::Bool(b.too_big))]))
                    .collect(),
            ),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 80, "{checked}");
}

#[test]
fn a_board_over_the_limit_is_only_reported() {
    let board = |bytes: usize| g::design_boards(&format!("```html\n{}</html>\n```", "x".repeat(bytes - 7))).remove(0);
    assert!(!board(g::MAX_BOARD_BYTES).too_big);
    assert!(board(g::MAX_BOARD_BYTES + 1).too_big);
}
