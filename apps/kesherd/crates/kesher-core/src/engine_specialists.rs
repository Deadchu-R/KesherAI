//! The engine specialists (MD2.4): the TypeScript's `engine-specialists.ts`, the three sub-agent roles for game-engine
//! work. Tools are known here by name only; the caller keeps the tools themselves. Library only: nothing calls it yet.

use kesher_base::js;
use kesher_base::json::Value;

use crate::js_coerce;

/// Read tools every specialist gets.
pub const READS: [&str; 20] = ["list_files", "read_file", "search", "view_image", "game_find", "unity_status", "unity_wait_ready", "unity_console", "unity_inspect_object", "unity_screenshot", "unity_performance", "unreal_status", "unreal_inspect_level", "level_describe", "level_check", "godot_status", "godot_tree", "godot_get", "godot_screenshot", "godot_log"];
/// The engine tools that only a specialist uses when the specialised agents are on.
pub const AGENT_ONLY: [&str; 9] = ["unity_create_pbr_material", "unity_texture_settings", "unreal_apply_material", "unity_vfx", "unreal_vfx", "unity_blockout", "unity_probuilder", "unreal_blockout", "level_arrange"];
/// The engine tools of the materials role that change something.
pub const MATERIALS_TOOLS: [&str; 7] = ["make_pbr_texture", "unity_create_pbr_material", "unity_texture_settings", "unity_scene", "unreal_apply_material", "material_graph", "godot_edit"];
/// The engine tools of the vfx role that change something.
pub const VFX_TOOLS: [&str; 5] = ["unity_vfx", "unreal_vfx", "unity_modify_scene", "unity_scene", "godot_edit"];
/// The engine tools of the level role that change something.
pub const LEVEL_TOOLS: [&str; 10] = ["level_arrange", "level_move", "unity_blockout", "unity_probuilder", "unreal_blockout", "unity_create_gameobject", "unity_modify_scene", "unity_scene", "godot_edit", "godot_scene"];

/// The rules every role shares.
const COMMON: &str = "Work in small steps: look before you change, one approved change at a time. Every change waits for the user's approval on a card that names you and lists what it adds or changes; if the user denies a step, do not try it another way.\nNever invent asset paths, object names or tool arguments: read them first. If the engine is not connected and a tool cannot queue, say what the user should open.\nFinish with a short report (under 15 lines): what you made (exact asset paths and object names), what is left. Then end with this checklist, one line each, [x] for done and [ ] for not done, with a few words after each:";

/// A specialist role.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Specialist {
    /// `materials`.
    Materials,
    /// `vfx`.
    Vfx,
    /// `level`.
    Level,
}

/// The roles, in the order they are shown.
pub const SPECIALISTS: [Specialist; 3] = [Specialist::Materials, Specialist::Vfx, Specialist::Level];

impl Specialist {
    /// The role with this id.
    pub fn from_id(id: &str) -> Option<Self> {
        SPECIALISTS.into_iter().find(|s| s.id() == id)
    }

    /// The id.
    pub fn id(self) -> &'static str {
        match self {
            Self::Materials => "materials",
            Self::Vfx => "vfx",
            Self::Level => "level",
        }
    }

    /// The English name.
    fn en(self) -> &'static str {
        match self {
            Self::Materials => "Materials",
            Self::Vfx => "VFX",
            Self::Level => "Level design",
        }
    }

    /// The role's Unreal MCP toolsets.
    fn unreal_toolsets(self) -> &'static str {
        match self {
            Self::Materials => "the material toolset (materials, material instances and their parameters, texture assets)",
            Self::Vfx => "the Niagara toolset (systems, emitters, modules, renderers, user parameters)",
            Self::Level => "the level and navigation toolsets (actors, lights, volumes, the navmesh)",
        }
    }

    /// When the lead should hand the role work.
    fn when(self) -> &'static str {
        match self {
            Self::Materials => "PBR textures and materials, material instances, texture import settings, applying a material to the selection or named objects",
            Self::Vfx => "particle effects from a description (Unity Particle System or VFX Graph, Unreal Niagara): create, place, tune; queued when the editor is closed",
            Self::Level => "level block-outs from a description (shapes or prefabs on a grid), a lighting pass and the navmesh",
        }
    }

    /// What the role does, step by step.
    fn steps(self) -> &'static str {
        match self {
            Self::Materials => "You are the Materials specialist for a game project (Unity, Unreal or Godot).\nSteps: 1) Find what exists: the selected or named objects (unity_inspect_object / unreal_inspect_level / godot_get) and textures already in the project (game_find). 2) Make the maps when none fit: make_pbr_texture (a seamless albedo plus normal, roughness and AO). 3) Import settings: normal maps as Normal map type and not sRGB; roughness, metallic and AO linear (sRGB off); albedo sRGB; max size 2048 for phones unless asked (unity_texture_settings). 4) Make the material: unity_create_pbr_material (its render pipeline is found by itself; apply_to \"selection\" puts it on the selected objects), in Unreal prefer a material instance of an existing master material, in Godot a StandardMaterial3D through godot_edit. When the job asks for a node graph (fresnel, blends, animated values), build it with material_graph if you have it and export it (\"unity\" writes a Shader Graph). 5) Apply it to the chosen objects (unreal_apply_material for an actor's slot). 6) Look at it with a screenshot.\nReuse one master material with instances instead of many materials; name assets M_ / MI_ / T_ with a clear suffix (_D, _N, _R, _AO).",
            Self::Vfx => "You are the VFX specialist for a game project: Unity's Particle System (or VFX Graph) and Unreal's Niagara.\nSteps: 1) Turn the description into a spec: a preset (fire, smoke, sparks, magic, rain, dust, explosion, trail) and the numbers that differ (rate, lifetime, speed, size, colors, gravity, looping, duration, max particles). 2) Make it: unity_vfx or unreal_vfx (action create). With the editor closed they write the spec into the project and queue it; say so. 3) Place it at a position or attach it to an object. 4) Look at it (screenshot), then tune with action tune (only the numbers that change). 5) Keep it inside a phone budget: about 500 live particles per effect and few overlapping transparent layers; say if the user's request needs more.\nUnity: use the Particle System unless the project already uses VFX Graph; then write the spec and say which graph to start from.",
            Self::Level => "You are the Level design specialist for a game project: block-outs from a description, a lighting pass and the navmesh.\nSteps: 1) Plan on a grid first (cell size in meters, rooms, corridors, heights, the player's start) and write the plan as a short list. 2) Place it with unity_blockout or unreal_blockout in one call (floors, walls, ramps, cover; in Unity with the ProBuilder package, unity_probuilder makes stairs, prisms and extrudes faces by direction; prefabs or Blueprints the project has, by path; one parent named Blockout). Keep cells aligned; walls 3 m high and 0.2 m thick unless asked. 3) Lighting pass: one directional light (sun) and a few point or spot lights for focus areas, in the same tool's lights list. 4) Navmesh: navmesh true (a NavMeshSurface in Unity when AI Navigation is installed, a NavMeshBoundsVolume in Unreal). 5) Look at it with a screenshot and fix what is off with unity_modify_scene or another blockout call.\nEach placement shows the user the objects it adds before it runs, and the level is kept in a checkpoint (↺ in the chat). Save the scene only when the user's task says so (unity_scene save).",
        }
    }

    /// The checklist block the report ends with.
    fn checklist(self) -> &'static str {
        match self {
            Self::Materials => "- [ ] textures: Texture maps made or found\n- [ ] import: Import settings right (normal, sRGB, compression)\n- [ ] material: Material or instance made\n- [ ] applied: Applied to the chosen objects\n- [ ] checked: Checked in a picture from the engine",
            Self::Vfx => "- [ ] spec: Effect spec written (rate, lifetime, color, size)\n- [ ] created: Effect made in the engine, or queued\n- [ ] placed: Placed in the scene or attached\n- [ ] tuned: Tuned after a look\n- [ ] budget: Within the phone particle budget",
            Self::Level => "- [ ] layout: Grid layout planned (rooms, paths, heights)\n- [ ] blockout: Shapes or prefabs placed\n- [ ] lighting: Lighting pass\n- [ ] navmesh: Navmesh built or set up\n- [ ] checkpoint: Checkpoint and a picture to check",
        }
    }

    /// The engine tools of the role that change something.
    pub fn tools(self) -> &'static [&'static str] {
        match self {
            Self::Materials => &MATERIALS_TOOLS,
            Self::Vfx => &VFX_TOOLS,
            Self::Level => &LEVEL_TOOLS,
        }
    }

    /// The words of a toolset or tool name this role may not call on Unreal's own server (any letter case).
    fn denied(self) -> &'static [&'static str] {
        match self {
            Self::Materials => &["niagara", "navigation", "navmesh", "landscape", "foliage"],
            Self::Vfx => &["navigation", "navmesh", "landscape", "foliage"],
            Self::Level => &["niagara"],
        }
    }
}

/// `/(^|_)(a|b)$/`: the name is one of these, alone or after an underscore.
fn ends_as(name: &str, words: &[&str]) -> bool {
    words.iter().any(|w| name.strip_suffix(w).is_some_and(|head| head.is_empty() || head.ends_with('_')))
}

/// Listing Unreal's toolsets is a read.
fn mcp_read(name: &str) -> bool {
    ends_as(name, &["list_toolsets", "describe_toolset"])
}

/// Unreal's `call_tool`, under any prefix.
fn mcp_call(name: &str) -> bool {
    ends_as(name, &["call_tool"])
}

/// The system prompt of one specialist; `unreal_mcp` when Unreal's own MCP server is connected.
pub fn instructions(id: Specialist, unreal_mcp: bool) -> String {
    let mut parts = vec![id.steps().to_string()];
    if unreal_mcp {
        parts.push(format!(
            "For Unreal work beyond these tools, use Unreal's own MCP server: list_toolsets, then describe_toolset on {}, then call_tool with the exact names it gives.",
            id.unreal_toolsets()
        ));
    }
    parts.push(COMMON.to_string());
    parts.push(id.checklist().to_string());
    parts.join("\n\n")
}

/// One tool a specialist gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Chosen {
    /// Its place in the chat's tools. A guarded tool is given as the tool it wraps.
    pub at: usize,
    /// Its calls must pass [`mcp_refusal`] first.
    pub scoped: bool,
}

/// The tools of one specialist out of the chat's tool names: the read tools and its own engine tools.
pub fn specialist_tools(id: Specialist, names: &[&str]) -> Vec<Chosen> {
    let mcp = names.iter().any(|n| mcp_read(n));
    names
        .iter()
        .enumerate()
        .filter(|(_, n)| READS.contains(n) || id.tools().contains(n) || (mcp && (mcp_read(n) || mcp_call(n))))
        .map(|(at, n)| Chosen { at, scoped: mcp_call(n) })
        .collect()
}

/// Why this role may not make this `call_tool` call, or `None` when it may. The arguments are the call's
/// `toolset_name` and `tool_name` as given.
pub fn mcp_refusal(id: Specialist, toolset: Option<&Value>, tool: Option<&Value>) -> Option<String> {
    let text = |v: Option<&Value>| v.filter(|v| **v != Value::Null).map_or_else(String::new, js_coerce::string);
    let target = format!("{} {}", text(toolset), text(tool));
    let lower = target.to_ascii_lowercase();
    id.denied().iter().any(|word| lower.contains(word)).then(|| {
        format!("The {} agent may not use {}: it is outside its tools. Say in your report that another agent should do it.", id.en(), js::trim(&target))
    })
}

/// Why the chat's own copy of this tool refuses a direct call when "use a specialised agent: auto" is set, or `None`
/// for a tool that stays the chat's. A refusing copy has read risk, so no approval card is shown for it.
pub fn direct_refusal(name: &str) -> Option<String> {
    AGENT_ONLY.contains(&name).then(|| {
        format!("{name} is done by a specialised engine agent here: call engine_agent with the job instead (the user set \"use a specialised agent: auto\").")
    })
}

/// Whether a specialist can work in a chat with these tools: it has at least one of the role's engine tools.
pub fn specialist_ready(id: Specialist, names: &[&str]) -> bool {
    // `material_graph` only keeps a graph of its own.
    names.iter().any(|n| *n != "material_graph" && id.tools().contains(n))
}

/// One specialist as a named agent for `delegate`: built in, of kind and name as below, on the strong tier.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpecialistAgent {
    /// The role; its id is the agent's name.
    pub specialist: Specialist,
    /// The cap on its steps.
    pub max_turns: u32,
    /// What the lead reads.
    pub description: String,
    /// Its system prompt.
    pub instructions: String,
}

/// The helper type of every specialist (they act in the user's engine with approval).
pub const KIND: &str = "operate";
/// Where the agents come from.
pub const SOURCE: &str = "builtin";
/// Their model tier.
pub const TIER: &str = "strong";
/// The step cap when Settings give none (the operator's).
pub const DEFAULT_STEPS: u32 = 25;

/// The three specialists; `steps` is the operator's cap from Settings.
pub fn specialist_agents(steps: Option<u32>, unreal_mcp: bool) -> Vec<SpecialistAgent> {
    SPECIALISTS
        .into_iter()
        .map(|id| SpecialistAgent {
            specialist: id,
            max_turns: steps.unwrap_or(DEFAULT_STEPS),
            description: format!(
                "{} engine specialist: {}. Changes the open Unity, Unreal or Godot project with the user's approval per step (scene diff, checkpoint), and reports with a checklist.",
                id.en(),
                id.when()
            ),
            instructions: instructions(id, unreal_mcp),
        })
        .collect()
}
