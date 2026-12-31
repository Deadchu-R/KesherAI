//! `travel_watches` against the TypeScript's golden cases (packages/core/src/travel-watches.identity.test.ts), plus the
//! poll loop with a fake lookup and a fake schedule grammar.

mod golden;

use kesher_core::chat_schedule as chat;
use kesher_core::json::Value;
use kesher_core::local_time::Zone;
use kesher_core::travel_watches::*;

/// The chat's schedule grammar, in UTC, for the `trackSchedule` and `nextLook` cases.
struct ChatGrammar;

impl ScheduleGrammar for ChatGrammar {
    fn parse(&self, when: &str, now: i64) -> Result<ScheduleKind, String> {
        match chat::parse_schedule(Some(&Value::Str(when.to_string())), now as f64, &Utc) {
            Err(error) => Err(error),
            Ok(chat::Schedule::Once { .. }) => Ok(ScheduleKind::Once),
            Ok(sc) => Ok(ScheduleKind::Repeat(chat::schedule_text(&sc))),
        }
    }

    fn next_run(&self, when: &str, after: i64) -> i64 {
        let sc = chat::parse_schedule(Some(&Value::Str(when.to_string())), after as f64, &Utc).expect("parsed");
        chat::next_run(&sc, after as f64, &[0, 6], &Utc) as i64
    }
}

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

fn js_string(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(items)) => items.iter().map(|x| js_string(Some(x))).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
        Some(other) => other.write(),
    }
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

fn n(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

fn query(kind: &str, q: &Value) -> Query {
    if kind == "flight" {
        Query::Flight { from: s(q, "from").unwrap(), to: s(q, "to").unwrap(), depart: s(q, "depart").unwrap(), ret: s(q, "return") }
    } else {
        Query::Stay { city: s(q, "city").unwrap(), checkin: s(q, "checkin").unwrap(), checkout: s(q, "checkout").unwrap() }
    }
}

fn watch(v: &Value) -> Watch {
    let history = match v.get("history") {
        Some(Value::Arr(items)) => items.iter().map(|p| PricePoint { at: n(p, "at").unwrap() as i64, ils: n(p, "ils").unwrap(), who: s(p, "who") }).collect(),
        _ => Vec::new(),
    };
    Watch {
        id: s(v, "id").unwrap(),
        query: query(&s(v, "kind").unwrap(), v.get("query").unwrap()),
        max_ils: n(v, "maxIls"),
        paused: v.get("paused") == Some(&Value::Bool(true)),
        created_at: n(v, "createdAt").unwrap() as i64,
        last_poll_at: n(v, "lastPollAt").map(|x| x as i64),
        poll_day: s(v, "pollDay"),
        polls_today: n(v, "pollsToday").unwrap() as u32,
        history,
        last_alert_day: s(v, "lastAlertDay"),
        last_error: None,
        expired: v.get("expired") == Some(&Value::Bool(true)),
        schedule: s(v, "schedule"),
        next_at: n(v, "nextAt").map(|x| x as i64),
        until: s(v, "until"),
        drop_percent: n(v, "dropPercent"),
        title: None,
        checks: Vec::new(),
    }
}

fn blank() -> Watch {
    Watch {
        id: "w1".into(),
        query: Query::Flight { from: "TLV".into(), to: "FCO".into(), depart: "2027-03-12".into(), ret: None },
        max_ils: None,
        paused: false,
        created_at: 0,
        last_poll_at: None,
        poll_day: None,
        polls_today: 0,
        history: Vec::new(),
        last_alert_day: None,
        last_error: None,
        expired: false,
        schedule: None,
        next_at: None,
        until: None,
        drop_percent: None,
        title: None,
        checks: Vec::new(),
    }
}

#[test]
fn matches_the_typescript() {
    let all = golden::cases("travel_watches");
    assert!(!all.is_empty());
    for (line, case) in all {
        let name = s(&case, "fn").unwrap();
        let input = case.get("in");
        let out = case.get("out").unwrap();
        match name.as_str() {
            "constants" => {
                assert_eq!(n(out, "MAX_WATCHES"), Some(MAX_WATCHES as f64), "{line}");
                assert_eq!(n(out, "MAX_POLLS_PER_DAY"), Some(f64::from(MAX_POLLS_PER_DAY)), "{line}");
                assert_eq!(n(out, "MAX_HISTORY"), Some(MAX_HISTORY as f64), "{line}");
                assert_eq!(n(out, "DEFAULT_EVERY_HOURS"), Some(DEFAULT_EVERY_HOURS), "{line}");
                assert_eq!(n(out, "MAX_SCHEDULED_POLLS_PER_DAY"), Some(f64::from(MAX_SCHEDULED_POLLS_PER_DAY)), "{line}");
                assert_eq!(n(out, "MAX_CHECKS"), Some(MAX_CHECKS as f64), "{line}");
                let d = out.get("DEFAULT_DROP").unwrap();
                assert_eq!((n(d, "percent"), n(d, "shekel")), (Some(DEFAULT_DROP.percent), Some(DEFAULT_DROP.shekel)), "{line}");
            }
            "dayKey" => assert_eq!(Some(day_key(input.unwrap().as_f64().unwrap() as i64, 0)), out.as_str().map(str::to_string), "{line}"),
            "watchLabel" => {
                let i = input.unwrap();
                assert_eq!(Some(watch_label(&query(&s(i, "kind").unwrap(), i.get("query").unwrap()))), out.as_str().map(str::to_string), "{line}");
            }
            "isDue" => {
                let i = input.unwrap();
                let got = is_due(&watch(i.get("w").unwrap()), n(i, "now").unwrap() as i64, n(i, "every").unwrap(), 0);
                assert_eq!(Value::Bool(got), *out, "{line}");
            }
            "detectDrop" => {
                let i = input.unwrap();
                let r = i.get("rule").unwrap();
                let rule = DropRule { percent: n(r, "percent").unwrap(), shekel: n(r, "shekel").unwrap() };
                let got = detect_drop(&watch(i.get("w").unwrap()), n(i, "ils").unwrap(), rule, n(i, "now").unwrap() as i64, 0);
                match got {
                    None => assert_eq!(*out, Value::Null, "{line}"),
                    Some(h) => {
                        assert_eq!(s(out, "reason").as_deref(), Some(h.reason.as_str()), "{line}");
                        assert_eq!((n(out, "from"), n(out, "drop")), (Some(h.from), Some(h.drop)), "{line}");
                    }
                }
            }
            "trackSchedule" => {
                let i = input.unwrap();
                let now = n(i, "now").unwrap() as i64;
                match track_schedule(&ChatGrammar, &js_string(i.get("when")), now) {
                    Ok(text) => assert_eq!(*out, Value::Obj(vec![("when".to_string(), Value::Str(text))]), "{line}"),
                    Err(error) => assert_eq!(*out, Value::Obj(vec![("error".to_string(), Value::Str(error))]), "{line}"),
                }
            }
            "nextLook" => {
                let i = input.unwrap();
                let got = next_look(&ChatGrammar, &js_string(i.get("when")), n(i, "after").unwrap() as i64);
                assert_eq!(Value::number(got as f64), *out, "{line}");
            }
            other => panic!("unknown case {other}"),
        }
    }
}

/// A grammar that knows "every N hours" and "once ..."; anything else is refused.
struct Fake;

impl ScheduleGrammar for Fake {
    fn parse(&self, when: &str, _now: i64) -> Result<ScheduleKind, String> {
        if when.starts_with("once") {
            Ok(ScheduleKind::Once)
        } else if when.starts_with("every ") {
            Ok(ScheduleKind::Repeat(when.to_string()))
        } else {
            Err("bad".to_string())
        }
    }
    fn next_run(&self, when: &str, after: i64) -> i64 {
        let hours: i64 = when.split(' ').nth(1).and_then(|h| h.parse().ok()).unwrap_or(6);
        after + hours * 3_600_000
    }
}

struct Deps {
    prices: Vec<Result<(f64, String), String>>,
    sent: Vec<(String, String)>,
}

impl WatchDeps for Deps {
    fn price(&mut self, _w: &Watch) -> Result<(f64, String), String> {
        self.prices.remove(0)
    }
    fn notify(&mut self, title: &str, body: &str) {
        self.sent.push((title.to_string(), body.to_string()));
    }
    fn rule(&self) -> (DropRule, f64) {
        (DEFAULT_DROP, DEFAULT_EVERY_HOURS)
    }
}

const NOON: i64 = 1_795_867_200_000; // 2026-11-28 12:00 UTC

#[test]
fn schedule_decisions() {
    assert!(track_schedule(&Fake, "once tomorrow", NOON).unwrap_err().starts_with("A price tracking repeats"));
    assert_eq!(track_schedule(&Fake, "every 2 hours", NOON), Ok("every 2 hours".to_string()));
    assert_eq!(track_schedule(&Fake, "nonsense", NOON), Err("bad".to_string()));
    assert_eq!(next_look(&Fake, "every 2 hours", NOON), NOON + 2 * 3_600_000);
    assert_eq!(next_look(&Fake, "nonsense", NOON), NOON + 6 * 3_600_000);
}

#[test]
fn polls_record_prices_alert_and_expire() {
    assert_eq!(day_key(NOON, 0), "2026-11-28");
    let mut list = vec![blank()];
    let mut deps = Deps { prices: vec![Ok((1000.0, "Israir 6H".into())), Err("no key".into()), Ok((800.0, "Israir 6H".into()))], sent: Vec::new() };
    assert_eq!(poll_due(&mut list, None, &mut deps, &Fake, NOON, 0), 1);
    assert_eq!(list[0].history.len(), 1);
    assert!(deps.sent.is_empty());
    // Not due again until the wait is up.
    assert_eq!(poll_due(&mut list, None, &mut deps, &Fake, NOON + 3_600_000, 0), 0);
    let later = NOON + 7 * 3_600_000;
    assert_eq!(poll_due(&mut list, None, &mut deps, &Fake, later, 0), 1);
    assert_eq!(list[0].last_error.as_deref(), Some("no key"));
    assert_eq!(list[0].polls_today, 2);
    let again = later + 7 * 3_600_000;
    // 1000 -> 800: a drop of 200 shekels, 20 %.
    assert_eq!(poll_due(&mut list, None, &mut deps, &Fake, again, 0), 1);
    assert_eq!(list[0].last_error, None);
    assert_eq!(deps.sent, vec![("TLV → FCO · 2027-03-12: ₪800".to_string(), "Down ₪200 (was ₪1,000) · Israir 6H".to_string())]);
    assert_eq!(list[0].checks.len(), 3);
    assert_eq!(list[0].checks[2].alert, Some(Alert::Drop));
    // The trip is over: the watch stops by itself.
    let over = NOON + 200 * 86_400_000;
    assert_eq!(poll_due(&mut list, None, &mut deps, &Fake, over, 0), 0);
    assert!(list[0].expired);
}

#[test]
fn only_the_named_watches_are_polled() {
    let mut list = vec![blank()];
    let mut deps = Deps { prices: vec![Ok((900.0, "x".into()))], sent: Vec::new() };
    assert_eq!(poll_due(&mut list, Some(&["other".to_string()]), &mut deps, &Fake, NOON, 0), 0);
    assert_eq!(poll_due(&mut list, Some(&["w1".to_string()]), &mut deps, &Fake, NOON, 0), 1);
}
