//! MD2.6: the model test harness gives what the TypeScript gives (tools/identity/fixtures/model-harness.ts writes the
//! fixture; made-up data only).

mod golden;

use std::cell::Cell;

use kesher_core::json::Value;
use kesher_core::model_harness as m;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn number(x: f64) -> Value {
    Value::number(x)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn spill(s: m::SpillCheck) -> Value {
    object(vec![("peakGb", number(s.peak_gb)), ("limitGb", number(s.limit_gb)), ("ok", Value::Bool(s.ok))])
}

/// Answers the planned replies in turn and notes what it was asked.
struct Planned<'a> {
    replies: &'a [Value],
    calls: usize,
    seen: Vec<Value>,
}

impl m::HarnessChat for Planned<'_> {
    fn chat(&mut self, req: &m::Request, on_first: &mut dyn FnMut()) -> Result<m::Answer, String> {
        let p = &req.prompt;
        let shown = if p.len() > 300 && p.starts_with("Seed ") { format!("{}|{}|{}", &p[..80], &p[p.len() - 80..], p.len()) } else { p.clone() };
        self.seen.push(Value::Arr(vec![Value::Str(shown), number(req.max_tokens.into()), number(req.temperature), number(req.seed.into())]));
        let r = &self.replies[self.calls % self.replies.len()];
        self.calls += 1;
        for _ in 0..r.get("first").and_then(Value::as_f64).unwrap_or(0.0) as usize {
            on_first();
        }
        if let Some(e) = r.get("error").and_then(Value::as_str) {
            return Err(e.to_string());
        }
        Ok(m::Answer {
            text: r.get("text").and_then(Value::as_str).unwrap_or_default().to_string(),
            prompt_tokens: r.get("promptTokens").and_then(Value::as_f64),
            output_tokens: r.get("outputTokens").and_then(Value::as_f64),
        })
    }
}

fn run(plan: &Value) -> Value {
    let clock = items(plan.get("clock").expect("clock"));
    let ticks = Cell::new(0);
    let now = || {
        ticks.set(ticks.get() + 1);
        clock[(ticks.get() - 1) % clock.len()].as_f64().expect("a time")
    };
    let vram = plan.get("vram").filter(|v| **v != Value::Null).map(items);
    let mut reads = 0;
    let mut reader = || {
        let list = vram.expect("readings");
        reads += 1;
        list[(reads - 1) % list.len()].as_f64()
    };
    let mut chat = Planned { replies: items(plan.get("replies").expect("replies")), calls: 0, seen: Vec::new() };
    let limit = plan.get("limit").and_then(Value::as_f64);
    let read: Option<&mut dyn FnMut() -> Option<f64>> = if vram.is_some() { Some(&mut reader) } else { None };
    let outcome = m::run_harness("made-up", &mut chat, &now, read, limit);
    let first = match outcome {
        Ok(r) => {
            let speed = r.speed.iter().map(|s| {
                object(vec![
                    ("contextTokens", number(s.context_tokens.into())),
                    ("ppTps", number(s.pp_tps)),
                    ("tgTps", number(s.tg_tps)),
                    ("firstVisibleMs", number(s.first_visible_ms)),
                    ("totalMs", number(s.total_ms)),
                ])
            });
            let hebrew = r.hebrew.iter().map(|(axis, ok)| object(vec![("axis", Value::text(axis.as_str())), ("ok", Value::Bool(*ok))]));
            let mut result = vec![
                ("model", Value::Str(r.model.clone())),
                ("speed", Value::Arr(speed.collect())),
                ("json", object(vec![("passed", number(r.json_passed as f64)), ("total", number(m::JSON_CHECKS.len() as f64))])),
                ("hebrew", Value::Arr(hebrew.collect())),
            ];
            if let Some(s) = r.spill {
                result.push(("spill", spill(s)));
            }
            ("result", object(result))
        }
        Err(e) => ("error", Value::Str(e)),
    };
    object(vec![first, ("seen", Value::Arr(chat.seen)), ("ticks", number(ticks.get() as f64)), ("reads", number(reads as f64))])
}

#[test]
fn the_harness_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("model-harness") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "const" => {
                let checks = m::JSON_CHECKS.iter().map(|c| object(vec![("prompt", Value::text(c.prompt)), ("keys", Value::Arr(c.keys.iter().map(|k| Value::text(*k)).collect()))]));
                let hebrew = m::HEBREW_ITEMS.iter().map(|h| Value::Arr(vec![Value::text(h.axis.as_str()), Value::text(h.prompt)]));
                Value::Arr(vec![
                    Value::Arr(m::HARNESS_CONTEXTS.iter().map(|c| number((*c).into())).collect()),
                    Value::Arr(checks.collect()),
                    Value::Arr(hebrew.collect()),
                    number(m::SPILL_LIMIT_GB),
                ])
            }
            "spill" => {
                let samples: Vec<f64> = items(input.get("samples").expect("samples")).iter().map(|s| s.as_f64().expect("GB")).collect();
                spill(m::judge_spill(&samples, input.get("limit").and_then(Value::as_f64).unwrap_or(m::SPILL_LIMIT_GB)))
            }
            "json" => m::extract_json(input.as_str().expect("text")).unwrap_or(Value::Null),
            "hebrew" => {
                let item = input.get("item").and_then(Value::as_f64).expect("an item") as usize;
                Value::Bool(m::HEBREW_ITEMS[item].axis.passes(input.get("text").and_then(Value::as_str).expect("text")))
            }
            "run" => run(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 100, "{checked}");
}
