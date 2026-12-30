//! Material graph and UEFN tools. The caller supplies filesystem and plugin access.

use std::path::{Component, Path, PathBuf, MAIN_SEPARATOR as SEP, MAIN_SEPARATOR_STR};

use grep_matcher::Matcher;
use kesher_base::js::{head, pattern};
use kesher_base::json::Value;

pub const MATERIAL_GRAPH_NOTE: &str = "material_graph builds a node material graph from node operations (add, connect, set, delete, move, disconnect), checks it, and can export it as a Unity Shader Graph or an Unreal material command. A new graph starts with an Output node (Color -> BaseColor); call it again with the same name to change that graph.";
pub const VERSE_NOTE: &str = "UEFN/Verse: uefn_projects lists the user's UEFN projects; verse_file reads, lists and writes .verse files in a project's Content folder. A device is `my_device := class(creative_device):` with `OnBegin<override>()<suspends>:void=`, `using { /Fortnite.com/Devices }`, `using { /Verse.org/Simulation }`, `using { /UnrealEngine.com/Temporary/Diagnostics }`; four-space indents; failable calls in `if (...)` or `[]`; `@editable` fields for devices placed in the level. To turn a Blueprint into Verse, read it with unreal_read_graph first. The user builds in UEFN (Verse → Build Verse Code); never say it compiled.";

pub type ToolResult<T> = Result<T, String>;

/// The filesystem operations used by the tools, with Node-style paths and error messages.
pub trait ToolFiles {
    fn cwd(&self) -> &str;
    fn home(&self) -> &str;
    fn read(&mut self, path: &str) -> ToolResult<String>;
    fn mkdir(&mut self, path: &str) -> ToolResult<()>;
    /// Saves a whole text. The host must save safely (a temporary file, flushed, renamed over the old one), as
    /// `writeFileSafe` does for the material graph in TypeScript.
    fn write(&mut self, path: &str, text: &str, encoding: Option<&str>) -> ToolResult<()>;
    fn realpath(&mut self, path: &str) -> ToolResult<String>;
    fn names(&mut self, path: &str) -> ToolResult<Vec<String>>;
    fn entries(&mut self, path: &str) -> ToolResult<Vec<DirEntry>>;
    fn exists(&mut self, path: &str) -> bool;
}

pub struct DirEntry {
    pub name: String,
    pub is_directory: bool,
}

/// The editor plugin's graph operations, using the plugin's ordered JSON records.
pub trait MaterialDoc {
    fn starter_doc(&mut self, options: &Value) -> ToolResult<Value>;
    fn apply_material_ops(&mut self, doc: &Value, ops: &[Value]) -> ToolResult<Value>;
    fn validate_material_doc(&mut self, doc: &Value) -> ToolResult<Value>;
    fn export_shader_graph(&mut self, doc: &Value, options: &Value) -> ToolResult<Value>;
    fn unreal_material_command(&mut self, doc: &Value) -> ToolResult<Value>;
}

pub trait MaterialLoader {
    type Doc: MaterialDoc;

    fn import(&mut self, file_url: &str) -> ToolResult<Self::Doc>;
}

pub trait MaterialGraphHost: ToolFiles {
    type Doc: MaterialDoc;

    fn load(&mut self) -> ToolResult<Self::Doc>;
    fn unity_project(&mut self) -> Option<String>;
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.to_owned(), value)).collect())
}

fn array(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Arr(items)) => items.iter().map(|item| nullish_text(Some(item))).collect::<Vec<_>>().join(","),
        Some(Value::Str(text)) => text.clone(),
        Some(Value::Num(number)) => match number.parse::<f64>() {
            Ok(f64::INFINITY) => "Infinity".into(),
            Ok(f64::NEG_INFINITY) => "-Infinity".into(),
            Ok(number) => Value::number(number).write(),
            Err(_) => "NaN".into(),
        },
        Some(value) => value.write(),
    }
}

fn nullish_text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        _ => string(value),
    }
}

fn is(value: &Value, key: &str, expected: &str) -> bool {
    value.get(key).and_then(Value::as_str) == Some(expected)
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Num(text) => text.parse::<f64>().is_ok_and(|number| number != 0.0 && !number.is_nan()),
        Value::Str(text) => !text.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

fn json_index(key: &str) -> u32 {
    key.parse::<u32>().ok().filter(|index| index.to_string() == key).unwrap_or(u32::MAX)
}

// JSON.parse keeps the last value for a repeated key. JSON.stringify writes index keys first.
fn parsed_graph(value: Value) -> Value {
    match value {
        Value::Obj(members) => {
            let mut positions = std::collections::HashMap::new();
            let mut ordered: Vec<(String, Value)> = Vec::new();
            for (key, value) in members {
                let value = parsed_graph(value);
                let next = ordered.len();
                let position = *positions.entry(key.clone()).or_insert(next);
                if position == next {
                    ordered.push((key, value));
                } else {
                    ordered[position].1 = value;
                }
            }
            ordered.sort_by_key(|(key, _)| json_index(key));
            Value::Obj(ordered)
        }
        Value::Arr(items) => Value::Arr(items.into_iter().map(parsed_graph).collect()),
        Value::Num(ref number) if number.parse::<f64>().is_ok_and(f64::is_finite) => Value::Num(string(Some(&value))),
        _ => value,
    }
}

/// A file name cleaned with JavaScript's ASCII `\w` and device-name checks.
pub fn graph_name(value: Option<&Value>) -> String {
    let invalid = pattern(r"(?-u:[^\w-]+)", false);
    let text = nullish_text(value);
    let mut name = Vec::new();
    invalid.replace(text.as_bytes(), &mut name, |_, _| true).expect("fixed pattern");
    name.truncate(60);
    let mut name = String::from_utf8(name).expect("the name contains only ASCII");
    if name.is_empty() {
        name = "Material".into();
    }
    if pattern(r"^(con|prn|aux|nul|com(?-u:\d)|lpt(?-u:\d))$", true)
        .is_match(name.as_bytes()).expect("fixed pattern")
    {
        name.push('_');
    }
    name
}

fn normalize(path: &str, trailing: bool) -> String {
    let mut out = PathBuf::new();
    for part in Path::new(path).components() {
        match part {
            Component::CurDir => (),
            Component::ParentDir => match out.components().next_back() {
                Some(Component::Normal(_)) => { out.pop(); }
                Some(Component::RootDir) => (),
                _ => out.push(".."),
            },
            _ => out.push(part.as_os_str()),
        }
    }
    let mut out = out.into_os_string().into_string().expect("paths originate as strings");
    if cfg!(windows) {
        out = out.replace('/', "\\");
    }
    if out.is_empty() {
        out.push('.');
    }
    if trailing && path.ends_with(is_separator) && !out.ends_with(SEP) {
        out.push(SEP);
    }
    out
}

fn is_separator(ch: char) -> bool {
    ch == SEP || (cfg!(windows) && ch == '/')
}

fn join(parts: &[&str]) -> String {
    let parts: Vec<_> = parts.iter().copied().filter(|part| !part.is_empty()).collect();
    normalize(&parts.join(MAIN_SEPARATOR_STR), true)
}

fn resolve(cwd: &str, path: &str) -> String {
    let path = Path::new(path);
    let path = Path::new(cwd).join(path);
    normalize(path.to_str().expect("paths originate as strings"), false)
}

/// Resolve a plugin module as a file URL before passing it to the loader.
pub fn load_material_doc<L: MaterialLoader>(loader: &mut L, cwd: &str, file: &str) -> ToolResult<L::Doc> {
    let mut path = resolve(cwd, file);
    if file.ends_with(is_separator) && !path.ends_with(SEP) {
        path.push(SEP);
    }
    if cfg!(windows) {
        path = path.replace('\\', "/");
    }
    let (prefix, path) = if cfg!(windows) && path.starts_with("//") {
        ("file:", path.as_str())
    } else if path.starts_with('/') {
        ("file://", path.as_str())
    } else {
        ("file:///", path.as_str())
    };
    let mut url = String::from(prefix);
    for byte in path.bytes() {
        match byte {
            0..=32 | b'"' | b'#' | b'%' | b'<' | b'>' | b'?' | b'\\' | b'`' | b'{' | b'}' | 127..=255 => {
                use std::fmt::Write;
                write!(url, "%{byte:02X}").expect("writing to a string");
            }
            _ => url.push(char::from(byte)),
        }
    }
    loader.import(&url)
}

const MATERIAL_SPEC: &str = r#"{"name":"material_graph","description":"Build or change a node material graph (PBR, like Unity Shader Graph) with node operations, check it, and optionally export it. The graph is kept under its name, so a later call with the same name continues it. Ops run in order; an added node's id (yours) can be used by later ops: add {cls, id, x, y, values, props}, connect {from, out, to, in}, set {node, pin|prop, value}, disconnect {to, in}, move {node, x, y}, delete {node}. Export \"unity\" writes Assets/KesherAI/Shaders/<name>.shadergraph into the Unity project in use; \"unreal\" returns the material command.","inputSchema":{"type":"object","properties":{"name":{"type":"string","description":"The graph's name (letters, digits, - and _)."},"ops":{"type":"array","items":{"type":"object","properties":{"op":{"type":"string","enum":["add","delete","move","connect","disconnect","set"]}},"required":["op"]}},"reset":{"type":"boolean","description":"Start the graph again from the starter (Output + Color)."},"export":{"type":"string","enum":["none","unity","unreal"]}},"required":["name"]}}"#;
const PROJECTS_SPEC: &str = r#"{"name":"uefn_projects","description":"The user's UEFN (Fortnite) projects and their Verse files.","inputSchema":{"type":"object","properties":{}}}"#;
const VERSE_SPEC: &str = r#"{"name":"verse_file","description":"Read or write a .verse file in a UEFN project's Content folder (action read or write; write takes the whole file). The user then builds in UEFN (Verse → Build Verse Code).","inputSchema":{"type":"object","properties":{"project":{"type":"string"},"file":{"type":"string","description":"e.g. my_device.verse"},"action":{"type":"string","enum":["read","write"]},"text":{"type":"string"}},"required":["project","file","action"]}}"#;

fn output(text: impl Into<String>) -> Value {
    object([("output", Value::text(text))])
}

fn refused(text: &str) -> Value {
    object([("output", Value::text(text)), ("isError", Value::Bool(true))])
}

fn issue_text(result: &Value) -> Vec<String> {
    array(result.get("issues")).iter().map(|issue| nullish_text(issue.get("en"))).collect()
}

fn export_problems(result: &Value) -> String {
    issue_text(result).into_iter().chain(array(result.get("unsupported")).iter().map(|item| {
        format!("{} {}: {}", string(item.get("cls")), string(item.get("id")), string(item.get("en")))
    })).take(8).collect::<Vec<_>>().join("; ")
}

fn length(doc: &Value, key: &str) -> ToolResult<String> {
    match doc.get(key) {
        Some(Value::Arr(items)) => Ok(items.len().to_string()),
        Some(Value::Str(text)) => Ok(kesher_base::js::len(text).to_string()),
        Some(Value::Null) => Err("Cannot read properties of null (reading 'length')".into()),
        None => Err("Cannot read properties of undefined (reading 'length')".into()),
        Some(value) => Ok(string(value.get("length"))),
    }
}

pub struct MaterialGraphTool<'a> {
    dir: &'a str,
}

pub fn material_graph_tool(dir: &str) -> MaterialGraphTool<'_> {
    MaterialGraphTool { dir }
}

impl MaterialGraphTool<'_> {
    pub fn metadata(&self) -> Value {
        metadata("write", MATERIAL_SPEC)
    }

    pub fn preview(&self, input: &Value) -> String {
        let name = graph_name(input.get("name"));
        if is(input, "export", "unity") {
            format!("Write Assets/KesherAI/Shaders/{name}.shadergraph into the Unity project in use.")
        } else {
            format!("Change the material graph \"{name}\" (kept in this chat's outputs).")
        }
    }

    pub fn run(&self, host: &mut impl MaterialGraphHost, input: &Value) -> ToolResult<Value> {
        let mut api = host.load()?;
        let name = graph_name(input.get("name"));
        let options = object([("name", Value::text(&name))]);
        let file = join(&[self.dir, &format!("{name}.material-graph.json")]);
        let saved = if input.get("reset") == Some(&Value::Bool(true)) { None } else { host.read(&file).ok() };
        let mut doc = match saved.as_deref().map(Value::parse) {
            Some(Some(doc)) if doc != Value::Null => parsed_graph(doc),
            Some(None) => return Err(if saved.as_deref().is_some_and(|text| text.trim_matches([' ', '\t', '\r', '\n']).is_empty()) {
                "Unexpected end of JSON input".into()
            } else {
                "Invalid material graph JSON".into()
            }),
            _ => api.starter_doc(&options)?,
        };
        let ops = array(input.get("ops"));
        let mut lines = Vec::new();
        if !ops.is_empty() {
            let result = api.apply_material_ops(&doc, &ops[..ops.len().min(200)])?;
            doc = result.get("doc").cloned().unwrap_or(Value::Null);
            let results = array(result.get("results"));
            let failed: Vec<_> = results.iter().filter(|item| item.get("ok") == Some(&Value::Bool(false))).collect();
            let mut line = format!("{} of {} operations applied.", results.len() - failed.len(), results.len());
            if !failed.is_empty() {
                let skipped = failed.iter().take(8).map(|item| {
                    format!("{}: {}", string(item.get("op")), string(item.get("error")))
                }).collect::<Vec<_>>().join("; ");
                line.push_str(&format!(" Skipped: {skipped}"));
            }
            lines.push(line);
        }
        host.mkdir(self.dir)?;
        host.write(&file, &doc.write(), Some("utf8"))?;
        let validation = api.validate_material_doc(&doc)?;
        let status = if validation.get("ok").is_some_and(truthy) { "No problems.".into() } else {
            format!("Problems: {}", issue_text(&validation).into_iter().take(8).collect::<Vec<_>>().join("; "))
        };
        lines.push(format!("Graph {name}: {} nodes, {} links. {status}", length(&doc, "nodes")?, length(&doc, "links")?));
        if is(input, "export", "unreal") {
            let result = api.unreal_material_command(&doc)?;
            if result.get("ok").is_some_and(truthy) {
                let command = Value::Obj(["command", "args"].into_iter().filter_map(|key| {
                    result.get(key).map(|value| (key.into(), value.clone()))
                }).collect());
                lines.push(format!("Unreal command (the plugin applies it): {}", head(&command.write(), 6000)));
            } else {
                lines.push(format!("Not exportable to Unreal: {}", export_problems(&result)));
            }
        } else if is(input, "export", "unity") {
            let project = host.unity_project();
            let result = api.export_shader_graph(&doc, &options)?;
            let Some(project) = project.filter(|project| !project.is_empty()) else {
                lines.push("No Unity project is in use, so nothing was written.".into());
                return Ok(output(lines.join("\n")));
            };
            let text = result.get("text").and_then(Value::as_str).unwrap_or("");
            if !result.get("ok").is_some_and(truthy) || text.is_empty() {
                lines.push(format!("Not exportable to Unity: {}", export_problems(&result)));
                return Ok(output(lines.join("\n")));
            }
            let root = resolve(host.cwd(), &project);
            let out = join(&[&root, "Assets", "KesherAI", "Shaders", &format!("{name}.shadergraph")]);
            if !out.starts_with(&format!("{root}{SEP}")) {
                return Ok(refused("The export path leaves the project; nothing was written."));
            }
            let parent = join(&[&out, ".."]);
            host.mkdir(&parent)?;
            let real = host.realpath(&parent)?;
            let real_root = host.realpath(&root)?;
            if !format!("{real}{SEP}").starts_with(&format!("{real_root}{SEP}")) {
                return Ok(refused("The export folder is a link that leaves the project; nothing was written."));
            }
            host.write(&out, text, Some("utf8"))?;
            lines.push(format!("Wrote Assets/KesherAI/Shaders/{name}.shadergraph (Unity imports it on focus)."));
        }
        Ok(output(lines.join("\n")))
    }
}

fn metadata(risk: &str, spec: &str) -> Value {
    object([("risk", Value::text(risk)), ("spec", Value::parse(spec).expect("fixed tool spec"))])
}

pub struct UefnProject {
    pub name: String,
    pub path: String,
    pub content: String,
}

pub fn uefn_projects(files: &mut impl ToolFiles, home: Option<&str>) -> Vec<UefnProject> {
    let root = join(&[home.unwrap_or_else(|| files.home()), "Documents", "Fortnite Projects"]);
    files.names(&root).unwrap_or_default().into_iter().filter_map(|name| {
        let path = join(&[&root, &name]);
        let content = join(&[&path, "Plugins", &name, "Content"]);
        files.exists(&content).then_some(UefnProject { name, path, content })
    }).collect()
}

#[derive(Clone, Copy)]
pub enum UefnTool<'a> {
    Projects(Option<&'a str>),
    Verse(Option<&'a str>),
}

pub fn uefn_tools(home: Option<&str>) -> [UefnTool<'_>; 2] {
    [UefnTool::Projects(home), UefnTool::Verse(home)]
}

fn walk(files: &mut impl ToolFiles, dir: &str, prefix: &str, depth: usize, verse: &mut Vec<String>) {
    if depth > 6 || verse.len() > 200 {
        return;
    }
    for entry in files.entries(dir).unwrap_or_default() {
        let relative = join(&[prefix, &entry.name]);
        if entry.is_directory {
            walk(files, &join(&[dir, &entry.name]), &relative, depth + 1, verse);
        } else if entry.name.ends_with(".verse") {
            verse.push(relative);
        }
    }
}

impl UefnTool<'_> {
    pub fn metadata(&self) -> Value {
        match self {
            Self::Projects(_) => metadata("read", PROJECTS_SPEC),
            Self::Verse(_) => metadata("write", VERSE_SPEC),
        }
    }

    pub fn preview(&self, input: &Value) -> Option<String> {
        if matches!(self, Self::Projects(_)) {
            return None;
        }
        let mut line = format!("{} {}/{}", string(input.get("action")), string(input.get("project")), string(input.get("file")));
        if is(input, "action", "write") {
            line.push('\n');
            line.push_str(head(&nullish_text(input.get("text")), 3000));
        }
        Some(line)
    }

    pub fn run(&self, files: &mut impl ToolFiles, input: &Value) -> ToolResult<Value> {
        match self {
            Self::Projects(home) => {
                let projects = uefn_projects(files, *home);
                if projects.is_empty() {
                    return Ok(output("No UEFN projects in Documents\\Fortnite Projects (UEFN makes them there)."));
                }
                let lines: Vec<_> = projects.into_iter().map(|project| {
                    let mut verse = Vec::new();
                    walk(files, &project.content, "", 0, &mut verse);
                    let list = if verse.is_empty() { "(no Verse files yet)".into() } else { verse.join(", ") };
                    format!("{}: {list}", project.name)
                }).collect();
                Ok(output(lines.join("\n")))
            }
            Self::Verse(home) => {
                let project = nullish_text(input.get("project"));
                let lower = project.to_lowercase();
                let project = uefn_projects(files, *home).into_iter().find(|entry| entry.name.to_lowercase() == lower)
                    .ok_or_else(|| format!("No UEFN project named {project} in Documents\\Fortnite Projects."))?;
                let file = nullish_text(input.get("file"));
                let full = join(&[&project.content, &file]);
                let base = resolve(files.cwd(), &project.content);
                let resolved = resolve(files.cwd(), &full);
                let (base, resolved) = if cfg!(windows) { (base.to_lowercase(), resolved.to_lowercase()) } else { (base, resolved) };
                let relative = resolved.strip_prefix(&format!("{}{SEP}", base.trim_end_matches(SEP)));
                let verse = pattern(r"(?-u:\.verse$)", true).is_match(full.as_bytes()).expect("fixed pattern");
                if relative.is_none_or(|path| path.starts_with("..")) || !verse {
                    return Err("Only .verse files inside the project's Content folder.".into());
                }
                if is(input, "action", "read") {
                    let text = files.read(&full).unwrap_or_else(|_| "(no such file)".into());
                    return Ok(output(head(&text, 20_000)));
                }
                files.mkdir(&join(&[&full, ".."]))?;
                files.write(&full, &nullish_text(input.get("text")), None)?;
                Ok(output(format!("Wrote {}. In UEFN: Verse → Build Verse Code, then place the device from CreativeDevices.", string(input.get("file")))))
            }
        }
    }
}
