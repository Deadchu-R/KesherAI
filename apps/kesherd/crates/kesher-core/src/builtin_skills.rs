//! Built-in specialist skills and the Claude Desktop extension.

/// A specialist skill shipped with KesherAI.
pub struct BuiltinSkill {
    pub name: &'static str,
    pub description: &'static str,
    pub body: &'static str,
}

/// Specialist skills, in seeding order.
pub const BUILTIN_SKILLS: &[BuiltinSkill] = &[
    BuiltinSkill {
        name: "materials-specialist",
        description: "Make or change materials in Unreal or Unity: a material from textures (base color, normal, roughness/metallic/ORM), material instances with parameters, a variant across many materials (snow, wet, damaged), or fixing how a surface looks.",
        body: r#"# Materials specialist

## Plan first
1. Find what exists: find_assets with "material", "texture", "M_", "MI_", "T_" (Unity: "mat", "texture").
2. Prefer one master material with parameters + instances (cheap to change, few shaders) over many separate materials.
3. Name things the engine's way: Unreal M_Name (material), MI_Name (instance), T_Name_BC / _N / _ORM (textures); Unity Materials/Name.mat.

## Unreal (unreal_python, editor closed; or the editor's own MCP tools when connected)
- Import textures: `unreal.AssetImportTask` (filename, destination_path '/Game/Textures', automated=True, save=True) and `unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])`. Normal maps: set the texture's compression_settings to TC_NORMALMAP; ORM/masks: sRGB off.
- A master material: `create_asset('M_Name', '/Game/Materials', unreal.Material, unreal.MaterialFactoryNew())`, then `unreal.MaterialEditingLibrary.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, x, y)` per texture (set parameter_name and texture), `connect_material_property(expr, 'RGB', unreal.MaterialProperty.MP_BASE_COLOR)` (normal → MP_NORMAL; ORM: R→ambient occlusion, G→roughness, B→metallic), scalar/vector parameters for tint and roughness, then `recompile_material(mat)` and save.
- Instances: `create_asset('MI_Name', '/Game/Materials', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())`, `set_material_instance_parent`, then `set_material_instance_scalar_parameter_value` / `..._vector_...` / `..._texture_...`, `update_material_instance`.
- A change across many: list with `unreal.EditorAssetLibrary.list_assets('/Game', recursive=True)`, load, filter by class and parent, change the instance parameters, save each; say how many changed.
- Phones (mobile): few texture samplers (≤ 4), no translucency where opaque works, fully rough instead of complex reflections.

## Unity (unity_script_eval / unity_write_script)
- The pipeline decides the shader: URP "Universal Render Pipeline/Lit" (_BaseMap, _BaseColor, _BumpMap with _NORMALMAP keyword, _MetallicGlossMap, _Smoothness, _OcclusionMap), Built-in "Standard" (_MainTex, _Color, _BumpMap, _MetallicGlossMap, _Glossiness). Check which one: `UnityEngine.Rendering.GraphicsSettings.currentRenderPipeline`.
- Make: `var m = new Material(Shader.Find("Universal Render Pipeline/Lit")); m.SetTexture("_BaseMap", AssetDatabase.LoadAssetAtPath<Texture2D>(path)); AssetDatabase.CreateAsset(m, "Assets/Materials/Name.mat");` Normal maps: TextureImporter textureType = NormalMap, then reimport.
- Variants across many: AssetDatabase.FindAssets("t:Material"), change, EditorUtility.SetDirty, AssetDatabase.SaveAssets().

Before using an API you are not sure of, print what exists in the running engine (Unreal: `print([m for m in dir(unreal.X) if not m.startswith('_')])`; Unity: `return string.Join(", ", typeof(X).GetMethods().Select(m => m.Name).Distinct());`) and use only names that are there. After a change, look: take a screenshot (Unity: unity_screenshot; Unreal: unreal_test_blueprint or a picture from the editor) and say what you see. Save what you made, and list every asset you created or changed at the end."#,
    },
    BuiltinSkill {
        name: "vfx-specialist",
        description: "Make or change visual effects in Unreal (Niagara) or Unity (Particle System / VFX Graph): muzzle flashes, impacts, sparks, pickups glow, trails, explosions, ambient dust, post-process looks.",
        body: r#"# VFX specialist

## Plan first
1. What it is for, how long it lasts, how often it plays (a muzzle flash 100 times a minute must be very cheap).
2. Find what exists: find_assets "NS_", "FX_", "particle", "vfx".
3. Start from a template and change parameters; build from nothing only when no template fits.

## Unreal Niagara (unreal_python; or the editor's MCP tools when connected)
- Systems are best started from the engine's templates: duplicate one with `unreal.EditorAssetLibrary.duplicate_asset(source, '/Game/FX/NS_Name')` (look the templates up first: `unreal.EditorAssetLibrary.list_assets('/Niagara/DefaultAssets', recursive=True)`).
- Change what the effect exposes as User parameters (color, spawn rate, size, lifetime). Python access to Niagara modules is limited: check with dir(unreal.NiagaraSystem) / dir(unreal.NiagaraEmitter); when a module cannot be edited from Python, say so and give the user the exact module and value to set in the Niagara editor.
- Spawn it in gameplay code: `UNiagaraFunctionLibrary::SpawnSystemAtLocation(GetWorld(), System, Location)` (module "Niagara" in Build.cs), or a UNiagaraComponent on the actor; set user parameters with SetVariableFloat / SetVariableLinearColor.
- Phones: GPU sim off, few particles (tens, not thousands), short lifetimes, unlit additive sprites.
- A post-process look: an unreal.PostProcessVolume actor (infinite_extent_unbound = True) and its settings (bloom, color grading, vignette).

## Unity (unity_script_eval / unity_write_script)
- Particle System from code: add ParticleSystem to a new GameObject, then set modules: `var main = ps.main; main.startLifetime = 0.3f; main.startSpeed = 6; main.startSize = 0.1f; main.startColor = color; var em = ps.emission; em.rateOverTime = 0; em.SetBursts(new[]{ new ParticleSystem.Burst(0f, 20) }); var sh = ps.shape; sh.shapeType = ParticleSystemShapeType.Cone;` renderer material: a URP Particles/Unlit material. Save it as a prefab (PrefabUtility.SaveAsPrefabAsset) under Assets/FX.
- VFX Graph only when the package com.unity.visualeffectgraph is installed and the target is not low-end mobile.
- Play it from gameplay code: Instantiate the prefab, Destroy after main.duration.

Before using an API you are not sure of, print what exists in the running engine (Unreal: `print([m for m in dir(unreal.X) if not m.startswith('_')])`; Unity: `return string.Join(", ", typeof(X).GetMethods().Select(m => m.Name).Distinct());`) and use only names that are there. After a change, look: take a screenshot (Unity: unity_screenshot; Unreal: unreal_test_blueprint or a picture from the editor) and say what you see. Save what you made, and list every asset you created or changed at the end."#,
    },
    BuiltinSkill {
        name: "level-design-specialist",
        description: "Build or dress levels in Unreal or Unity: blockouts, scattering props/rocks/trees/enemies with rules (density, slope, spacing, keep paths clear), placing gameplay objects, lighting a scene, or explaining an existing PCG graph or level.",
        body: r#"# Level design specialist

## Plan first
1. Read the level: what is there (Unreal: EditorActorSubsystem.get_all_level_actors(); Unity: unity_scene hierarchy), its size (bounds of the floor/landscape), where the player starts.
2. Write the rules in words before placing anything: what, how many per area, min spacing, max slope, where not (paths, the player start, gameplay zones), random rotation/scale ranges, a seed so it can be repeated.
3. Place in a group/folder of its own (Unreal: actor folder path "Scatter/Name"; Unity: a parent GameObject "Scatter_Name") so it can be removed in one step.

## Scattering (both engines): sample → trace down → filter → place
- Sample points on a grid with jitter (or Poisson-disk spacing) inside the area, using the seed.
- For each point trace down from above: Unreal `unreal.SystemLibrary.line_trace_single(world, start, end, unreal.TraceTypeQuery.TRACE_TYPE_QUERY1, False, [], unreal.DrawDebugTrace.NONE, True)`; Unity `Physics.Raycast(new Vector3(x, top, z), Vector3.down, out hit, height)`.
- Keep a point only if it hit, the surface normal's slope is under the limit (angle between normal and up), and it is far enough from paths, the player start and points already placed.
- Place: Unreal `unreal.get_editor_subsystem(unreal.EditorActorSubsystem).spawn_actor_from_object(asset, location, rotation)` then set scale and folder; Unity `PrefabUtility.InstantiatePrefab(prefab)` with `Undo.RegisterCreatedObjectUndo`, parented to the group.
- Report how many were placed and how many were dropped by each rule.
- Unreal PCG: when the project uses PCG, prefer a PCG graph (Surface Sampler → Density Filter → Self Pruning → Static Mesh Spawner) and explain each node; check what Python can edit with dir(unreal.PCGGraph) first.

## Blockout
- Simple shapes first (Unreal /Engine/BasicShapes/Cube; Unity GameObject.CreatePrimitive), real sizes (a door ~2 m high, a corridor ≥ 2 m wide, a step ≤ 0.2 m), grey materials, then test walking it (Unity Play Mode / unity_test; Unreal unreal_test_blueprint).

## Light
- One directional light (sun) + sky; few dynamic lights. Phones: no dynamic shadows from many lights; bake where the engine allows.

Before using an API you are not sure of, print what exists in the running engine (Unreal: `print([m for m in dir(unreal.X) if not m.startswith('_')])`; Unity: `return string.Join(", ", typeof(X).GetMethods().Select(m => m.Name).Distinct());`) and use only names that are there. After a change, look: take a screenshot (Unity: unity_screenshot; Unreal: unreal_test_blueprint or a picture from the editor) and say what you see. Save what you made, and list every asset you created or changed at the end."#,
    },
];

/// Bumped when a built-in skill's text changes, so older copies are replaced.
const VERSION: u32 = 1;

/// The marker line written into a seeded skill, so an older copy is replaced and a copy whose marker was
/// removed (the user's own version) is left alone.
fn mark(name: &str) -> String {
    format!("<!-- kesher-builtin: {name} v{VERSION} (remove this line to keep your own edits) -->")
}

/// The first `<!-- kesher-builtin: <name> v<digits>` marker in `now`, as the TypeScript's regex finds it: the name is
/// word characters and hyphens, the digits run to the first non-digit.
fn marker_version(now: &str) -> Option<u32> {
    let at = now.find("<!-- kesher-builtin: ")?;
    let rest = &now[at + "<!-- kesher-builtin: ".len()..];
    let name_end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))?;
    let rest = &rest[name_end..];
    let rest = rest.strip_prefix(" v")?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    (!digits.is_empty()).then(|| digits.parse().unwrap_or(u32::MAX))
}

/// The file text `seed_builtin_skills` writes for a skill.
fn skill_file(skill: &BuiltinSkill) -> String {
    format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n\n{}\n",
        skill.name,
        json_string(skill.description),
        mark(skill.name),
        skill.body.trim()
    )
}

/// `JSON.stringify` of a string: the escapes `write_string` uses, in quotes. A lone surrogate (from a cut at a
/// surrogate pair) is written as `\uXXXX`, as `JSON.stringify` does.
fn json_string(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The skills folder's files, as the TypeScript's `seedBuiltinSkills` sees them: `read` returns the file's text
/// (or `None` when it is missing), `mkdir` makes the folder, `write` stores the text.
pub trait SkillStore {
    fn read(&mut self, path: &str) -> Option<String>;
    fn mkdir(&mut self, path: &str);
    fn write(&mut self, path: &str, text: &str);
}

/// Writes the built-in skills into the skills folder: missing ones are added, older built-in copies are replaced,
/// and a copy whose marker line was removed (the user's own version) is left alone. Returns the names written.
pub fn seed_builtin_skills(store: &mut dyn SkillStore, dir: &str) -> Vec<String> {
    let mut written = Vec::new();
    for skill in BUILTIN_SKILLS {
        let folder = format!("{dir}/{}", skill.name);
        let file = format!("{folder}/SKILL.md");
        if let Some(now) = store.read(&file) {
            if marker_version(&now).is_none_or(|version| version >= VERSION) {
                continue;
            }
        }
        store.mkdir(&folder);
        store.write(&file, &skill_file(skill));
        written.push(skill.name.to_string());
    }
    written
}

/// One tool, as the manifest lists it.
pub struct ExtensionTool {
    pub name: String,
    pub description: String,
}

/// The extension's `manifest.json` (MCPB manifest version 0.2, server type `node`), as `JSON.stringify` writes it
/// with two-space indent. The version is kept only when it starts with `x.y.z` digits, else `0.0.0`; a tool's
/// description is cut to 240 UTF-16 units, half a surrogate pair kept as a lone escape.
pub fn build_manifest(version: &str, url: &str, tools: &[ExtensionTool]) -> String {
    let version = if version
        .split_once('.')
        .is_some_and(|(head, rest)| !head.is_empty() && head.chars().all(|c| c.is_ascii_digit()) && rest.split_once('.').is_some_and(|(mid, tail)| !mid.is_empty() && mid.chars().all(|c| c.is_ascii_digit()) && !tail.is_empty() && tail.chars().take_while(|c| c.is_ascii_digit()).count() >= 1))
    {
        version.to_string()
    } else {
        "0.0.0".to_string()
    };
    let mut out = String::new();
    out.push_str("{\n");
    let mut field = |key: &str, value: &str, last: bool| {
        out.push_str(&format!("  \"{key}\": {value}"));
        if !last {
            out.push(',');
        }
        out.push('\n');
    };
    field("manifest_version", "\"0.2\"", false);
    field("name", "\"kesherai\"", false);
    field("display_name", "\"KesherAI\"", false);
    field("version", &json_string(&version), false);
    field(
        "description",
        &json_string("Use KesherAI on this computer from Claude Desktop: its task inbox, quotas and agents, its local models, knowledge bases and chats."),
        false,
    );
    field(
        "long_description",
        &json_string("Connects Claude Desktop straight to KesherAI running on the same computer (no cloud hub). Claude can list and run your KesherAI tasks, see what is left of each AI provider, give KesherAI a task in a chat, and use its local models and knowledge. KesherAI must be running, with Settings › Use KesherAI from other apps turned on; the task tools also need Settings › Kesher Cloud › Claude connector may read and run."),
        false,
    );
    out.push_str("  \"author\": {\n    \"name\": \"KesherAI\"\n  },\n");
    out.push_str("  \"keywords\": [\n    \"kesherai\",\n    \"local-ai\",\n    \"tasks\",\n    \"agents\"\n  ],\n");
    out.push_str("  \"server\": {\n");
    out.push_str("    \"type\": \"node\",\n");
    out.push_str("    \"entry_point\": \"server/index.js\",\n");
    out.push_str("    \"mcp_config\": {\n");
    out.push_str("      \"command\": \"node\",\n");
    out.push_str("      \"args\": [\n        \"${__dirname}/server/index.js\"\n      ],\n");
    out.push_str("      \"env\": {\n");
    out.push_str("        \"KESHER_MCP_URL\": \"${user_config.server_url}\",\n");
    out.push_str("        \"KESHER_TOKEN\": \"${user_config.access_key}\"\n");
    out.push_str("      }\n");
    out.push_str("    }\n");
    out.push_str("  },\n");
    out.push_str("  \"tools\": [");
    if tools.is_empty() {
        out.push_str("],\n");
    } else {
        out.push('\n');
        for (i, tool) in tools.iter().enumerate() {
            out.push_str(&format!(
                "    {{\n      \"name\": {},\n      \"description\": {}\n    }}{}\n",
                json_string(&tool.name),
                json_string_units(&cut_units(&tool.description, 240)),
                if i + 1 < tools.len() { "," } else { "" }
            ));
        }
        out.push_str("  ],\n");
    }
    out.push_str("  \"user_config\": {\n");
    out.push_str("    \"server_url\": {\n");
    out.push_str("      \"type\": \"string\",\n");
    out.push_str("      \"title\": \"KesherAI address\",\n");
    out.push_str("      \"description\": \"Where KesherAI's MCP server listens. The default is right when KesherAI runs on this computer.\",\n");
    out.push_str(&format!("      \"default\": {},\n", json_string(url)));
    out.push_str("      \"required\": false\n");
    out.push_str("    },\n");
    out.push_str("    \"access_key\": {\n");
    out.push_str("      \"type\": \"string\",\n");
    out.push_str("      \"title\": \"Connection key (only for another computer)\",\n");
    out.push_str("      \"description\": \"Leave empty when KesherAI runs on this computer. Otherwise paste the key KesherAI gave you for this app.\",\n");
    out.push_str("      \"sensitive\": true,\n");
    out.push_str("      \"required\": false\n");
    out.push_str("    }\n");
    out.push_str("  },\n");
    out.push_str("  \"compatibility\": {\n");
    out.push_str("    \"platforms\": [\n      \"win32\",\n      \"darwin\",\n      \"linux\"\n    ],\n");
    out.push_str("    \"runtimes\": {\n      \"node\": \">=18.0.0\"\n    }\n");
    out.push_str("  }\n");
    out.push('}');
    out
}

/// `s.slice(0, max)` in UTF-16 units, as the units themselves.
fn cut_units(text: &str, max: usize) -> Vec<u16> {
    let units: Vec<u16> = text.encode_utf16().collect();
    if units.len() <= max {
        units
    } else {
        units[..max].to_vec()
    }
}

/// `JSON.stringify` of a string given as UTF-16 units: a lone surrogate is written as `\uXXXX`, as `JSON.stringify` does.
fn json_string_units(units: &[u16]) -> String {
    let mut out = String::from("\"");
    for &unit in units {
        if (0xD800..0xE000).contains(&unit) {
            out.push_str(&format!("\\u{:04x}", unit));
        } else {
            out.push(char::from_u32(u32::from(unit)).unwrap_or('\u{fffd}'));
        }
    }
    out.push('"');
    out
}

/// The bridge program's file: the installed app's resources first, then the repo copy. `exists` reports whether a
/// candidate path is there; the first candidate that exists wins, `None` when neither does.
pub fn find_bridge_file(exists: &mut dyn FnMut(&str) -> bool, resources: Option<&str>, repo: &str) -> Option<String> {
    resources
        .map(|r| format!("{r}/mcp-bridge.cjs"))
        .into_iter()
        .chain([repo.to_string()])
        .find(|candidate| exists(candidate))
}

/// The `.mcpb` file: the manifest and the bridge, zipped (fixed file times, so the same input gives the same
/// bytes). Entries are stored, not deflated, with the DOS time of 2026-01-01 UTC.
pub fn build_mcpb(version: &str, url: &str, tools: &[ExtensionTool], bridge: &[u8]) -> Vec<u8> {
    let manifest = format!("{}\n", build_manifest(version, url, tools));
    zip_entries(&[("manifest.json", manifest.as_bytes()), ("server/index.js", bridge)])
}

/// A zip of stored entries, each with the DOS time of 2026-01-01 00:00 UTC (the `mtime` `buildMcpb` fixes).
fn zip_entries(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut dir = Vec::new();
    for (name, data) in entries {
        let crc = crc32(data);
        let local = out.len() as u32;
        out.extend(0x0403_4b50u32.to_le_bytes());
        out.extend([20, 0, 0, 0]);
        out.extend(0u16.to_le_bytes()); // method: stored
        out.extend(0u16.to_le_bytes()); // DOS time: 00:00:00
        out.extend(0x5c21u16.to_le_bytes()); // DOS date: 2026-01-01
        out.extend(crc.to_le_bytes());
        out.extend((data.len() as u32).to_le_bytes());
        out.extend((data.len() as u32).to_le_bytes());
        out.extend((name.len() as u16).to_le_bytes());
        out.extend([0; 2]);
        out.extend(name.as_bytes());
        out.extend(*data);
        dir.extend(0x0201_4b50u32.to_le_bytes());
        dir.extend([20, 3, 20, 0]);
        dir.extend([0; 4]); // flags and method: stored
        dir.extend(0u16.to_le_bytes()); // DOS time: 00:00:00
        dir.extend(0x5c21u16.to_le_bytes()); // DOS date: 2026-01-01
        dir.extend(crc.to_le_bytes());
        dir.extend((data.len() as u32).to_le_bytes());
        dir.extend((data.len() as u32).to_le_bytes());
        dir.extend((name.len() as u16).to_le_bytes());
        dir.extend([0; 8]); // extra, comment, disk start and internal attributes, all zero
        dir.extend((0o100_644u32 << 16).to_le_bytes());
        dir.extend(local.to_le_bytes());
        dir.extend(name.as_bytes());
    }
    let start = out.len() as u32;
    out.extend(&dir);
    out.extend(0x0605_4b50u32.to_le_bytes());
    out.extend([0; 4]);
    out.extend((entries.len() as u16).to_le_bytes());
    out.extend((entries.len() as u16).to_le_bytes());
    out.extend((dir.len() as u32).to_le_bytes());
    out.extend(start.to_le_bytes());
    out.extend([0; 2]);
    out
}

/// CRC-32 (IEEE, polynomial 0xEDB88320), as ZIP stores it.
fn crc32(data: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

/// Reads the bridge from disk and builds the `.mcpb`. `read` returns the bridge's bytes, or `None` when the file
/// is missing. `Ok(None)` when no bridge file is found.
///
/// # Errors
/// `"ENOENT"` when the file that was found cannot be read (the TypeScript throws there).
pub fn mcpb_from_disk(
    version: &str,
    url: &str,
    tools: &[ExtensionTool],
    exists: &mut dyn FnMut(&str) -> bool,
    read: &mut dyn FnMut(&str) -> Option<Vec<u8>>,
    resources: Option<&str>,
    repo: &str,
) -> Result<Option<Vec<u8>>, &'static str> {
    let Some(file) = find_bridge_file(exists, resources, repo) else { return Ok(None) };
    let bridge = read(&file).ok_or("ENOENT")?;
    Ok(Some(build_mcpb(version, url, tools, &bridge)))
}
