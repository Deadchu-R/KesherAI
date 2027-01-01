//! The dispatcher's scorer and order against what packages/shared/src/dispatch-score.ts and dispatch-order.ts answer
//! for the same input.

use std::collections::HashMap;

use kesher_core::json::Value;
use kesher_core::tasks::dispatch_score::{order_queue, score, Scored, Waiting};
use kesher_core::tasks::failover::{Room, Settings, Task};
use kesher_core::tasks::schedule::Rooms;

const RANKED: &str = r#"{"cls":"code","picks":[{"executor":"ghostcli","score":0.712,"rate":0.5,"runs":10,"model":"ghostcli/a","reason":{"he":"GhostCLI: 9/10 הצליחו בקוד · GhostCLI חלש בשעות האלה (1/6) · נשארו 3 of 10 today","en":"GhostCLI: 9/10 succeeded on code · GhostCLI is weak at these hours (1/6) · 3 of 10 left today"}},{"executor":"opencode","score":0.635,"rate":0.375,"runs":6,"model":"opencode-go/b","reason":{"he":"OpenCode Go: 2/6 הצליחו בקוד · נשארו 90/100","en":"OpenCode Go: 2/6 succeeded on code · 90/100 left"}}],"excluded":[{"executor":"claude","why":"Claude is never picked automatically"},{"executor":"opus","why":"Claude is never picked automatically"},{"executor":"gemini-code","why":"gemini-code has no quota now"},{"executor":"antigravity","why":"Antigravity is only used when chosen, so it is never picked automatically"},{"executor":"local","why":"local is not set up"}]}"#;
const BY_HAND: &str = r#"{"cls":"code","picks":[{"executor":"gemini-code","score":1,"rate":1,"runs":0,"reason":{"he":"רק Gemini code: נבחר ביד (ממתין: daily cap reached)","en":"Only Gemini code: picked by hand (waiting: daily cap reached)"}}],"excluded":[]}"#;

fn task() -> Task {
    Task {
        kind: Some("code".into()),
        size: "S".into(),
        risk: "low".into(),
        status: "waiting".into(),
        executor: "auto".into(),
        run_by: "opencode".into(),
        relay_ok: true,
        train_ok: true,
        sensitive: false,
        only_this: false,
        moves: 0,
        left: Vec::new(),
    }
}

fn rooms() -> Rooms {
    let open = Room { open: true, ..Room::default() };
    Rooms {
        rooms: HashMap::from([
            ("ghostcli".into(), Room { relay: true, left: Some(0.3), ..open.clone() }),
            ("opencode".into(), Room { left: Some(0.9), ..open }),
            ("gemini-code".into(), Room { training: true, max_size: Some("M".into()), ..Room::default() }),
        ]),
        reasons: HashMap::from([("gemini-code".into(), "daily cap reached".into())]),
        left: HashMap::from([("ghostcli".into(), "3 of 10 left today".into()), ("opencode".into(), "90/100 left".into())]),
        own: HashMap::new(),
    }
}

#[test]
fn the_ranking_is_the_apps() {
    let stats = Value::parse(
        r#"[{"executor":"ghostcli","cls":"code","model":"ghostcli/a","runs":10,"ok":9},{"executor":"opencode","cls":"code","model":"opencode-go/b","runs":6,"ok":2},{"executor":"ghostcli","cls":"docs","model":"ghostcli/z","runs":5,"ok":0}]"#,
    )
    .unwrap();
    let Value::Arr(stats) = stats else { unreachable!() };
    let hours = HashMap::from([("ghostcli".to_string(), (6.0, 1.0))]);
    let none = HashMap::new();
    let fallback = Settings { enabled: true, move_manual: false, code: Vec::new(), research: Vec::new() };
    let rooms = rooms();
    let plain = task();
    let ranked = score(&Scored { task: &plain, cls: "code", stats: &stats, fallback: &fallback, explore: 0.3, hours: &hours, rooms: &rooms });
    assert_eq!(ranked, Value::parse(RANKED).unwrap());
    let only = Task { only_this: true, executor: "gemini-code".into(), ..task() };
    let ranked = score(&Scored { task: &only, cls: "code", stats: &stats, fallback: &fallback, explore: 0.3, hours: &none, rooms: &rooms });
    assert_eq!(ranked, Value::parse(BY_HAND).unwrap());
}

#[test]
fn the_order_is_the_apps() {
    let now = 1_798_632_000_000.0;
    let waiting = |id: &str, priority: &str, added_at: Option<f64>, category: &str, score: f64, open: bool, left: Option<f64>| Waiting {
        id: id.into(),
        priority: priority.into(),
        added_at,
        category: category.into(),
        score,
        open,
        left,
        he: "א".into(),
        en: "a".into(),
    };
    let tasks = [
        waiting("c-20261220-01", "", None, "", 0.4, true, Some(0.5)),
        waiting("c-20261230-02", "high", Some(now - 3_600_000.0), "2", 0.9, true, None),
        waiting("c-20261229-03", "low", Some(now - 90_000_000.0), "2", 1.4, false, None),
    ];
    let expected = [
        ("c-20261230-02", 1.0, r##"{"he":"ראשון · 2 כמו Claude: דחוף, א","en":"First · 2 like Claude: urgent, a"}"##),
        ("c-20261229-03", 2.0, r##"{"he":"#2 · 2 כמו Claude: לא דחוף, ממתין יום, ממתין למכסה, א","en":"#2 · 2 like Claude: low priority, waiting 1 day, waiting for quota, a"}"##),
        ("c-20261220-01", 3.0, r##"{"he":"#3: ממתין 10 ימים, א","en":"#3: waiting 10 days, a"}"##),
    ];
    let got = order_queue(&tasks, now);
    assert_eq!(got.len(), expected.len());
    for ((id, rank, reason), (want_id, want_rank, want)) in got.into_iter().zip(expected) {
        assert_eq!((id.as_str(), rank), (want_id, want_rank));
        assert_eq!(reason, Value::parse(want).unwrap(), "{id}");
    }
}
