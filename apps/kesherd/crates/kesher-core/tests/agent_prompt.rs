//! agent/prompt.rs against what the TypeScript answers (tools/identity/fixtures/agent-prompt.ts).

mod golden;

use std::fs;

use kesher_core::agent::prompt::*;
use kesher_core::json::Value;

fn list(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(a) => a.clone(),
        _ => panic!("not a list"),
    }
}

#[test]
fn same_as_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-prompt-{}", std::process::id()));
    let cases = golden::cases("agent-prompt");
    // The rule files are the ones the fixtures were made from, in the same order.
    let files = ["docs/rules/web.md", "docs/rules/ts.md", ".claude/rules/none.md", ".kesher/rules/empty.md"];
    let rule_cases = cases.iter().filter(|c| c.1.get("fn").and_then(Value::as_str) == Some("rule"));
    for (file, (_, case)) in files.iter().zip(rule_cases) {
        fs::create_dir_all(dir.join(file).parent().unwrap()).unwrap();
        fs::write(dir.join(file), case.get("in").and_then(Value::as_str).unwrap()).unwrap();
    }
    let mut rules = PathRules::load(&dir, &|text, _| (text.to_string(), String::new()));
    for (line, case) in &cases {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = || input.as_str().unwrap();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "prompt" => {
                let s = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or_default();
                let notes: Vec<String> = input.get("toolNotes").map(list).unwrap_or_default().iter().map(|n| n.as_str().unwrap().to_string()).collect();
                Value::text(build_system_prompt(&PromptOptions {
                    product_name: s("productName"),
                    os: "Linux",
                    workspace: s("workspace"),
                    guide: "",
                    outputs_folder: s("outputsFolder"),
                    tool_notes: &notes,
                    project_instructions: s("projectInstructions"),
                    persona: s("persona"),
                }))
            }
            "split" => {
                let (fixed, chat) = split_prompt(text());
                Value::Arr(vec![Value::text(fixed), Value::text(chat)])
            }
            "rule" => parse_rule(text()).map_or(Value::Null, |(paths, body)| {
                Value::Obj(vec![("paths".into(), Value::Arr(paths.into_iter().map(Value::Str).collect())), ("body".into(), Value::text(body))])
            }),
            "note" => Value::text(rules.note_for(text())),
            "broken" => {
                fs::write(dir.join("docs/rules/zz.md"), "---\npaths: ['*.{a,b}']\n---\nbroken").unwrap();
                let note = PathRules::load(&dir, &|text, _| (text.to_string(), String::new())).note_for(text());
                Value::text(note)
            }
            "links" => Value::text(neutralize_links(text(), &|id| id.starts_with('0'))),
            "card" => {
                let p = list(input);
                let (said, card) = file_card(p[0].as_str().unwrap(), p[1].as_f64().unwrap() as u64, p[2].as_str().unwrap(), p[3] == Value::Bool(true));
                Value::Arr(vec![Value::text(said), card])
            }
            "item" => Value::Bool(item_address(text())),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
    fs::remove_dir_all(dir).unwrap();
}
