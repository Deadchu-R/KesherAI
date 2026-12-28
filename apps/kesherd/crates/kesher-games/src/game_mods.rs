//! GE4.5: Minecraft (Fabric, NeoForge, Bedrock) and Roblox (Rojo) projects (`game-mods.ts`, tools `mod_new` and
//! `mod_build`). Library only: the host starts programs and makes ids; the tools' approval (`mod_new` writes,
//! `mod_build` runs a program) is the caller's.

use std::fs;
use std::path::{MAIN_SEPARATOR_STR, Path};

use kesher_base::js;
use kesher_core::engines::js::{as_parsed, normal};
use kesher_core::json::Value;

use crate::unreal_checks::pretty;

/// The official templates.
pub const FABRIC_TEMPLATE: &str = "https://github.com/FabricMC/fabric-example-mod";
pub const NEOFORGE_TEMPLATE: &str = "https://github.com/NeoForgeMDKs/MDK-1.21.1-ModDevGradle";
/// One line for the chat's prompt.
pub const MOD_NOTE: &str = "Minecraft (Fabric, NeoForge, Bedrock) and Roblox (Rojo, Luau): mod_new starts a project from the official template, mod_build builds it and returns the errors; never say it built unless mod_build says so.";
/// `mod_new`'s specification (risk `write`).
pub const NEW_SPEC: &str = r#"{"name":"mod_new","description":"Start a Minecraft or Roblox project in a new folder: kind fabric or neoforge (Java mod from the official template, needs git), bedrock (a Bedrock add-on: behavior and resource packs), roblox (a Rojo project with Luau). Then mod_build.","inputSchema":{"type":"object","properties":{"kind":{"type":"string","enum":["fabric","neoforge","bedrock","roblox"]},"name":{"type":"string"},"folder":{"type":"string","description":"The parent folder; the project goes in a new folder named after it."}},"required":["kind","name","folder"]}}"#;
/// `mod_build`'s specification (risk `exec`).
pub const BUILD_SPEC: &str = "{\"name\":\"mod_build\",\"description\":\"Build a Minecraft or Roblox project: Fabric/NeoForge \u{2192} `gradlew build` with KesherAI's JDK 21 (the jar in build/libs); Bedrock \u{2192} an .mcaddon; Roblox \u{2192} `rojo build` to an .rbxlx place. Returns the errors to fix.\",\"inputSchema\":{\"type\":\"object\",\"properties\":{\"folder\":{\"type\":\"string\"}},\"required\":[\"folder\"]}}";

/// A program that ran: its exit code and output.
#[derive(Debug, Clone, PartialEq)]
pub struct Ran {
    pub code: i32,
    pub out: String,
}

/// One program to start, as `runProgram` of `unreal-tools.ts` does (which refuses what cmd.exe cannot take safely).
#[derive(Debug)]
pub struct Start<'a> {
    pub program: &'a str,
    pub args: &'a [&'a str],
    pub cwd: Option<&'a str>,
    /// Added to this process's environment.
    pub env: &'a [(&'a str, &'a str)],
    pub timeout_ms: u64,
}

/// What the tools ask of their host.
pub trait ModHost {
    /// A new random UUID.
    fn uuid(&mut self) -> String;
    /// Starts a program and waits for it.
    fn run(&mut self, start: &Start<'_>) -> Ran;
    /// `JAVA_HOME`.
    fn java_home(&self) -> Option<String>;
    /// Whether this is Windows.
    fn windows(&self) -> bool {
        cfg!(windows)
    }
}

/// `modId`: lowercase letters, digits and underscores, at most 40.
pub fn mod_id(name: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in name.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' {
            out.push(c);
            gap = false;
        } else if !gap {
            out.push('_');
            gap = true;
        }
    }
    let mut out = out.trim_matches('_').to_string();
    if out.starts_with(|c: char| c.is_ascii_digit()) {
        out.insert(0, 'm');
    }
    out.truncate(40);
    if out.is_empty() { "my_mod".to_string() } else { out }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

/// `JSON.stringify(value, null, 2)`: strings hold no tab or line end of their own, so every tab is indentation.
fn json2(value: &Value) -> String {
    let mut out = String::new();
    pretty(value, 0, &mut out);
    out.replace('\t', "  ")
}

fn manifest(name: &str, header: &str, module: &str, kind: &str, depends: &str) -> String {
    let numbers = |v: [u32; 3]| Value::Arr(v.iter().map(|n| Value::number(f64::from(*n))).collect());
    let version = numbers([1, 0, 0]);
    let pack = if kind == "data" { "BP" } else { "RP" };
    json2(&obj(vec![
        ("format_version", Value::number(2.0)),
        (
            "header",
            obj(vec![
                ("name", text(format!("{name} {pack}"))),
                ("description", text(format!("{name} (made with KesherAI)"))),
                ("uuid", text(header)),
                ("version", version.clone()),
                ("min_engine_version", numbers([1, 21, 0])),
            ]),
        ),
        ("modules", Value::Arr(vec![obj(vec![("type", text(kind)), ("uuid", text(module)), ("version", version.clone())])])),
        ("dependencies", Value::Arr(vec![obj(vec![("uuid", text(depends)), ("version", version)])])),
    ]))
}

/// `bedrockFiles`: the files of a behavior pack and a resource pack that need each other. `uuid` is asked four times.
pub fn bedrock_files(name: &str, uuid: &mut dyn FnMut() -> String) -> Vec<(String, String)> {
    let [bp_header, bp_module, rp_header, rp_module] = [uuid(), uuid(), uuid(), uuid()];
    let id = mod_id(name);
    let gem = format!("{id}_gem");
    let item = obj(vec![
        ("format_version", text("1.21.0")),
        (
            "minecraft:item",
            obj(vec![
                ("description", obj(vec![("identifier", text(format!("{id}:gem"))), ("menu_category", obj(vec![("category", text("items"))]))])),
                ("components", obj(vec![("minecraft:max_stack_size", Value::number(64.0)), ("minecraft:icon", text(gem.as_str()))])),
            ]),
        ),
    ]);
    let textures = obj(vec![
        ("resource_pack_name", text(id.as_str())),
        ("texture_name", text("atlas.items")),
        ("texture_data", obj(vec![(gem.as_str(), obj(vec![("textures", text("textures/items/gem"))]))])),
    ]);
    vec![
        ("behavior_pack/manifest.json".to_string(), manifest(name, &bp_header, &bp_module, "data", &rp_header)),
        ("resource_pack/manifest.json".to_string(), manifest(name, &rp_header, &rp_module, "resources", &bp_header)),
        (format!("behavior_pack/items/{id}_gem.json"), json2(&item)),
        ("resource_pack/textures/item_texture.json".to_string(), json2(&textures)),
        ("resource_pack/texts/en_US.lang".to_string(), format!("item.{id}:gem=Gem\n")),
        ("README.md".to_string(), format!("# {name}\n\nA Minecraft Bedrock add-on. Add a 16\u{d7}16 PNG at resource_pack/textures/items/gem.png. Build makes {id}.mcaddon (open it to install).\n")),
    ]
}

/// `robloxFiles`: the files of a Rojo project.
pub fn roblox_files(name: &str) -> Vec<(String, String)> {
    let path = |p: &str| obj(vec![("$path", text(p))]);
    let project = obj(vec![
        ("name", text(name)),
        (
            "tree",
            obj(vec![
                ("$className", text("DataModel")),
                ("ReplicatedStorage", obj(vec![("Shared", path("src/shared"))])),
                ("ServerScriptService", obj(vec![("Server", path("src/server"))])),
                ("StarterPlayer", obj(vec![("StarterPlayerScripts", obj(vec![("Client", path("src/client"))]))])),
            ]),
        ),
    ]);
    let files = [
        ("default.project.json", json2(&project)),
        ("src/server/init.server.luau", "print(\"Hello from the server\")\n".to_string()),
        ("src/client/init.client.luau", "print(\"Hello from the client\")\n".to_string()),
        ("src/shared/Hello.luau", "return function()\n\treturn \"Hello from shared code\"\nend\n".to_string()),
        ("README.md", format!("# {name}\n\nA Roblox game with Rojo. Build makes {}.rbxlx: open it in Roblox Studio. To work live, run `rojo serve` and connect the Rojo plugin in Studio.\n", mod_id(name))),
    ];
    files.map(|(p, t)| (p.to_string(), t)).to_vec()
}

/// `modKindOf`: which kind of mod project a folder is.
pub fn mod_kind_of(dir: &str) -> Option<&'static str> {
    let has = |rel: &str| rel.split('/').fold(Path::new(dir).to_path_buf(), |p, part| p.join(part)).exists();
    if has("default.project.json") {
        Some("roblox")
    } else if has("behavior_pack/manifest.json") {
        Some("bedrock")
    } else if has("src/main/resources/fabric.mod.json") || has("src/main/resources/fabric.mod.json.template") {
        Some("fabric")
    } else if has("src/main/templates/META-INF/neoforge.mods.toml") || has("src/main/resources/META-INF/neoforge.mods.toml") {
        Some("neoforge")
    } else {
        None
    }
}

/// A line end as JavaScript's `^`, `$` and `.` see one.
fn line_end(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// The first match of `^key\s*=.*$` (multiline).
fn setting(text: &str, key: &str) -> Option<(usize, usize)> {
    let starts = std::iter::once(0).chain(text.char_indices().filter(|(_, c)| line_end(*c)).map(|(i, c)| i + c.len_utf8()));
    for start in starts {
        let Some(rest) = text[start..].strip_prefix(key) else { continue };
        let Some(value) = rest.trim_start_matches(js::js_space).strip_prefix('=') else { continue };
        let tail = value.find(line_end).map_or("", |i| &value[i..]);
        return Some((start, text.len() - tail.len()));
    }
    None
}

/// What `String.replace` writes for a replacement text, `$` patterns included.
fn replacement(with: &str, text: &str, start: usize, end: usize) -> String {
    let mut out = String::new();
    let mut chars = with.chars().peekable();
    while let Some(c) = chars.next() {
        let part = if c != '$' {
            None
        } else {
            match chars.peek() {
                Some('$') => Some("$"),
                Some('&') => Some(&text[start..end]),
                Some('`') => Some(&text[..start]),
                Some('\'') => Some(&text[end..]),
                _ => None,
            }
        };
        match part {
            Some(part) => {
                out.push_str(part);
                chars.next();
            }
            None => out.push(c),
        }
    }
    out
}

/// `renameGradle`: sets the mod's id, name and group in gradle.properties.
pub fn rename_gradle(props: &str, id: &str, name: &str) -> String {
    let group = format!("com.example.{id}");
    let name = name.replace(['\r', '\n'], " ");
    let sets = [("mod_id", id), ("mod_name", name.as_str()), ("archives_base_name", id), ("maven_group", &group), ("mod_group_id", &group), ("group", &group)];
    let mut out = props.to_string();
    for (key, value) in sets {
        if let Some((start, end)) = setting(&out, key) {
            let new = replacement(&format!("{key}={value}"), &out, start, end);
            out.replace_range(start..end, &new);
        }
    }
    out
}

/// `String(v)`; a missing member is "undefined".
fn said(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(a)) => a.iter().map(|i| if *i == Value::Null { String::new() } else { said(Some(i)) }).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
        Some(other) => normal(other).write(),
    }
}

/// `String(v ?? "")`.
fn given(input: &Value, key: &str) -> String {
    input.get(key).filter(|v| **v != Value::Null).map_or_else(String::new, |v| said(Some(v)))
}

/// Node's `path.join`: the parts with this system's separator, `.` and `..` resolved.
fn join(parts: &[&str]) -> String {
    let separator = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    let all = parts.iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join("/");
    let root = all.chars().take_while(|c| separator(*c)).count();
    let mut kept: Vec<&str> = Vec::new();
    for part in all.split(separator) {
        match part {
            "" | "." => {}
            ".." if kept.last().is_some_and(|l| *l != ".." && !l.ends_with(':')) => {
                kept.pop();
            }
            ".." if root > 0 => {}
            other => kept.push(other),
        }
    }
    // Two leading separators name a share on Windows.
    let lead = if cfg!(windows) && root >= 2 { 2 } else { root.min(1) };
    let out = format!("{}{}", MAIN_SEPARATOR_STR.repeat(lead), kept.join(MAIN_SEPARATOR_STR));
    if out.is_empty() { ".".to_string() } else { out }
}

/// Node's `path.basename`.
fn basename(dir: &str) -> &str {
    let separator = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    dir.trim_end_matches(separator).rsplit(separator).next().unwrap_or("")
}

fn exists(path: &str) -> bool {
    Path::new(path).exists()
}

/// The names in a folder, in the order of their bytes (as Node reads one).
fn names(dir: &str) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(dir).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    out.sort();
    out
}

/// `mod_new`'s line on the approval card.
pub fn new_preview(input: &Value) -> String {
    format!("Make a {} project \"{}\" in {}.", said(input.get("kind")), said(input.get("name")), said(input.get("folder")))
}

/// `mod_build`'s command on the approval card.
pub fn build_command(input: &Value) -> String {
    format!("build {}", said(input.get("folder")))
}

fn write(path: &str, contents: &str) -> Result<(), String> {
    fs::write(path, contents).map_err(|e| e.to_string())
}

/// `mod_new`.
pub fn mod_new(input: &Value, host: &mut dyn ModHost) -> Result<String, String> {
    let kind = said(input.get("kind"));
    let given_name = given(input, "name");
    let cut = js::head(js::trim(&given_name), 60);
    let name = if cut.is_empty() { "My Mod" } else { cut };
    let id = mod_id(name);
    // `path.isAbsolute`: a root is needed, so nothing is made relative to where the program runs.
    let folder = input.get("folder").and_then(Value::as_str).filter(|f| Path::new(f).has_root());
    let folder = folder.ok_or("folder is the full path of the parent folder.")?;
    let dir = join(&[folder, &id]);
    if exists(&dir) {
        return Err(format!("{dir} already exists."));
    }
    if kind == "bedrock" || kind == "roblox" {
        let files = if kind == "bedrock" { bedrock_files(name, &mut || host.uuid()) } else { roblox_files(name) };
        for (rel, contents) in &files {
            fs::create_dir_all(join(&[&dir, rel, ".."])).map_err(|e| e.to_string())?;
            write(&join(&[&dir, rel]), contents)?;
        }
        let product = if kind == "bedrock" { "an .mcaddon" } else { "an .rbxlx place" };
        return Ok(format!("Made {dir} ({} files). mod_build turns it into {product}.", files.len()));
    }
    let template = match kind.as_str() {
        "fabric" => FABRIC_TEMPLATE,
        "neoforge" => NEOFORGE_TEMPLATE,
        _ => return Err("kind is fabric, neoforge, bedrock or roblox.".to_string()),
    };
    let ran = host.run(&Start { program: "git", args: &["clone", "--depth", "1", template, &dir], cwd: None, env: &[], timeout_ms: 180_000 });
    if ran.code != 0 {
        return Err(format!("git clone failed: {}", js::tail(&ran.out, 1500)));
    }
    let read = |path: &str| fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|e| e.to_string());
    let props = join(&[&dir, "gradle.properties"]);
    if exists(&props) {
        write(&props, &rename_gradle(&read(&props)?, &id, name))?;
    }
    // Fabric keeps the id and name in fabric.mod.json; one that cannot be read is left as the template has it.
    let fabric = join(&[&dir, "src", "main", "resources", "fabric.mod.json"]);
    let parsed = if exists(&fabric) { read(&fabric).ok().and_then(|t| Value::parse(&t)) } else { None };
    if let Some(parsed) = parsed {
        let changed = match as_parsed(parsed) {
            Value::Obj(mut members) => {
                for (key, value) in [("id", id.as_str()), ("name", name)] {
                    match members.iter_mut().find(|m| m.0 == key) {
                        Some(member) => member.1 = text(value),
                        None => members.push((key.to_string(), text(value))),
                    }
                }
                Some(Value::Obj(members))
            }
            list @ Value::Arr(_) => Some(list),
            _ => None,
        };
        if let Some(changed) = changed {
            let mut out = String::new();
            pretty(&changed, 0, &mut out);
            out.push('\n');
            // As above: a failed write leaves the template's file.
            let _ = fs::write(&fabric, out);
        }
    }
    let from = if kind == "fabric" { "Fabric example mod" } else { "NeoForge MDK" };
    Ok(format!("Made {dir} from the official {from} (mod id {id} in gradle.properties; rename the Java package and the mod's class in src/main/java when needed). mod_build builds the jar (the first build downloads Minecraft and Gradle, a few minutes)."))
}

/// `mod_build`. `engines` is KesherAI's engines folder (`jdk/`, `rojo/`).
pub fn mod_build(input: &Value, engines: &str, host: &mut dyn ModHost) -> Result<String, String> {
    let dir = given(input, "folder");
    let kind = mod_kind_of(&dir).ok_or("That folder is not a Fabric, NeoForge, Bedrock or Roblox (Rojo) project.")?;
    let windows = host.windows();
    if kind == "bedrock" {
        let out = join(&[&dir, &format!("{}.mcaddon", basename(&dir))]);
        let ran = if windows {
            let script = "Compress-Archive -Force -Path behavior_pack,resource_pack -DestinationPath out.zip; Move-Item -Force out.zip $env:KESHER_OUT";
            let args = ["-NoProfile", "-NonInteractive", "-Command", script];
            host.run(&Start { program: "powershell.exe", args: &args, cwd: Some(&dir), env: &[("KESHER_OUT", &out)], timeout_ms: 60_000 })
        } else {
            host.run(&Start { program: "zip", args: &["-qr", &out, "behavior_pack", "resource_pack"], cwd: Some(&dir), env: &[], timeout_ms: 60_000 })
        };
        return Ok(if ran.code == 0 { format!("Built {out}: open it to add it to Minecraft.") } else { format!("Packing failed:\n{}", js::tail(&ran.out, 3000)) });
    }
    if kind == "roblox" {
        let exe = ["rojo.exe", "rojo"].map(|f| join(&[engines, "rojo", f])).into_iter().find(|f| exists(f));
        let exe = exe.ok_or("Rojo is not installed in KesherAI's engines folder (engines/rojo).")?;
        let out = join(&[&dir, &format!("{}.rbxlx", basename(&dir))]);
        let ran = host.run(&Start { program: &exe, args: &["build", "-o", &out], cwd: Some(&dir), env: &[], timeout_ms: 120_000 });
        return Ok(if ran.code == 0 { format!("Built {out}: open it in Roblox Studio.") } else { format!("rojo build failed:\n{}", js::tail(&ran.out, 4000)) });
    }
    let jdk = join(&[engines, "jdk"]);
    let own = names(&jdk).into_iter().find(|d| {
        let lower = d.to_ascii_lowercase();
        (lower.starts_with("jdk21") || lower.starts_with("jdk-21")) && exists(&join(&[&jdk, d, "bin"]))
    });
    let java = own.map(|d| join(&[&jdk, &d])).or_else(|| host.java_home()).filter(|j| !j.is_empty());
    let java = java.ok_or("Java 21 is missing (KesherAI keeps one in engines/jdk).")?;
    let gradlew = join(&[&dir, if windows { "gradlew.bat" } else { "gradlew" }]);
    if !exists(&gradlew) {
        return Err("The project has no Gradle wrapper (gradlew).".to_string());
    }
    let ran = host.run(&Start { program: &gradlew, args: &["build", "--console=plain"], cwd: Some(&dir), env: &[("JAVA_HOME", &java)], timeout_ms: 20 * 60_000 });
    let libs = join(&[&dir, "build", "libs"]);
    let jars: Vec<String> = names(&libs).into_iter().filter(|f| f.ends_with(".jar")).map(|f| join(&[&libs, &f])).collect();
    Ok(if ran.code == 0 {
        let jars = if jars.is_empty() { "(no jar found)".to_string() } else { jars.join(", ") };
        let loader = if kind == "fabric" { "Fabric" } else { "NeoForge" };
        format!("Built: {jars}. Put the jar in the mods folder of a {loader} Minecraft install.")
    } else {
        format!("The build failed:\n{}", js::tail(&ran.out, 6000))
    })
}
