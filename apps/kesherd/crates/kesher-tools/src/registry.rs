//! The registry and the exposure of the chat's tools (TO1.3): which tools a chat gets for its settings, in order, with
//! their risk, description and argument schema, and the lines the system prompt gets with them. The TypeScript's
//! `toolsFor` (conversations.ts). Library only: nothing calls it yet.
//!
//! The app's own specs and lines are data (`registry/specs.json`, `registry/notes.json`, written from the recording by
//! `tools/identity/tool-registry.mjs`). Tools other owners describe (computer, connectors, memory, plugins and so on)
//! are given by the caller in [`Host`].
//!
//! It covers the settings of `tool-lists.jsonl` and `tool-specs-rest.jsonl`. What depends on the computer (which
//! engines, plugin modules and models are there, the target phones line) the caller says in [`Settings`].

use std::sync::OnceLock;

use kesher_base::js;
use kesher_base::json::Value;
use kesher_core::agent::api::ToolSpec;
use kesher_core::chat_tool_groups::{self as groups, ToolGroup};
use kesher_core::engine_specialists::{specialist_tools, Specialist, AGENT_ONLY, SPECIALISTS};

/// A tool as a chat is offered it.
#[derive(Debug, Clone, PartialEq)]
pub struct Tool {
    /// Name, description and schema.
    pub spec: ToolSpec,
    /// `read`, `safe`, `write` or `exec`: what it takes to run it.
    pub risk: String,
}

impl Tool {
    fn name(&self) -> &str {
        &self.spec.name
    }
}

/// The chat the tools are for.
#[derive(Debug, Clone, Default)]
pub struct Chat {
    /// A code chat, not a plain one.
    pub code: bool,
    /// A guest's chat in a shared project.
    pub guest: bool,
    /// For a guest's chat: it sits in the shared project's own folder, so the files can be read.
    pub guest_reads: bool,
    /// Written from Telegram.
    pub telegram: bool,
    /// Never sent to the cloud.
    pub incognito: bool,
    /// Tool groups and `mcp:<server>` keys switched off in the + menu.
    pub tools_off: Vec<String>,
}

/// The guest whose message started the running turn.
#[derive(Debug, Clone)]
pub struct GuestTurn {
    /// Their name.
    pub name: String,
    /// The owner lets guests use tools here, each use asking.
    pub tools: bool,
}

/// How `generate_image` can make a picture.
#[derive(Debug, Clone, PartialEq)]
pub enum ImageEngine {
    /// The built-in engine, which gets a model when it needs one.
    BuiltIn,
    /// The active image model.
    Model(String),
}

/// A member of the chat's group of assistants.
#[derive(Debug, Clone)]
pub struct Member {
    /// Their name.
    pub name: String,
    /// What they are for; empty when nothing is written.
    pub instructions: String,
}

/// The settings and what is connected. `Default` is a bare computer with the default settings.
#[derive(Debug, Clone)]
pub struct Settings {
    /// The chat; `None` for the list any chat of that kind gets (the exposure to other apps).
    pub chat: Option<Chat>,
    /// The kind when there is no chat: code.
    pub code: bool,
    /// A guest's turn.
    pub guest_turn: Option<GuestTurn>,
    /// The "images" part is on.
    pub images: bool,
    /// What `generate_image` draws with; `None` when nothing can.
    pub image_engine: Option<ImageEngine>,
    /// The picture editor plugin's modules that are there, by file name (`retouch`, `effects`...).
    pub picture_editor: Vec<String>,
    /// The 3D editor plugin's modules that are there (`material-doc`, `skin`, `lod`...).
    pub editor3d: Vec<String>,
    /// UEFN has made its projects folder here.
    pub uefn: bool,
    /// The chat's group of assistants.
    pub members: Vec<Member>,
    /// The "video" part is on.
    pub video_part: bool,
    /// The "nodes" part (ComfyUI) is on.
    pub nodes: bool,
    /// Specialised engine agents: not "off".
    pub engine_agents: bool,
    /// Settings can be saved.
    pub save_config: bool,
    /// The video engine is there.
    pub video: bool,
    /// ComfyUI flows are there.
    pub flows: bool,
    /// ComfyUI graphs are there.
    pub comfy_graph: bool,
    /// The app's look can be changed.
    pub look: bool,
    /// The task board is there.
    pub board: bool,
    /// The task chat's desk is there.
    pub task_chat: bool,
    /// There is a skill store (so a skill can be learned).
    pub skills: bool,
    /// The names of the user's other computers that are connected and permitted.
    pub devices: Vec<String>,
    /// The fault log and the state are there.
    pub doctor: bool,
    /// KesherAI's browser pane is open to the chat.
    pub browser_pane: bool,
    /// Unity is installed or a project was added: the project's folder name, if one is in use.
    pub unity: Option<Option<String>>,
    /// The Unity project is this chat's: the long guide is said.
    pub unity_guide: bool,
    /// The Unreal bridge is available: whether the editor is connected.
    pub unreal: Option<bool>,
    /// An Unreal project is in use.
    pub unreal_project: bool,
    /// Unreal Engine is installed here.
    pub unreal_engines: bool,
    /// Godot's editor is connected.
    pub godot: bool,
    /// Godot is installed here.
    pub godot_installed: bool,
    /// The line about the target phones; empty when none are chosen.
    pub phones_line: String,
    /// Chat and code models `delegate` can name.
    pub models: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { chat: None, code: false, guest_turn: None, images: true, video_part: true, nodes: true, engine_agents: true, save_config: false, video: false, flows: false, comfy_graph: false, look: false, board: false, task_chat: false, skills: false, devices: Vec::new(), doctor: false, browser_pane: false, unity: None, unreal: None, godot: false, models: Vec::new(), image_engine: None, picture_editor: Vec::new(), editor3d: Vec::new(), uefn: false, members: Vec::new(), unity_guide: false, unreal_project: false, unreal_engines: false, godot_installed: false, phones_line: String::new() }
    }
}

/// The tools other owners describe, as each gives them for this chat. Those of one chat (computer, background,
/// past chats, timers, canvas) are left out when there is no chat.
#[derive(Debug, Clone, Default)]
pub struct Host {
    /// Replaces `run_command` where background commands work.
    pub background_run: Option<Tool>,
    /// `command_output`, `command_stop` and `commands`.
    pub background: Vec<Tool>,
    /// The browser and computer tools.
    pub computer: Vec<Tool>,
    /// `quick_ask` and `quick_large`.
    pub quick: Vec<Tool>,
    /// The plugins' tools.
    pub plugins: Vec<Tool>,
    /// `use_skill`, when there is at least one skill.
    pub use_skill: Option<Tool>,
    /// The memory tools.
    pub memory: Vec<Tool>,
    /// Search and read of past chats.
    pub past_chats: Vec<Tool>,
    /// Travel search.
    pub travel: Vec<Tool>,
    /// The research reader.
    pub reader: Vec<Tool>,
    /// Provider usage.
    pub usage: Vec<Tool>,
    /// The disk report.
    pub disk: Vec<Tool>,
    /// Timers and reminders.
    pub timers: Vec<Tool>,
    /// The canvas.
    pub canvas: Vec<Tool>,
    /// The connectors' tools.
    pub mcp: Vec<Tool>,
}

/// The tools and the prompt lines of a chat.
pub type Offer = ToolGroup<Tool>;

struct Data {
    specs: Value,
    notes: Value,
}

fn data() -> &'static Data {
    static DATA: OnceLock<Data> = OnceLock::new();
    DATA.get_or_init(|| Data {
        specs: Value::parse(include_str!("registry/specs.json")).expect("the specs are JSON"),
        notes: Value::parse(include_str!("registry/notes.json")).expect("the notes are JSON"),
    })
}

fn line(key: &str) -> String {
    data().notes.get(key).and_then(Value::as_str).expect("a known line").to_string()
}

/// The app's own tool of this name.
pub fn own(name: &str) -> Option<Tool> {
    let spec = data().specs.get(name)?;
    let text = |k: &str| spec.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    let input_schema = spec.get("inputSchema").cloned().unwrap_or(Value::Obj(Vec::new()));
    Some(Tool { spec: ToolSpec { name: name.to_string(), description: text("description"), input_schema, defer_loading: None }, risk: text("risk") })
}

fn add(tools: &mut Vec<Tool>, names: &[&str]) {
    tools.extend(names.iter().map(|n| own(n).expect("a known tool")));
}

const CODE_TOOLS: [&str; 21] = ["list_files", "code_map", "find_symbol", "find_assets", "read_file", "view_image", "read_document", "search", "write_file", "edit_file", "check_code", "run_command", "build_executable", "check_tools", "install_tool", "web_search", "web_fetch", "download_file", "send_file", "open_in_chat", "analyze_chat"];
const UNITY_TOOLS: [&str; 33] = ["unity_status", "unity_list_scripts", "unity_read_script", "unity_write_script", "unity_recompile", "unity_console", "unity_scene", "unity_create_gameobject", "unity_add_component", "unity_build", "unity_install_platform", "unity_find_commands", "unity_command", "unity_script_eval", "unity_performance", "unity_inspect_object", "unity_modify_scene", "unity_import_sprite", "unity_create_pbr_material", "unity_blockout", "unity_vfx", "unity_texture_settings", "unity_probuilder", "unity_vfx_read", "unity_project_check", "unity_meta_check", "unity_build_scenes_check", "unity_asset_write", "unity_screenshot", "unity_create_project", "unity_wait_ready", "unity_add_package", "unity_build_and_preview"];
const GODOT_TOOLS: [&str; 17] = ["godot_status", "godot_connect", "godot_new_project", "godot_run_script", "godot_tree", "godot_get", "godot_class_info", "godot_edit", "godot_scene", "godot_file", "godot_run", "godot_stop", "godot_log", "godot_capture", "godot_screenshot", "godot_node_synthesize", "godot_project_check"];
const UNREAL_LEVEL: [&str; 9] = ["unreal_inspect_level", "unreal_phone_budget", "unreal_apply_material", "unreal_niagara_check", "unreal_niagara_set_params", "unreal_niagara_set_scalability", "unreal_blockout", "unreal_vfx", "unreal_project_check"];
const UNREAL_PROJECT: [&str; 12] = ["unreal_status", "unreal_create_project", "unreal_use_project", "unreal_list_source", "unreal_read_source", "unreal_write_source", "unreal_compile", "unreal_python", "unreal_open_editor", "unreal_package", "unreal_plugins", "unreal_port_plugin"];
const LEVEL_DESIGN: [&str; 4] = ["level_describe", "level_check", "level_arrange", "level_move"];
const HELPERS: [&str; 6] = ["helper_result", "helper_wait", "helper_stop", "helper_message", "helper_continue", "plan_revise"];

/// The picture editor's modules and the tool each one brings.
const PICTURE_TOOLS: [(&str, &str); 7] = [("texture-denoise", "texture_denoise"), ("layer-styles", "style_image"), ("retouch", "heal_image"), ("liquify", "liquify_image"), ("export-presets", "export_image"), ("refine", "refine_edge"), ("effects", "effect_image")];

/// The 3D editor's modules that need its `skin` reader, and the tool each one brings.
const MODEL_TOOLS: [(&str, &str); 8] = [("subdivide", "model_subdivide"), ("origin", "model_origin"), ("uv-project", "model_uv"), ("uv-unwrap", "model_unwrap"), ("mesh-clean", "model_clean"), ("lod", "model_lod"), ("solidify", "model_solidify"), ("collision", "model_collision")];

/// A tool that comes with its own line.
fn add_said(g: &mut Offer, name: &str) {
    g.notes.push(line(name));
    add(&mut g.tools, &[name]);
}

/// The media group: what the chosen parts and engines make and change.
fn media(s: &Settings) -> Offer {
    let mut g = Offer { tools: Vec::new(), notes: Vec::new() };
    let engine = s.image_engine.as_ref().filter(|_| s.images);
    if let Some(engine) = engine {
        g.notes.push(match engine {
            ImageEngine::BuiltIn => line("generate_image_builtin"),
            ImageEngine::Model(id) => line("generate_image_active").replace("{model}", id),
        });
        g.notes.push(line("generate_image_rule"));
        add(&mut g.tools, &["generate_image"]);
    }
    if s.images {
        add_said(&mut g, "edit_image");
        for (module, tool) in PICTURE_TOOLS {
            if s.picture_editor.iter().any(|m| m == module) {
                add_said(&mut g, tool);
            }
        }
    }
    if s.video && !s.video_part {
        g.notes.push(line("video_off"));
    }
    if s.video && s.video_part {
        g.notes.push(line("generate_video"));
        add(&mut g.tools, &["generate_video"]);
    }
    if s.flows && s.nodes {
        g.notes.push(line("animate"));
        add(&mut g.tools, &["make_music", "make_sound", "animate_picture", "make_3d"]);
    }
    let graph = s.comfy_graph && s.nodes && s.images;
    if graph || engine.is_some() {
        g.notes.push(line("texture"));
    }
    if graph {
        add(&mut g.tools, &["make_pbr_texture"]);
    }
    if engine.is_some() {
        add(&mut g.tools, &["make_ui_sprite"]);
    }
    if s.look {
        g.notes.push(line("look"));
        add(&mut g.tools, &["change_look"]);
    }
    g
}

/// The game engines' group. `toolsets`: a connector offers Unreal's own toolset tools.
fn games(s: &Settings, toolsets: bool) -> Offer {
    let mut g = Offer { tools: Vec::new(), notes: Vec::new() };
    let project = s.unity.as_ref().and_then(Option::as_ref);
    if let Some(unity) = &s.unity {
        g.notes.push(match unity {
            Some(_) if s.unity_guide => line("unity_guide"),
            Some(name) => line("unity_project").replace("{project}", name),
            None => line("unity_installed"),
        });
    }
    if project.is_some() {
        add(&mut g.tools, &["unity_list_graphs", "unity_read_graph", "unity_change_graph"]);
        g.notes.push(line("unity_graphs"));
    }
    if let Some(connected) = s.unreal {
        add(&mut g.tools, &["unreal_list_graphs", "unreal_read_graph", "unreal_change_graph", "unreal_test_blueprint", "unreal_play_test"]);
        g.notes.push(line(if connected { "unreal_connected" } else { "unreal_closed" }));
        g.notes.push(line("unreal_play"));
    }
    if toolsets {
        g.notes.push(line("toolsets"));
    }
    if s.godot || s.godot_installed {
        add(&mut g.tools, &GODOT_TOOLS);
        g.notes.push(if s.godot { line("godot") } else { format!("{} Once connected: {}", line("godot_idle"), line("godot")) });
    }
    add(&mut g.tools, &["collab_packet_check"]);
    if s.uefn {
        add(&mut g.tools, &["uefn_projects", "verse_file"]);
        g.notes.push(line("uefn"));
    }
    add(&mut g.tools, &["game_find", "game_texture_audit", "game_workspace"]);
    g.notes.push(line("workspace"));
    add(&mut g.tools, &["game_dev_team_settings"]);
    let has = |module: &str| s.editor3d.iter().any(|m| m == module);
    if has("material-doc") {
        add_said(&mut g, "material_graph");
    }
    if has("skin") {
        add_said(&mut g, "model_bones");
        for (module, tool) in MODEL_TOOLS {
            if has(module) {
                add_said(&mut g, tool);
            }
        }
    }
    add(&mut g.tools, &["mod_new", "mod_build"]);
    g.notes.push(line("mod"));
    if project.is_some() {
        add(&mut g.tools, &UNITY_TOOLS);
    } else if s.unity.is_some() {
        add(&mut g.tools, &UNITY_TOOLS[..1]);
    }
    if s.unreal_project {
        add(&mut g.tools, &UNREAL_PROJECT);
        g.notes.push(line("unreal_project"));
    } else if s.unreal_engines {
        add(&mut g.tools, &UNREAL_PROJECT[..3]);
        g.notes.push(line("unreal_installed"));
    }
    let unreal = s.unreal_project || s.unreal == Some(true);
    if unreal {
        add(&mut g.tools, &UNREAL_LEVEL);
        g.notes.push(line("unreal_level"));
    }
    if project.is_some() || unreal {
        add(&mut g.tools, &LEVEL_DESIGN);
        g.notes.push(line("level"));
    }
    if project.is_some() || s.unreal_project {
        add(&mut g.tools, &["android_run_on_phone"]);
        g.notes.push(line("build_research"));
        if !s.phones_line.is_empty() {
            g.notes.push(s.phones_line.clone());
        }
    }
    g
}

/// The chat's group of assistants: `ask_member`, and the line that says who is in it.
fn group(members: &[Member]) -> Offer {
    let mut g = Offer { tools: Vec::new(), notes: Vec::new() };
    if members.is_empty() {
        return g;
    }
    let names: Vec<&str> = members.iter().map(|m| m.name.as_str()).collect();
    let mut ask = own("ask_member").expect("a known tool");
    ask.spec.description = ask.spec.description.replacen("{members}", &names.join(", "), 1);
    ask.spec.input_schema = with_member(&ask.spec.input_schema, &["properties", "member"], "enum", Value::Arr(names.iter().map(|n| Value::text(*n)).collect()));
    g.tools.push(ask);
    let who: Vec<String> = members.iter().map(|m| if m.instructions.is_empty() { m.name.clone() } else { format!("{} ({})", m.name, js::head(&js::one_space(&m.instructions), 140)) }).collect();
    g.notes.push(line("group").replacen("{members}", &who.join("; "), 1));
    g
}

fn with_member(schema: &Value, path: &[&str], key: &str, value: Value) -> Value {
    let Value::Obj(members) = schema else { return schema.clone() };
    let mut members = members.clone();
    match path.split_first() {
        Some((first, rest)) => {
            for (k, v) in &mut members {
                if k == first {
                    *v = with_member(v, rest, key, value.clone());
                }
            }
        }
        None => match members.iter_mut().find(|(k, _)| k == key) {
            Some((_, v)) => *v = value,
            None => members.push((key.to_string(), value)),
        },
    }
    Value::Obj(members)
}

/// The specialists that have at least one of their engine tools among these.
fn ready(tools: &[Tool]) -> Vec<Specialist> {
    let names: Vec<&str> = tools.iter().map(Tool::name).collect();
    // `material_graph` only keeps a graph of its own: it is not an engine to work with.
    SPECIALISTS.into_iter().filter(|r| specialist_tools(*r, &names).iter().any(|c| r.tools().contains(&names[c.at]) && names[c.at] != "material_graph")).collect()
}

fn delegate(s: &Settings, engine: &[Specialist]) -> Tool {
    let mut t = own("delegate").expect("a known tool");
    if !s.models.is_empty() {
        let models = s.models.iter().take(12).cloned().collect::<Vec<_>>().join(", ");
        t.spec.description = t.spec.description.replacen("A part may name a model;", &format!("A part may name a model ({models});"), 1);
    }
    if engine.is_empty() {
        return t;
    }
    let ids: Vec<&str> = engine.iter().map(|r| r.id()).collect();
    let lines: Vec<String> = ids.iter().map(|id| line(&format!("agent_{id}"))).collect();
    t.spec.description.push_str(&format!(
        "\n\nNamed agents (set \"agent\" on a part when one fits the job, or when the user names or @-mentions it; it brings its own instructions and model):\n{}\n\nEngine specialists ({}) are the exception to \"helpers never change\": they change the open game project themselves through their engine tools, each step approved by the user on a card with the scene diff, and end with a checklist. Give one the whole engine task (the object names, the look wanted, the target phones).",
        lines.join("\n"),
        ids.join(", ")
    ));
    let agent = Value::Obj(vec![
        ("type".to_string(), Value::text("string")),
        ("enum".to_string(), Value::Arr(ids.iter().map(|id| Value::text(*id)).collect())),
        ("description".to_string(), Value::text("Optional: a named agent to do this part.")),
    ]);
    t.spec.input_schema = with_member(&t.spec.input_schema, &["properties", "parts", "items", "properties"], "agent", agent);
    t
}

fn engine_agent(engine: &[Specialist]) -> Tool {
    let mut t = own("engine_agent").expect("a known tool");
    let here = engine.iter().map(|r| format!("{} ({})", r.id(), match r {
        Specialist::Materials => "Materials",
        Specialist::Vfx => "VFX",
        Specialist::Level => "Level design",
    })).collect::<Vec<_>>().join(", ");
    t.spec.description = t.spec.description.replacen("Agents here: materials (Materials).", &format!("Agents here: {here}."), 1);
    let names = Value::Arr(engine.iter().map(|r| Value::text(r.id())).chain([Value::text("auto")]).collect());
    t.spec.input_schema = with_member(&t.spec.input_schema, &["properties", "agent"], "enum", names);
    t
}

/// Whether a turn a guest started never has this tool (`NEVER_FOR_GUESTS`).
fn never_for_guests(name: &str) -> bool {
    static NEVER: OnceLock<grep_regex::RegexMatcher> = OnceLock::new();
    let never = NEVER.get_or_init(|| js::pattern(r"^(delegate|offer_install|helper_|ask_member|remember|recall|forget|search_knowledge|search_chats|recent_chats|read_chat|analyze_chat|kesher_|gmail_|calendar_|drive_|browser_|computer_|mcp_)", false));
    js::found(never, name)
}

/// Every tool and line, before the + menu's switches and a guest's turn (`allToolsFor`).
fn all(s: &Settings, host: &Host) -> Offer {
    let chat = s.chat.as_ref();
    let code_kind = chat.map_or(s.code, |c| c.code);
    let made = media(s);
    let computer = groups::computer_group(if chat.is_some() { host.computer.clone() } else { Vec::new() });
    let mut notes = made.notes;
    notes.extend(computer.notes);
    let mut tools = Vec::new();
    add(&mut tools, &CODE_TOOLS[..CODE_TOOLS.len() - 1]);
    if chat.is_some() {
        if let Some(run) = &host.background_run {
            for t in tools.iter_mut().filter(|t| t.name() == "run_command") {
                *t = run.clone();
            }
        }
        tools.extend(host.background.iter().cloned());
    }
    let has_browser = made.tools.iter().chain(&computer.tools).any(|t| t.name() == "browser_open") && s.browser_pane;
    tools.extend(made.tools);
    if !s.devices.is_empty() {
        notes.push(line("devices").replace("{names}", &s.devices.join(", ")));
        add(&mut tools, &["split_across_computers"]);
    }
    add(&mut tools, &["analyze_chat"]);
    let toolsets = host.mcp.iter().any(|t| ["list_toolsets", "describe_toolset"].iter().any(|end| t.name().strip_suffix(end).is_some_and(|head| head.is_empty() || head.ends_with('_'))));
    let engines = games(s, toolsets);
    tools.extend(engines.tools);
    notes.extend(engines.notes);
    if code_kind && s.board {
        add(&mut tools, &["task_board"]);
    }
    if s.task_chat {
        add(&mut tools, &["manage_tasks"]);
    }
    let incognito = chat.is_some_and(|c| c.incognito);
    tools.extend(host.quick.iter().filter(|t| !incognito || t.name() != "quick_ask").cloned());
    if code_kind && has_browser {
        notes.push(line("check_browser"));
    }
    tools.extend(computer.tools);
    let members = group(if chat.is_some() { &s.members } else { &[] });
    tools.extend(members.tools);
    tools.extend(host.plugins.iter().cloned());
    tools.extend(host.use_skill.clone());
    if s.skills {
        add(&mut tools, &["learn_skill"]);
    }
    if s.save_config {
        add(&mut tools, &["change_setting"]);
    }
    tools.extend(host.memory.iter().cloned());
    let past: &[Tool] = if chat.is_some() { &host.past_chats } else { &[] };
    for (group, key) in [(past, "past_chats"), (&host.travel, "travel"), (&host.reader, "reader"), (&host.usage, "usage"), (&host.disk, "disk")] {
        if !group.is_empty() {
            notes.push(line(key));
            tools.extend(group.iter().cloned());
        }
    }
    if chat.is_some() {
        tools.extend(host.timers.iter().chain(&host.canvas).cloned());
    }
    tools.extend(host.mcp.iter().cloned());
    if tools.iter().any(|t| t.name().starts_with("browser_")) {
        notes.push(line("untrusted"));
    }
    if chat.is_some() {
        let ready = ready(&tools);
        let helpers = delegate(s, &ready);
        let engine = if s.engine_agents && !ready.is_empty() { Some(engine_agent(&ready)) } else { None };
        // With the specialised agents on, the chat's own copy refuses at once, so it asks no approval.
        if engine.is_some() {
            for t in tools.iter_mut().filter(|t| AGENT_ONLY.contains(&t.name())) {
                t.risk = "read".to_string();
            }
        }
        tools.push(helpers);
        add(&mut tools, &HELPERS);
        tools.extend(engine);
        add(&mut tools, &["deep_research", "fanout_synthesize"]);
    }
    if s.doctor {
        add(&mut tools, &["kesher_doctor"]);
    }
    if let Some(c) = chat.filter(|c| c.guest) {
        let mut reading = Vec::new();
        if c.guest_reads {
            add(&mut reading, &["list_files", "read_file", "search"]);
        }
        return Offer { tools: reading, notes: vec![line(if c.guest_reads { "guest_reading" } else { "guest_answering" })] };
    }
    add(&mut tools, &["offer_install"]);
    notes.extend(members.notes);
    let offer = Offer { tools, notes };
    if chat.is_some_and(|c| c.telegram) {
        return groups::for_telegram(offer, Tool::name);
    }
    offer
}

/// `mcpToolName(server, "")`: how the tools of a connector's server start.
fn mcp_prefix(server: &str) -> String {
    let clean: String = server.encode_utf16().map(|u| u8::try_from(u).ok().map(char::from).filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')).unwrap_or('_')).collect();
    let mut name = format!("mcp_{clean}_");
    name.truncate(64);
    name
}

/// `toolsFor`: what a chat with these settings is offered.
pub fn offer(s: &Settings, host: &Host) -> Offer {
    let mut got = all(s, host);
    if let Some(c) = &s.chat {
        got.tools = groups::without_off(got.tools, &c.tools_off, Tool::name, mcp_prefix);
    }
    if let Some(guest) = s.guest_turn.as_ref().filter(|_| s.chat.is_some()) {
        got.tools.retain(|t| guest.tools && !never_for_guests(t.name()));
        got.notes.push(line(if guest.tools { "guest_turn_tools" } else { "guest_turn" }).replace("{name}", &guest.name));
    }
    got
}
