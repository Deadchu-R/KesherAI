//! CP7.5: the helper's model is chosen as the TypeScript chooses it (tools/identity/fixtures/helper-model.ts writes the
//! fixture; made-up data only).

mod golden;

use kesher_core::helper_model as h;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn kind(name: &str) -> h::Kind {
    match name {
        "research" => h::Kind::Research,
        "build" => h::Kind::Build,
        "lookup" => h::Kind::Lookup,
        other => panic!("unknown kind {other}"),
    }
}

#[test]
fn the_choice_matches_the_typescript() {
    let cases = golden::cases("helper-model");
    let models = cases.iter().find(|(_, c)| text(c, "fn").as_deref() == Some("models")).and_then(|(_, c)| c.get("out")).expect("the models");
    let local: Vec<h::LocalModel> = items(models.get("local").expect("local"))
        .iter()
        .map(|m| h::LocalModel { path: text(m, "path").expect("path"), name: text(m, "name").expect("name"), size_gib: number(m, "sizeGiB").expect("size") })
        .collect();
    let leads: Vec<h::Lead> = items(models.get("leads").expect("leads")).iter().map(|l| h::Lead { model_id: text(l, "modelId").expect("id"), path: text(l, "path"), size_gib: number(l, "sizeGiB") }).collect();
    let mut checked = 0;
    for (line, case) in &cases {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let string = || input.as_str().expect("text");
        let got = match text(case, "fn").expect("fn").as_str() {
            "short" => Value::Str(h::short_model_name(string())),
            "id" => Value::Str(h::engine_id_of(string())),
            "load" => Value::number(h::load_seconds(input.as_f64().expect("a size"))),
            "limit" => Value::number(h::helper_limit(number(input, "vram").expect("vram"), number(input, "setting"))),
            "swap" => Value::Bool(h::may_swap(kind(string()))),
            "pick" => {
                let files = input.get("files") == Some(&Value::Bool(true));
                let i = h::Input {
                    kind: kind(&text(input, "kind").expect("kind")),
                    choice: text(input, "choice").expect("choice"),
                    vram_gib: number(input, "vramGiB").expect("vram"),
                    lead: leads[number(input, "lead").expect("lead") as usize].clone(),
                    local: if files { local.clone() } else { Vec::new() },
                    cloud: if files { vec!["cloud-model-a".to_string()] } else { Vec::new() },
                };
                h::pick_helper_model(&i).to_value()
            }
            "models" => continue,
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 1000, "{checked}");
}

#[test]
fn a_tie_rounds_up_as_in_javascript() {
    for (n, want) in [(2.25, "2.3"), (2.75, "2.8"), (0.25, "0.3"), (1.05, "1.1"), (1.45, "1.4"), (9.0, "9.0")] {
        assert_eq!(h::to_fixed1(n), want, "{n}");
    }
}
