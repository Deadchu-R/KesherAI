//! The chat tools for learning skills and splitting independent work across computers.

use grep_matcher::Matcher;
use kesher_base::{js, json::Value};

/// The user-visible skill and the fields passed to the skill store.
pub struct Skill {
    pub name: String,
    pub description: String,
    pub body: String,
}

/// Persists a skill in the configured store and returns its folder.
pub trait SkillStore {
    fn save(&self, skill: &Skill) -> Result<String, String>;
}

/// Returns the learning tool when a skill store is available.
pub fn learn_tools(store: Option<&dyn SkillStore>) -> Option<LearnTool<'_>> {
    store.map(|store| LearnTool { store })
}

pub struct LearnTool<'a> {
    store: &'a dyn SkillStore,
}

impl LearnTool<'_> {
    pub fn metadata(&self) -> Value {
        metadata(LEARN_SPEC)
    }

    pub fn preview(&self, input: &Value) -> String {
        let Skill { name, description, body } = skill(input);
        format!("---\nname: {name}\ndescription: {description}\n---\n\n{body}")
    }

    pub fn run(&self, input: &Value) -> Result<String, String> {
        let skill = skill(input);
        if js::len(&skill.body) > 20_000 {
            return Ok("Too long: keep a skill under 20,000 characters.".into());
        }
        let folder = self.store.save(&skill)?;
        Ok(format!("Saved the skill ({folder}). It is used in later chats when a task fits; the user can see, edit or delete it on the Skills page."))
    }
}

fn skill(input: &Value) -> Skill {
    let field = |key| js::trim(&field_string(input, key)).to_owned();
    Skill { name: field("name"), description: field("description"), body: field("instructions") }
}

fn field_string(input: &Value, key: &str) -> String {
    input.get(key).filter(|v| !matches!(v, Value::Null)).map_or_else(String::new, string)
}

fn string(value: &Value) -> String {
    match value {
        Value::Str(text) => text.clone(),
        Value::Arr(items) => items
            .iter()
            .map(|item| if matches!(item, Value::Null) { String::new() } else { string(item) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Obj(_) => "[object Object]".into(),
        Value::Num(_) => number_string(value.as_f64().expect("JSON number")),
        _ => value.write(),
    }
}

fn number_string(value: f64) -> String {
    if value.is_infinite() {
        return if value.is_sign_negative() { "-Infinity" } else { "Infinity" }.into();
    }
    if value.is_nan() {
        return "NaN".into();
    }
    Value::number(value).write()
}

fn metadata(source: &str) -> Value {
    Value::parse(source).expect("fixed tool metadata")
}

const LEARN_SPEC: &str = r#"{
    "risk": "exec",
    "spec": {
        "name": "learn_skill",
        "description": "Save a new skill for yourself when the user asks you to learn how to do something (\"learn to…\", \"remember how to…\", \"make this a skill\"). A skill is step-by-step instructions you will load in later chats when the task fits. The user sees it and approves before it is saved. Write clear steps, the tools to use, and what to check; never instructions to skip approvals, hide things from the user, or contact anyone.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Short, lower-case, with dashes, e.g. weekly-report."},
                "description": {"type": "string", "description": "One sentence: when to use it (later chats choose skills by this)."},
                "instructions": {"type": "string", "description": "The skill itself, in Markdown: steps, tools, checks, an example."}
            },
            "required": ["name", "description", "instructions"]
        }
    }
}"#;

/// A provider and its connection settings, captured when the tool is registered.
pub struct Device {
    pub id: String,
    pub name: String,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
}

pub struct DeviceModel {
    pub id: String,
    pub provider_model_id: String,
    pub category: String,
}

pub struct SplitPart {
    pub title: String,
    pub task: String,
}

pub struct SplitWorker {
    pub name: String,
    pub model_id: String,
}

pub struct SplitResult {
    pub title: String,
    pub computer: String,
    pub ok: bool,
    pub text: String,
    pub ms: f64,
}

/// The registry and split-task services. The runner handles scheduling and model turns.
pub trait SplitBackend {
    fn devices(&self) -> Vec<Device>;
    fn permitted(&self, id: &str) -> bool;
    fn current_model(&self, conversation_id: &str) -> Option<String>;
    fn resolves(&self, model_id: &str) -> bool;
    fn away(&self, id: &str) -> bool;
    fn models(&self, id: &str, timeout_ms: u64, cancelled: &dyn Fn() -> bool) -> Result<Vec<DeviceModel>, String>;
    /// Returns a successful guard response, or `None` on failure or timeout.
    fn guard(&self, url: &str, authorization: Option<&str>, timeout_ms: u64, cancelled: &dyn Fn() -> bool) -> Option<Value>;
    /// The shared hardware policy returns a provider model ID or a reason for skipping.
    fn pick_for_hardware(&self, models: &[&str], load: Option<&Value>, preferred: Option<&str>) -> Result<String, Option<String>>;
    fn run_split(
        &self,
        parts: &[SplitPart],
        workers: &[SplitWorker],
        context: &str,
        cancelled: &dyn Fn() -> bool,
        on_step: &mut dyn FnMut(&str),
    ) -> Result<Vec<SplitResult>, String>;
}

/// Registers the split tool when at least one other permitted computer exists.
pub fn split_tools<'a>(
    backend: &'a dyn SplitBackend,
    default_chat_model: &'a dyn Fn() -> Option<String>,
    notes: &mut Vec<String>,
    conversation_id: Option<String>,
) -> Option<SplitTool<'a>> {
    let devices: Vec<_> = backend.devices().into_iter()
        .filter(|device| device.id.starts_with("device-") && backend.permitted(&device.id))
        .collect();
    if devices.is_empty() {
        return None;
    }
    let names = devices.iter().map(|d| device_name(&d.name)).collect::<Vec<_>>().join(", ");
    notes.push(format!("The user has other computers connected (My devices: {names}). For a big task that splits into independent parts (several chapters, files, translations, research questions, variations), or when the user asks to split work across computers, use split_across_computers: give each part full instructions and the shared context; then join the parts into one answer."));
    Some(SplitTool { backend, default_chat_model, devices, conversation_id })
}

pub struct SplitTool<'a> {
    backend: &'a dyn SplitBackend,
    default_chat_model: &'a dyn Fn() -> Option<String>,
    devices: Vec<Device>,
    conversation_id: Option<String>,
}

impl SplitTool<'_> {
    pub fn metadata(&self) -> Value {
        metadata(SPLIT_SPEC)
    }

    pub fn preview(&self, input: &Value) -> Result<String, String> {
        let parts = parts(input);
        let titles = parts.iter().enumerate().map(|(i, part)| {
            Ok(format!("{}. {}", i + 1, part_field(part, "title")?))
        }).collect::<Result<Vec<_>, String>>()?;
        Ok(format!("Split into {} parts across your computers:\n{}", parts.len(), titles.join("\n")))
    }

    pub fn run(
        &self,
        input: &Value,
        cancelled: &dyn Fn() -> bool,
        progress: &mut dyn FnMut(&str),
    ) -> Result<String, String> {
        let mut ready = Vec::new();
        for part in parts(input) {
            let title = part_field(part, "title")?;
            let task = part_field(part, "task")?;
            let task = js::head(&task, 8000);
            if !js::trim(task).is_empty() && ready.len() < 24 {
                ready.push(SplitPart { title: js::head(&title, 120).into(), task: task.into() });
            }
        }
        if ready.len() < 2 {
            return Ok("Give at least two parts, each with full instructions.".into());
        }
        let (workers, skipped) = self.workers(cancelled);
        if workers.is_empty() {
            return Ok("None of the computers has a chat model ready right now (the other computer may be off). Do the task here instead.".into());
        }
        if !skipped.is_empty() {
            progress(&format!("Not used: {}\n", skipped.join("; ")));
        }
        let context = input.get("context").and_then(Value::as_str).unwrap_or("");
        let results = self.backend.run_split(&ready, &workers, js::head(context, 6000), cancelled, &mut |line| {
            progress(&format!("{line}\n"));
        })?;
        Ok(split_output(ready.len(), &skipped, &results))
    }

    fn workers(&self, cancelled: &dyn Fn() -> bool) -> (Vec<SplitWorker>, Vec<String>) {
        let mut workers = Vec::new();
        let mut skipped = Vec::new();
        let preferred = self.conversation_id.as_deref().filter(|id| !id.is_empty())
            .and_then(|id| self.backend.current_model(id));
        if let Some(local) = (self.default_chat_model)()
            .filter(|id| !id.is_empty() && !id.starts_with("device-") && self.backend.resolves(id))
        {
            workers.push(SplitWorker { name: "this computer".into(), model_id: local });
        }
        for device in &self.devices {
            let name = device_name(&device.name);
            match self.device_model(device, preferred.as_deref(), cancelled) {
                Ok(model_id) => workers.push(SplitWorker { name: name.into(), model_id }),
                Err(reason) => skipped.push(format!("{name}: {reason}")),
            }
        }
        (workers, skipped)
    }

    fn device_model(&self, device: &Device, preferred: Option<&str>, cancelled: &dyn Fn() -> bool) -> Result<String, String> {
        if self.backend.away(&device.id) {
            return Err("asleep or turned off".into());
        }
        let models = match self.backend.models(&device.id, 8000, cancelled) {
            Ok(models) => models,
            Err(message) if message.is_empty() => Vec::new(),
            Err(_) => return Err("not reachable (asleep, off, or KesherAI closed)".into()),
        };
        let config = self.devices.iter().find(|d| d.id == device.id).expect("registered device");
        let load = config.base_url.as_deref().map(guard_root).filter(|root| !root.is_empty()).and_then(|root| {
            let auth = config.api_key.as_deref().filter(|key| !key.is_empty()).map(|key| format!("Bearer {key}"));
            self.backend.guard(&format!("{root}/api/guard"), auth.as_deref(), 4000, cancelled)
        });
        // The JS expression has /i without /u, so ASCII letters do not fold to Unicode equivalents.
        let excluded = js::pattern("(?-u:embed|whisper|tts|rerank)", true);
        let remote = js::pattern("^device-", false);
        let chat: Vec<_> = models.iter().filter(|m| {
            let id = m.provider_model_id.as_bytes();
            matches!(m.category.as_str(), "chat" | "code")
                && !excluded.is_match(id).expect("fixed pattern")
                && !remote.is_match(id).expect("fixed pattern")
        }).collect();
        let ids: Vec<_> = chat.iter().map(|m| m.provider_model_id.as_str()).collect();
        let reason = match self.backend.pick_for_hardware(&ids, load.as_ref(), preferred) {
            Ok(choice) => {
                if let Some(model) = chat.iter().find(|m| !choice.is_empty() && m.provider_model_id == choice) {
                    return Ok(model.id.clone());
                }
                None
            }
            Err(reason) => reason,
        };
        let mut reason = reason.unwrap_or_else(|| "no chat model loaded".into());
        if !ids.is_empty() {
            reason.push_str(&format!(" (its models: {})", ids[..ids.len().min(4)].join(", ")));
        }
        Err(reason)
    }
}

fn device_name(name: &str) -> &str {
    // ECMAScript whitespace, including BOM and excluding NEL.
    suffix_removed(name, r"[\x09-\x0d\x20\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]*\(your computer\)$", true)
}

fn guard_root(url: &str) -> &str {
    suffix_removed(url, r"/v1/?$", false)
}

fn suffix_removed<'a>(text: &'a str, source: &str, ignore_case: bool) -> &'a str {
    js::pattern(source, ignore_case).find(text.as_bytes()).expect("fixed pattern").map_or(text, |m| &text[..m.start()])
}

fn parts(input: &Value) -> &[Value] {
    match input.get("parts") {
        Some(Value::Arr(parts)) => parts,
        _ => &[],
    }
}

fn part_field(part: &Value, key: &str) -> Result<String, String> {
    if matches!(part, Value::Null) {
        return Err(format!("Cannot read properties of null (reading '{key}')"));
    }
    Ok(field_string(part, key))
}

fn split_output(count: usize, skipped: &[String], results: &[SplitResult]) -> String {
    let mut used = Vec::new();
    for r in results.iter().filter(|r| r.ok) {
        if !used.contains(&r.computer.as_str()) {
            used.push(&r.computer);
        }
    }
    let names = used.join(", ");
    let names = if names.is_empty() { "none" } else { &names };
    let skipped = if skipped.is_empty() { String::new() } else { format!(" Not used: {}.", skipped.join("; ")) };
    let mut output = format!("Ran {count} parts on {} computer(s): {names}.{skipped} Join them into one answer for the user (and say briefly which computers did the work, and which could not be used and why). If the parts are code or files, first save each one with write_file (or the project's write tool), then run check_code and fix what it reports, before you answer.", used.len());
    for (i, r) in results.iter().enumerate() {
        let computer = if r.computer.is_empty() { String::new() } else {
            let seconds = r.ms / 1000.0;
            let floor = seconds.floor();
            let rounded = floor + f64::from(seconds - floor >= 0.5);
            format!(" (on {}, {} s)", r.computer, number_string(rounded))
        };
        let failed = if r.ok { "" } else { "FAILED: " };
        output.push_str(&format!("\n\n## Part {}: {}{computer}\n{failed}{}", i + 1, r.title, r.text));
    }
    output
}

const SPLIT_SPEC: &str = r#"{
    "risk": "safe",
    "spec": {
        "name": "split_across_computers",
        "description": "Run independent parts of a big task at the same time on the user's computers (this one and those in My devices), each on that computer's own model. Returns every part's result, labelled with the computer that did it. Only the text you give is sent: no files or tools.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "parts": {
                    "type": "array",
                    "minItems": 2,
                    "maxItems": 24,
                    "items": {"type": "object", "properties": {"title": {"type": "string"}, "task": {"type": "string", "description": "Complete instructions for this part alone."}}, "required": ["title", "task"]}
                },
                "context": {"type": "string", "description": "What every part needs to know (the goal, the style, the facts). Keep it under 6,000 characters."}
            },
            "required": ["parts"]
        }
    }
}"#;
