//! Replays `tool-lists.jsonl` (TO1.1) and `tool-specs-rest.jsonl` (TO-01): the same tools, schemas and prompt lines
//! for the same settings.

use kesher_base::json::Value;
use kesher_core::agent::api::ToolSpec;
use kesher_tools::registry::{offer, own, Chat, GuestTurn, Host, ImageEngine, Member, Offer, Settings, Tool};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/tool-lists.jsonl");
const REST: &str = include_str!("../../kesher-core/tests/fixtures/tool-specs-rest.jsonl");

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn yes(v: Option<&Value>, key: &str) -> bool {
    v.and_then(|v| v.get(key)) == Some(&Value::Bool(true))
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn recorded(specs: &Value, key: &str) -> Tool {
    let spec = specs.get(key).unwrap_or_else(|| panic!("no spec {key}"));
    let name = key.split('#').next().unwrap().to_string();
    Tool { spec: ToolSpec { name, description: text(spec, "description").to_string(), input_schema: spec.get("inputSchema").cloned().unwrap(), defer_loading: None }, risk: text(spec, "risk").to_string() }
}

/// The offer is the recorded one: names in order, each tool's risk, description and schema, and the lines.
fn same(got: &Offer, c: &Value, specs: &Value, why: &str) {
    let want: Vec<Tool> = list(c.get("tools")).iter().map(|k| recorded(specs, k.as_str().unwrap())).collect();
    let names = |t: &[Tool]| t.iter().map(|t| t.spec.name.clone()).collect::<Vec<_>>();
    assert_eq!(names(&got.tools), names(&want), "{why}");
    for (g, w) in got.tools.iter().zip(&want) {
        assert_eq!(g.risk, w.risk, "{why}: {}", g.spec.name);
        assert_eq!(g.spec.description, w.spec.description, "{why}: {}", g.spec.name);
        assert_eq!(g.spec.input_schema.write(), w.spec.input_schema.write(), "{why}: {}", g.spec.name);
    }
    let notes: Vec<String> = list(c.get("notes")).iter().map(|n| n.as_str().unwrap().to_string()).collect();
    assert_eq!(got.notes, notes, "{why}");
}

/// The settings a recorded case stands for, and the tools its stand-ins gave.
fn case(c: &Value, specs: &Value) -> (Settings, Host) {
    let parts = c.get("parts");
    let has = |k: &str| parts.and_then(|p| p.get(k)).is_some();
    let config = c.get("config");
    let off = |part: &str| config.and_then(|c| c.get("parts")).and_then(|p| p.get(part)) == Some(&Value::Bool(false));
    let chat = c.get("chat").map(|chat| Chat {
        code: text(chat, "kind") == "code",
        guest: text(chat, "source") == "guest",
        guest_reads: chat.get("workspace").is_some(),
        telegram: text(chat, "source") == "telegram",
        incognito: yes(Some(chat), "incognito"),
        tools_off: list(chat.get("toolsOff")).iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
    });
    let why = text(c, "why");
    let unity = if why == "Unity installed" { Some(None) } else { why.starts_with("a Unity project").then(|| Some("MadeUpGame".to_string())) };
    let settings = Settings {
        code: why.ends_with(": code"),
        chat,
        guest_turn: c.get("guest").map(|g| GuestTurn { name: text(g, "name").to_string(), tools: yes(Some(g), "tools") }),
        images: !off("images"),
        video_part: !off("video"),
        engine_agents: config.map(|c| text(c, "engineAgents")) != Some("off"),
        save_config: has("saveConfig"),
        video: has("video"),
        flows: has("flows"),
        comfy_graph: has("comfyGraph"),
        look: has("look"),
        board: has("board"),
        task_chat: has("taskChat"),
        skills: has("skills"),
        devices: if has("devices") { vec!["Example PC".to_string()] } else { Vec::new() },
        doctor: has("faults") && has("doctorState"),
        browser_pane: why.contains("browser pane"),
        unity,
        unreal: has("unreal").then_some(why.ends_with("connected")),
        godot: has("godot"),
        ..Settings::default()
    };
    let t = |names: &[&str]| -> Vec<Tool> { names.iter().map(|n| recorded(specs, n)).collect() };
    let on = |part: &str, names: &[&str]| if has(part) { t(names) } else { Vec::new() };
    let computer = if why.contains("browser") { &["browser_open", "browser_read"][..] } else { &["computer_screenshot", "computer_batch"][..] };
    let host = Host {
        background_run: has("background").then(|| recorded(specs, "run_command#2")),
        background: on("background", &["command_output", "command_stop"]),
        computer: on("computerTools", computer),
        quick: on("quickChatTools", &["quick_ask", "quick_large"]),
        plugins: on("plugins", &["example_plugin_tool"]),
        use_skill: (why == "skills").then(|| recorded(specs, "use_skill")),
        memory: on("memoryTools", &["remember"]),
        past_chats: on("pastChatTools", &["search_chats"]),
        travel: on("travelTools", &["travel_search"]),
        reader: on("readerTools", &["research_reader"]),
        usage: on("usageTools", &["provider_usage"]),
        disk: on("diskTools", &["disk_report"]),
        timers: on("timerTools", &["set_timer"]),
        canvas: on("canvasTools", &["canvas"]),
        mcp: on("mcpTools", &["mcp_example_search"]),
    };
    (settings, host)
}

#[test]
fn each_setting_gets_the_recorded_tools_schemas_and_lines() {
    let mut lines = FIXTURE.lines().map(|l| Value::parse(l).expect("a fixture line"));
    let first = lines.next().unwrap();
    let specs = first.get("specs").unwrap();
    let mut cases = 0;
    for c in lines {
        let why = text(&c, "why").to_string();
        let (settings, host) = case(&c, specs);
        same(&offer(&settings, &host), &c, specs, &why);
        cases += 1;
    }
    assert!(cases >= 35, "{cases}");
}

/// The settings of a case of the second recording, which says them in `set`.
fn rest_case(c: &Value) -> (Settings, Host) {
    let set = c.get("set");
    let at = |k: &str| set.and_then(|s| s.get(k));
    let words = |k: &str| -> Vec<String> { list(at(k)).iter().map(|v| v.as_str().unwrap().to_string()).collect() };
    let on = |k: &str| yes(set, k);
    let off = words("partsOff");
    let part = |name: &str| !off.iter().any(|p| p == name);
    let chat = c.get("chat").map(|chat| Chat {
        code: text(chat, "kind") == "code",
        telegram: text(chat, "source") == "telegram",
        tools_off: list(chat.get("toolsOff")).iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
        ..Chat::default()
    });
    let settings = Settings {
        chat,
        images: part("images"),
        video_part: part("video"),
        nodes: part("nodes"),
        image_engine: at("imageEngine").and_then(Value::as_str).map(|m| if m == "builtin" { ImageEngine::BuiltIn } else { ImageEngine::Model(m.to_string()) }),
        picture_editor: words("pictureEditor"),
        editor3d: words("editor3d"),
        video: on("videoEngine"),
        flows: on("flows"),
        comfy_graph: on("comfyGraph"),
        uefn: on("uefn"),
        members: list(at("members")).iter().map(|m| Member { name: text(m, "name").to_string(), instructions: text(m, "instructions").to_string() }).collect(),
        unity: on("unityProject").then(|| Some("MadeUpGame".to_string())),
        unity_guide: on("unityInChat"),
        unreal: at("unrealBridge").map(|v| v == &Value::Bool(true)),
        unreal_project: on("unrealProject"),
        unreal_engines: on("unrealEngines"),
        godot: on("godotConnected"),
        godot_installed: on("godotInstalled"),
        phones_line: at("phonesLine").and_then(Value::as_str).unwrap_or_default().to_string(),
        ..Settings::default()
    };
    let mcp = at("mcpTool").and_then(Value::as_str).map(|name| Tool { spec: ToolSpec { name: name.to_string(), description: format!("made-up {name}"), input_schema: Value::parse(r#"{"type":"object","properties":{}}"#).unwrap(), defer_loading: None }, risk: "read".to_string() });
    (settings, Host { mcp: mcp.into_iter().collect(), ..Host::default() })
}

#[test]
fn the_further_settings_get_the_recorded_tools_schemas_and_lines() {
    let mut lines = REST.lines().map(|l| Value::parse(l).expect("a fixture line"));
    let first = lines.next().unwrap();
    let specs = first.get("specs").unwrap();
    let mut cases = 0;
    for c in lines {
        let (settings, host) = rest_case(&c);
        same(&offer(&settings, &host), &c, specs, text(&c, "why"));
        cases += 1;
    }
    assert!(cases >= 31, "{cases}");
}

#[test]
fn what_the_recording_does_not_vary_follows_the_same_rules() {
    // A switched-off connector takes its server's tools with it, under the name the connector's tools start with.
    let mcp = |name: &str| Tool { spec: ToolSpec { name: name.to_string(), description: String::new(), input_schema: Value::Obj(Vec::new()), defer_loading: None }, risk: "read".to_string() };
    let host = Host { mcp: vec![mcp("mcp_my_server_find"), mcp("mcp_other_find")], ..Host::default() };
    let chat = Chat { tools_off: vec!["mcp:my.server".to_string()], ..Chat::default() };
    let got = offer(&Settings { chat: Some(chat), models: vec!["local/a".to_string(), "local/b".to_string()], ..Settings::default() }, &host);
    assert!(got.tools.iter().all(|t| t.spec.name != "mcp_my_server_find"));
    assert!(got.tools.iter().any(|t| t.spec.name == "mcp_other_find"));
    let delegate = got.tools.iter().find(|t| t.spec.name == "delegate").unwrap();
    assert!(delegate.spec.description.contains("A part may name a model (local/a, local/b);"));
    // Nothing of one chat reaches the list any chat gets.
    let host = Host { computer: vec![mcp("computer_batch")], timers: vec![mcp("set_timer")], ..Host::default() };
    assert_eq!(offer(&Settings::default(), &host).tools.len(), offer(&Settings::default(), &Host::default()).tools.len());
    assert_eq!(own("unity_vfx").unwrap().risk, "write");
    assert!(own("made_up").is_none());
}
