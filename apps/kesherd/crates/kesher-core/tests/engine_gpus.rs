//! K127: the graphics card plan and watch give what packages/core's gpus.ts and gpu-watch.ts give
//! (tools/identity/fixtures/engine-gpus.ts writes the fixture).

mod golden;

use std::collections::{HashMap, HashSet};

use kesher_core::engines::gpus::*;
use kesher_core::json::{Value, Wire};

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn numbers(v: &Value, key: &str) -> Option<Vec<f64>> {
    v.get(key).and_then(Vec::<f64>::from_value)
}

fn processes(list: &[GpuProcess]) -> Value {
    Value::Arr(list.iter().map(|g| object(vec![("name", Value::text(&g.name)), ("vramMb", Value::number(g.vram_mb)), ("gpuPct", Value::number(g.gpu_pct))])).collect())
}

struct Fake<'a>(&'a Value);

impl GpuSystem for Fake<'_> {
    fn smi(&mut self, args: &[&str]) -> Result<String, SmiError> {
        let key = if args[0] == "pmon" { "pmon" } else if args[0].starts_with("--query-compute") { "apps" } else { "total" };
        match self.0.get(key).and_then(Value::as_str) {
            Some("!missing") => Err(SmiError::Missing),
            Some(out) if !out.starts_with('!') => Ok(out.to_string()),
            _ => Err(SmiError::Failed),
        }
    }
    fn counters(&mut self) -> Option<String> {
        None
    }
}

fn answer(function: &str, i: &Value) -> Value {
    let num = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let out = || i.get("out").and_then(Value::as_str).expect("out");
    let names = |name: &str| HashMap::from([(10u64, name.to_string())]);
    match function {
        "planGpus" => {
            let Some(Value::Arr(cards)) = i.get("gpus") else { panic!("gpus") };
            let gpus: Vec<Gpu> = cards
                .iter()
                .map(|g| Gpu { index: num(g, "index") as u32, name: g.get("name").and_then(Value::as_str).unwrap().into(), vram_total: num(g, "vramTotal"), vram_free: num(g, "vramFree"), compute_cap: None })
                .collect();
            let mode = match i.get("mode").and_then(Value::as_str) {
                Some("all") => GpuMode::All,
                Some("fastest") => GpuMode::Fastest,
                _ => GpuMode::Auto,
            };
            let prefs = GpuPrefs { mode, used: numbers(i, "use").map(|u| u.iter().map(|x| *x as u32).collect()), split: numbers(i, "split"), main: i.get("main").and_then(Value::as_f64).map(|m| m as u32) };
            let p = plan_gpus(&gpus, &prefs, num(i, "modelBytes"), 2.5 * f64::from(1u32 << 30));
            object(vec![
                ("args", p.args.to_value()),
                ("env", Value::Obj(p.env.iter().map(|(k, v)| (k.to_string(), Value::text(v))).collect())),
                ("cards", Value::Arr(p.cards.iter().map(|c| Value::number(f64::from(*c))).collect())),
                ("parts", Value::Arr(p.parts.iter().map(|(c, s)| object(vec![("index", Value::number(f64::from(*c))), ("share", Value::number(*s))])).collect())),
                ("summary", Value::Str(p.summary)),
            ])
        }
        "parsePmon" => Value::Arr(
            parse_pmon(out())
                .into_iter()
                .map(|r| object(vec![("pid", Value::number(r.pid)), ("type", Value::Str(r.kind)), ("smPct", Value::number(r.sm_pct)), ("fbMb", Value::number(r.fb_mb)), ("command", Value::Str(r.command))]))
                .collect(),
        ),
        "parseTypeperfGpu" => processes(&parse_typeperf_gpu(out(), &names("game"), &HashSet::from([12]))),
        "read" => processes(&GpuReader::default().read(&mut Fake(i), 0.0, &HashMap::from([(1234, "named".to_string())]), &HashSet::from([77, 999]), None)),
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_cards_are_planned_and_read_as_the_typescript_does() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-gpus") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
