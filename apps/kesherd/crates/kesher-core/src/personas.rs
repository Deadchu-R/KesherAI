//! SD2.4: saved assistants and their import from other apps (`personas.ts`, `persona-import.ts`). Library only.
//! Personas are the TypeScript's objects as JSON values, so members this version does not know stay.

use std::fs;
use std::path::{Path, PathBuf};

use crate::agent_files::name_order;
use crate::engines::js::{as_parsed, truthy};
use crate::json::Value;
use crate::net::url::Url;
use kesher_base::js;
use kesher_base::owned::FileLock;

/// Ready-made personas, as `PERSONA_TEMPLATES` (a JSON list).
pub const PERSONA_TEMPLATES: &str = include_str!("persona_templates.json");

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn is_object(v: &Value) -> bool {
    matches!(v, Value::Obj(_) | Value::Arr(_))
}

/// A string member, trimmed; empty for anything else.
fn text(v: Option<&Value>) -> &str {
    v.and_then(Value::as_str).map_or("", js::trim)
}

/// `cleanParams`: the valid sampling settings `{temperature?, topP?, stop?}`, `None` when there is none.
pub fn clean_params(p: Option<&Value>) -> Option<Value> {
    let p = p?;
    let num = |key: &str, max: f64| p.get(key).and_then(Value::as_f64).filter(|x| (0.0..=max).contains(x));
    let mut out = Vec::new();
    out.extend(num("temperature", 2.0).map(|x| ("temperature", Value::number(x))));
    out.extend(num("topP", 1.0).map(|x| ("topP", Value::number(x))));
    let stop: Vec<Value> = list(p.get("stop")).iter().filter(|x| x.as_str().is_some_and(|s| !s.is_empty() && js::len(s) <= 40)).take(4).cloned().collect();
    if !stop.is_empty() {
        out.push(("stop", Value::Arr(stop)));
    }
    (!out.is_empty()).then(|| obj(out))
}

/// Percent-encodes what `URL` encodes in one part: spaces, controls, non-ASCII and `set`.
fn encoded(part: &str, set: &str) -> String {
    let mut out = String::new();
    for b in part.bytes() {
        if b > b' ' && b < 0x7f && !set.contains(char::from(b)) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `new URL(link).href` and `.hostname` for an http(s) link. Stricter than `URL`: [`Url`] refuses a user name, a host
/// that is encoded or not ASCII, a backslash before the path and a missing `//`.
fn web_link(link: &str) -> Option<(String, String)> {
    let link: String = js::trim(link).trim_matches(|c: char| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let after = link.find("://")? + 3;
    let end = link[after..].find(['/', '?', '#', '\\']).map_or(link.len(), |i| after + i);
    let (head, rest) = link.split_at(end);
    let address = Url::parse(head)?;
    let (rest, fragment) = rest.split_once('#').map_or((rest, None), |(r, f)| (r, Some(f)));
    let (path, query) = rest.split_once('?').map_or((rest, None), |(p, q)| (p, Some(q)));
    let path = path.replace('\\', "/");
    let parts: Vec<&str> = path.split('/').skip(1).collect();
    let mut kept: Vec<String> = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        let dot = part.to_ascii_lowercase().replace("%2e", ".");
        if dot == ".." {
            kept.pop();
        }
        if dot != ".." && dot != "." {
            kept.push(encoded(part, "\"<>`{}"));
        } else if i + 1 == parts.len() {
            kept.push(String::new());
        }
    }
    let mut href = address.href();
    href.push_str(&kept.join("/"));
    if let Some(query) = query {
        href.push('?');
        href.push_str(&encoded(query, "\"<>'"));
    }
    if let Some(fragment) = fragment {
        href.push('#');
        href.push_str(&encoded(fragment, "\"<>`"));
    }
    Some((href, address.host))
}

/// `cleanSources`: only http(s) links, no repeats, at most 8, as `{title, url}`.
pub fn clean_sources(input: Option<&Value>) -> Vec<Value> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for x in list(input) {
        let Some((href, host)) = x.get("url").and_then(Value::as_str).and_then(web_link) else { continue };
        if seen.contains(&href) {
            continue;
        }
        let title = text(x.get("title"));
        let title = js::head(if title.is_empty() { &host } else { title }, 120).to_string();
        out.push(obj(vec![("title", Value::Str(title)), ("url", Value::text(js::head(&href, 500)))]));
        seen.push(href);
        if out.len() >= 8 {
            break;
        }
    }
    out
}

/// `personaPrompt`: the system-prompt part for a persona.
pub fn persona_prompt(p: &Value) -> String {
    let member = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or("");
    let mut lines = vec![
        format!("You are \"{}\", a persona the user set up. Follow these instructions in this chat (they come before your usual style, but never before safety or the user's direct requests):", member("name")),
        member("instructions").to_string(),
    ];
    let knowledge = member("knowledge");
    if !knowledge.is_empty() {
        lines.push(format!("When a question may be answered by the \"{knowledge}\" knowledge base, call search_knowledge with base \"{knowledge}\" first and cite the sources."));
    }
    lines.join("\n")
}

/// `JSON.stringify(value, null, 2)`.
pub(crate) fn indented(value: &Value, depth: usize, out: &mut String) {
    let (open, close, items): (char, char, Vec<(Option<&str>, &Value)>) = match value {
        Value::Arr(a) => ('[', ']', a.iter().map(|v| (None, v)).collect()),
        Value::Obj(m) => ('{', '}', m.iter().map(|(k, v)| (Some(k.as_str()), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    let empty = items.is_empty();
    for (i, (key, item)) in items.into_iter().enumerate() {
        out.push_str(if i == 0 { "\n" } else { ",\n" });
        out.push_str(&"  ".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key).write());
            out.push_str(": ");
        }
        indented(item, depth + 1, out);
    }
    if !empty {
        out.push('\n');
        out.push_str(&"  ".repeat(depth));
    }
    out.push(close);
}

/// The file's entries; none for no file or a damaged one.
fn read_entries(file: &Path) -> Vec<Value> {
    let parsed = fs::read(file).ok().and_then(|b| Value::parse(&String::from_utf8_lossy(&b)));
    match parsed.map(as_parsed) {
        Some(Value::Arr(entries)) => entries,
        _ => Vec::new(),
    }
}

fn usable(entries: &[Value]) -> Vec<Value> {
    entries.iter().filter(|p| p.get("id").is_some_and(truthy) && p.get("name").is_some_and(truthy)).cloned().collect()
}

fn id_of(p: &Value) -> Option<&str> {
    p.get("id").and_then(Value::as_str)
}

/// The personas file. Each change takes the file's lock and starts from the file as it is.
pub struct Personas {
    file: PathBuf,
    loaded: Option<Vec<Value>>,
}

impl Personas {
    /// `file`: personas.json in KesherAI's data folder.
    pub fn new(file: PathBuf) -> Personas {
        Personas { file, loaded: None }
    }

    fn load(&mut self) -> &[Value] {
        let file = &self.file;
        self.loaded.get_or_insert_with(|| usable(&read_entries(file)))
    }

    /// `list`: all personas, by name.
    pub fn list(&mut self) -> Vec<Value> {
        // A final Hebrew letter sorts as the letter itself (the next code point) before it breaks a tie.
        let fold = |s: &str| {
            let base = |c| match c {
                '\u{5da}' | '\u{5dd}' | '\u{5df}' | '\u{5e3}' | '\u{5e5}' => char::from_u32(c as u32 + 1).unwrap_or(c),
                _ => c,
            };
            s.chars().map(base).collect::<String>()
        };
        let name = |p: &Value| p.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let mut out = self.load().to_vec();
        out.sort_by(|a, b| {
            let (a, b) = (name(a), name(b));
            name_order(&fold(&a), &fold(&b)).then_with(|| name_order(&a, &b))
        });
        out
    }

    /// `get`: one persona by id.
    pub fn get(&mut self, id: &str) -> Option<Value> {
        if id.is_empty() {
            return None;
        }
        self.load().iter().find(|p| id_of(p) == Some(id)).cloned()
    }

    fn change(&mut self, edit: impl FnOnce(Vec<Value>) -> Vec<Value>) -> Result<(), String> {
        let lock = FileLock::take(&self.file).ok_or("The personas file is busy.")?;
        let next = edit(read_entries(&self.file));
        let mut out = String::new();
        indented(&Value::Arr(next.clone()), 0, &mut out);
        if let Err(why) = lock.replace(out.as_bytes()) {
            self.loaded = None;
            return Err(why.to_string());
        }
        self.loaded = Some(usable(&next));
        Ok(())
    }

    /// `save`: creates or changes a persona. `new_id` and `now` (ISO 8601) are the host's.
    pub fn save(&mut self, input: &Value, new_id: &str, now: &str) -> Result<Value, String> {
        let old = text_of(input, "id").and_then(|id| self.get(id));
        let id = old.as_ref().and_then(|o| o.get("id")).filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| Value::text(new_id));
        let name = js::head(text(input.get("name")), 60).to_string();
        let instructions = js::head(text(input.get("instructions")), 20_000).to_string();
        if name.is_empty() || instructions.is_empty() {
            return Err("A persona needs a name and instructions.".to_string());
        }
        let mut p = vec![("id", id.clone()), ("name", Value::Str(name))];
        let icon: String = text(input.get("icon")).chars().take(2).collect();
        if !icon.is_empty() {
            p.push(("icon", Value::Str(icon)));
        }
        p.push(("instructions", Value::Str(instructions)));
        for key in ["modelId", "knowledge"] {
            let value = text(input.get(key));
            if !value.is_empty() {
                p.push((key, Value::text(value)));
            }
        }
        p.extend(clean_params(input.get("params")).map(|v| ("params", v)));
        let starters: Vec<Value> = list(input.get("starters")).iter().map(|x| text(Some(x))).filter(|x| !x.is_empty()).take(6).map(|x| Value::text(js::head(x, 300))).collect();
        if !starters.is_empty() {
            p.push(("starters", Value::Arr(starters)));
        }
        let sources = clean_sources(input.get("sources"));
        if !sources.is_empty() {
            p.push(("sources", Value::Arr(sources)));
        }
        let when = text(input.get("agentWhen"));
        if !when.is_empty() {
            p.push(("agentWhen", Value::text(js::head(when, 500))));
            if input.get("agentWrite") == Some(&Value::Bool(true)) {
                p.push(("agentWrite", Value::Bool(true)));
            }
        }
        p.push(("updatedAt", Value::text(now)));
        let p = obj(p);
        let saved = p.clone();
        self.change(move |mut entries| {
            if entries.iter().any(|x| x.get("id") == Some(&id)) {
                entries.iter_mut().filter(|x| x.get("id") == Some(&id)).for_each(|x| x.clone_from(&saved));
            } else {
                entries.push(saved);
            }
            entries
        })?;
        Ok(p)
    }

    /// `remove`.
    pub fn remove(&mut self, id: &str) -> Result<(), String> {
        self.change(|mut entries| {
            entries.retain(|p| id_of(p) != Some(id));
            entries
        })
    }
}

fn text_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// One of `{name, instructions, params?}` with what else `extra` holds.
fn found(name: &str, instructions: &str, params: Option<Value>, extra: Vec<(&str, Value)>) -> Vec<(String, Value)> {
    let mut out = vec![("name", Value::text(js::head(name, 60))), ("instructions", Value::text(instructions))];
    out.extend(params.map(|p| ("params", p)));
    out.extend(extra);
    out.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

fn from_app(app: &str, members: Vec<(String, Value)>) -> Value {
    let mut out = vec![("app".to_string(), Value::text(app))];
    out.extend(members);
    Value::Obj(out)
}

fn preset(json: &Value) -> Option<Vec<(String, Value)>> {
    let fields = list(json.get("operation").and_then(|o| o.get("fields")));
    // The last of a repeated key counts.
    let field = |key: &str| fields.iter().rev().find(|f| text_of(f, "key") == Some(key)).and_then(|f| f.get("value"));
    let prompt = field("llm.prediction.systemPrompt").and_then(Value::as_str).map(js::trim).filter(|p| !p.is_empty())?;
    let name = text_of(json, "name")?;
    let mut settings = Vec::new();
    settings.extend(field("llm.prediction.temperature").map(|v| ("temperature", v.clone())));
    // LM Studio may keep a setting as `{ checked, value }`.
    let top = field("llm.prediction.topPSampling").and_then(|v| if matches!(v, Value::Obj(m) if m.iter().any(|(k, _)| k == "value")) { v.get("value") } else { Some(v) });
    settings.extend(top.map(|v| ("topP", v.clone())));
    settings.extend(field("llm.prediction.stopStrings").map(|v| ("stop", v.clone())));
    Some(found(name, prompt, clean_params(Some(&obj(settings))), Vec::new()))
}

/// `fromLmStudioPreset`: `None` with no system prompt.
pub fn from_lm_studio_preset(json: &Value) -> Option<Value> {
    preset(json).map(|p| from_app("LM Studio", p))
}

fn parsed(layer: Option<&str>) -> Option<Value> {
    layer.and_then(Value::parse).map(as_parsed)
}

/// `fromOllamaLayers`: a persona from a model's `system`, `params` and `messages` layers; `None` with no system prompt.
pub fn from_ollama_layers(name: &str, system: Option<&str>, params: Option<&str>, messages: Option<&str>) -> Option<Value> {
    let system = system.map(js::trim).filter(|s| !s.is_empty())?;
    let raw = parsed(params).unwrap_or(Value::Obj(Vec::new()));
    let mut settings = Vec::new();
    for (from, to) in [("temperature", "temperature"), ("top_p", "topP"), ("stop", "stop")] {
        settings.extend(raw.get(from).map(|v| (to, v.clone())));
    }
    let messages = parsed(messages);
    let messages = list(messages.as_ref());
    // One `null` among the examples and none of them is read.
    let starters: Vec<Value> = if messages.contains(&Value::Null) {
        Vec::new()
    } else {
        let said = |m: &Value| (text_of(m, "role") == Some("user")).then(|| text(m.get("content")).to_string()).filter(|c| !c.is_empty());
        messages.iter().filter_map(said).take(6).map(|c| Value::text(js::head(&c, 300))).collect()
    };
    let extra = if starters.is_empty() { Vec::new() } else { vec![("starters", Value::Arr(starters))] };
    Some(from_app("Ollama", found(name, system, clean_params(Some(&obj(settings))), extra)))
}

/// The entries of a folder, in the order of their names' bytes.
fn entries(dir: &Path) -> Vec<fs::DirEntry> {
    let mut out: Vec<_> = fs::read_dir(dir).map(|d| d.flatten().collect()).unwrap_or_default();
    out.sort_by_key(fs::DirEntry::file_name);
    out
}

fn read_text(file: &Path) -> Option<String> {
    fs::read(file).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
}

fn walk(models: &Path, dir: &Path, parts: &[String], out: &mut Vec<Value>) {
    for entry in entries(dir) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if parts.len() < 4 {
                let mut deeper = parts.to_vec();
                deeper.push(name);
                walk(models, &entry.path(), &deeper, out);
            }
            continue;
        }
        let Some(manifest) = read_text(&entry.path()).and_then(|t| Value::parse(&t)).map(as_parsed) else { continue };
        let layers = list(manifest.get("layers"));
        let blob = |kind: &str| {
            let media = format!("application/vnd.ollama.image.{kind}");
            let digest = layers.iter().find(|l| text_of(l, "mediaType") == Some(&media)).and_then(|l| text_of(l, "digest"))?;
            // A digest is a name in the blobs folder (`sha256:...`), never a way out of it.
            let plain = !digest.is_empty() && digest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_'));
            plain.then(|| read_text(&models.join("blobs").join(digest.replacen(':', "-", 1)))).flatten()
        };
        let Some(system) = blob("system").filter(|s| !s.is_empty()) else { continue };
        // manifests/registry.ollama.ai/library/<model>/<tag> is model:tag; other namespaces keep their prefix.
        let skip = if parts.get(1).is_some_and(|ns| ns == "library") { 2 } else { 1 };
        let model = parts.get(skip..).unwrap_or(&[]).join("/");
        let (params, messages) = (blob("params"), blob("messages"));
        out.extend(from_ollama_layers(&format!("{model}:{name}"), Some(&system), params.as_deref(), messages.as_deref()));
    }
}

/// `findPersonas`: LM Studio presets and Ollama Modelfiles under `home` (`ollama_models`: `OLLAMA_MODELS`). Read only.
pub fn find_personas(home: &Path, ollama_models: Option<&str>) -> Vec<Value> {
    let mut out = Vec::new();
    let presets = home.join(".lmstudio").join("config-presets");
    for entry in entries(&presets) {
        if entry.file_name().to_string_lossy().ends_with(".preset.json") {
            let json = read_text(&entry.path()).and_then(|t| Value::parse(&t)).map(as_parsed);
            out.extend(json.as_ref().and_then(from_lm_studio_preset));
        }
    }
    let models = ollama_models.map_or_else(|| home.join(".ollama").join("models"), PathBuf::from);
    walk(&models, &models.join("manifests"), &[], &mut out);
    out
}

/// `text.replace(/a|b/gi, with)`, the `$` patterns of `with` included.
fn replaced(text: &str, what: [&str; 2], with: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut out = String::new();
    let (mut at, mut done) = (0, 0);
    while at < text.len() {
        let Some(len) = what.iter().find(|w| lower.as_bytes()[at..].starts_with(w.as_bytes())).map(|w| w.len()) else {
            at += 1;
            continue;
        };
        out.push_str(&text[done..at]);
        let mut chars = with.chars().peekable();
        while let Some(c) = chars.next() {
            let part = if c != '$' {
                None
            } else {
                match chars.peek() {
                    Some('$') => Some("$"),
                    Some('&') => Some(&text[at..at + len]),
                    Some('`') => Some(&text[..at]),
                    Some('\'') => Some(&text[at + len..]),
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
        at += len;
        done = at;
    }
    out.push_str(&text[done..]);
    out
}

/// `characterCard`: a SillyTavern card as `{name, instructions, icon}`; `None` when the object is not a card.
pub fn character_card(o: &Value) -> Option<Value> {
    let spec = text_of(o, "spec").unwrap_or("");
    let under_data = matches!(spec, "chara_card_v2" | "chara_card_v3");
    let d = o.get("data").filter(|d| under_data && is_object(d)).unwrap_or(o);
    let first = |a: &str, b: &str| Some(text(d.get(a))).filter(|t| !t.is_empty()).unwrap_or_else(|| text(d.get(b))).to_string();
    let name = first("name", "char_name");
    let description = first("description", "char_persona");
    if name.is_empty() || (spec.is_empty() && ["first_mes", "char_greeting", "personality"].iter().all(|k| d.get(k).is_none())) {
        return None;
    }
    let (personality, system) = (text(d.get("personality")), text(d.get("system_prompt")));
    if description.is_empty() && personality.is_empty() && system.is_empty() {
        return None;
    }
    let scenario = first("scenario", "world_scenario");
    let examples = first("mes_example", "example_dialogue");
    let greeting = first("first_mes", "char_greeting");
    let section = |body: &str, lead: String| if body.is_empty() { String::new() } else { format!("{lead}{body}") };
    let parts = [
        system.to_string(),
        format!("You are {name}. Stay in character."),
        section(&description, format!("About {name}:\n")),
        section(personality, "Personality: ".to_string()),
        section(&scenario, "Scenario: ".to_string()),
        section(&examples, format!("Examples of how {name} talks:\n")),
        section(&greeting, "When the conversation starts (the user greets you or sends their first message), open in this spirit:\n".to_string()),
        text(d.get("post_history_instructions")).to_string(),
    ];
    let joined = parts.iter().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join("\n\n");
    let filled = replaced(&replaced(&joined, ["{{char}}", "<bot>"], &name), ["{{user}}", "<user>"], "the user");
    Some(obj(vec![("name", Value::text(js::head(&name, 60))), ("instructions", Value::text(js::head(&filled, 20_000))), ("icon", Value::text("\u{1f3ad}"))]))
}

/// `personasFromFile`: an exported file's personas and where they are from, as `{source, personas}`.
pub fn personas_from_file(json: &Value) -> Option<Value> {
    let objects: Vec<&Value> = match json {
        Value::Arr(a) => a.iter().filter(|x| matches!(x, Value::Obj(_))).collect(),
        Value::Obj(_) => vec![json],
        _ => Vec::new(),
    };
    let answer = |source: &str, personas: Vec<Value>| (!personas.is_empty()).then(|| obj(vec![("source", Value::text(source)), ("personas", Value::Arr(personas))]));
    let has = |outer: &str, inner: &str| objects.iter().any(|o| o.get(outer).and_then(|v| v.get(inner)).and_then(Value::as_str).is_some());
    let cards: Vec<Value> = objects.iter().filter_map(|o| character_card(o)).collect();
    if !cards.is_empty() {
        return answer("a character card", cards);
    }
    let presets: Vec<Value> = objects.iter().filter_map(|o| preset(o).map(Value::Obj)).collect();
    if !presets.is_empty() {
        return answer("LM Studio", presets);
    }
    let settings = |p: Option<&Value>, stop: bool| {
        let mut out = Vec::new();
        for (from, to) in [("temperature", "temperature"), ("top_p", "topP"), ("stop", "stop")] {
            if stop || from != "stop" {
                out.extend(p.and_then(|p| p.get(from)).map(|v| (to, v.clone())));
            }
        }
        clean_params(Some(&obj(out)))
    };
    if has("config", "systemRole") {
        let lobe = objects.iter().filter_map(|o| {
            let (config, meta) = (o.get("config"), o.get("meta"));
            let instructions = text(config.and_then(|c| c.get("systemRole")));
            if instructions.is_empty() {
                return None;
            }
            let title = text(meta.and_then(|m| m.get("title")));
            let name = [title, text(o.get("identifier")), "LobeHub agent"].into_iter().find(|n| !n.is_empty()).unwrap_or_default();
            let icon = text(meta.and_then(|m| m.get("avatar")));
            let icon = (!icon.is_empty() && icon.chars().count() <= 2).then(|| ("icon", Value::text(icon)));
            Some(Value::Obj(found(name, instructions, settings(config.and_then(|c| c.get("params")), false), icon.into_iter().collect())))
        });
        return answer("LobeHub", lobe.collect());
    }
    if has("params", "system") {
        let web = objects.iter().filter_map(|o| {
            let p = o.get("params");
            let instructions = text(p.and_then(|p| p.get("system")));
            if instructions.is_empty() {
                return None;
            }
            let name = [text(o.get("name")), text(o.get("id")), "Open WebUI model"].into_iter().find(|n| !n.is_empty()).unwrap_or_default();
            let prompts = list(o.get("meta").and_then(|m| m.get("suggestion_prompts")));
            let said = |s: &Value| text(if is_object(s) { s.get("content") } else { Some(s) }).to_string();
            let starters: Vec<Value> = prompts.iter().map(said).filter(|s| !s.is_empty()).take(6).map(Value::Str).collect();
            let extra = if starters.is_empty() { Vec::new() } else { vec![("starters", Value::Arr(starters))] };
            Some(Value::Obj(found(name, instructions, settings(p, true), extra)))
        });
        return answer("Open WebUI", web.collect());
    }
    None
}
