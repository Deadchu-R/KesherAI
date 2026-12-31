//! `gameTools` as recorded from the TypeScript: the same tool names in the same order, and the same notes.

use kesher_base::json::Value;
use kesher_tools::chat_tools_games::*;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/chat_tools_games_set.jsonl");

fn flag(v: Option<&Value>, key: &str) -> bool {
    v.and_then(|v| v.get(key)) == Some(&Value::Bool(true))
}

fn text(v: Option<&Value>, key: &str) -> Option<String> {
    v.and_then(|v| v.get(key)).and_then(Value::as_str).map(str::to_owned)
}

fn texts(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        _ => Vec::new(),
    }
}

fn facts(f: &Value) -> GameFacts {
    let (unity, unreal, godot) = (f.get("unity"), f.get("unreal"), f.get("godot"));
    GameFacts {
        unity: unity.is_some(),
        unity_cli_known: flag(unity, "cliKnown"),
        unity_editor: false,
        unity_project: text(unity, "project"),
        unity_in_chat: flag(Some(f), "unityInChat"),
        unreal_available: flag(unreal, "available"),
        unreal_connected: flag(unreal, "connected"),
        unreal_in_use: text(Some(f), "unrealInUse"),
        unreal_engines: flag(Some(f), "unrealEngines"),
        godot_connected: flag(godot, "connected"),
        godot_installed: flag(godot, "installed"),
        mcp_tools: texts(f.get("mcp")),
        fortnite: flag(Some(f), "fortnite"),
        plugins: texts(f.get("plugins")),
        // An unknown phone id is not a chosen phone.
        phones: texts(f.get("phones")).iter().filter(|p| *p == "oneplus-13").count(),
    }
}

#[test]
fn matches_the_typescript() {
    let cases: Vec<Value> = FIXTURE.lines().map(|l| Value::parse(l).expect("JSON")).collect();
    let out_of = |name: &str| cases.iter().find(|c| text(Some(c), "fn").as_deref() == Some(name)).and_then(|c| c.get("out")).expect(name);
    let (groups, notes) = (out_of("groups"), out_of("notes"));
    let names = |group: &str| match group {
        "unity_status" => texts(groups.get("unity")).into_iter().filter(|n| unity_without_project(n)).collect(),
        "unreal_entry" => texts(groups.get("unreal")).into_iter().filter(|n| unreal_entry(n)).collect(),
        _ => texts(Some(groups.get(group).expect(group))),
    };
    let note = |n: &Note| match n {
        Note::Text(t) => t.clone(),
        // The idle Godot note carries the connected one after it.
        Note::From("GODOT_IDLE_NOTE") => format!("{} Once connected: {}", text(Some(notes), "GODOT_IDLE_NOTE").expect("idle"), text(Some(notes), "GODOT_NOTE").expect("note")),
        Note::From(key) => text(Some(notes), key).expect(key),
    };
    let mut seen = 0;
    for case in cases.iter().filter(|c| text(Some(c), "fn").as_deref() == Some("gameTools")) {
        let (input, out) = (case.get("in").expect("in"), case.get("out").expect("out"));
        let plan = game_plan(&facts(input));
        let tools: Vec<String> = plan.groups.iter().flat_map(|g| names(g)).collect();
        assert_eq!(tools, texts(out.get("tools")), "{}", input.write());
        assert_eq!(plan.notes.iter().map(note).collect::<Vec<_>>(), texts(out.get("notes")), "{}", input.write());
        seen += 1;
    }
    assert_eq!(seen, 28);
    let settings = out_of("team_settings");
    assert_eq!(settings.get("risk").and_then(Value::as_str), Some("read"));
    assert_eq!(settings.get("spec").expect("spec").write(), TEAM_SETTINGS_SPEC);
    assert_eq!(settings.get("result").expect("result").write(), TEAM_SETTINGS_RESULT);
}
