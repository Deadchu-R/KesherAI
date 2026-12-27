//! Unreal's tools in the chat (K143), as unreal-tools.ts and unreal-level-tools.ts run them: a new phone project,
//! `unreal_use_project`, the source files (list, read, write with its lint) and the level tools
//! (`unreal_inspect_level`, `unreal_phone_budget`, `unreal_apply_material`). Status, compile, Python, open, package and
//! the plugin tools are in `unreal_build`. The approval previews are in [`preview`]
//! and [`material_preview`]. Library only, no endpoint.

use kesher_core::v8_math;
use std::fs;
use std::path::{Path, PathBuf};

use super::mesh::maths::round;
use super::mesh::skin::to_number;
use super::unity_edit::{js, length, project_path, text};
use super::unreal_checks::{check_niagara_params, check_niagara_scalability, lint_unreal_source, niagara_advice, profile_level, profile_text, weakest, Phone};
use super::unreal_install::{enable_unreal_mcp, read_project, Engine};
use kesher_core::agent::diff::make_diff;
use kesher_core::agent_rules::js_space;
use kesher_core::json::Value;

const ROOTS: [&str; 3] = ["Source", "Config", "Content/Python"];
const NO_PROJECT: &str = "No Unreal project is chosen. Use unreal_create_project for a new one or unreal_use_project with the folder of an existing one.";

fn code_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.rsplit_once('.').is_some_and(|(_, e)| ["h", "hpp", "cpp", "cs", "ini", "py"].contains(&e))
}

/// The end of a long text.
pub(super) fn cut(s: &str) -> String {
    let total = length(s);
    if total <= 8000 {
        return s.to_string();
    }
    let units: Vec<u16> = s.encode_utf16().skip(total - 8000).collect();
    format!("…({} characters before)\n{}", total - 8000, String::from_utf16_lossy(&units))
}

/// The engine a project wants, else the newest installed.
pub fn engine_for<'a>(engines: &'a [Engine], want: &str) -> Option<&'a Engine> {
    engines
        .iter()
        .find(|e| e.version == want)
        .or_else(|| engines.iter().find(|e| !want.is_empty() && e.version.starts_with(want)))
        .or_else(|| engines.first().filter(|_| want.is_empty()))
}

/// Whether the engine has the editor's MCP server (5.8 and later).
fn has_mcp(engine: &str) -> bool {
    let b = engine.as_bytes();
    let five = engine.strip_prefix("5.").is_some_and(|r| r.starts_with(['8', '9']) || r.len() >= 2 && r.bytes().take(2).all(|c| c.is_ascii_digit()));
    five || (b.len() > 1 && (b'6'..=b'9').contains(&b[0]) && b[1] == b'.')
}

/// The files of a new, small C++ project made for phones; `id` is its 32-digit `ProjectID`.
pub fn new_project_files(name: &str, engine: &str, id: &str) -> Vec<(String, String)> {
    let api = format!("{}_API", name.to_uppercase());
    let quoted = Value::Str(engine.to_string()).write();
    let plugin = |p: &str, on: bool, editor: bool| {
        let allow = if editor { ",\n\t\t\t\"TargetAllowList\": [\n\t\t\t\t\"Editor\"\n\t\t\t]" } else { "" };
        format!("\t\t{{\n\t\t\t\"Name\": \"{p}\",\n\t\t\t\"Enabled\": {on}{allow}\n\t\t}}")
    };
    let mut plugins = vec![plugin("ModelingToolsEditorMode", false, false), plugin("PythonScriptPlugin", true, true), plugin("EditorScriptingUtilities", true, true)];
    if has_mcp(engine) {
        plugins.extend([plugin("ModelContextProtocol", true, true), plugin("AllToolsets", true, true)]);
    }
    let uproject = format!(
        "{{\n\t\"FileVersion\": 3,\n\t\"EngineAssociation\": {quoted},\n\t\"Category\": \"\",\n\t\"Description\": \"Made with KesherAI\",\n\t\"Modules\": [\n\t\t{{\n\t\t\t\"Name\": \"{name}\",\n\t\t\t\"Type\": \"Runtime\",\n\t\t\t\"LoadingPhase\": \"Default\"\n\t\t}}\n\t],\n\t\"Plugins\": [\n{}\n\t],\n\t\"TargetPlatforms\": [\n\t\t\"Android\",\n\t\t\"Windows\"\n\t]\n}}\n",
        plugins.join(",\n")
    );
    let target = |suffix: &str, kind: &str| {
        format!("using UnrealBuildTool;\n\npublic class {name}{suffix}Target : TargetRules\n{{\n\tpublic {name}{suffix}Target(TargetInfo Target) : base(Target)\n\t{{\n\t\tType = TargetType.{kind};\n\t\tDefaultBuildSettings = BuildSettingsVersion.Latest;\n\t\tIncludeOrderVersion = EngineIncludeOrderVersion.Latest;\n\t\tExtraModuleNames.Add(\"{name}\");\n\t}}\n}}\n")
    };
    let lower = name.to_lowercase();
    vec![
        (format!("{name}.uproject"), uproject),
        (format!("Source/{name}.Target.cs"), target("", "Game")),
        (format!("Source/{name}Editor.Target.cs"), target("Editor", "Editor")),
        (format!("Source/{name}/{name}.Build.cs"), format!("using UnrealBuildTool;\n\npublic class {name} : ModuleRules\n{{\n\tpublic {name}(ReadOnlyTargetRules Target) : base(Target)\n\t{{\n\t\tPCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;\n\t\tPublicDependencyModuleNames.AddRange(new string[] {{ \"Core\", \"CoreUObject\", \"Engine\", \"InputCore\" }});\n\t}}\n}}\n")),
        (format!("Source/{name}/{name}.cpp"), format!("#include \"Modules/ModuleManager.h\"\n\nIMPLEMENT_PRIMARY_GAME_MODULE(FDefaultGameModuleImpl, {name}, \"{name}\");\n")),
        (format!("Source/{name}/{name}GameMode.h"), format!("#pragma once\n\n#include \"CoreMinimal.h\"\n#include \"GameFramework/GameModeBase.h\"\n#include \"{name}GameMode.generated.h\"\n\n/** The game's rules. Spawns everything the game needs in BeginPlay. */\nUCLASS()\nclass {api} A{name}GameMode : public AGameModeBase\n{{\n\tGENERATED_BODY()\npublic:\n\tvirtual void BeginPlay() override;\n}};\n")),
        (format!("Source/{name}/{name}GameMode.cpp"), format!("#include \"{name}GameMode.h\"\n\nvoid A{name}GameMode::BeginPlay()\n{{\n\tSuper::BeginPlay();\n}}\n")),
        ("Config/DefaultGame.ini".to_string(), format!("[/Script/EngineSettings.GeneralProjectSettings]\nProjectName={name}\nProjectID={id}\n\n[/Script/UnrealEd.ProjectPackagingSettings]\nBuildConfiguration=PPBC_Development\nbShareMaterialShaderCode=False\nbSharedMaterialNativeLibraries=False\nbUseIoStore=True\nbCompressed=True\nIncludePrerequisites=False\n\n[/Script/Engine.AssetManagerSettings]\n+PrimaryAssetTypesToScan=(PrimaryAssetType=\"GameFeatureData\",AssetBaseClass=/Script/GameFeatures.GameFeatureData,bHasBlueprintClasses=False,bIsEditorOnly=False,Directories=((Path=\"/Game/Unused\")),SpecificAssets=,Rules=(Priority=-1,ChunkId=-1,bApplyRecursively=True,CookRule=AlwaysCook))\n")),
        ("Config/DefaultEngine.ini".to_string(), format!("[/Script/EngineSettings.GameMapsSettings]\nGameDefaultMap=/Engine/Maps/Entry.Entry\nEditorStartupMap=/Engine/Maps/Entry.Entry\nGlobalDefaultGameMode=/Script/{name}.{name}GameMode\n\n[/Script/HardwareTargeting.HardwareTargetingSettings]\nTargetedHardwareClass=Mobile\nAppliedTargetedHardwareClass=Mobile\nDefaultGraphicsPerformance=Scalable\nAppliedDefaultGraphicsPerformance=Scalable\n\n[/Script/Engine.RendererSettings]\nr.Mobile.EnableStaticAndCSMShadowReceivers=False\nr.DefaultFeature.AutoExposure=False\nr.DefaultFeature.MotionBlur=False\nr.DefaultFeature.Bloom=False\nr.DynamicGlobalIlluminationMethod=0\nr.ReflectionMethod=0\nr.Shadow.Virtual.Enable=0\nr.GenerateMeshDistanceFields=False\n\n[/Script/AndroidRuntimeSettings.AndroidRuntimeSettings]\nPackageName=com.kesherai.{lower}\nApplicationDisplayName={name}\nbPackageDataInsideApk=True\nbBuildForArm64=True\nbBuildForX8664=False\nbSupportsVulkan=True\nbBuildForES31=True\nMinSDKVersion=29\nTargetSDKVersion=35\nOrientation=SensorLandscape\nbFullScreen=True\n")),
        ("Config/DefaultInput.ini".to_string(), "[/Script/Engine.InputSettings]\nbUseMouseForTouch=True\nDefaultTouchInterface=None\n".to_string()),
    ]
}

/// What a new project needs from the host.
pub struct NewProject<'a> {
    /// The installed engines, newest first.
    pub engines: &'a [Engine],
    /// The default parent folder (`~/Unreal Projects`).
    pub parent: &'a Path,
    /// 32 hex digits for `ProjectID`.
    pub id: &'a str,
    /// `win32`, `darwin` or `linux`.
    pub platform: &'a str,
}

/// `unreal_create_project`: the new folder and what to say.
pub fn create_project(input: &Value, host: &NewProject<'_>) -> Result<(PathBuf, String), String> {
    let name = text(input.get("name"));
    let fine = (2..=31).contains(&name.len()) && name.starts_with(|c: char| c.is_ascii_alphabetic()) && name.chars().all(|c| c.is_ascii_alphanumeric());
    if !fine {
        return Err("The name must start with a letter and have only letters and digits (2–31), e.g. AutoShooter.".to_string());
    }
    let want = text(input.get("engine"));
    let engine = engine_for(host.engines, &want).ok_or_else(|| {
        if host.engines.is_empty() {
            "No Unreal Engine is installed on this computer (Epic Games Launcher → Unreal Engine → Library).".to_string()
        } else {
            let installed: Vec<&str> = host.engines.iter().map(|e| e.version.as_str()).collect();
            format!("Unreal {want} is not installed here (installed: {}).", installed.join(", "))
        }
    })?;
    let parent = text(input.get("folder"));
    let parent = parent.trim();
    let dir = if parent.is_empty() { host.parent.join(&name) } else { Path::new(parent).join(&name) };
    if dir.join(format!("{name}.uproject")).exists() {
        return Err(format!("{} already has a project; use unreal_use_project.", dir.display()));
    }
    let write = |rel: &str, body: &str| -> std::io::Result<()> {
        let file = dir.join(rel);
        if let Some(p) = file.parent() {
            fs::create_dir_all(p)?;
        }
        fs::write(file, body)
    };
    for (rel, body) in new_project_files(&name, &engine.version, host.id) {
        write(&rel, &body).map_err(|e| e.to_string())?;
    }
    fs::create_dir_all(dir.join("Content")).map_err(|e| e.to_string())?;
    let old = engine.version.strip_prefix("5.").is_some_and(|r| r.starts_with(|c| ('0'..='7').contains(&c)));
    let mcp = if old { String::new() } else { format!(" {}", enable_unreal_mcp(&dir, host.platform).unwrap_or_default()) };
    let said = format!("Made {} for Unreal {}: Source/{name}/ (module, {name}GameMode), Config/ set for phones, the game starts with {name}GameMode on the engine's empty map.{mcp}\nNext: write the game's C++ with unreal_write_source, then unreal_compile.", dir.display(), engine.version);
    Ok((dir, said))
}

/// `unreal_use_project`: the project's folder and what to say.
pub fn use_project(input: &Value) -> Result<(PathBuf, String), String> {
    let p = read_project(Path::new(&text(input.get("path"))))?;
    let engine = if p.engine.is_empty() { "?" } else { &p.engine };
    let said = format!("Now working on {} (Unreal {engine}).", p.file.display());
    Ok((p.dir, said))
}

fn walk_source(dir: &Path, rel: &str, depth: usize, found: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir.join(rel)) else { return };
    let mut entries: Vec<(String, fs::FileType)> = entries.flatten().filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?))).collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    for (name, kind) in entries {
        let r = format!("{rel}/{name}");
        if kind.is_dir() && depth < 6 {
            walk_source(dir, &r, depth + 1, found);
        } else if kind.is_file() && code_file(&name) {
            let size = fs::metadata(dir.join(&r)).map_or(0, |m| m.len());
            found.push(format!("{r} ({size} B)"));
        }
    }
}

/// `unreal_list_source`, `unreal_read_source` and `unreal_write_source` in the chosen project.
pub fn source_tool(project: Option<&Path>, tool: &str, input: &Value) -> Result<String, String> {
    let p = read_project(project.ok_or(NO_PROJECT)?)?;
    if tool == "unreal_list_source" {
        let mut found = Vec::new();
        for root in ROOTS {
            walk_source(&p.dir, root, 0, &mut found);
        }
        return Ok(if found.is_empty() { "No code files yet.".to_string() } else { found.join("\n") });
    }
    let (abs, rel) = project_path(&p.dir, &text(input.get("path")), &ROOTS)?;
    match tool {
        "unreal_read_source" => fs::read(&abs).map(|b| cut(&String::from_utf8_lossy(&b))).map_err(|e| e.to_string()),
        "unreal_write_source" => {
            if !code_file(&rel) {
                return Err("Only .h, .cpp, .cs, .ini and .py files can be written here.".to_string());
            }
            let content = text(input.get("content"));
            let size = length(&content);
            if size > 300_000 {
                return Err("That file is too long.".to_string());
            }
            if let Some(parent) = abs.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::write(&abs, &content).map_err(|e| e.to_string())?;
            let lower = rel.to_ascii_lowercase();
            let cpp = [".h", ".hpp", ".cpp"].iter().any(|e| lower.ends_with(e));
            let build = rel.split('/').nth(1).filter(|_| cpp).and_then(|m| fs::read_to_string(p.dir.join(format!("Source/{m}/{m}.Build.cs"))).ok());
            let issues = if cpp { lint_unreal_source(&rel, &content, build.as_deref()) } else { Vec::new() };
            let after = if issues.is_empty() { " Compile with unreal_compile.".to_string() } else { format!("\nFix these before compiling (they would fail the build):\n- {}", issues.join("\n- ")) };
            Ok(format!("Wrote {rel} ({size} characters).{after}"))
        }
        other => Err(format!("unknown tool {other}")),
    }
}

/// Whether a script already imports `unreal`.
pub(super) fn imports_unreal(code: &str) -> bool {
    code.split(['\n', '\r']).map(|l| l.trim_start_matches(js_space)).any(|l| {
        l.starts_with("from unreal import") || l.strip_prefix("import unreal").is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'))
    })
}

/// What an approval card shows before one of these tools runs; `None` for a tool without one here. `project` is the
/// chosen `.uproject` (or its folder) and `home` the user's folder.
pub fn preview(tool: &str, input: &Value, project: Option<&Path>, home: &Path) -> Option<String> {
    let said = |key: &str| text(input.get(key));
    let shown = || project.map_or_else(|| "no project".to_string(), |p| p.display().to_string());
    Some(match tool {
        "unreal_create_project" => {
            let folder = if matches!(input.get("folder"), None | Some(Value::Null)) { home.join("Unreal Projects").display().to_string() } else { said("folder") };
            format!("New Unreal project {} in {folder}", said("name"))
        }
        "unreal_write_source" => {
            let content = said("content");
            let diff = project.and_then(|p| read_project(p).ok()).and_then(|p| project_path(&p.dir, &said("path"), &ROOTS).ok()).map(|(abs, rel)| {
                let before = fs::read(&abs).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
                make_diff(&rel, before.as_deref(), &content)
            });
            diff.unwrap_or_else(|| format!("Write {} ({} characters)", said("path"), length(&content)))
        }
        "unreal_compile" => format!("Build.bat <project>Editor Win64 Development ({})", shown()),
        "unreal_python" => {
            let code = said("code");
            format!("Unreal Python:\n{}{}", if imports_unreal(&code) { "" } else { "import unreal\n" }, kesher_core::engines::js::head(&code, 2000))
        }
        "unreal_open_editor" => format!("Open {} in Unreal", project.map_or_else(|| "(no project)".to_string(), |p| p.display().to_string())),
        "unreal_package" => {
            let target = if matches!(input.get("target"), None | Some(Value::Null)) { "windows".to_string() } else { said("target") };
            format!("RunUAT BuildCookRun {target} ({})", shown())
        }
        "unreal_port_plugin" => {
            let into = if input.get("install_to").and_then(Value::as_str) == Some("engine") { "engine's Marketplace folder" } else { "project's Plugins folder" };
            format!("Rebuild the Unreal plugin {} for Unreal {} (RunUAT BuildPlugin) and install it into the {into} (the old one kept as a backup)", said("plugin"), said("engine"))
        }
        _ => return None,
    })
}

/// What the level tools ask of the KesherAI Bridge.
pub trait Bridge {
    /// Whether an editor is connected.
    fn connected(&self) -> bool;
    /// Whether the plugin was ever set up, so a headless Unreal can stand in.
    fn available(&self) -> bool;
    /// The `levels` or `level` command, from the editor or a stand-in.
    fn stand_in(&mut self, command: &str, level: Option<&str>) -> Result<Value, String>;
    /// The copy of a level read last time.
    fn kept(&mut self, level: &str) -> Option<Value>;
    /// The project the bridge knows.
    fn project(&mut self) -> Option<String>;
    /// Applies a material in the open editor.
    fn apply_material(&mut self, level: &str, change: &Value) -> Result<Value, String>;
    /// A write command of the open editor.
    fn request(&mut self, command: &str, payload: &Value) -> Result<Value, String>;
    /// Keeps a change for the offline sync and schedules it.
    fn enqueue(&mut self, edit: Value) -> Result<(), String>;
}

/// What the level tools need.
pub struct Levels<'a> {
    /// The bridge, when there is one.
    pub bridge: Option<&'a mut dyn Bridge>,
    /// The project folder.
    pub project: Option<&'a Path>,
    /// The chosen target phones.
    pub phones: &'a [Phone],
    /// Reads a `.umap`'s header (`{exports, imports}`); `None` when it is not a readable map.
    pub header: &'a dyn Fn(&Path) -> Option<Value>,
    /// The time now, ISO 8601.
    pub now: &'a str,
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn r1(n: f64) -> f64 {
    round(n * 10.0) / 10.0 + 0.0
}

fn axis(a: f64) -> f64 {
    let x = ((a % 360.0) + 360.0) % 360.0;
    if x > 180.0 {
        x - 360.0
    } else {
        x
    }
}

/// A quaternion as Unreal's rotator: pitch, yaw, roll in degrees.
pub fn quat_to_rotator(q: &[f64]) -> [f64; 3] {
    const RAD: f64 = 180.0 / std::f64::consts::PI;
    let at = |i: usize, d: f64| q.get(i).copied().unwrap_or(d);
    let (x, y, z, w) = (at(0, 0.0), at(1, 0.0), at(2, 0.0), at(3, 1.0));
    let sing = z * x - w * y;
    let yaw = v8_math::atan2(2.0 * (w * z + x * y), 1.0 - 2.0 * (y * y + z * z)) * RAD;
    if sing < -0.499_999_5 {
        return [-90.0, r1(yaw), r1(axis(-yaw - 2.0 * v8_math::atan2(x, w) * RAD))];
    }
    if sing > 0.499_999_5 {
        return [90.0, r1(yaw), r1(axis(yaw - 2.0 * v8_math::atan2(x, w) * RAD))];
    }
    [r1(v8_math::asin(2.0 * sing) * RAD), r1(yaw), r1(v8_math::atan2(-2.0 * (w * x + y * z), 1.0 - 2.0 * (x * x + y * y)) * RAD)]
}

fn short(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path).split('.').next().unwrap_or(path)
}

fn joined(numbers: impl IntoIterator<Item = f64>) -> String {
    numbers.into_iter().map(js).collect::<Vec<_>>().join(", ")
}

fn strings(v: &[Value]) -> Vec<&str> {
    v.iter().filter_map(Value::as_str).collect()
}

/// One actor as a line (or a few).
pub fn actor_line(a: &Value) -> String {
    let numbers = |k: &str| a.get(k).map(|v| items(Some(v)).iter().filter_map(Value::as_f64).collect::<Vec<f64>>());
    let at = numbers("position").map_or(String::new(), |p| format!(" at ({})", joined(p.into_iter().map(r1))));
    let rot = numbers("rotation").map(|q| quat_to_rotator(&q)).filter(|r| r.iter().any(|&n| n != 0.0)).map_or(String::new(), |r| format!(" rot ({})", joined(r)));
    let scale = numbers("scale")
        .filter(|s| s.iter().any(|n| (n - 1.0).abs() > 1e-4))
        .map_or(String::new(), |s| format!(" scale ({})", joined(s.into_iter().map(|n| round(n * 1000.0) / 1000.0))));
    let components = strings(items(a.get("components")));
    let mut extra = Vec::new();
    if !word(a, "mesh").is_empty() {
        extra.push(format!("mesh {}", short(word(a, "mesh"))));
    }
    if !components.is_empty() {
        let more = if components.len() > 8 { "…" } else { "" };
        extra.push(format!("components {}{more}", components[..components.len().min(8)].join(", ")));
    }
    if !word(a, "parent").is_empty() {
        extra.push(format!("attached to {}", word(a, "parent")));
    }
    if !word(a, "folder").is_empty() {
        extra.push(format!("folder {}", word(a, "folder")));
    }
    let (name, id) = (word(a, "name"), word(a, "id"));
    let id = if !id.is_empty() && id != name { format!(" [{id}]") } else { String::new() };
    let extra = if extra.is_empty() { String::new() } else { format!(" — {}", extra.join("; ")) };
    let mut lines = vec![format!("{name}{id} {}{at}{rot}{scale}{extra}", word(a, "class"))];
    for slot in items(a.get("slots")) {
        let materials: Vec<String> = items(slot.get("materials"))
            .iter()
            .map(|m| {
                let material = word(m, "material");
                let shown = if material.is_empty() { "None" } else { material };
                format!("{}={shown}", text(m.get("slot")))
            })
            .collect();
        lines.push(format!("    {}: {}", word(slot, "component"), materials.join(", ")));
    }
    lines.join("\n")
}

fn not_actor(class: &str) -> bool {
    ["Model", "WorldSettings", "Polys", "LevelScriptBlueprint", "MetaData", "Level"].contains(&class) || ["Default", "BookMark", "NavigationDataChunk"].iter().any(|p| class.starts_with(p))
}

/// The actors of a level from its header, and the materials it uses.
pub fn level_from_header(header: &Value) -> (Vec<Value>, Vec<String>) {
    let exports = items(header.get("exports"));
    let imports = items(header.get("imports"));
    let Some(level) = exports.iter().position(|e| word(e, "className") == "Level") else { return (Vec::new(), Vec::new()) };
    let outer = |e: &Value| e.get("outer").and_then(Value::as_f64).unwrap_or(0.0) as i64;
    let mut actors = Vec::new();
    for (i, e) in exports.iter().enumerate() {
        let class = word(e, "className");
        if outer(e) != level as i64 + 1 || not_actor(class) {
            continue;
        }
        let components: Vec<Value> = exports.iter().filter(|c| outer(c) == i as i64 + 1).map(|c| Value::Str(word(c, "className").to_string())).collect();
        let name = Value::Str(word(e, "objectName").to_string());
        let mut actor = vec![("id".to_string(), name.clone()), ("name".to_string(), name), ("class".to_string(), Value::Str(class.to_string()))];
        if !components.is_empty() {
            actor.push(("components".to_string(), Value::Arr(components)));
        }
        actors.push(Value::Obj(actor));
    }
    let mut materials: Vec<String> = imports
        .iter()
        .filter(|im| ["Material", "MaterialInstanceConstant", "MaterialInstanceDynamic", "MaterialInstance"].contains(&word(im, "className")))
        .map(|im| {
            let at = outer(im);
            let package = (at < 0).then(|| imports.get((-at - 1) as usize).map(|p| word(p, "objectName"))).flatten().filter(|p| !p.is_empty());
            package.map_or_else(|| word(im, "objectName").to_string(), |p| format!("{p}.{}", word(im, "objectName")))
        })
        .collect();
    materials.sort_by_key(|m| m.encode_utf16().collect::<Vec<_>>());
    materials.dedup();
    (actors, materials)
}

fn walk_levels(content: &Path, rel: &str, depth: usize, out: &mut Vec<String>) {
    if depth > 12 || out.len() >= 500 {
        return;
    }
    let Ok(entries) = fs::read_dir(content.join(rel)) else { return };
    let mut entries: Vec<(String, bool)> = entries.flatten().filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?.is_dir()))).collect();
    entries.sort();
    for (name, is_dir) in entries {
        let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        if is_dir {
            if !name.starts_with("__External") {
                walk_levels(content, &r, depth + 1, out);
            }
        } else if name.to_ascii_lowercase().ends_with(".umap") && out.len() < 500 {
            out.push(format!("/Game/{}", &r[..r.len() - 5]));
        }
    }
}

/// The project's levels from its Content folder.
pub fn levels_on_disk(project: &Path) -> Vec<String> {
    let mut out = Vec::new();
    walk_levels(&project.join("Content"), "", 0, &mut out);
    out.sort_by_key(|l| l.encode_utf16().collect::<Vec<_>>());
    out
}

fn count_actor_files(dir: &Path, depth: usize, n: &mut usize) {
    if depth > 6 || *n >= 5000 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            count_actor_files(&e.path(), depth + 1, n);
        } else if e.file_name().to_string_lossy().ends_with(".uasset") {
            *n += 1;
        }
    }
}

fn plain(s: &str, more: &str) -> bool {
    s.chars().all(|c| c.is_ascii_alphanumeric() || "_ .-".contains(c) || more.contains(c))
}

/// A `/Game/…` (or `/Engine/…`) path with no `..` part.
fn package_path(s: &str, roots: &[&str]) -> bool {
    roots.iter().any(|r| s.strip_prefix(r).is_some_and(|rest| (1..=300).contains(&rest.len()) && plain(rest, "/") && rest.split('/').all(|p| p != "..")))
}

/// The level's file, when the path is one under `/Game`.
fn level_file(project: &Path, level: &str) -> Option<PathBuf> {
    let rest = level.strip_prefix("/Game/")?;
    let rest = rest.split('.').next().unwrap_or(rest);
    (!rest.is_empty() && rest.split('/').all(|p| p != ".." && !p.is_empty())).then(|| project.join("Content").join(format!("{rest}.umap")))
}

/// The level named by the input: trimmed, without an object name.
fn level_name(input: &Value) -> String {
    text(input.get("level")).trim().split('.').next().unwrap_or("").to_string()
}

fn inspect_level(d: &mut Levels<'_>, input: &Value) -> Result<String, String> {
    let level = level_name(input);
    let live = d.bridge.as_ref().is_some_and(|b| b.connected());
    if level.is_empty() {
        let levels: Vec<String> = match &mut d.bridge {
            Some(b) if live => strings(items(b.stand_in("levels", None)?.get("levels"))).into_iter().map(str::to_string).collect(),
            _ => d.project.map(levels_on_disk).unwrap_or_default(),
        };
        if levels.is_empty() {
            let why = if d.project.is_some() || live { "No levels (.umap) in this project's Content folder." } else { "No Unreal project is in use: unreal_use_project first." };
            return Ok(why.to_string());
        }
        let s = if levels.len() == 1 { "" } else { "s" };
        return Ok(format!("{} level{s}:\n{}", levels.len(), levels[..levels.len().min(400)].join("\n")));
    }
    if !package_path(&level, &["/Game/"]) {
        return Ok("level is a /Game path, e.g. /Game/Maps/Arena.".to_string());
    }
    let filter = text(input.get("filter")).trim().to_lowercase();
    let filter = kesher_core::engines::js::head(&filter, 80);
    let asked = to_number(input.get("limit"));
    let limit = round(if asked == 0.0 || asked.is_nan() { 80.0 } else { asked }).clamp(1.0, 400.0) as usize;
    let pick = |actors: &[Value]| -> Vec<Value> {
        actors.iter().filter(|a| filter.is_empty() || format!("{} {} {}", word(a, "name"), word(a, "id"), word(a, "class")).to_lowercase().contains(filter)).cloned().collect()
    };
    let more = |n: usize| format!("… {} more: narrow with filter or raise limit.", n - limit);
    let matching = |n: usize| if filter.is_empty() { String::new() } else { format!(", {n} match") };
    if let Some(b) = d.bridge.as_mut().filter(|b| live || (input.get("full") == Some(&Value::Bool(true)) && b.available())) {
        let read = b.stand_in("level", Some(&level))?;
        let all = items(read.get("actors"));
        let actors = pick(all);
        let how = if read.get("cached") == Some(&Value::Bool(true)) { " (the copy read last time)" } else if live { " (live from the open editor)" } else { " (read in a headless Unreal)" };
        let partitioned = if read.get("partitioned") == Some(&Value::Bool(true)) { ". World Partition: only the loaded regions' actors are here" } else { "" };
        let mut lines = vec![format!("{}: {} actors{}{how}{partitioned}.", word(&read, "path"), all.len(), matching(actors.len()))];
        lines.extend(actors.iter().take(limit).map(actor_line));
        if actors.len() > limit {
            lines.push(more(actors.len()));
        }
        lines.retain(|l| !l.is_empty());
        return Ok(lines.join("\n"));
    }
    let Some(project) = d.project else { return Ok("No Unreal project is in use: unreal_use_project first.".to_string()) };
    let Some(header) = level_file(project, &level).and_then(|f| (d.header)(&f)) else {
        return Ok(format!("No level file for {level} in this project (Content/…/*.umap). unreal_inspect_level without level lists them."));
    };
    let (all, materials) = level_from_header(&header);
    let actors = pick(&all);
    let mut external = 0;
    let folder = level.strip_prefix("/Game/").unwrap_or(&level);
    count_actor_files(&project.join("Content/__ExternalActors__").join(folder), 0, &mut external);
    let partition = if external > 0 { format!(" World Partition: {external} more actors are kept in their own files.") } else { String::new() };
    let mut lines = vec![format!("{level} (from the saved file, Unreal closed): {} actors{}. Ids and classes only; full: true (or opening Unreal) gives labels, transforms and materials.{partition}", all.len(), matching(actors.len()))];
    lines.extend(actors.iter().take(limit).map(actor_line));
    if actors.len() > limit {
        lines.push(more(actors.len()));
    }
    if !materials.is_empty() {
        let dots = if materials.len() > 40 { "…" } else { "" };
        lines.push(format!("Materials the level uses: {}{dots}", materials[..materials.len().min(40)].join(", ")));
    }
    Ok(lines.join("\n"))
}

fn phone_budget(d: &mut Levels<'_>, input: &Value) -> Result<String, String> {
    let level = level_name(input);
    if !package_path(&level, &["/Game/"]) {
        return Ok("level is a /Game path, e.g. /Game/Maps/Arena.".to_string());
    }
    if d.phones.is_empty() {
        return Ok("No target phones are chosen: the user ticks them in Settings → For developers → Target phones.".to_string());
    }
    let read = d.bridge.as_mut().and_then(|b| if b.connected() { b.stand_in("level", Some(&level)).ok() } else { b.kept(&level) });
    if let Some(read) = read {
        return Ok(profile_text(&level, &profile_level(items(read.get("actors")), d.phones, &[])));
    }
    let Some(project) = d.project else { return Ok("No Unreal project is in use: unreal_use_project first.".to_string()) };
    let Some(header) = level_file(project, &level).and_then(|f| (d.header)(&f)) else { return Ok(format!("No level file for {level} in this project (Content/…/*.umap).")) };
    let (actors, materials) = level_from_header(&header);
    Ok(profile_text(&level, &profile_level(&actors, d.phones, &materials)))
}

/// What `unreal_apply_material` was asked, checked; `Err` is what the model is told.
struct Material {
    level: String,
    actor: String,
    material: String,
    slot: String,
    component: String,
}

fn material_input(input: &Value) -> Result<Material, String> {
    let level = level_name(input);
    let trimmed = |k: &str, max: usize| kesher_core::engines::js::head(text(input.get(k)).trim(), max).to_string();
    let actor = trimmed("actor", 200);
    let material = text(input.get("material")).trim().to_string();
    let slot = text(input.get("slot")).trim().to_string();
    let slot = if slot.is_empty() { "0".to_string() } else { slot };
    let component = trimmed("component", 120);
    let refused = if !package_path(&level, &["/Game/"]) {
        Some("level is the level's /Game path, e.g. /Game/Maps/Arena (unreal_inspect_level lists them).")
    } else if actor.is_empty() {
        Some("actor is the actor's label or id from unreal_inspect_level.")
    } else if !package_path(&material, &["/Game/", "/Engine/"]) {
        Some("material is a material or material instance under /Game or /Engine, e.g. /Game/Materials/M_Brick.")
    } else if slot.len() > 80 || !plain(&slot, "") {
        Some("slot is the slot's index (0, 1…) or its name.")
    } else if !component.is_empty() && !plain(&component, "") {
        Some("component is the mesh component's name from unreal_inspect_level.")
    } else {
        None
    };
    match refused {
        Some(why) => Err(why.to_string()),
        None => Ok(Material { level, actor, material, slot, component }),
    }
}

/// The approval card of `unreal_apply_material`: the slot's old and new material, as `scenePreview` writes a change.
pub fn material_preview(d: &mut Levels<'_>, input: &Value) -> String {
    let m = match material_input(input) {
        Ok(m) => m,
        Err(why) => return why,
    };
    let live = d.bridge.as_ref().is_some_and(|b| b.connected());
    let read = d.bridge.as_mut().and_then(|b| if live { b.stand_in("level", Some(&m.level)).ok() } else { b.kept(&m.level) });
    let actors = items(read.as_ref().and_then(|r| r.get("actors")));
    let found = actors.iter().find(|a| word(a, "name") == m.actor || word(a, "id") == m.actor);
    let slots = items(found.and_then(|a| a.get("slots")));
    let comp = if m.component.is_empty() { slots.first() } else { slots.iter().find(|s| word(s, "component") == m.component) };
    let old = comp.and_then(|c| items(c.get("materials")).iter().enumerate().find(|(i, x)| word(x, "slot") == m.slot || i.to_string() == m.slot)).map(|(_, x)| x);
    let component = comp.map(|c| word(c, "component")).unwrap_or(if m.component.is_empty() { "Mesh" } else { &m.component });
    let label = format!("{component} slot {}", m.slot);
    let from = old.map(|o| Some(word(o, "material")).filter(|f| !f.is_empty()).unwrap_or("None"));
    let name = found.map(|a| word(a, "name")).unwrap_or(&m.actor);
    let class = found.map(|a| word(a, "class")).filter(|c| !c.is_empty());
    let string = |s: &str| Value::Str(s.to_string());
    let mut prop = vec![("name".to_string(), string(&label))];
    prop.extend(from.map(|f| ("from".to_string(), string(f))));
    prop.push(("to".into(), string(&m.material)));
    let mut object = vec![("kind".to_string(), string("changed")), ("name".into(), string(name))];
    object.extend(class.map(|c| ("type".to_string(), string(c))));
    object.push(("props".into(), Value::Arr(vec![Value::Obj(prop)])));
    let diff = Value::Obj(vec![
        ("engine".into(), string("unreal")),
        ("scene".into(), string(&m.level)),
        ("objects".into(), Value::Arr(vec![Value::Obj(object)])),
        ("undo".into(), string(if live { "undo" } else { "queued" })),
        ("readBefore".into(), Value::Bool(old.is_some())),
    ]);
    let kind = class.map_or_else(String::new, |c| format!(" ({c})"));
    let was = from.map_or_else(String::new, |f| format!("{f} → "));
    let marked = diff.write().replace('>', "\\u003e");
    format!("Unreal level {}: 1 changed\n~ {name}{kind}\n    {label}: {was}{}\n<!--kesher-scene {marked}-->", m.level, m.material)
}

fn apply_material(d: &mut Levels<'_>, input: &Value) -> Result<String, String> {
    let Material { level, actor, material, slot, component } = match material_input(input) {
        Ok(m) => m,
        Err(why) => return Ok(why),
    };
    let Some(b) = d.bridge.as_mut().filter(|b| b.available()) else {
        return Ok("The KesherAI Bridge plugin is not set up for this project: open the project in Unreal once with it (the Unreal page installs it).".to_string());
    };
    let change = |extra: &[(&str, &str)]| {
        let all = extra.iter().copied().chain([("actor", actor.as_str()), ("component", component.as_str()), ("slot", slot.as_str()), ("material", material.as_str())]);
        Value::Obj(all.map(|(k, v)| (k.to_string(), Value::Str(v.to_string()))).collect())
    };
    if b.connected() {
        let r = b.apply_material(&level, &change(&[]))?;
        let from = word(&r, "from");
        let from = if from.is_empty() { "None" } else { from };
        return Ok(format!("{} · {} slot {}: {from} → {} (one undo step in Unreal; not saved yet: save the level there).", text(r.get("actor")), text(r.get("component")), text(r.get("slot")), text(r.get("to"))));
    }
    let Some(project) = b.project() else { return Ok("KesherAI does not know the project yet: open it once in Unreal with the KesherAI Bridge plugin.".to_string()) };
    let edit = Value::Obj(vec![
        ("project".into(), Value::Str(project)),
        ("path".into(), Value::Str(level.clone())),
        ("graph".into(), Value::Str(String::new())),
        ("kind".into(), Value::Str("material".to_string())),
        ("ops".into(), Value::Arr(vec![change(&[("op", "material")])])),
        ("request".into(), Value::Str(format!("{actor}: {}", short(&material)))),
        ("baseAt".into(), Value::Str(d.now.to_string())),
    ]);
    b.enqueue(edit)?;
    Ok(format!("Queued: {actor} slot {slot} → {material}. Unreal is closed, so a headless Unreal applies it in a few seconds and saves the level (a checkpoint of the level is kept first; the Game projects page shows the sync)."))
}

/// `unreal_niagara_set_params` and `unreal_niagara_set_scalability`: checked before anything reaches Unreal.
fn niagara_set(d: &mut Levels<'_>, tool: &str, input: &Value) -> Result<String, String> {
    let system = input.get("system").and_then(Value::as_str).map(|s| s.trim_matches(js_space).to_string()).filter(|s| {
        let path = s.strip_prefix('/').and_then(|r| r.split_once('/'));
        path.is_some_and(|(root, rest)| {
            ["Game", "Niagara", "Engine"].contains(&root)
                && (1..=300).contains(&rest.len())
                && !rest.split('/').any(|part| part == "..")
                && rest.chars().all(|c| c.is_ascii_alphanumeric() || "_/ .-".contains(c))
        })
    });
    let Some(system) = system else { return Ok("system: a Niagara asset path like /Game/Folder/NS_Name (no '..').".to_string()) };
    let set_params = tool == "unreal_niagara_set_params";
    let checked = if set_params {
        check_niagara_params(input.get("params").unwrap_or(&Value::Null)).map(Value::Arr).map_err(|e| format!("Parameters: {e}"))
    } else {
        check_niagara_scalability(input.get("scalability").unwrap_or(&Value::Null)).map_err(|e| format!("Scalability: {e}"))
    };
    let value = match checked {
        Ok(v) => v,
        Err(e) => return Ok(e),
    };
    let Some(b) = d.bridge.as_mut().filter(|b| b.available()) else {
        return Ok("The KesherAI Bridge plugin is not set up for this project: open the project in Unreal once with it (the Unreal page installs it).".to_string());
    };
    let names: Vec<String> = items(Some(&value)).iter().map(|p| format!("User.{}", word(p, "name"))).collect();
    let tier = (!set_params && !d.phones.is_empty()).then(|| weakest(d.phones));
    let advice = tier.map(|t| (t, niagara_advice(&value, t))).filter(|(_, a)| !a.is_empty());
    let tail = advice.map_or_else(String::new, |(t, a)| format!("\nBudget note ({} tier): {}.", t.name(), a.join("; ")));
    let (command, op, kind, key) = if set_params {
        ("niagara_set_params", "set_params", "niagara_params", "params")
    } else {
        ("niagara_set_scalability", "set_scalability", "niagara_scalability", "scalability")
    };
    let payload = [("system".to_string(), Value::Str(system.clone())), (key.to_string(), value)];
    if b.connected() {
        let r = b.request(command, &Value::Obj(payload.into()))?;
        return Ok(if set_params {
            let updated = r.get("updated").map_or_else(|| "undefined".to_string(), Value::write);
            format!("{system}: set {updated} User Parameter(s) ({}). Not saved yet: save the asset in Unreal.", names.join(", "))
        } else {
            format!("{system}: scalability updated.{tail} Not saved yet: save the asset in Unreal.")
        });
    }
    let Some(project) = b.project() else { return Ok("KesherAI does not know the project yet: open it once in Unreal with the KesherAI Bridge plugin.".to_string()) };
    let name = system.rsplit('/').next().unwrap_or(&system);
    let request = if set_params { format!("Niagara params: {} on {name}", names.len()) } else { format!("Niagara scalability: {name}") };
    let mut change = vec![("op".to_string(), Value::Str(op.to_string()))];
    change.extend(payload);
    b.enqueue(Value::Obj(vec![
        ("project".into(), Value::Str(project)),
        ("path".into(), Value::Str(system.clone())),
        ("graph".into(), Value::Str(String::new())),
        ("kind".into(), Value::Str(kind.to_string())),
        ("ops".into(), Value::Arr(vec![Value::Obj(change)])),
        ("request".into(), Value::Str(request)),
        ("baseAt".into(), Value::Str(d.now.to_string())),
    ]))?;
    Ok(if set_params {
        format!("Queued {} User Parameter(s) for {system}: Unreal is closed, so a headless Unreal applies them in a few seconds and saves the asset.", names.len())
    } else {
        format!("Queued scalability update for {system}: Unreal is closed, so a headless Unreal applies it in a few seconds and saves the asset.{tail}")
    })
}

/// Runs a level tool; the answer is what the model reads.
pub fn level_tool(d: &mut Levels<'_>, tool: &str, input: &Value) -> Result<String, String> {
    match tool {
        "unreal_inspect_level" => inspect_level(d, input),
        "unreal_phone_budget" => phone_budget(d, input),
        "unreal_apply_material" => apply_material(d, input),
        "unreal_niagara_set_params" | "unreal_niagara_set_scalability" => niagara_set(d, tool, input),
        other => Err(format!("unknown tool {other}")),
    }
}
