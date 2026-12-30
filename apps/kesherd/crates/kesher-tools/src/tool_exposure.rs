//! Registry and approval state for connector tools.

use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};
use kesher_core::leak_guard::{self, Context};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

static ALWAYS_ASK: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^computer_", false));
static NEVER_EXPOSED: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"^(unity_script_eval|unity_command|unreal_python|godot_run_script)$", false));

/// Redacts the local details supplied by the host and other sensitive text.
pub fn hide_local_details(text: &str, context: &Context) -> String {
    leak_guard::redact(text, context).map_or_else(|_| "[hidden]".into(), |(text, _)| text)
}

/// Whether this tool needs approval for these arguments.
pub fn needs_owner_yes(tool: &Tool, args: &Value) -> bool {
    js::found(&ALWAYS_ASK, &tool.name)
        || matches!(tool.risk.as_str(), "write" | "exec")
        || tool.gate
        || tool.ask_first.is_some_and(|ask| ask(args))
}

/// The catalog metadata used by the connector.
#[derive(Clone)]
pub struct Tool {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
    pub risk: String,
    pub gate: bool,
    pub ask_first: Option<fn(&Value) -> bool>,
}

struct Area {
    id: &'static str,
    about: &'static str,
    pattern: RegexMatcher,
    changes_files: bool,
}

static AREAS: LazyLock<Vec<Area>> = LazyLock::new(|| {
    [
        ("design", "design boards, level layout and material graphs: read what the design canvas holds, arrange and check a level", r"^(design_|level_|material_graph$)", false),
        ("3d", "make a 3D model from a prompt or a picture, add bones, subdivide a mesh, move a mesh's origin (pivot), project its UVs (box, planar, cylindrical) or pack its UV islands, unwrap it along seams or relax its UVs, clean a mesh (merge corners, flip or recalculate normals, close holes, remove loose pieces), make LODs (lighter copies for a game), give surfaces a wall thickness (hollow a mesh, thicken a sheet), add collision shapes (box, sphere, capsule, convex hull; Unreal, Unity, Godot names)", r"^(make_3d|model_bones|model_subdivide|model_origin|model_uv|model_unwrap|model_clean|model_lod|model_collision|model_solidify)$", true),
        ("sound", "make music or a sound effect, speak a text, transcribe a recording, cut a range of a sound, write a piano roll or a drum pattern, convert it to and from a MIDI file, draw volume and pan curves over a WAV, automate a WAV's master volume, limiter ceiling, stereo width and chorus, put effects (limiter, chorus, compressor, reverb) on a WAV, move a recording a few milliseconds later or earlier to line it up", r"^(make_music|make_sound|speak_text|transcribe_audio|media_range|piano_roll|roll_midi|sound_automate|sound_master|sound_align|sound_effect)$", true),
        ("pictures", "make, edit, upscale or animate a picture; tileable PBR textures (and cleaning noise from them) and 2D game sprites", r"^(generate_image|edit_image|upscale_image|animate_picture|make_pbr_texture|make_ui_sprite|texture_denoise|style_image|heal_image|effect_image|liquify_image|export_image|refine_edge)$", true),
        ("video", "make a video clip from a prompt or a picture, change a video's speed with a ramp, remove a range and close the gap, lower the music under the voice, turn or flip a video, straighten and crop a video, put named chapters into a video, trim a video's start or end, move subtitle and title times along with a cut", r"^(generate_video|video_(speed_ramp|ripple_delete|duck_music|orient|crop|chapters|trim|retime))$", true),
        ("engines", "Unity, Unreal and Godot projects: create, inspect, build, blockout levels, import assets, check a project", r"^(unity_|unreal_|godot_|uefn_|game_(find|workspace|texture_audit)$|mod_(new|build)$)", true),
        ("remote", "the phone's live view of this computer: switch 'Faster capture' (GPU H.264) on or off and measure it (frame time, fps, CPU, GPU encode, kbps); and when the phone's own model (Gemini Nano) answers", r"^(remote_capture_|phone_model_)", false),
        ("computer", "look at this computer's screen and apps and act in them (click, type, keys, window controls): the owner says yes to every single call in KesherAI, and each app has its own safety tier (browsers view-only, terminals and code editors click-only)", r"^computer_", true),
        ("connectors", "read whether each online connector, Claude extension and Claude Code plugin installed here works, partly or not, and why", r"^connector_compat$", false),
        ("study", "flashcards, quizzes and study decks (read what is due, add a card)", r"^(study_|flashcards?_|quiz_|deck_)", false),
    ]
    .into_iter()
    .map(|(id, about, pattern, changes_files)| Area { id, about, pattern: js::pattern(pattern, false), changes_files })
    .collect()
});

fn area_of(name: &str) -> Option<&'static Area> {
    if js::found(&NEVER_EXPOSED, name) {
        return None;
    }
    AREAS.iter().find(|area| js::found(&area.pattern, name))
}

fn area_on(area: &Area, switches: &Value) -> bool {
    match switches.get(area.id) {
        Some(Value::Bool(on)) => *on,
        _ => !area.changes_files,
    }
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn set(view: &mut Value, key: &str, value: Value) {
    if let Value::Obj(fields) = view {
        if let Some((_, field)) = fields.iter_mut().find(|(field, _)| field == key) {
            *field = value;
        } else {
            fields.push((key.into(), value));
        }
    }
}

fn strings(value: Option<&Value>) -> impl Iterator<Item = &str> {
    match value {
        Some(Value::Arr(items)) => items.as_slice(),
        _ => &[],
    }
    .iter()
    .filter_map(Value::as_str)
}

fn one_line(text: &str, max: usize) -> String {
    let text = js::one_space(&text.replace(char::is_control, " "));
    js::head(js::trim(&text), max).into()
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(|v| {
            if matches!(v, Value::Null) { String::new() } else { js_string(v) }
        }).collect::<Vec<_>>().join(","),
        _ => value.write(),
    }
}

fn schema_fault(schema: &Value, args: &Value) -> Option<String> {
    let Value::Obj(fields) = args else {
        return Some("arguments must be a JSON object.".into());
    };
    if js::len(&args.write()) > 20_000 {
        return Some("arguments are too long (over 20000 characters).".into());
    }
    if let Some(missing) = strings(schema.get("required")).find(|key| args.get(key).is_none()) {
        return Some(format!("\"{missing}\" is required."));
    }
    for (key, value) in fields {
        let prop = schema.get("properties").and_then(|props| props.get(key));
        let Some(prop) = prop.filter(|prop| kesher_base::json::as_javascript(prop)) else {
            if schema.get("additionalProperties") == Some(&Value::Bool(false)) {
                return Some(format!("\"{key}\" is not an argument of this tool."));
            }
            continue;
        };
        let types = match prop.get("type") {
            Some(Value::Str(kind)) if !kind.is_empty() => vec![kind.as_str()],
            other => strings(other).collect(),
        };
        if !types.is_empty() && !types.iter().any(|kind| match *kind {
            "string" => matches!(value, Value::Str(_)),
            "number" => value.as_f64().is_some_and(f64::is_finite),
            "integer" => value.as_f64().is_some_and(|n| n.fract() == 0.0),
            "boolean" => matches!(value, Value::Bool(_)),
            "array" => matches!(value, Value::Arr(_)),
            "object" => matches!(value, Value::Obj(_)),
            _ => true,
        }) {
            return Some(format!("\"{key}\" must be {}.", types.join(" or ")));
        }
        if let Some(Value::Arr(choices)) = prop.get("enum") {
            let included = choices.iter().any(|choice| match (choice, value) {
                (Value::Obj(_) | Value::Arr(_), _) => false,
                (Value::Num(_), Value::Num(_)) => choice.as_f64() == value.as_f64(),
                _ => choice == value,
            });
            if !included {
                let names = choices.iter().map(js_string).collect::<Vec<_>>().join(", ");
                return Some(format!("\"{key}\" must be one of: {}.", js::head(&names, 200)));
            }
        }
        if let Some(max) = prop.get("maxLength").and_then(Value::as_f64)
            .filter(|max| value.as_str().is_some_and(|text| js::len(text) as f64 > *max))
        {
            return Some(format!("\"{key}\" is longer than {max} characters."));
        }
    }
    None
}

fn pretty(value: &Value, depth: usize) -> String {
    let inner = " ".repeat(depth + 1);
    let outer = " ".repeat(depth);
    let (open, close, parts) = match value {
        Value::Obj(fields) if !fields.is_empty() => ("{", "}", fields.iter().map(|(key, value)| {
            format!("{}: {}", Value::text(key).write(), pretty(value, depth + 1))
        }).collect::<Vec<_>>()),
        Value::Arr(items) if !items.is_empty() => ("[", "]", items.iter().map(|item| pretty(item, depth + 1)).collect()),
        _ => return value.write(),
    };
    format!("{open}\n{inner}{}\n{outer}{close}", parts.join(&format!(",\n{inner}")))
}

/// Text and media IDs returned by a tool, in the same order as the connector.
#[derive(Default)]
pub struct ToolOutput {
    pub text: String,
    pub asset_ids: Vec<Value>,
    pub video_ids: Vec<Value>,
    pub audio_ids: Vec<Value>,
}

/// The runtime owns tool execution, cancellation, IDs, the clock and optional persistence.
pub trait ExposureHost {
    fn catalog(&self) -> Vec<Tool>;
    fn switches(&self) -> Value;
    fn allowed(&self) -> bool;
    fn now(&self) -> f64;
    fn next_id(&mut self) -> String;
    fn start(&mut self, id: &str, tool: &Tool, args: &Value);
    /// Returns a completed result if ready, waiting up to the supplied timeout.
    fn wait(&mut self, id: &str, wait_ms: u64) -> Option<Result<ToolOutput, String>>;
    fn cancel(&mut self, _id: &str) {}
    fn off(&self) -> Vec<String> { Vec::new() }
    fn scrub(&self, text: &str) -> String { text.into() }
    fn preview(&mut self, _tool: &Tool, _args: &Value) -> Option<String> { None }
    fn log(&mut self, _line: &str) {}
    fn restore(&mut self) -> Option<Value> { None }
    /// Persists a snapshot atomically. The default host keeps jobs in memory.
    fn save(&mut self, _views: &Value) -> Result<(), String> { Ok(()) }
}

struct Entry {
    view: Value,
    pending: Option<(Tool, Value)>,
    started: bool,
}

impl Entry {
    fn text(&self, key: &str) -> &str {
        self.view.get(key).and_then(Value::as_str).unwrap_or_default()
    }

    fn time(&self, key: &str) -> Option<f64> {
        self.view.get(key).and_then(Value::as_f64)
    }

    fn state(&self) -> &str {
        self.text("state")
    }

    fn ended(&self) -> bool {
        matches!(self.state(), "done" | "failed" | "denied" | "cancelled" | "expired")
    }
}

/// Registry and owner approval state for one connector.
pub struct ToolExposure<H> {
    host: H,
    jobs: Vec<Entry>,
    grants: HashMap<String, f64>,
    log: Vec<Value>,
}

impl<H: ExposureHost> ToolExposure<H> {
    /// Restores saved views, ending interrupted jobs without starting tools.
    pub fn new(mut host: H) -> Self {
        let saved = host.restore();
        let mut exposure = Self { host, jobs: Vec::new(), grants: HashMap::new(), log: Vec::new() };
        if let Some(Value::Arr(views)) = saved {
            for view in views {
                let mut entry = Entry { view, pending: None, started: false };
                if ["jobId", "tool", "area", "state"].iter().any(|key| entry.view.get(key).and_then(Value::as_str).is_none())
                    || entry.time("startedAt").is_none()
                {
                    continue;
                }
                if !entry.ended() {
                    let (state, error) = if entry.state() == "awaiting_approval" {
                        ("expired", "KesherAI restarted before the owner answered. Call the tool again.")
                    } else {
                        ("failed", "KesherAI restarted while it ran; part of it may have been done.")
                    };
                    set(&mut entry.view, "state", Value::text(state));
                    set(&mut entry.view, "error", Value::text(error));
                    set(&mut entry.view, "endedAt", Value::number(exposure.host.now()));
                }
                exposure.insert(entry);
            }
        }
        exposure
    }

    fn insert(&mut self, entry: Entry) -> usize {
        if let Some(index) = self.index(entry.text("jobId")) {
            self.jobs[index] = entry;
            return index;
        }
        let index = self.jobs.len();
        self.jobs.push(entry);
        index
    }

    fn index(&self, id: &str) -> Option<usize> {
        self.jobs.iter().position(|entry| entry.text("jobId") == id)
    }

    fn save(&mut self) {
        let views = Value::Arr(self.jobs.iter().map(|entry| entry.view.clone()).collect());
        if let Err(err) = self.host.save(&views) {
            self.host.log(&format!("Connector jobs not saved: {err}"));
        }
    }

    fn note(&mut self, tool: &str, area: &str, result: &str, note: &str) {
        let mut line = object([
            ("at", Value::number(self.host.now())),
            ("tool", Value::text(tool)),
            ("area", Value::text(area)),
            ("result", Value::text(result)),
        ]);
        if !note.is_empty() {
            set(&mut line, "note", Value::text(one_line(note, 120)));
        }
        self.log.push(line);
        if self.log.len() > 100 {
            self.log.remove(0);
        }
        self.save();
        let suffix = if note.is_empty() { String::new() } else { format!(": {}", one_line(note, 80)) };
        self.host.log(&format!("Connector tool {tool} ({area}) -> {result}{suffix}"));
    }

    fn note_job(&mut self, index: usize, result: &str, note: &str) {
        let entry = &self.jobs[index];
        let tool = entry.text("tool").to_owned();
        let area = entry.text("area").to_owned();
        self.note(&tool, &area, result, note);
    }

    fn exposed(&self) -> Vec<(Tool, &'static Area)> {
        if !self.host.allowed() {
            return Vec::new();
        }
        let switches = self.host.switches();
        let mut seen: HashSet<_> = self.host.off().into_iter().collect();
        self.host.catalog().into_iter().filter_map(|tool| {
            let area = area_of(&tool.name)?;
            (area_on(area, &switches) && seen.insert(tool.name.clone())).then_some((tool, area))
        }).collect()
    }

    /// Lists discoverable areas and their current tool counts.
    pub fn areas(&self) -> Value {
        let switches = self.host.switches();
        let on = self.host.allowed();
        let exposed = self.exposed();
        Value::Arr(AREAS.iter().map(|area| object([
            ("id", Value::text(area.id)),
            ("about", Value::text(area.about)),
            ("on", Value::Bool(on && area_on(area, &switches))),
            ("tools", Value::number(exposed.iter().filter(|(_, a)| a.id == area.id).count() as f64)),
        ])).collect())
    }

    /// Lists exposed tools matching the filters. Empty filters match all.
    pub fn list(&self, area_filter: &str, query: &str, name: &str) -> Value {
        let query = js::trim(query).to_lowercase();
        let query = js::head(&query, 60);
        Value::Arr(self.exposed().into_iter().filter(|(tool, area)| {
            (area_filter.is_empty() || area_filter == area.id)
                && (name.is_empty() || name == tool.name)
                && (query.is_empty() || format!("{} {}", tool.name, tool.description).to_lowercase().contains(query))
        }).map(|(tool, area)| {
            let full = !name.is_empty();
            let description = if full {
                &tool.description
            } else {
                let end = tool.description.char_indices().find_map(|(i, c)| {
                    (matches!(c, '.' | '!' | '?') && tool.description[i + 1..].chars().next().is_none_or(js::js_space))
                        .then_some(i + 1)
                }).unwrap_or(tool.description.len());
                &tool.description[..end]
            };
            let needs_approval = needs_owner_yes(&tool, &object([]));
            let mut view = object([
                ("name", Value::text(tool.name)),
                ("area", Value::text(area.id)),
                ("description", Value::text(one_line(&self.host.scrub(description), if full { 1200 } else { 160 }))),
            ]);
            if full {
                set(&mut view, "inputSchema", tool.input_schema);
            }
            set(&mut view, "risk", Value::text(tool.risk));
            set(&mut view, "needsApproval", Value::Bool(needs_approval));
            view
        }).collect())
    }

    fn refuse(&mut self, name: &str, area: &str, error: String) -> Value {
        self.note(name, area, "refused", &error);
        object([("ok", Value::Bool(false)), ("error", Value::text(error))])
    }

    fn entry(&mut self, tool: Tool, area: &str, state: &str, args: Value, args_preview: String) -> Entry {
        let view = object([
            ("jobId", Value::text(self.host.next_id())),
            ("tool", Value::text(&tool.name)),
            ("area", Value::text(area)),
            ("state", Value::text(state)),
            ("startedAt", Value::number(self.host.now())),
            ("argsPreview", Value::text(args_preview)),
        ]);
        Entry { view, pending: Some((tool, args)), started: false }
    }

    fn pending_count(&self) -> usize {
        self.jobs.iter().filter(|entry| entry.state() == "awaiting_approval").count()
    }

    /// Validates a tool call and either requests approval or starts it.
    pub fn call(&mut self, name: &str, args: Value, wait_ms: Option<u64>) -> Value {
        self.prune();
        if !self.host.allowed() {
            return self.refuse(name, "-", "KesherAI does not let connected apps in: on the PC, turn on Settings > Kesher Cloud > Claude connector may read and run.".into());
        }
        let tool = self.host.catalog().into_iter().find(|tool| tool.name == name);
        let (Some(area), Some(tool)) = (area_of(name), tool) else {
            return self.refuse(name, "-", format!("No tool \"{}\" is open to connected apps. Call kesher_tools to see the tools.", js::head(name, 60)));
        };
        if !area_on(area, &self.host.switches()) {
            return self.refuse(name, area.id, format!("The \"{}\" area is off. The owner can turn it on in KesherAI: Settings > Connector.", area.id));
        }
        let args = if args == Value::Null { object([]) } else { args };
        if let Some(error) = schema_fault(&tool.input_schema, &args) {
            return self.refuse(name, area.id, format!("{name}: {error} Call kesher_tools with name \"{name}\" to see the schema."));
        }
        if self.host.off().iter().any(|off| off == name) {
            return self.refuse(name, area.id, format!("The owner switched \"{name}\" off in KesherAI: Settings > Connector."));
        }
        let args_preview = one_line(&self.host.scrub(&args.write()), 160);
        let mut entry = self.entry(tool, area.id, "running", args, args_preview);
        let (tool, args) = entry.pending.as_ref().expect("new entry has a tool");
        let granted = !js::found(&ALWAYS_ASK, name) && self.grants.get(name).copied().unwrap_or(0.0) > self.host.now();
        let index = if needs_owner_yes(tool, args) && !granted {
            if self.pending_count() >= 20 {
                return self.refuse(name, area.id, "Too many calls are waiting for the owner's yes. Ask the owner to answer them in KesherAI: Settings > Connector.".into());
            }
            let preview = self.host.preview(tool, args).filter(|text| !text.is_empty()).unwrap_or_else(|| pretty(args, 0));
            set(&mut entry.view, "state", Value::text("awaiting_approval"));
            set(&mut entry.view, "preview", Value::text(js::head(&self.host.scrub(&preview), 1500)));
            let index = self.insert(entry);
            self.note(name, area.id, "approval", "");
            index
        } else {
            let index = self.insert(entry);
            self.start(index);
            self.save();
            self.collect(index, wait_ms.unwrap_or(20_000).min(60_000));
            index
        };
        object([("ok", Value::Bool(true)), ("job", self.jobs[index].view.clone())])
    }

    fn start(&mut self, index: usize) {
        let entry = &mut self.jobs[index];
        set(&mut entry.view, "state", Value::text("running"));
        if let Some((tool, args)) = entry.pending.take() {
            self.host.start(entry.text("jobId"), &tool, &args);
            entry.started = true;
        }
    }

    fn collect(&mut self, index: usize, wait_ms: u64) {
        let entry = &mut self.jobs[index];
        if !entry.started {
            return;
        }
        let Some(result) = self.host.wait(entry.text("jobId"), wait_ms) else {
            return;
        };
        entry.started = false;
        if entry.state() != "running" {
            set(&mut entry.view, "endedAt", Value::number(self.host.now()));
            return;
        }
        let (result, note) = match result {
            Ok(output) => {
                let text = self.host.scrub(&output.text);
                let length = js::len(&text);
                let text = if length > 6000 {
                    format!("{}\n... [{} characters cut]", js::head(&text, 6000), length - 6000)
                } else {
                    text
                };
                set(&mut entry.view, "text", Value::text(text));
                let ids: Vec<_> = output.asset_ids.into_iter().chain(output.video_ids).chain(output.audio_ids)
                    .filter(|id| matches!(id, Value::Str(_))).take(20).collect();
                if !ids.is_empty() {
                    set(&mut entry.view, "assetIds", Value::Arr(ids));
                }
                set(&mut entry.view, "state", Value::text("done"));
                ("ok", String::new())
            }
            Err(error) => {
                let error = if error.is_empty() { "It did not work." } else { &error };
                let error = one_line(&self.host.scrub(error), 300);
                set(&mut entry.view, "error", Value::text(&error));
                set(&mut entry.view, "state", Value::text("failed"));
                ("failed", error)
            }
        };
        set(&mut entry.view, "endedAt", Value::number(self.host.now()));
        self.note_job(index, result, &note);
    }

    /// Collects ready results and returns the current job view.
    pub fn job(&mut self, id: &str) -> Option<Value> {
        self.prune();
        self.index(id).map(|index| self.jobs[index].view.clone())
    }

    /// Cancels a waiting or running job and returns its current view.
    pub fn cancel(&mut self, id: &str) -> Option<Value> {
        let index = self.index(id)?;
        self.collect(index, 0);
        let entry = &mut self.jobs[index];
        if !entry.ended() {
            set(&mut entry.view, "state", Value::text("cancelled"));
            set(&mut entry.view, "endedAt", Value::number(self.host.now()));
            entry.pending = None;
            if entry.started {
                self.host.cancel(id);
            }
            self.note_job(index, "denied", "cancelled by the caller");
        }
        Some(self.jobs[index].view.clone())
    }

    /// Asks the owner about a settings change, replacing an older, different request.
    pub fn ask_owner(&mut self, tool: Tool, args: Value, preview: &str) -> Option<Value> {
        self.prune();
        let args_preview = one_line(&self.host.scrub(&args.write()), 160);
        if let Some(same) = self.jobs.iter().find(|entry| {
            entry.state() == "awaiting_approval" && entry.text("tool") == tool.name && entry.text("argsPreview") == args_preview
        }) {
            return Some(same.view.clone());
        }
        self.withdraw(&tool.name);
        if self.pending_count() >= 20 {
            return None;
        }
        let mut entry = self.entry(tool, "settings", "awaiting_approval", args, args_preview);
        set(&mut entry.view, "preview", Value::text(preview));
        let index = self.insert(entry);
        self.note_job(index, "approval", "");
        Some(self.jobs[index].view.clone())
    }

    /// Withdraws all requests still waiting for this tool.
    pub fn withdraw(&mut self, name: &str) {
        let waiting: Vec<_> = self.jobs.iter().filter(|entry| entry.text("tool") == name && entry.state() == "awaiting_approval")
            .map(|entry| entry.text("jobId").to_owned()).collect();
        for id in waiting {
            self.cancel(&id);
        }
    }

    /// Applies the owner's answer and optionally grants a time-limited approval.
    pub fn decide(&mut self, id: &str, allow: bool, minutes: Option<f64>) -> Option<Value> {
        self.prune();
        let index = self.index(id)?;
        let entry = &mut self.jobs[index];
        if entry.state() != "awaiting_approval" {
            return None;
        }
        if allow {
            let name = entry.text("tool");
            if let Some(minutes) = minutes.filter(|minutes| {
                *minutes > 0.0 && entry.text("area") != "settings" && !js::found(&ALWAYS_ASK, name)
            })
            {
                self.grants.insert(name.into(), self.host.now() + minutes.floor().min(60.0) * 60_000.0);
            }
            self.start(index);
            self.save();
        } else {
            set(&mut entry.view, "state", Value::text("denied"));
            set(&mut entry.view, "error", Value::text("The owner said no."));
            set(&mut entry.view, "endedAt", Value::number(self.host.now()));
            entry.pending = None;
            self.note_job(index, "denied", "the owner said no");
        }
        Some(self.jobs[index].view.clone())
    }

    /// Returns the connector settings, pending jobs, recent results and action log.
    pub fn status(&mut self) -> Value {
        self.prune();
        let switches = self.host.switches();
        let off: HashSet<_> = self.host.off().into_iter().collect();
        let mut by_area = HashMap::<_, BTreeSet<_>>::new();
        for tool in self.host.catalog() {
            if let Some(area) = area_of(&tool.name) {
                by_area.entry(area.id).or_default().insert(tool.name);
            }
        }
        let areas = AREAS.iter().map(|area| {
            let names: Vec<_> = by_area.get(area.id).into_iter().flatten().map(|name| object([
                ("name", Value::text(name)),
                ("on", Value::Bool(!off.contains(name))),
            ])).collect();
            object([
                ("id", Value::text(area.id)),
                ("on", Value::Bool(area_on(area, &switches))),
                ("defaultOn", Value::Bool(!area.changes_files)),
                ("changesFiles", Value::Bool(area.changes_files)),
                ("tools", Value::number(names.len() as f64)),
                ("names", Value::Arr(names)),
            ])
        }).collect();
        let mut views: Vec<_> = self.jobs.iter().collect();
        views.sort_by(|a, b| b.time("startedAt").unwrap_or_default().total_cmp(&a.time("startedAt").unwrap_or_default()));
        object([
            ("connectorOn", Value::Bool(self.host.allowed())),
            ("areas", Value::Arr(areas)),
            ("pending", Value::Arr(views.iter().rev().filter(|e| e.state() == "awaiting_approval").map(|e| e.view.clone()).collect())),
            ("recent", Value::Arr(views.iter().filter(|e| e.state() != "awaiting_approval").take(10).map(|e| e.view.clone()).collect())),
            ("log", Value::Arr(self.log.iter().rev().take(20).cloned().collect())),
        ])
    }

    fn prune(&mut self) {
        let now = self.host.now();
        for index in 0..self.jobs.len() {
            self.collect(index, 0);
            let entry = &mut self.jobs[index];
            if entry.state() == "awaiting_approval" && now - entry.time("startedAt").unwrap_or_default() > 600_000.0 {
                set(&mut entry.view, "state", Value::text("expired"));
                set(&mut entry.view, "error", Value::text("Nobody answered in time."));
                set(&mut entry.view, "endedAt", Value::number(now));
                entry.pending = None;
                self.note_job(index, "denied", "not answered in time");
            }
        }
        self.jobs.retain(|entry| {
            !entry.ended() || now - entry.time("endedAt").or_else(|| entry.time("startedAt")).unwrap_or_default() <= 3_600_000.0
        });
        if self.jobs.len() > 50 {
            let mut ended: Vec<_> = self.jobs.iter().enumerate().filter(|(_, entry)| entry.ended()).collect();
            ended.sort_by(|(_, a), (_, b)| a.time("startedAt").unwrap_or_default().total_cmp(&b.time("startedAt").unwrap_or_default()));
            let remove: HashSet<_> = ended.into_iter().take(self.jobs.len() - 50).map(|(index, _)| index).collect();
            let mut index = 0;
            self.jobs.retain(|_| {
                let keep = !remove.contains(&index);
                index += 1;
                keep
            });
        }
        self.grants.retain(|_, until| *until > now);
    }
}
