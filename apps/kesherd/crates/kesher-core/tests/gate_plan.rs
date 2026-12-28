//! TO3.2: the gate's sort, plan and manifest give what the TypeScript gives (tools/identity/fixtures/gate-plan.ts),
//! with a scripted model.

mod golden;

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kesher_core::gate_plan as g;
use kesher_core::json::Value;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[derive(Default)]
struct Script(Mutex<Vec<Option<String>>>, Mutex<Vec<Value>>);

impl g::AskJson for Script {
    fn ask(&self, system: &str, user: &str, schema: &Value, strict: bool, _: &AtomicBool) -> Result<String, String> {
        self.1.lock().unwrap().push(obj(vec![("system", Value::text(system)), ("user", Value::text(user)), ("schema", schema.clone()), ("strict", Value::Bool(strict))]));
        let mut answers = self.0.lock().unwrap();
        let next = if answers.is_empty() { None } else { answers.remove(0) };
        next.ok_or_else(|| "made up".to_string())
    }
}

fn script(answers: &[Value]) -> Arc<Script> {
    Arc::new(Script(Mutex::new(answers.iter().map(|a| a.as_str().map(str::to_string)).collect()), Mutex::default()))
}

fn sent(s: &Script) -> Value {
    Value::Arr(s.1.lock().unwrap().clone())
}

fn files(v: &Value) -> Vec<g::ManifestFile> {
    list(v)
        .iter()
        .map(|f| {
            let t = |k| f.get(k).and_then(Value::as_str).unwrap().to_string();
            let loaded = f.get("loaded").map(|l| *l == Value::Bool(true));
            g::ManifestFile { name: t("name"), path: t("path"), size_bytes: f.get("sizeBytes").and_then(Value::as_f64).unwrap(), load_sec: f.get("loadSec").and_then(Value::as_f64), loaded }
        })
        .collect()
}

fn planned(r: Result<Vec<g::PlanStep>, String>) -> Value {
    match r {
        Ok(steps) => obj(vec![("ok", Value::Bool(true)), ("plan", obj(vec![("steps", Value::Arr(steps.iter().map(g::PlanStep::to_value).collect()))]))]),
        Err(e) => obj(vec![("ok", Value::Bool(false)), ("error", Value::Str(e))]),
    }
}

fn ids(steps: &[&g::PlanStep]) -> Value {
    Value::Arr(steps.iter().map(|s| Value::text(&s.id)).collect())
}

fn preflight(p: g::Preflight) -> Value {
    obj(vec![("ok", Value::Bool(p.ok)), ("needMb", Value::number(p.need_mb)), ("freeMb", Value::number(p.free_mb)), ("freeAfterMb", Value::number(p.free_after_mb)), ("unloadFirst", Value::Bool(p.unload_first))])
}

#[test]
fn the_gate_matches_the_typescript() {
    let cases = golden::cases("gate-plan");
    let made = cases.iter().find(|(_, c)| c.get("fn").and_then(Value::as_str) == Some("manifest")).unwrap().1.get("in").unwrap().clone();
    let models = g::build_manifest(&files(made.get("files").unwrap()), &["generate_image", "generate_video", "other"], 8192.0);
    let good = cases.iter().find(|(_, c)| c.get("fn").and_then(Value::as_str) == Some("plan")).unwrap().1.get("in").unwrap().clone();
    let good = g::validate_plan(&good, &models).unwrap();
    let smaller = |r: Result<&g::ManifestEntry, g::GateText>| match r {
        Ok(e) => obj(vec![("entry", e.to_value())]),
        Err(why) => obj(vec![("why", why.to_value())]),
    };
    let mut checked = 0;
    for (line, case) in &cases {
        let input = case.get("in").expect("in");
        let s = || input.as_str().unwrap();
        let n = |i: usize| list(input)[i].as_f64();
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "answer" => obj(vec![("v", g::parse_json_answer(s()).unwrap_or_else(|| Value::text("none")))]),
            "travel" => Value::Bool(g::is_travel(s())),
            "light" => {
                let have: Vec<&str> = list(input).iter().map(|t| t.as_str().unwrap()).collect();
                Value::Arr(g::light_tools(&have).into_iter().map(Value::text).collect())
            }
            "lightAll" => Value::Arr(g::LIGHT_TOOLS.into_iter().map(Value::text).collect()),
            "classify" => {
                let model = input.get("answers").filter(|a| **a != Value::Null).map(|a| script(list(a)));
                let paused = input.get("paused") == Some(&Value::Bool(true));
                let deps = g::ClassifyDeps {
                    ask: model.clone().map(|m| m as Arc<dyn g::AskJson>),
                    paused: Some(Box::new(move || Ok(paused))),
                    travel: input.get("travel") == Some(&Value::Bool(true)),
                    budget: Some(Duration::from_secs(20)),
                };
                let mut decision = g::classify_message(input.get("text").and_then(Value::as_str).unwrap(), &deps, None);
                decision.ms = 0;
                obj(vec![("decision", decision.to_value()), ("sent", model.map_or_else(|| Value::Arr(Vec::new()), |m| sent(&m)))])
            }
            "quant" => Value::number(g::quant_factor(s())),
            "kind" => Value::text(g::kind_of_model(s())),
            "vram" => Value::number(g::estimate_vram_mb(n(0).unwrap(), list(input)[1].as_str().unwrap(), n(2).unwrap())),
            "manifest" => Value::Arr(models.iter().map(g::ManifestEntry::to_value).collect()),
            "preflight" => preflight(g::preflight(n(0).unwrap(), n(1), n(2).unwrap())),
            "smaller" => smaller(g::pick_smaller(&models[n(0).unwrap() as usize], &models, n(1), n(2).unwrap())),
            "tie" => {
                let entry = |name: &str, vram_mb| g::ManifestEntry { name: name.into(), kind: "chat".into(), vram_mb, load_sec: 1.0, ..Default::default() };
                smaller(g::pick_smaller(&entry("a", 10.0), &[entry("b", 9.0)], Some(256.0), 0.0))
            }
            "plan" => planned(g::validate_plan(input, &models)),
            "order" => ids(&g::plan_order(&good).unwrap()),
            "check" => {
                let order: Vec<&str> = list(input).iter().map(|t| t.as_str().unwrap()).collect();
                match g::check_order(&good, &order) {
                    Ok(steps) => obj(vec![("ok", Value::Bool(true)), ("steps", ids(&steps))]),
                    Err(e) => obj(vec![("ok", Value::Bool(false)), ("error", e.to_value())]),
                }
            }
            "ask" => {
                let model = script(list(input));
                let out = g::ask_plan(model.clone(), &"r".repeat(2100), &models, None, Some(Duration::from_secs(20)));
                obj(vec![("out", planned(out)), ("sent", sent(&model))])
            }
            "noModels" => planned(g::ask_plan(script(&[]), "r", &[], None, None)),
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{}", &line[..line.floor_char_boundary(600)]);
        checked += 1;
    }
    assert!(checked > 110, "{checked}");
}

struct Deaf;

impl g::AskJson for Deaf {
    fn ask(&self, _: &str, _: &str, _: &Value, _: bool, _: &AtomicBool) -> Result<String, String> {
        std::thread::sleep(Duration::from_secs(30));
        Ok("{\"route\":\"quick\"}".to_string())
    }
}

#[test]
fn a_model_that_ignores_the_budget_or_the_stop_does_not_hold_the_message() {
    let deps = g::ClassifyDeps { ask: Some(Arc::new(Deaf)), budget: Some(Duration::from_millis(50)), ..Default::default() };
    let d = g::classify_message("hi", &deps, None);
    assert_eq!((d.route, d.fell_back, d.why), ("big", Some("failed"), Some("timeout")));
    let stopped = AtomicBool::new(true);
    let plan = g::ask_plan(Arc::new(Deaf), "r", &g::build_manifest(&[], &["generate_image"], 0.0), Some(&stopped), None);
    assert_eq!(plan, Err("The planner did not answer in time.".to_string()));
}
