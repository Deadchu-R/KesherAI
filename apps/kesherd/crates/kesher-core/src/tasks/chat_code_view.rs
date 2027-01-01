//! The chat code lane and the tools available to inline action buttons.

use grep_matcher::Matcher;
use super::sensitivity::{safe_for_training, task_size, Sensitivity, Task};
use kesher_base::{js, json::Value};

macro_rules! regex {
    ($source:expr, $any_case:expr) => {{
        static PATTERN: std::sync::LazyLock<grep_regex::RegexMatcher> =
            std::sync::LazyLock::new(|| js::pattern($source, $any_case));
        &*PATTERN
    }};
}

/// The standing code agent letters.
pub const CODE_AGENT_LETTERS: [&str; 4] = ["E", "F", "G", "H"];
/// The maximum number of task rows in a view.
pub const CHAT_CODE_ROWS: usize = 40;

const SESSION_TOOLS: [&str; 5] = [
    "generate_image",
    "transcribe_audio",
    "unity_import_sprite",
    "unity_create_pbr_material",
    "make_pbr_texture",
];

/// Whether this relative path or glob can be named in the add form.
pub fn valid_chat_path(path: &str) -> bool {
    regex!(r"^(?-u:[\w@+.*/-]){1,120}$", false).is_match(path.as_bytes()).unwrap_or(false)
        && !path.starts_with('/')
        && !regex!(r"^(?-u:[a-z]):", true).is_match(path.as_bytes()).unwrap_or(false)
        && !path.split('/').any(|part| matches!(part, ".." | "." | "") || part.eq_ignore_ascii_case(".git"))
}

/// Whether this tool is available only through a button.
pub fn is_button_tool(name: &str) -> bool {
    matches!(name, "upscale_image" | "remove_background")
}

/// The sorted names that a chat's buttons can run with the available services.
pub fn quick_action_names<'a>(session_tools: &[&'a str], upscale: bool, remove_background: bool) -> Vec<&'a str> {
    let mut names: Vec<_> = session_tools.iter().copied().filter(|name| SESSION_TOOLS.contains(name)).collect();
    if upscale {
        names.push("upscale_image");
    }
    if remove_background {
        names.push("remove_background");
    }
    names.sort_unstable();
    names
}

/// Why an inline action is refused, or no reason when it is allowed.
pub fn quick_action_problem(name: &str, input: &Value) -> Option<String> {
    if !SESSION_TOOLS.contains(&name) && !is_button_tool(name) {
        return Some(format!("{name} cannot run from a button."));
    }
    if !matches!(input, Value::Obj(_)) {
        return Some("The input must be an object.".into());
    }
    if js::len(&input.write()) > 8000 {
        return Some("The input is too long.".into());
    }
    let asset_id = regex!(r"^[0-9a-f-]{36}$", false);
    let is_id = |v: Option<&Value>| v.and_then(Value::as_str).is_some_and(|s| asset_id.is_match(s.as_bytes()).unwrap_or(false));
    if (is_button_tool(name) && !is_id(input.get("asset")))
        || (name == "unity_import_sprite" && !is_id(input.get("file")))
    {
        return Some("Give the picture's asset id.".into());
    }
    if matches!(name, "generate_image" | "make_pbr_texture")
        && !input.get("prompt").and_then(Value::as_str).is_some_and(|s| !js::trim(s).is_empty())
    {
        return Some("Give the prompt.".into());
    }
    if name == "unity_create_pbr_material" {
        if !matches!(input.get("maps"), Some(Value::Obj(maps)) if !maps.is_empty() && maps.iter().all(|(_, v)| is_id(Some(v)))) {
            return Some("Give the maps as library picture ids.".into());
        }
        if let Some(apply_to) = input.get("apply_to") {
            if !matches!(apply_to, Value::Arr(items) if items.len() == 1 && items[0].as_str() == Some("selection")) {
                return Some("A button only puts the material on the selected objects.".into());
            }
        }
    }
    None
}

const FINISHED_MS: f64 = 7.0 * 86_400_000.0;
const STATES: [&str; 7] = ["checks", "diff", "reserved", "refused", "waiting", "pushed", "failed"];

fn object(fields: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn word<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn strings(value: &Value, key: &str) -> Vec<String> {
    items(value, key).iter().filter_map(|value| value.as_str().map(str::to_owned)).collect()
}

fn count(n: usize) -> Value {
    Value::Num(n.to_string())
}

fn matches(source: &str, any_case: bool, text: &str) -> bool {
    js::pattern(source, any_case).is_match(text.as_bytes()).unwrap_or(false)
}

fn eligible(t: &Value) -> Result<(), String> {
    let kind = word(t, "kind");
    if !matches!(kind, "" | "code") {
        return Err("only code tasks go to a chat agent".into());
    }
    if !matches!(word(t, "status"), "waiting" | "queued") {
        return Err("the task is not waiting".into());
    }
    if word(t, "risk") != "low" {
        return Err("only low-risk tasks go to a chat agent".into());
    }
    let max_files = t.get("maxFiles").and_then(Value::as_f64);
    if max_files.is_some_and(|n| n > 4.0) {
        return Err("more than 4 files".into());
    }
    let sensitivity = t.get("sensitivity").and_then(|mark| {
        let level = word(mark, "level");
        (matches!(level, "clean" | "sensitive")
            && matches!(mark.get("reasons"), Some(Value::Arr(_)))
            && items(mark, "reasons").iter().all(|reason| reason.as_str().is_some()))
            .then(|| Sensitivity { sensitive: level == "sensitive", reasons: strings(mark, "reasons") })
    });
    let mut task = Task {
        kind: kind.into(), risk: "low".into(), max_files, sensitivity,
        allowed_paths: strings(t, "allowedPaths"),
        title: word(t, "title").into(), goal: word(t, "goal").into(),
        read_first: word(t, "readFirst").into(), acceptance: word(t, "acceptance").into(),
        out_of_scope: word(t, "outOfScope").into(), size: word(t, "size").into(),
    };
    task.size = t.get("size").and_then(Value::as_str).map_or_else(|| task_size(&task), str::to_owned);
    safe_for_training(&task, &["S", "M"])?;
    if let Some(path) = task.allowed_paths.iter().find(|path| {
        regex!(r"(^|[/._@-])(apps/hub|hub|connector|oauth|mcp|seal|cipher|privacy|private|leak|redact|personal|pii)([/._@-]|$)", true).is_match(path.as_bytes()).unwrap_or(false)
    }) {
        return Err(format!("its paths touch the hub, a connector or private data ({path})"));
    }
    let description = [&task.title, &task.goal, &task.acceptance, &task.out_of_scope, &task.read_first]
        .map(String::as_str).join("\n");
    if regex!(r#"{B}(private|privacy|personal|e-?mail|connector|oauth|hub|seal(ed|ing)?|ciphers?|leaks?|redact(?-u:\w)*|pii){B}|פרטי|פרטיות|מייל|דוא"ל|אימייל"#, true).is_match(description.as_bytes()).unwrap_or(false) {
        return Err("its text is about private data, the connector or the hub".into());
    }
    if t.get("chat").and_then(|chat| chat.get("tries")).and_then(Value::as_f64).is_some_and(|n| n >= 2.0) {
        return Err("a chat agent already tried twice".into());
    }
    Ok(())
}

fn row_state(t: &Value, gemini: bool, chat: &Value) -> &'static str {
    match word(t, "status") {
        "running" if !items(t, "checks").is_empty() => "checks",
        "running" => "diff",
        "done" | "partial" if t.get("pushed") == Some(&Value::Bool(true)) => "pushed",
        "done" | "partial" | "failed" | "declined" | "skipped" => "failed",
        _ if !word(chat, "reason").is_empty() => "refused",
        _ if gemini && !word(chat, "agent").is_empty() => "reserved",
        _ => "waiting",
    }
}

fn push_text(fields: &mut Vec<(&'static str, Value)>, key: &'static str, value: &str) {
    if !value.is_empty() {
        fields.push((key, Value::text(value)));
    }
}

fn task_row(t: &Value, seen: &Value, now: f64) -> Option<Value> {
    let gemini = word(t, "runBy") == "gemini-chat";
    let chat = t.get("chat").filter(|chat| matches!(chat, Value::Obj(_)));
    if !matches!(word(t, "kind"), "" | "code")
        || (!gemini && chat.is_none() && (word(t, "base") != "origin/main" || eligible(t).is_err()))
    {
        return None;
    }
    let details = chat.unwrap_or(&Value::Null);
    let state = row_state(t, gemini, details);
    let at = ["endedAt", "startedAt", "addedAt"].into_iter()
        .filter_map(|key| t.get(key)).find(|at| **at != Value::Null);
    if matches!(state, "pushed" | "failed")
        && ((!gemini && chat.is_none()) || at.and_then(Value::as_f64).is_some_and(|at| now - at > FINISHED_MS))
    {
        return None;
    }
    let id = word(t, "id");
    let agent = word(details, "agent");
    let tries = details.get("tries").filter(|tries| **tries != Value::Null);
    let mut fields = vec![
        ("id", Value::text(id)),
        ("title", Value::text(js::head(word(t, "title"), 200))),
        ("state", Value::text(state)),
        ("tries", tries.cloned().unwrap_or_else(|| count(0))),
    ];
    push_text(&mut fields, "agent", agent);
    if state == "reserved" {
        if let Some(s) = seen.get(agent) {
            let lease_id = word(s, "id");
            if !lease_id.is_empty() && lease_id.strip_suffix("-r2").unwrap_or(lease_id) == id {
                if let Some(until) = s.get("until").filter(|until| until.as_f64().is_some_and(|n| n != 0.0)) {
                    fields.push(("until", until.clone()));
                }
            }
        }
    }
    if gemini {
        push_text(&mut fields, "branch", word(t, "branch"));
    }
    push_text(&mut fields, "reason", word(details, "reason"));
    let checks = items(t, "checks");
    if !checks.is_empty() {
        let passed = checks.iter().filter(|check| check.get("ok") == Some(&Value::Bool(true))).count();
        fields.push(("checks", object([("ok", count(passed)), ("total", count(checks.len()))])));
    }
    if matches!(state, "failed" | "refused") {
        push_text(&mut fields, "note", js::head(word(t, "note"), 300));
    }
    if let Some(at) = at {
        fields.push(("at", at.clone()));
    }
    Some(object(fields))
}

/// Builds the chat code inbox view from the task rows, last agent events and daily limits.
pub fn build_chat_code_view(input: &Value) -> Value {
    let seen = input.get("seen").unwrap_or(&Value::Null);
    let now = input.get("now").and_then(Value::as_f64).unwrap_or_default();
    let mut rows: Vec<_> = items(input, "tasks").iter().filter_map(|t| task_row(t, seen, now)).collect();
    let rank = |row: &Value| STATES.iter().position(|&state| state == word(row, "state"));
    let at = |row: &Value| row.get("at").and_then(Value::as_f64).unwrap_or_default();
    rows.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| at(b).partial_cmp(&at(a)).unwrap_or(std::cmp::Ordering::Equal)));

    let mut letters = CODE_AGENT_LETTERS.to_vec();
    if let Value::Obj(events) = seen {
        letters.extend(events.iter().map(|(letter, _)| letter.as_str()).filter(|letter| {
            matches!(letter.as_bytes(), [b'A'..=b'H'])
        }));
    }
    letters.sort_unstable();
    letters.dedup();
    let agents = letters.into_iter().map(|letter| {
        let event = seen.get(letter);
        let held = rows.iter().find(|row| word(row, "state") == "reserved" && word(row, "agent") == letter);
        let state = if held.is_some() { "holding" } else if event.is_some() { "idle" } else { "never" };
        let mut fields = vec![("letter", Value::text(letter)), ("state", Value::text(state))];
        if let Some(at) = event.and_then(|event| event.get("at")) {
            fields.push(("lastSeenAt", at.clone()));
        }
        if let Some(held) = held {
            fields.push(("taskId", Value::text(word(held, "id"))));
            if let Some(until) = held.get("until") {
                fields.push(("until", until.clone()));
            }
        }
        object(fields)
    }).collect();
    let more = rows.len().saturating_sub(CHAT_CODE_ROWS);
    rows.truncate(CHAT_CODE_ROWS);
    let get = |key| input.get(key).cloned().unwrap_or(Value::Null);
    let mut fields = vec![("on", get("on"))];
    push_text(&mut fields, "blocked", word(input, "blocked"));
    fields.extend([
        ("used", get("used")), ("dailyCap", get("dailyCap")), ("agents", Value::Arr(agents)),
        ("tasks", Value::Arr(rows)), ("more", count(more)), ("at", get("now")),
    ]);
    object(fields)
}

/// Checks the add form and gives the same English and Hebrew refusal as the inbox.
pub fn check_chat_code_fields(fields: &Value) -> Value {
    let no = |why: &str, he: &str| object([("ok", Value::Bool(false)), ("why", Value::text(why)), ("whyHe", Value::text(he))]);
    for (key, why, he) in [
        ("title", "The task needs a title.", "למשימה צריכה להיות כותרת."),
        ("goal", "The task needs a goal.", "למשימה צריכה להיות מטרה."),
    ] {
        if js::trim(word(fields, key)).is_empty() {
            return no(why, he);
        }
    }
    let paths = items(fields, "paths");
    if paths.is_empty() {
        return no("Name the paths the diff may change.", "ציינו את הנתיבים שמותר לשנות.");
    }
    if let Some(bad) = paths.iter().filter_map(Value::as_str).find(|path| !valid_chat_path(path)) {
        let bad = js::head(bad, 60);
        return no(
            &format!("The path \"{bad}\" is not allowed (relative, letters, digits and . _ - @ + * / only; no \"..\", no .git)."),
            &format!("הנתיב \"{bad}\" לא מותר (יחסי, אותיות, ספרות ו-. _ - @ + * / בלבד; בלי \"..\", בלי .git)."),
        );
    }
    if matches(r"[\p{Cc}\x60$<>]", false, word(fields, "check")) {
        return no("The check must be one line with no backtick, $, < or >.", "הבדיקה צריכה להיות שורה אחת בלי גרש הפוך, $, < או >.");
    }
    let task = object([
        ("kind", Value::text("code")), ("status", Value::text("waiting")),
        ("title", Value::text(word(fields, "title"))), ("goal", Value::text(word(fields, "goal"))),
        ("risk", Value::text(word(fields, "risk"))), ("allowedPaths", Value::Arr(paths.to_vec())),
        ("maxFiles", fields.get("maxFiles").cloned().unwrap_or(Value::Null)),
        // The settings' forbidden paths, put there by the caller.
        ("forbiddenPaths", fields.get("forbiddenPaths").cloned().unwrap_or(Value::Arr(Vec::new()))),
    ]);
    match eligible(&task) {
        Ok(()) => object([("ok", Value::Bool(true))]),
        Err(why) => {
            let he = [
                ("only code tasks", "רק משימות קוד עוברות לצ'אט"),
                ("not waiting", "המשימה לא ממתינה"),
                ("only low-risk", "רק משימות בסיכון נמוך עוברות לצ'אט"),
                (r"more than \d+ files", "יותר מדי קבצים (עד 4)"),
                ("only S/M|only small|only S", "רק משימות קטנות (S או M) עוברות לצ'אט"),
                ("no path limit", "למשימה אין הגבלת נתיבים"),
                ("sensitive or unlimited", "הנתיבים נוגעים באזור רגיש או בלתי מוגבל"),
                ("security topic", "הטקסט מזכיר נושא אבטחה"),
                ("marked sensitive", "המשימה סומנה כרגישה כשנכנסה"),
                (r"hub, a connector or private data \(", "הנתיבים נוגעים ב-hub, בקונקטור או במידע פרטי"),
                ("text is about private data", "הטקסט עוסק במידע פרטי, בקונקטור או ב-hub"),
                ("already tried twice", "צ'אט כבר ניסה פעמיים"),
                ("research and report", "משימות מחקר לא עוברות לצ'אט"),
            ].into_iter().find(|(pattern, _)| matches(pattern, false, &why)).map_or(why.as_str(), |(_, he)| he);
            no(&why, he)
        }
    }
}

/// The picture operation a button can offer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PictureAction {
    /// Upscale a PNG four times.
    Upscale,
    /// Remove the background from a library picture.
    RemoveBackground,
}

/// Library picture data read by a button.
pub struct Picture {
    /// The original asset id.
    pub id: String,
    /// The original media type.
    pub mime_type: String,
    /// The original bytes.
    pub bytes: Vec<u8>,
}

/// The library and image services supplied by a caller of a button tool.
pub trait QuickToolHost {
    /// Whether the service is offered.
    fn available(&self, action: PictureAction) -> bool;
    /// Whether the offered service is set up.
    fn ready(&self, action: PictureAction) -> Result<bool, String>;
    /// Reads one picture by id without modifying it.
    fn picture(&mut self, id: &str) -> Result<Option<Picture>, String>;
    /// Reports the job phase before image processing.
    fn progress(&mut self, phase: &str);
    /// Runs the selected service, using the request's cancellation context.
    fn transform(&mut self, action: PictureAction, bytes: &[u8]) -> Result<Vec<u8>, String>;
    /// Saves a new PNG with a reference to the original asset.
    fn save_png(&mut self, bytes: &[u8], source_model: &str, original: &str) -> Result<String, String>;
}

fn asset_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Str(s) => s.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(asset_string).collect::<Vec<_>>().join(","),
        _ => value.write(),
    }
}

/// An available picture button and its declared tool spec.
pub struct QuickTool {
    action: PictureAction,
    name: &'static str,
}

impl QuickTool {
    /// Returns the safe tool declaration.
    pub fn spec(&self) -> Value {
        let description = match self.action {
            PictureAction::Upscale => "Upscale a picture 4× (Real-ESRGAN, on this computer).",
            PictureAction::RemoveBackground => "Remove a picture's background (rembg + BiRefNet, on this computer).",
        };
        let input_schema = object([
            ("type", Value::text("object")),
            ("properties", object([("asset", object([("type", Value::text("string"))]))])),
            ("required", Value::Arr(vec![Value::text("asset")])),
        ]);
        object([
            ("risk", Value::text("safe")),
            ("spec", object([("name", Value::text(self.name)), ("description", Value::text(description)), ("inputSchema", input_schema)])),
        ])
    }

    /// Runs the button against its library and produces the output for the chat.
    pub fn run(&self, input: &Value, host: &mut dyn QuickToolHost) -> Result<Value, String> {
        let (unready, phase, model) = match self.action {
            PictureAction::Upscale => ("The upscaler is not set up yet. Set it up in the Image editor (Upscale), then press Upscale again.", "upscaling", "upscale-4x"),
            PictureAction::RemoveBackground => ("The background remover is not set up yet. Set it up in the Image editor (Remove background), then press it again.", "cutting out", "remove-background"),
        };
        if !host.ready(self.action)? {
            return Ok(object([("output", Value::text(unready))]));
        }
        let id = input.get("asset").map_or_else(String::new, asset_string);
        let picture = host.picture(&id)?.filter(|p| p.mime_type.starts_with("image/"))
            .ok_or("That picture is not in KesherAI's library any more.")?;
        if self.action == PictureAction::Upscale && picture.mime_type != "image/png" {
            return Ok(object([("output", Value::text("Only PNG pictures can be upscaled here; open it in the Image editor to convert it."))]));
        }
        host.progress(phase);
        let bytes = host.transform(self.action, &picture.bytes)?;
        let id = host.save_png(&bytes, model, &picture.id)?;
        let output = match self.action {
            PictureAction::Upscale => format!("Upscaled the picture 4× (new picture {id})."),
            PictureAction::RemoveBackground => format!("Removed the background (new picture {id})."),
        };
        Ok(object([("output", Value::text(output)), ("assetIds", Value::Arr(vec![Value::text(id)]))]))
    }
}

/// Builds a picture button when its backing service is present.
pub fn quick_tool(name: &str, host: &dyn QuickToolHost) -> Option<QuickTool> {
    let (name, action) = match name {
        "upscale_image" => ("upscale_image", PictureAction::Upscale),
        "remove_background" => ("remove_background", PictureAction::RemoveBackground),
        _ => return None,
    };
    host.available(action).then_some(QuickTool { action, name })
}
