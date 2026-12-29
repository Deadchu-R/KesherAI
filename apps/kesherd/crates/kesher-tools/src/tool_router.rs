//! Routing a message to tool groups, ported from `packages/core/src/tool-router.ts`: by its words (the table in
//! `kesher_core::chat_tool_groups`) and, when the built-in engine can be asked, by its pick held to the group ids.
//! The calls to the model and to the engine are behind [`AskJson`] and [`EngineHttp`]. Nothing calls it yet;
//! `tests/tool_router.rs` holds it to the TypeScript.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;
use kesher_base::js;
use kesher_core::chat_tool_groups::{asks_for_music, asks_to_browse, asks_to_create, group_of_tool, groups_by_words, CHAT_TOOL_GROUPS};
use kesher_core::json::Value;

/// The tools held back from a model for a pure create request.
pub const SEARCH_TOOLS: [&str; 2] = ["web_search", "deep_research"];

/// How long the model may take for one route, unless the caller says otherwise.
pub const ASK_TIMEOUT_MS: u64 = 2500;
/// Messages whose model answer is remembered, unless the caller says otherwise.
pub const CACHE_SIZE: usize = 200;

/// A request that one of KesherAI's one-request flows answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlowIntent {
    /// A tileable texture or material.
    Pbr,
    /// A 2D game or UI sprite.
    Sprite,
}

impl FlowIntent {
    /// The TypeScript's name of it.
    pub fn name(self) -> &'static str {
        match self {
            FlowIntent::Pbr => "pbr",
            FlowIntent::Sprite => "sprite",
        }
    }
}

/// Asks a model for JSON held to a schema. `Err` when it fails or takes longer than `timeout_ms`.
pub trait AskJson {
    /// The model's raw answer.
    fn ask(&self, system: &str, user: &str, schema: &Value, timeout_ms: u64) -> Result<String, String>;
}

/// JavaScript's `\s`, as a class.
const SPACE: &str = r"[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";

/// A pattern compiled once; `{_}` is JavaScript's `\s`, `{B}` its `\b`. Letter case is folded only inside `(?i-u:…)`
/// (as the `i` flag without `u`, which never folds a non-ASCII letter to an ASCII one).
fn fixed(cell: &'static OnceLock<RegexMatcher>, source: &str) -> &'static RegexMatcher {
    cell.get_or_init(|| js::pattern(&source.replace("{_}", SPACE), false))
}

fn matches(cell: &'static OnceLock<RegexMatcher>, source: &str, text: &str) -> bool {
    js::found(fixed(cell, source), text)
}

/// `flowIntent`: the flow a message asks for by its words (a sprite wins when both match).
pub fn flow_intent(text: &str) -> Option<FlowIntent> {
    static SPRITE: OnceLock<RegexMatcher> = OnceLock::new();
    static PBR: OnceLock<RegexMatcher> = OnceLock::new();
    const SPRITE_WORDS: &str = r"{B}(?i-u:sprites?|ui icons?|game icons?|app icons?|hud icons?|button art|inventory icons?|icon for (?:my|the|a) (?:game|ui|app|button)){B}|ספרייט|אייקון|סמל(?:ים)? למשחק|כפתור(?:ים)? למשחק";
    const PBR_WORDS: &str = r"{B}(?i-u:pbr|tileable|tiling|seamless|textures?|albedo|normal map){B}|טקסטור|חומר{_}*(?i-u:pbr)|בלי תפר";
    if matches(&SPRITE, SPRITE_WORDS, text) {
        return Some(FlowIntent::Sprite);
    }
    matches(&PBR, PBR_WORDS, text).then_some(FlowIntent::Pbr)
}

/// Whether the message points at the object selected in a game engine.
fn names_selection(text: &str) -> bool {
    static SELECTED: OnceLock<RegexMatcher> = OnceLock::new();
    matches(&SELECTED, r"{B}(?i-u:selected|selection|unity){B}|נבחר|מסומן|שבחרתי|יוניטי", text)
}

/// `intentNote`: the line that makes the model pick the flow's tool.
pub fn intent_note(intent: Option<FlowIntent>, tools: &[&str]) -> Option<String> {
    let has = |name: &str| tools.contains(&name);
    match intent? {
        FlowIntent::Pbr if has("make_pbr_texture") => {
            let unity = if has("unity_create_pbr_material") { " If they want it on the object selected in Unity, then call unity_create_pbr_material with its albedo, normal, roughness and ao ids and apply_to [\"selection\"]." } else { "" };
            Some(format!("[KesherAI] This asks for a texture or material: call make_pbr_texture (a seamless albedo with normal, roughness, AO and height maps), not generate_image.{unity}"))
        }
        FlowIntent::Sprite if has("make_ui_sprite") => {
            let unity = if has("unity_import_sprite") { " If they want it in Unity, then call unity_import_sprite with its picture id." } else { "" };
            Some(format!("[KesherAI] This asks for a 2D game or UI sprite: call make_ui_sprite (the picture with its background removed), not generate_image.{unity}"))
        }
        _ => None,
    }
}

/// `musicNote`: make_music for a song, or to say it is not there and offer the install.
pub fn music_note(music: Option<bool>, tools: &[&str]) -> Option<&'static str> {
    if music != Some(true) {
        return None;
    }
    Some(if tools.contains(&"make_music") {
        "[KesherAI] This asks for a song or music: write the lyrics (in the language the user wants) and call make_music. Do not search the web for the song, and do not call generate_image (a cover picture is made by make_music itself)."
    } else {
        "[KesherAI] This asks for a song or music, but make_music is not available in this chat (ComfyUI is not installed or the Nodes part is off). Say so in one short sentence and call offer_install with \"comfyui\"; do not draw pictures instead and do not search the web for it."
    })
}

/// `asksRecurring`: the message asks for something that repeats.
pub fn asks_recurring(text: &str) -> bool {
    static RECURRING: OnceLock<RegexMatcher> = OnceLock::new();
    // The `iu` flags: folding and `\b` over Unicode (the long s and the Kelvin sign are letters of `s` and `k`).
    const EDGE: &str = r"[^A-Za-z0-9_\x{17f}\x{212a}]";
    const HEBREW: &str = r"כל{_}+(?:בוקר|יום|ערב|לילה|שבוע|שעה|חודש|יום{_}+(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)|[0-9]+{_}+שעות)|מדי{_}+(?:בוקר|יום|ערב|לילה|שבוע|שעה|חודש)|כל{_}+ימות{_}+השבוע|ימי{_}+חול";
    let source = RECURRING.get_or_init(|| {
        let english = format!(r"(?:^|{EDGE})(?:(?i:every|each){{_}}+(?:[0-9]+{{_}}+)?(?i:morning|day|evening|night|week|weekday|month|hour|hours|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend)(?i:s)?|(?i:daily|weekly|hourly|weekdays|recurring|on a schedule))(?:{EDGE}|$)");
        js::pattern(&format!("{english}|(?:^|[^א-ת])(?:ב)?{HEBREW}").replace("{_}", SPACE), false)
    });
    js::found(source, text)
}

/// `scheduleNote`: call schedule_task for a repeat.
pub fn schedule_note(recurring: Option<bool>, tools: &[&str]) -> Option<&'static str> {
    (recurring == Some(true) && tools.contains(&"schedule_task")).then_some(
        "[KesherAI] This asks for something that repeats: call schedule_task now (name, prompt, when such as \"daily 09:00\", \"weekdays 08:30\", \"weekly mon 18:00\"). Do not use set_timer (it fires once) and do not just promise to remind them.",
    )
}

/// The router's instructions to the model.
pub fn system_prompt() -> String {
    let groups: Vec<String> = CHAT_TOOL_GROUPS.iter().map(|g| format!("- {}: {}", g.id, g.about)).collect();
    format!("You route a user's request to tool groups. Answer with JSON only: {{\"groups\": [...]}} with 0 to 3 ids from the list, the ones the request needs, most needed first. Requests may be in Hebrew or English. Groups:\n{}", groups.join("\n"))
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The schema the model's answer is held to.
pub fn schema() -> Value {
    let ids = CHAT_TOOL_GROUPS.iter().map(|g| Value::text(g.id)).collect();
    let items = object(vec![("type", Value::text("string")), ("enum", Value::Arr(ids))]);
    let groups = object(vec![("type", Value::text("array")), ("items", items), ("maxItems", Value::number(3.0))]);
    object(vec![("type", Value::text("object")), ("properties", object(vec![("groups", groups)])), ("required", Value::Arr(vec![Value::text("groups")]))])
}

/// `parseGroups`: known group ids only, at most three.
pub fn parse_groups(raw: &str) -> Vec<&'static str> {
    let (Some(from), Some(to)) = (raw.find('{'), raw.rfind('}')) else { return vec![] };
    let Some(Value::Obj(members)) = raw.get(from..=to).and_then(Value::parse) else { return vec![] };
    // The last of repeated keys, as `JSON.parse`.
    let Some((_, Value::Arr(items))) = members.iter().rev().find(|(k, _)| k == "groups") else { return vec![] };
    let mut out: Vec<&'static str> = vec![];
    for id in items.iter().filter_map(Value::as_str) {
        if let Some(g) = CHAT_TOOL_GROUPS.iter().find(|g| g.id == id) {
            if !out.contains(&g.id) {
                out.push(g.id);
            }
        }
    }
    out.truncate(3);
    out
}

/// A group the message needs whose tools are missing, with what installs them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Missing {
    /// The group's id.
    pub group: &'static str,
    /// What `offer_install` takes.
    pub needs: &'static str,
}

/// What the router decided for one message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route {
    /// The groups the message needs.
    pub groups: Vec<&'static str>,
    /// The chat's tools in those groups.
    pub tools: Vec<String>,
    /// Groups the message needs whose tools are missing.
    pub missing: Vec<Missing>,
    /// A ready flow the message asks for.
    pub intent: Option<FlowIntent>,
    /// The message asks for a song or music.
    pub music: bool,
    /// The message only asks to make or open something: web search is held back.
    pub no_search: bool,
    /// The message asks for something that repeats.
    pub recurring: bool,
}

/// The tools that come first in a routed group, in order (the rest follow alphabetically).
const LEAD_TOOLS: [&str; 6] = ["browser_open", "browser_navigate", "browser_read", "browser_snapshot", "browser_click", "browser_type"];

fn lead_rank(name: &str) -> usize {
    LEAD_TOOLS.iter().position(|t| *t == name).unwrap_or(LEAD_TOOLS.len())
}

/// Whether some tool in `available` belongs to the group's own name pattern.
fn group_has_tool(group: usize, available: &[&str]) -> bool {
    static PATTERNS: OnceLock<Vec<RegexMatcher>> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| CHAT_TOOL_GROUPS.iter().map(|g| js::pattern(g.tools, false)).collect());
    available.iter().any(|name| js::found(&patterns[group], name))
}

/// Keeps each item the first time it appears.
fn unique(items: impl Iterator<Item = &'static str>) -> Vec<&'static str> {
    let mut out: Vec<&'static str> = vec![];
    for item in items {
        if !out.contains(&item) {
            out.push(item);
        }
    }
    out
}

/// Routes messages to tool groups; one per conversation manager (its cache is shared by the chats).
#[derive(Debug)]
pub struct ToolRouter {
    /// The model's answers, oldest first.
    cache: Vec<(String, Vec<&'static str>)>,
    timeout_ms: u64,
    cache_size: usize,
}

impl Default for ToolRouter {
    fn default() -> Self {
        Self::new(ASK_TIMEOUT_MS, CACHE_SIZE)
    }
}

impl ToolRouter {
    /// A router that gives the model `timeout_ms` and remembers `cache_size` messages.
    pub fn new(timeout_ms: u64, cache_size: usize) -> Self {
        Self { cache: vec![], timeout_ms, cache_size }
    }

    /// The groups a message needs: its words, and the model's pick when `ask` is there (tool search on and the engine
    /// running).
    pub fn groups(&mut self, text: &str, ask: Option<&dyn AskJson>) -> Vec<&'static str> {
        let by_words = groups_by_words(text);
        let key = js::head(js::trim(text), 2000);
        let Some(ask) = ask.filter(|_| js::len(key) > 2) else { return by_words };
        let by_model = match self.cache.iter().find(|(k, _)| k == key) {
            Some((_, groups)) => Some(groups.clone()),
            None => {
                let answer = ask.ask(&system_prompt(), key, &schema(), self.timeout_ms).ok().map(|raw| parse_groups(&raw));
                if let Some(groups) = &answer {
                    self.cache.push((key.to_string(), groups.clone()));
                    if self.cache.len() > self.cache_size {
                        self.cache.remove(0);
                    }
                }
                answer
            }
        };
        unique(by_model.unwrap_or_default().into_iter().chain(by_words))
    }

    /// `route`: the groups of a message in one chat, their tools here, and what is missing.
    pub fn route(&mut self, text: &str, available: &[&str], off: &[&str], ask: Option<&dyn AskJson>) -> Route {
        let intent = flow_intent(text);
        let music = asks_for_music(text);
        let browse = asks_to_browse(text);
        let no_search = music || asks_to_create(text) || browse;
        let mut wanted: Vec<&'static str> = vec![];
        if intent.is_some() {
            wanted.push("images");
            if names_selection(text) {
                wanted.push("unity");
            }
        }
        if music {
            wanted.push("audio");
        }
        if browse {
            wanted.push("browser");
        }
        let picked = self.groups(text, ask).into_iter().filter(|g| !music || (*g != "images" && *g != "web")).filter(|g| !no_search || *g != "web");
        let mut groups = unique(picked.chain(wanted));
        groups.retain(|g| !off.contains(g));
        let mut missing: Vec<Missing> = groups
            .iter()
            .filter_map(|id| {
                let at = CHAT_TOOL_GROUPS.iter().position(|g| g.id == *id)?;
                let needs = CHAT_TOOL_GROUPS[at].needs?;
                (!group_has_tool(at, available)).then_some(Missing { group: id, needs })
            })
            .collect();
        // Music comes from ComfyUI: without make_music the install is offered, even when speech tools exist.
        if music && groups.contains(&"audio") && !available.contains(&"make_music") {
            missing.push(Missing { group: "audio", needs: "comfyui" });
        }
        let recurring = asks_recurring(text) && !off.contains(&"timers");
        if recurring && !groups.contains(&"timers") {
            groups.push("timers");
        }
        let mut tools: Vec<String> = available.iter().filter(|n| group_of_tool(n).is_some_and(|g| groups.contains(&g))).map(|n| (*n).to_string()).collect();
        tools.sort_by(|a, b| lead_rank(a).cmp(&lead_rank(b)).then_with(|| a.encode_utf16().cmp(b.encode_utf16())));
        Route { groups, tools, missing, intent, music, no_search, recurring }
    }
}

/// `missingNote`: the line for a request that needs something not installed.
pub fn missing_note(missing: &[Missing]) -> Option<String> {
    if missing.is_empty() {
        return None;
    }
    let ids: Vec<String> = missing.iter().map(|m| format!("\"{}\"", m.needs)).collect();
    let ids = ids.join(", ");
    Some(format!("[KesherAI] If this request needs something made with a tool that is not installed yet ({ids}), say so in one short sentence and call offer_install with that id, so the user gets an Install button; do not look for a workaround (no other libraries, no drawing with code). After it is installed the chat continues by itself. If the request does not need it (e.g. only reading a picture), ignore this."))
}

/// The longest message that can still be a simple turn.
const SIMPLE_CHARS: usize = 160;

/// `isSimpleTurn`: short, needs no tool group, and asks for no code, files, links or careful work.
pub fn is_simple_turn(text: &str, groups: &[&str]) -> bool {
    static NOT_SIMPLE: OnceLock<RegexMatcher> = OnceLock::new();
    const WORDS: &str = r"```|`|(?i-u:https?)://|(?-u:[\w-]+)\.(?i-u:[a-z]){1,5}{B}|[\\/](?-u:\w)|{B}(?i-u:code|bug|fix|build|write|debug|explain|analy[sz]e|compare|plan|translate|summar|step by step|in detail|calculate|prove|essay|story|poem){B}|קוד|באג|תקן|תבנה|בנה|כתוב|תכתוב|הסבר|תסביר|נתח|השווה|תכנן|תרגם|סכם|תסכם|בפירוט|חשב|הוכח|חיבור|סיפור|שיר";
    let t = js::trim(text);
    !t.is_empty() && js::len(t) <= SIMPLE_CHARS && groups.is_empty() && !t.contains('\n') && !matches(&NOT_SIMPLE, WORDS, t)
}

/// One HTTP POST to the engine; the answer is its status and body.
pub trait EngineHttp {
    /// Sends `body` with `headers`, giving up after `timeout_ms`.
    fn post(&self, url: &str, headers: &[(&str, String)], body: &str, timeout_ms: u64) -> Result<(u16, String), String>;
}

/// The built-in engine as it is now.
#[derive(Debug, Clone)]
pub struct Engine {
    /// Where it listens, with `/v1`.
    pub base_url: String,
    /// Its key.
    pub api_key: String,
    /// Whether a model is loaded.
    pub ready: bool,
    /// How many slots it runs with (0 when unknown).
    pub slots: u32,
    /// The most tokens an answer may have (the router's: 40).
    pub max_tokens: Option<u32>,
    /// No call at all when it would share the chat's slot.
    pub own_slot_only: bool,
}

/// The engine as an [`AskJson`], from [`engine_ask`].
pub struct EngineAsk<'a> {
    engine: Engine,
    http: &'a dyn EngineHttp,
}

/// `engineAsk`: `None` while no model is loaded, or (with `own_slot_only`) while it has no slot of its own.
pub fn engine_ask<'a>(engine: Engine, http: &'a dyn EngineHttp) -> Option<EngineAsk<'a>> {
    let pinned = engine.slots >= 3;
    (engine.ready && (!engine.own_slot_only || pinned)).then_some(EngineAsk { engine, http })
}

impl EngineAsk<'_> {
    /// One call; `strict` sends the schema also as llama.cpp's own `json_schema` field.
    pub fn call(&self, system: &str, user: &str, schema: &Value, strict: bool, timeout_ms: u64) -> Result<String, String> {
        let message = |role: &str, content: &str| object(vec![("role", Value::text(role)), ("content", Value::text(content))]);
        let mut body = vec![
            ("messages", Value::Arr(vec![message("system", system), message("user", user)])),
            ("temperature", Value::number(0.0)),
            ("max_tokens", Value::number(f64::from(self.engine.max_tokens.unwrap_or(40)))),
            ("cache_prompt", Value::Bool(true)),
        ];
        // `llamaCppFields("other", …)`: the router's own slot, when there is one per agent kind.
        if self.engine.slots >= 3 {
            body.push(("id_slot", Value::number(2.0)));
        }
        body.push(("chat_template_kwargs", object(vec![("enable_thinking", Value::Bool(false))])));
        let named = object(vec![("name", Value::text("route")), ("schema", schema.clone())]);
        body.push(("response_format", object(vec![("type", Value::text("json_schema")), ("json_schema", named)])));
        if strict {
            body.push(("json_schema", schema.clone()));
        }
        let headers = [("content-type", "application/json".to_string()), ("authorization", format!("Bearer {}", self.engine.api_key))];
        let url = format!("{}/chat/completions", self.engine.base_url);
        let (status, answer) = self.http.post(&url, &headers, &object(body).write(), timeout_ms)?;
        if !(200..300).contains(&status) {
            return Err(format!("The engine answered {status}"));
        }
        let parsed = Value::parse(&answer).ok_or_else(|| "The engine's answer is not JSON".to_string())?;
        let first = match parsed.get("choices") {
            Some(Value::Arr(choices)) => choices.first(),
            _ => None,
        };
        Ok(first.and_then(|c| c.get("message")).and_then(|m| m.get("content")).and_then(Value::as_str).unwrap_or("").to_string())
    }
}

impl AskJson for EngineAsk<'_> {
    fn ask(&self, system: &str, user: &str, schema: &Value, timeout_ms: u64) -> Result<String, String> {
        self.call(system, user, schema, false, timeout_ms)
    }
}
