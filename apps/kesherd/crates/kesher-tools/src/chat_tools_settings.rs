//! The chat's allowlisted settings and the approval card for changing them.

use grep_matcher::Matcher;
use kesher_base::{js, json::Value};

/// One setting the chat can change.
pub struct Settable {
    /// The setting's key in the configuration.
    pub key: &'static str,
    /// Its description in the tool schema.
    pub about: &'static str,
    check: Check,
}

#[derive(Clone, Copy)]
enum Check {
    Bool,
    Int(i32, i32),
    Choice(&'static [&'static str], &'static str),
    Monitor,
    HangMinutes,
    Exploration,
    Model(&'static str),
    CodexAskModel,
    /// The second value: whether 1000000000 ("no limit") is also accepted.
    DailyCap(i32, bool),
    Airport,
    Language,
    ActiveModel,
}

const fn setting(key: &'static str, about: &'static str, check: Check) -> Settable {
    Settable { key, about, check }
}

use Check::*;

const THINKING: Check = Choice(&["", "low", "high"], "Choose low, high or an empty string. בחרו low, high או ריק.");
const CODEX_EFFORT: Check = Choice(&["low", "medium", "high"], "Choose low, medium or high. בחרו low, medium או high.");

/// The settings the chat may change, in the order shown in the tool schema.
#[rustfmt::skip]
pub static SETTABLE: &[Settable] = &[
    setting("shortAnswers", "Keep answers short like Claude, on local models (default on). תשובות קצרות.", Bool),
    setting("shortAnswerLines", "The most lines of a short answer (default 25). אורך תשובה בשורות.", Int(10, 100)),
    setting("smallTurns", "Simple messages go to a smaller model beside the main one (default on). מודל קטן להודעות פשוטות.", Bool),
    setting("toolCap", "The most tools offered to the model in one turn. כמה כלים מוצעים למודל.", Int(8, 80)),
    setting("stopOnLowMemory", "Stop a run when this computer's memory is nearly full (default on). לעצור כשהזיכרון נגמר.", Bool),
    setting("chat.runGuardAdvise", "The run guard advises a chat that repeats itself (default on). עצה לצ'אט שנתקע בלולאה.", Bool),
    setting("chat.outputFilter", "The noise filter for command output in chats: off, light (default), normal or strict. סינון פלט של פקודות.",
        Choice(&["off", "light", "normal", "strict"], "Choose off, light, normal or strict. בחרו off, light, normal או strict.")),
    setting("kesherd.enabled", "kesherd (the Rust service beside the app): the desktop app starts it when its program is installed, and the health page shows its version.", Bool),
    setting("computer.visionGpu", "The graphics card (number from 0) the screen-reading (vision) model keeps to on a PC with two cards; -1: the usual choice. Applies from its next picture. כרטיס המסך של מודל הראייה.", Int(-1, 15)),
    setting("engines.noDayLoads", "No local model loads on its own between 08:00 and 23:00 unless you acted (off: allowed by day too).", Bool),
    setting("meetings.keepRecording", "Keep meeting recordings (off: deleted after the write-up).", Bool),
    setting("meetings.keepRecordingDays", "How many days a kept meeting recording stays.", Int(1, 3650)),
    setting("meetings.speakers", "Tell the people on a call apart.", Bool),
    setting("notifications.desktop", "A notification on this computer when long work ends.", Bool),
    setting("notifications.waiting", "Tell when an agent waits for an approval or an answer.", Bool),
    setting("notifications.minSeconds", "Notify only for work that took at least this many seconds.", Int(0, 86_400)),
    setting("notifications.includeText", "Put the start of the answer in the notification.", Bool),
    setting("remoteDesktop.defaultMonitor", "The monitor the phone's remote-control view opens on: a monitor id, primary (the main one) or all. A view choice only; access and the PIN stay in Settings. המסך שנפתח בטלפון בשליטה מרחוק.", Monitor),
    setting("taskInbox.batchApi", "Batch API: at night, research tasks without sensitive content go to the Anthropic or Gemini batch endpoint (about half price, answers within a day; needs a paid API key in that connection). Off by default. מחקר לילי דרך Batch API בחצי מחיר.", Bool),
    setting("taskInbox.leadAutoResume", "Start the lead session again, as a Claude Code run on this PC (uses the Claude plan), when it does not come back after KesherAI restarts.", Bool),
    setting("taskInbox.nightSelfCheck", "The night self-check: every 20 minutes between 23:00 and 08:00, without a model, starts waiting tasks on an idle Claude Code, moves stuck tasks and re-runs one that failed on a test approval (on unless false).", Bool),
    setting("taskInbox.hangMinutes", "Stop a running task with no new step for this many minutes as hung and free its executor (10-240, default 45; 0 = off). עצירת משימה תקועה.", HangMinutes),
    setting("taskInbox.dispatch.on", "The task dispatcher: orders the waiting tasks and picks the agent for \"auto\" tasks (default on). מתזמן המשימות.", Bool),
    setting("taskInbox.dispatch.exploration", "How much the dispatcher tries agents with few runs, 0 to 1 (default 0.3). כמה המתזמן מנסה סוכנים עם מעט ריצות.", Exploration),
    setting("taskInbox.notWhileGame", "Waiting tasks do not start while a game runs on this PC (default on). לא להתחיל משימות בזמן משחק.", Bool),
    setting("taskInbox.claude.maxTurns", "Claude Code: the most turns one task run may take (default 80); a run past it is stopped.", Int(5, 500)),
    setting("taskInbox.claude.maxTokens", "Claude Code: the most tokens one task run may use, cache reads included (0 = no cap); a run past it is stopped.", Int(0, 2_000_000_000)),
    setting("taskInbox.claude.sameFailureStop", "Claude Code: stop a task run when the same check fails this many times with the same error (default 2; 0 = off) and ask for a narrower task.", Int(0, 10)),
    setting("taskInbox.claude.model", "Claude Code task model (default sonnet; empty uses Claude Code's own default). מודל Claude Code למשימות.", Model(r"^(?-u:[\w.:\[\]-]{1,80})$")),
    setting("taskInbox.claude.effort", "Claude Code task reasoning (low, medium, high, or empty for Claude Code's own; default medium). רמת חשיבה למשימות Claude Code.",
        Choice(&["", "low", "medium", "high"], "Choose low, medium, high or an empty string. בחרו low, medium, high או ריק.")),
    setting("taskInbox.claude.cheapSmall", "Run small Claude Code tasks (docs only, style, one file) on the small Claude model at low effort (default on). משימות קטנות על מודל Claude קטן.", Bool),
    setting("taskInbox.localThinking", "Local model reasoning in self-work task runs (low, high, or empty for the model's own; default low). רמת חשיבה למודל המקומי בהרצות עצמיות.", THINKING),
    setting("taskInbox.ghostcli.thinking", "GhostCLI task reasoning (low, high, or empty for the model's own; default low). רמת חשיבה למשימות GhostCLI.", THINKING),
    setting("taskInbox.opencode.thinking", "OpenCode Go task reasoning (low, high, or empty for the model's own; default low). רמת חשיבה למשימות OpenCode Go.", THINKING),
    setting("taskInbox.geminiCode.thinking", "Gemini code task reasoning (low, high, or empty for the model's own; default low). רמת חשיבה למשימות Gemini קוד.", THINKING),
    setting("taskInbox.failover.askFirst", "When a provider runs out, ask the lead chat before moving waiting tasks to another provider (default on; off: they move by themselves). לשאול לפני העברת משימות לספק אחר.", Bool),
    setting("taskInbox.codex.model", "Codex task model (default gpt-6.2-sol; empty uses the CLI default). מודל Codex למשימות.", Model(r"^(?-u:[\w.:/-]{1,80})$")),
    setting("taskInbox.codex.effort", "Codex task reasoning (low, medium, high; default medium). רמת חשיבה למשימות Codex.", CODEX_EFFORT),
    setting("taskInbox.codex.askModel", "Codex quick-answer model (empty uses the task model). מודל Codex לתשובות מהירות.", CodexAskModel),
    setting("taskInbox.codex.askEffort", "Codex quick-answer reasoning (low, medium, high; default low). רמת חשיבה לתשובות מהירות של Codex.", CODEX_EFFORT),
    setting("taskInbox.codex.askCap", "Codex quick answers per day (0 disables them). מכסה יומית לתשובות מהירות של Codex.", DailyCap(2000, true)),
    setting("taskInbox.codex.parallel", "Codex tasks that run at once, each in its own worktree (default 3; more loads this PC). כמה משימות Codex רצות במקביל.", Int(1, 12)),
    setting("taskInbox.codex.dailyCap", "Codex tasks started a day (default 500; 0 stops them). מכסה יומית למשימות Codex.", DailyCap(1000, true)),
    setting("taskInbox.ghostcli.parallel", "GhostCLI tasks that run at once (default 3; more than 3 was refused with too many requests before). כמה משימות GhostCLI רצות במקביל.", Int(1, 12)),
    setting("quickAsk.providerCap", "Default daily cap per named quick-answer provider (0 disables it). מכסה יומית לתשובות מהירות לכל ספק.", DailyCap(5000, false)),
    setting("travel.origin", "The home airport trip searches start from, a 3-letter code (default TLV). שדה התעופה הביתי.", Airport),
    setting("travel.everyHours", "Price watches: how often a watched trip is checked, in hours (default 6). כל כמה שעות לבדוק מעקבי מחיר.", Int(1, 24)),
    setting("travel.dropPercent", "Price watches: tell the phone on a drop of at least this percent (default 8). ירידת מחיר באחוזים להתראה.", Int(1, 90)),
    setting("travel.dropShekel", "Price watches: tell the phone on a drop of at least this many shekels (default 150). ירידת מחיר בשקלים להתראה.", Int(10, 5000)),
    setting("speech.language", "The spoken language for dictation, e.g. \"he\", \"en\" or \"auto\".", Language),
    setting("activeModels.chat", "The chat model (its full id, as the models list shows it).", ActiveModel),
    setting("activeModels.image", "The image model (its full id, as the models list shows it).", ActiveModel),
    setting("activeModels.video", "The video model (its full id, as the models list shows it).", ActiveModel),
    setting("activeModels.music", "The music model (its full id, as the models list shows it).", ActiveModel),
    setting("activeModels.speech-to-text", "The speech-to-text model (its full id, as the models list shows it).", ActiveModel),
    setting("activeModels.text-to-speech", "The text-to-speech model (its full id, as the models list shows it).", ActiveModel),
    setting("activeModels.embedding", "The embedding model (its full id, as the models list shows it).", ActiveModel),
    setting("activeModels.3d", "The 3d model (its full id, as the models list shows it).", ActiveModel),
];

/// The stored value of a daily threshold that was turned off (daily-limit.ts).
const NO_DAILY_LIMIT: i32 = 1_000_000_000;

fn matches(source: &str, any_case: bool, value: &str) -> bool {
    js::pattern(source, any_case).is_match(value.as_bytes()).expect("matching bytes is infallible")
}

impl Settable {
    /// Validates and normalizes a supplied value. None represents JavaScript's undefined.
    pub fn check(&self, value: Option<&Value>) -> Result<Value, String> {
        let text = value.and_then(Value::as_str);
        let trimmed = text.map(js::trim);
        let error = |message: &str| Err(message.to_owned());
        match self.check {
            Bool => match (value, text) {
                (Some(Value::Bool(v)), _) => Ok(Value::Bool(*v)),
                (_, Some("true")) => Ok(Value::Bool(true)),
                (_, Some("false")) => Ok(Value::Bool(false)),
                _ => error("Give true or false."),
            },
            Int(min, max) => {
                let n = to_number(value);
                if n.fract() == 0.0 && (f64::from(min)..=f64::from(max)).contains(&n) {
                    Ok(Value::number(n))
                } else {
                    Err(format!("Give a whole number from {min} to {max}."))
                }
            }
            Choice(choices, message) => text.filter(|v| choices.contains(v)).map(Value::text).ok_or_else(|| message.to_owned()),
            Monitor => trimmed
                .filter(|v| matches(r"^(?-u:[\w.-]{1,40})$", false, v))
                .map(Value::text)
                .ok_or_else(|| "Give a monitor id, primary or all. תנו מזהה מסך, primary או all.".into()),
            HangMinutes => {
                let n = to_number(value);
                if n.fract() == 0.0 && (n == 0.0 || (10.0..=240.0).contains(&n)) {
                    Ok(Value::number(n))
                } else {
                    error("Give 0 (off) or a whole number from 10 to 240.")
                }
            }
            Exploration => {
                let n = to_number(value);
                if trimmed != Some("") && (0.0..=1.0).contains(&n) {
                    Ok(Value::number(n))
                } else {
                    error("Give a number from 0 to 1. תנו מספר בין 0 ל־1.")
                }
            }
            Model(source) => model(trimmed, source, false),
            CodexAskModel => model(trimmed, r"^(?-u:[a-z][\w.:-]{1,60})$", true),
            DailyCap(max, no_limit) => {
                let n = if let Some(digits) = trimmed.filter(|v| matches(r"^(?-u:\d+)$", false, v)) {
                    parse_number(digits)
                } else {
                    value.and_then(Value::as_f64).unwrap_or(f64::NAN)
                };
                if n.fract() == 0.0 && (0.0..=f64::from(max)).contains(&n) || no_limit && n == f64::from(NO_DAILY_LIMIT) {
                    Ok(Value::number(n))
                } else {
                    let (en, he) = if no_limit {
                        (format!(" (or {NO_DAILY_LIMIT}: no limit)"), format!(" (או {NO_DAILY_LIMIT}: ללא הגבלה)"))
                    } else {
                        Default::default()
                    };
                    Err(format!("Enter a whole number from 0 to {max}{en}. הזינו מספר שלם בין 0 ל־{max}{he}."))
                }
            }
            Airport => trimmed
                .filter(|v| matches(r"^[A-Za-z]{3}$", false, v))
                .map(|v| Value::text(v.to_ascii_uppercase()))
                .ok_or_else(|| "Give a 3-letter airport code (TLV). תנו קוד שדה תעופה בן 3 אותיות.".into()),
            Language => text
                .filter(|v| matches(r"^(auto|[a-z]{2,3}(-[A-Za-z]{2})?)$", false, v))
                .map(Value::text)
                .ok_or_else(|| "Give a language code like \"he\" or \"auto\".".into()),
            ActiveModel => text
                .filter(|v| !v.is_empty() && js::len(v) <= 300 && !matches(r"[\r\n]", false, v))
                .map(Value::text)
                .ok_or_else(|| "Give the model's id.".into()),
        }
    }
}

fn model(value: Option<&str>, source: &str, any_case: bool) -> Result<Value, String> {
    value
        .filter(|v| v.is_empty() || matches(source, any_case, v))
        .map(Value::text)
        .ok_or_else(|| "Enter a model ID or an empty string. הזינו מזהה מודל או מחרוזת ריקה.".into())
}

fn to_number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Null | Value::Bool(false)) => 0.0,
        Some(Value::Bool(true)) => 1.0,
        Some(Value::Str(s)) => parse_number(s),
        Some(v @ Value::Arr(_)) => parse_number(&string(Some(v))),
        _ => value.and_then(Value::as_f64).unwrap_or(f64::NAN),
    }
}

fn parse_number(text: &str) -> f64 {
    let text = js::trim(text);
    if text.is_empty() {
        return 0.0;
    }
    let radix = match text.as_bytes() {
        [b'0', b'x' | b'X', ..] => 16,
        [b'0', b'o' | b'O', ..] => 8,
        [b'0', b'b' | b'B', ..] => 2,
        _ => return text.parse().unwrap_or(f64::NAN),
    };
    let digits = &text[2..];
    // Radix literals have no sign or separators. Overflow is above every settings limit.
    if digits.is_empty() || !digits.bytes().all(|b| char::from(b).is_digit(radix)) {
        return f64::NAN;
    }
    u64::from_str_radix(digits, radix).map_or(f64::INFINITY, |n| n as f64)
}

fn string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Arr(items)) => items
            .iter()
            .map(|item| if *item == Value::Null { String::new() } else { string(Some(item)) })
            .collect::<Vec<_>>()
            .join(","),
        Some(v) => v.write(),
    }
}

fn show(value: Option<&Value>) -> String {
    match value {
        None => "(not set)".into(),
        Some(Value::Str(s)) => s.clone(),
        Some(v) => v.write(),
    }
}

fn find(key: &str) -> Option<&'static Settable> {
    SETTABLE.iter().find(|s| s.key == key)
}

/// Reads an allowlisted setting, leaving a missing value distinct from null.
pub fn current_setting<'a>(config: &'a Value, key: &str) -> Option<&'a Value> {
    find(key)?;
    key.split('.').try_fold(config, Value::get)
}

fn member_slot<'a>(object: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    let Value::Obj(members) = object else { return None };
    let index = members.iter().position(|(name, _)| name == key).unwrap_or_else(|| {
        members.push((key.into(), Value::Null));
        members.len() - 1
    });
    Some(&mut members[index].1)
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Str(s) => !s.is_empty(),
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

fn target<'a>(config: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    let Some((parent, _)) = key.rsplit_once('.') else { return Some(config) };
    if parent == "chat" && !config.get(parent).is_some_and(truthy) {
        let chat = member_slot(config, parent)?;
        *chat = Value::Obj(Vec::new());
        return Some(chat);
    }
    let Value::Obj(members) = config else { return None };
    let root = parent.split('.').next()?;
    let (_, group) = members.iter_mut().find(|(name, _)| name == root)?;
    if matches(r"^(?-u:taskInbox\.\w+\.\w+)$", false, key) {
        let (_, subgroup) = parent.split_once('.')?;
        let slot = member_slot(group, subgroup)?;
        if *slot == Value::Null {
            *slot = Value::Obj(Vec::new());
        }
        return Some(slot);
    }
    Some(group)
}

/// Changes an allowlisted setting after approval and calls save only after a successful update.
pub fn apply_setting<E>(
    config: &mut Value,
    key: &str,
    value: Option<&Value>,
    save: impl FnOnce(&Value) -> Result<(), E>,
) -> Result<String, E> {
    let Some(setting) = find(key) else {
        let keys = SETTABLE.iter().map(|s| s.key).collect::<Vec<_>>().join(", ");
        return Ok(format!("That setting can only be changed in Settings. These can change from a chat: {keys}."));
    };
    let checked = match setting.check(value) {
        Ok(value) => value,
        Err(message) => return Ok(format!("Not changed: {message}")),
    };
    let before = show(current_setting(config, key));
    let name = key.rsplit('.').next().expect("every key has a final part");
    let Some(slot) = target(config, key).and_then(|target| member_slot(target, name)) else {
        return Ok("Not changed: that part of the settings is missing.".into());
    };
    let after = show(Some(&checked));
    *slot = checked;
    save(config)?;
    Ok(format!("Changed {key}: {before} → {after}. It works from now on; Settings shows it too."))
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

/// The change_setting tool, bound to a configuration and its save callback.
pub struct SettingsTool<'a, Save> {
    config: &'a mut Value,
    save: Save,
}

/// Builds the chat tool. The caller presents its approval card before invoking run.
pub fn settings_tool<E, Save>(config: &mut Value, save: Save) -> SettingsTool<'_, Save>
where
    Save: FnMut(&Value) -> Result<(), E>,
{
    SettingsTool { config, save }
}

impl<E, Save> SettingsTool<'_, Save>
where
    Save: FnMut(&Value) -> Result<(), E>,
{
    /// The tool's risk, independent of the chat's approval mode.
    pub const fn risk(&self) -> &'static str {
        "exec"
    }

    /// The ordered tool specification.
    pub fn spec(&self) -> Value {
        let settings = SETTABLE.iter().map(|s| format!("{} ({})", s.key, s.about)).collect::<Vec<_>>().join("; ");
        let description = format!(
            "Change one of KesherAI's own settings when the user asks for it (the user approves a card with the old and new value first). Only these keys: {settings}. For the look (colours, text size, font) use change_look instead. Anything else is changed by the user in Settings: tell them where."
        );
        object([
            ("name", Value::text("change_setting")),
            ("description", Value::text(description)),
            ("inputSchema", object([
                ("type", Value::text("object")),
                ("properties", object([
                    ("key", object([
                        ("type", Value::text("string")),
                        ("enum", Value::Arr(SETTABLE.iter().map(|s| Value::text(s.key)).collect())),
                    ])),
                    ("value", object([("description", Value::text("The new value (true/false, a number, or text)."))])),
                ])),
                ("required", Value::Arr(vec![Value::text("key"), Value::text("value")])),
            ])),
        ])
    }

    /// The approval prompt with the previous and proposed values.
    pub fn ask_first(&self, input: &Value) -> String {
        format!("Change a KesherAI setting: {}", self.preview(input))
    }

    /// Previews the change without mutating the configuration or saving.
    pub fn preview(&self, input: &Value) -> String {
        let key = string(input.get("key"));
        let value = input.get("value");
        let checked = find(&key).and_then(|setting| setting.check(value).ok());
        format!("{key}: {} → {}", show(current_setting(self.config, &key)), show(checked.as_ref().or(value)))
    }

    /// Applies an approved change and returns its result for the model.
    pub fn run(&mut self, input: &Value) -> Result<Value, E> {
        let output = apply_setting(self.config, &string(input.get("key")), input.get("value"), &mut self.save)?;
        Ok(object([("output", Value::text(output))]))
    }
}
