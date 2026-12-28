//! SD2.4: personas and their import give what the TypeScript gives (tools/identity/fixtures/personas.ts writes the
//! fixture; made-up data only).

mod golden;

use std::fs;

use kesher_core::json::Value;
use kesher_core::personas as p;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-personas-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("personas.json");
    let mut store = p::Personas::new(file.clone());
    let mut checked = 0;
    let mut made = 0;
    for (line, case) in golden::cases("personas") {
        let input = of(&case, "in");
        let want = of(&case, "out");
        let got = match text(of(&case, "fn")) {
            "templates" => Value::parse(p::PERSONA_TEMPLATES).unwrap(),
            "params" => p::clean_params(Some(input)).unwrap_or(Value::Null),
            "sources" => Value::Arr(p::clean_sources(Some(input))),
            "prompt" => Value::Str(p::persona_prompt(input)),
            "start" => {
                fs::write(&file, text(want)).unwrap();
                continue;
            }
            "store" => {
                let given = of(input, "input");
                // The one case that writes over a damaged file.
                if given.get("name").and_then(Value::as_str) == Some("Fresh") {
                    fs::write(&file, "not json").unwrap();
                }
                let said = match text(of(input, "op")) {
                    "list" => Ok(Value::Arr(store.list())),
                    "get" => Ok(store.get(text(given)).unwrap_or(Value::Null)),
                    "save" => {
                        let id = format!("new-id-{}", made + 1);
                        let saved = store.save(given, &id, "2026-01-01T00:00:00.000Z");
                        if saved.as_ref().is_ok_and(|p| p.get("id").and_then(Value::as_str) == Some(&id)) {
                            made += 1;
                        }
                        saved
                    }
                    _ => store.remove(text(given)).map(|()| Value::Null),
                };
                let out = said.unwrap_or_else(|e| obj(vec![("error", Value::Str(e))]));
                obj(vec![("out", out), ("file", Value::Str(fs::read_to_string(&file).unwrap()))])
            }
            "preset" => p::from_lm_studio_preset(input).unwrap_or(Value::Null),
            "ollama" => {
                let layer = |k: &str| input.get(k).map(text);
                p::from_ollama_layers("m:latest", layer("system"), layer("params"), layer("messages")).unwrap_or(Value::Null)
            }
            "card" => p::character_card(input).unwrap_or(Value::Null),
            "file" => p::personas_from_file(input).unwrap_or(Value::Null),
            "find" => {
                let home = dir.join("home");
                for made in items(input) {
                    let path = text(&items(made)[0]).split('/').fold(home.clone(), |at, part| at.join(part));
                    fs::create_dir_all(path.parent().unwrap()).unwrap();
                    fs::write(path, text(&items(made)[1])).unwrap();
                }
                Value::Arr(p::find_personas(&home, None))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    let _ = fs::remove_dir_all(&dir);
    assert!(checked > 80, "{checked}");
}

#[test]
fn a_manifest_cannot_name_a_file_outside_the_blobs() {
    let home = std::env::temp_dir().join(format!("kesher-personas-digest-{}", std::process::id()));
    let _ = fs::remove_dir_all(&home);
    let manifests = home.join(".ollama").join("models").join("manifests");
    fs::create_dir_all(&manifests).unwrap();
    fs::create_dir_all(home.join(".ollama").join("models").join("blobs")).unwrap();
    fs::write(home.join("outside"), "not a blob").unwrap();
    let manifest = r#"{"layers":[{"mediaType":"application/vnd.ollama.image.system","digest":"../../../outside"}]}"#;
    fs::write(manifests.join("x"), manifest).unwrap();
    assert!(p::find_personas(&home, None).is_empty());
    let _ = fs::remove_dir_all(&home);
}

#[test]
fn a_damaged_preset_or_manifest_is_skipped() {
    let home = std::env::temp_dir().join(format!("kesher-personas-damaged-{}", std::process::id()));
    let _ = fs::remove_dir_all(&home);
    let presets = home.join(".lmstudio").join("config-presets");
    let manifests = home.join(".ollama").join("models").join("manifests");
    fs::create_dir_all(&presets).unwrap();
    fs::create_dir_all(&manifests).unwrap();
    fs::write(presets.join("a.preset.json"), "{").unwrap();
    fs::write(presets.join("b.preset.json"), r#"{"name":"B","operation":{"fields":[{"key":"llm.prediction.systemPrompt","value":"s"}]}}"#).unwrap();
    fs::write(manifests.join("x"), "no").unwrap();
    assert_eq!(p::find_personas(&home, None).len(), 1);
    let _ = fs::remove_dir_all(&home);
}
