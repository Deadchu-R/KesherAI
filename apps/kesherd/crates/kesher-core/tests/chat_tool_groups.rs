//! CP7.3: the tool groups give what the TypeScript gives (tools/identity/fixtures/chat-tool-groups.ts writes the fixture;
//! made-up data only).

mod golden;

use kesher_core::chat_tool_groups as g;
use kesher_core::json::Value;

fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::Arr(items) => items.iter().map(|i| i.as_str().expect("text").to_string()).collect(),
        _ => panic!("a list"),
    }
}

fn list<S: AsRef<str>>(items: &[S]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(s.as_ref())).collect())
}

#[test]
fn a_telegram_chat_gets_no_tool_that_opens_the_browser_pane() {
    for name in ["browser_open", "fab_open", "fab_search"] {
        assert!(kesher_core::chat_tool_groups::not_from_telegram(name), "{name}");
    }
}

#[test]
fn the_groups_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("chat-tool-groups") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "table" => Value::Arr(
                g::CHAT_TOOL_GROUPS
                    .iter()
                    .map(|group| {
                        let text = |k: &str, v: &str| (k.to_string(), Value::text(v));
                        Value::Obj(vec![
                            text("id", group.id),
                            text("he", group.he),
                            text("en", group.en),
                            text("about", group.about),
                            ("words".to_string(), list(group.words)),
                            ("needs".to_string(), group.needs.map_or(Value::Null, Value::text)),
                        ])
                    })
                    .collect(),
            ),
            "group" => g::group_of_tool(input.as_str().expect("a name")).map_or(Value::Null, Value::text),
            "telegram" => {
                let group = g::ToolGroup { tools: strings(input.get("names").expect("names")), notes: strings(input.get("notes").expect("notes")) };
                let out = g::for_telegram(group, |t| t);
                Value::Obj(vec![("tools".to_string(), list(&out.tools)), ("notes".to_string(), list(&out.notes))])
            }
            "computer" => list(&g::computer_group(strings(input)).notes),
            "off" => {
                let names = strings(input.get("names").expect("names"));
                let off = strings(input.get("off").expect("off"));
                list(&g::without_off(names, &off, |t| t, |s| format!("mcp__{s}__")))
            }
            "key" => Value::Str(g::connector_key(input.as_str().expect("a server"))),
            "text" => {
                let text = input.as_str().expect("text");
                Value::Arr(vec![list(&g::groups_by_words(text)), Value::Bool(g::asks_for_music(text)), Value::Bool(g::asks_to_create(text)), Value::Bool(g::asks_to_browse(text))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 1000, "{checked}");
}
