//! Automatic update waiting and chat install offers. Library only.

pub const GIVE_UP_MS: i64 = 6 * 3_600_000;
pub const RETRY_AFTER_FAIL_MS: i64 = 3_600_000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WaitMemory {
    pub waiting_since: Option<i64>,
    pub gave_up_until: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WaitStep {
    Idle,
    Install,
    Wait,
    GiveUp,
    Paused,
}

use crate::engines::js::{entries, truthy};
use kesher_base::json::Value;
use std::sync::{mpsc::Receiver, Arc, Mutex};
use std::time::Duration;

const DAY_MS: i64 = 86_400_000;

/// Returns running chats in JavaScript's Object.entries order.
pub fn blocking_chats(chats: &Value) -> Result<Vec<String>, String> {
    fn running(key: String, activity: &Value) -> Result<Option<String>, String> {
        if matches!(activity, Value::Null) {
            return Err("Cannot read properties of null (reading 'status')".into());
        }
        Ok((activity.get("status").and_then(Value::as_str) == Some("running")).then_some(key))
    }

    match chats {
        Value::Null => Err("Cannot convert undefined or null to object".into()),
        Value::Arr(items) => items.iter().enumerate().map(|(i, v)| running(i.to_string(), v)).filter_map(Result::transpose).collect(),
        _ => entries(chats).into_iter().map(|(k, v)| running(k.to_owned(), v)).filter_map(Result::transpose).collect(),
    }
}

// Only the sign of JavaScript's numeric coercion matters for the two counters.
fn positive(value: &Value) -> bool {
    match value {
        Value::Bool(value) => *value,
        Value::Num(_) => value.as_f64().is_some_and(|n| n > 0.0),
        Value::Str(text) => {
            let text = text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
            let mut prefixes = [("0x", "0X", 16), ("0o", "0O", 8), ("0b", "0B", 2)].into_iter();
            if let Some((digits, radix)) = prefixes.find_map(|(lo, hi, radix)| {
                text.strip_prefix(lo).or_else(|| text.strip_prefix(hi)).map(|digits| (digits, radix))
            }) {
                digits.chars().all(|c| c.is_digit(radix)) && digits.chars().any(|c| c != '0')
            } else {
                matches!(text, "Infinity" | "+Infinity")
                    || (text.bytes().any(|b| b.is_ascii_digit()) && text.parse::<f64>().is_ok_and(|n| n > 0.0))
            }
        }
        Value::Arr(items) if items.len() == 1 => match &items[0] {
            Value::Str(_) | Value::Num(_) | Value::Arr(_) => positive(&items[0]),
            _ => false,
        },
        _ => false,
    }
}

/// Gives the ordered busy reasons. Game mode never holds an update.
pub fn busy_reasons(state: &Value) -> Result<Vec<&'static str>, String> {
    if matches!(state, Value::Null) {
        return Err("Cannot read properties of null (reading 'chats')".into());
    }
    Ok([
        ("chats", "chat", positive as fn(&Value) -> bool),
        ("selfWork", "self-work", truthy),
        ("downloads", "download", positive),
        ("updating", "update", truthy),
        ("study", "study", truthy),
        ("agentTask", "agent", truthy),
        ("engineBusy", "engine", truthy),
        ("localRuns", "local-run", truthy),
        ("lead", "lead", truthy),
    ]
    .into_iter()
    .filter_map(|(key, reason, test)| state.get(key).is_some_and(test).then_some(reason))
    .collect())
}

pub fn is_free(state: &Value) -> Result<bool, String> {
    busy_reasons(state).map(|reasons| reasons.is_empty())
}

/// Next local midnight. The offset provider returns local minus UTC milliseconds at the given instant.
/// At a skipped midnight, advance by the gap. At a repeated midnight, use the earlier instant.
pub fn next_day(now: i64, offset_at: impl Fn(i64) -> i64) -> i64 {
    let midnight = ((now + offset_at(now)).div_euclid(DAY_MS) + 1) * DAY_MS;
    let before = midnight - offset_at(midnight - DAY_MS);
    let after = midnight - offset_at(midnight + DAY_MS);
    [before, after]
        .into_iter()
        .filter(|&instant| instant + offset_at(instant) == midnight)
        .min()
        .unwrap_or(before)
}

pub fn wait_step(
    memory: &mut WaitMemory,
    now: i64,
    ready: bool,
    free: bool,
    give_up_ms: Option<i64>,
    offset_at: impl Fn(i64) -> i64,
) -> WaitStep {
    if memory.gave_up_until.is_some_and(|until| now < until) {
        return WaitStep::Paused;
    }
    memory.gave_up_until = None;
    if !ready || free {
        memory.waiting_since = None;
        return if ready { WaitStep::Install } else { WaitStep::Idle };
    }
    let since = *memory.waiting_since.get_or_insert(now);
    if now - since < give_up_ms.unwrap_or(GIVE_UP_MS) {
        return WaitStep::Wait;
    }
    memory.waiting_since = None;
    memory.gave_up_until = Some(next_day(now, offset_at));
    WaitStep::GiveUp
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InstallableInfo {
    pub id: &'static str,
    pub he: &'static str,
    pub en: &'static str,
    pub about_he: &'static str,
    pub about_en: &'static str,
    pub folder: &'static str,
}

impl InstallableInfo {
    pub fn to_value(self) -> Value {
        object([
            ("id", Value::text(self.id)),
            ("he", Value::text(self.he)),
            ("en", Value::text(self.en)),
            ("aboutHe", Value::text(self.about_he)),
            ("aboutEn", Value::text(self.about_en)),
            ("folder", Value::text(self.folder)),
        ])
    }
}

const fn item(id: &'static str, he: &'static str, en: &'static str, about_he: &'static str, about_en: &'static str, folder: &'static str) -> InstallableInfo {
    InstallableInfo { id, he, en, about_he, about_en, folder }
}

pub const INSTALLABLES: &[InstallableInfo] = &[
    item("image-model", "מודל תמונות", "Image model", "יוצר תמונות במחשב שלך (Qwen-Image או FLUX, לפי כרטיס המסך).", "Makes pictures on your computer (Qwen-Image or FLUX, by your graphics card).", "models"),
    item("video-model", "מודל וידאו", "Video model", "יוצר סרטונים קצרים במחשב שלך (Wan 2.1).", "Makes short videos on your computer (Wan 2.1).", "models"),
    item("comfyui", "ComfyUI", "ComfyUI", "מנוע זרימות לתמונות ווידאו מתקדמים.", "A workflow engine for advanced pictures and video.", "engines"),
    item("chat-engine", "מנוע הצ'אט המובנה", "Built-in chat engine", "llama.cpp: מריץ מודלי שפה במחשב שלך.", "llama.cpp: runs language models on your computer.", "engines"),
    item("speech-to-text", "המרת דיבור לטקסט", "Speech to text", "whisper.cpp: מתמלל הקלטות וסרטונים.", "whisper.cpp: transcribes recordings and videos.", "engines"),
    item("text-to-speech", "הקראה בקול", "Text to speech", "Kokoro: מקריא טקסט בקול טבעי.", "Kokoro: reads text aloud in a natural voice.", "engines"),
    item("vision-model", "מודל ראייה למחשב ולדפדפן", "Computer & browser vision model", "Qwen3-VL 8B: מוצא כפתורים ואייקונים בצילום מסך כשאין להם שם (משחקים, Unity, קנבס).", "Qwen3-VL 8B: finds buttons and icons on a screenshot when they have no name (games, Unity, canvases).", "vision"),
    item("vision-model-uitars", "UI-TARS (ראייה למחשב)", "UI-TARS (computer vision)", "UI-TARS-1.5 7B: מודל שאומן למצוא דברים על המסך; דעה שנייה לבדיקת מודלי הראייה.", "UI-TARS-1.5 7B: trained to find things on screens; a second opinion for the vision test.", "vision"),
    item("image-editor", "עורך תמונות", "Image editor", "עורך שכבות בסגנון פוטושופ: מסכות, כלים עם AI והחזרת התוצאה לעורך שממנו באת.", "A layered editor after Photoshop: masks, AI tools, and the result goes back to the editor you came from.", "plugins"),
    item("video-editor", "עורך וידאו", "Video editor", "ציר זמן בסגנון CapCut: פיצול, קיצוץ וייצוא חזרה לצ'אט.", "A timeline after CapCut: split, trim and export back to the chat.", "plugins"),
    item("sound-editor", "עורך סאונד", "Sound editor", "גל קול בסגנון Audition: חיתוך, דהייה, עוצמה ותמלול.", "A waveform after Audition: cut, fade, volume and the transcript.", "plugins"),
    item("model-editor", "עורך תלת ממד", "3D editor", "חלקים, חומרים ומידות של מודל תלת ממד בסגנון Blender.", "Parts, materials and measurements of a 3D model, after Blender.", "plugins"),
    item("sympy", "פתרון משוואות (SymPy)", "Equation solving (SymPy)", "פותר במדויק מערכות משוואות ומשוואות בחזקות גבוהות (Python ו-SymPy).", "Solves systems of equations and higher powers exactly (Python and SymPy).", "engines"),
    item("ffmpeg", "FFmpeg", "FFmpeg", "קורא וממיר קבצי שמע ווידאו.", "Reads and converts audio and video files.", "engines"),
    item("dep-acp", "סוכני קוד (ACP)", "Coding agents (ACP)", "מחבר סוכני קוד חיצוניים כמו Gemini CLI ו-Claude Code לצ'אט.", "Connects outside coding agents such as Gemini CLI and Claude Code to the chat.", "deps"),
    item("dep-terminal", "מסוף מלא", "Full terminal", "מסוף אמיתי עם צבעים ותוכניות אינטראקטיביות.", "A real terminal with colours and interactive programs.", "deps"),
    item("dep-docx", "ייצוא Word", "Word export", "שומר מסמכים וטבלאות כקובץ Word.", "Saves documents and tables as a Word file.", "deps"),
    item("dep-zip", "קובצי ZIP", "Zip files", "פותח ויוצר קובצי ZIP, גם בתוך Word, Excel ו-PowerPoint.", "Opens and makes zip files, also inside Word, Excel and PowerPoint.", "deps"),
    item("dep-mammoth", "קריאת Word", "Word reading", "קורא קובצי Word לצ'אט ולתצוגה מקדימה.", "Reads Word files for the chat and for previews.", "deps"),
    item("dep-sharp", "עיבוד תמונות מהיר", "Fast picture processing", "מקטין, חותך וממיר תמונות מהר (תמונות ממוזערות, מסגרות טלפון).", "Resizes, crops and converts pictures fast (thumbnails, phone frames).", "deps"),
    item("dep-ocr", "קריאת טקסט מתמונות (OCR)", "Reading text from pictures (OCR)", "מוציא טקסט מתמונות וסריקות.", "Reads text from pictures and scans.", "deps"),
    item("dep-fsrs", "חזרות מרווחות", "Spaced repetition", "מתזמן כרטיסי לימוד לפי מתי כדאי לחזור עליהם.", "Schedules study cards for when you should review them.", "deps"),
];

fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

pub const OFFER_INSTALL_TOOL: &str = "offer_install";

/// A read-only chat tool. The actual installation is initiated by the user.
pub struct OfferInstallTool<F> {
    ready: F,
}

pub fn offer_install_tool<F>(ready: F) -> OfferInstallTool<F>
where
    F: Fn(&str) -> Result<bool, String>,
{
    OfferInstallTool { ready }
}

impl<F: Fn(&str) -> Result<bool, String>> OfferInstallTool<F> {
    pub fn risk(&self) -> &'static str {
        "read"
    }

    pub fn spec(&self) -> Value {
        let descriptions = INSTALLABLES.iter().map(|item| format!("{} ({})", item.id, item.about_en)).collect::<Vec<_>>().join("; ");
        object([
            ("name", Value::text(OFFER_INSTALL_TOOL)),
            ("description", Value::text(format!("Show the user an Install button for something this request needs that is not installed. Ids: {descriptions}. After calling it, tell the user in one short sentence and stop; the chat continues by itself once it is installed."))),
            ("inputSchema", object([
                ("type", Value::text("object")),
                ("properties", object([
                    ("id", object([("type", Value::text("string")), ("enum", Value::Arr(INSTALLABLES.iter().map(|item| Value::text(item.id)).collect()))])),
                    ("why", object([("type", Value::text("string")), ("description", Value::text("Why the request needs it, in the user's language (one short line)."))])),
                ])),
                ("required", Value::Arr(vec![Value::text("id")])),
            ])),
        ])
    }

    pub fn run(&self, input: &Value) -> Result<Value, String> {
        if matches!(input, Value::Null) {
            return Err("Cannot read properties of null (reading 'id')".into());
        }
        let id = input.get("id").and_then(Value::as_str);
        let item = INSTALLABLES.iter().find(|item| Some(item.id) == id).ok_or_else(|| {
            let ids = INSTALLABLES.iter().map(|item| item.id).collect::<Vec<_>>().join(", ");
            format!("Unknown id. Use one of: {ids}.")
        })?;
        let name = item.en;
        let output = if (self.ready)(item.id).unwrap_or(false) {
            format!("{name} is already installed. Go on with the request.")
        } else {
            format!("The Install button for {name} is shown in the chat. Tell the user in one short sentence and stop here; after it is installed the chat continues by itself.")
        };
        Ok(object([("output", Value::text(output))]))
    }
}

/// The two clocks correspond to the waiter's optional clock and JavaScript's Date.now.
pub trait InstallTiming: Send + Sync {
    fn now(&self) -> i64;
    fn check_now(&self) -> i64 {
        self.now()
    }
    fn offset_at(&self, instant: i64) -> i64;

    /// Dispatches the initial look without blocking the caller.
    fn dispatch(&self, tick: Box<dyn FnOnce() + Send>);

    /// Starts a repeating callback. Callbacks must be deferred, and dropping the handle
    /// must cancel future callbacks without waiting for an in-flight callback.
    fn interval(&self, every: Duration, tick: Box<dyn Fn() + Send + Sync>) -> Box<dyn Send>;
}

pub trait InstallDrain: Send + Sync {
    fn begin(&self);
    fn end(&self, keep_code: bool);
    fn take_long_notice(&self) -> bool;
}

/// Checks return a receiver promptly so a slow or stalled check can be timed out.
pub type InstallCheck<T> = Box<dyn Fn() -> Receiver<Result<T, String>> + Send + Sync>;
pub type InstallAction = Box<dyn Fn() -> Result<(), String> + Send + Sync>;

pub struct InstallWhenFreeDeps {
    pub timing: Box<dyn InstallTiming>,
    pub state: InstallCheck<Value>,
    pub available: InstallCheck<bool>,
    pub apply: InstallAction,
    pub before_apply: Option<InstallAction>,
    pub on_long_drain: Option<InstallAction>,
    pub on_free: Option<InstallAction>,
    pub allowed: Option<Box<dyn Fn() -> bool + Send + Sync>>,
    pub drain: Option<Box<dyn InstallDrain>>,
    pub every_ms: Option<u64>,
    pub look_ms: Option<u64>,
    pub check_every_ms: Option<i64>,
    pub free_every_ms: Option<i64>,
    pub give_up_ms: Option<i64>,
}

impl InstallWhenFreeDeps {
    pub fn new(
        timing: Box<dyn InstallTiming>,
        state: InstallCheck<Value>,
        available: InstallCheck<bool>,
        apply: InstallAction,
    ) -> Self {
        Self {
            timing, state, available, apply,
            before_apply: None, on_long_drain: None, on_free: None, allowed: None, drain: None,
            every_ms: None, look_ms: None, check_every_ms: None, free_every_ms: None, give_up_ms: None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct WhenFreeStatus {
    pub on: bool,
    pub waiting_since: Option<i64>,
    pub gave_up_until: Option<i64>,
    pub blocked_by: Vec<&'static str>,
    pub outside_hours: bool,
    pub last_error: Option<String>,
}

impl WhenFreeStatus {
    pub fn to_value(&self) -> Value {
        let mut fields = vec![("on".into(), Value::Bool(self.on))];
        for (key, value) in [("waitingSince", self.waiting_since), ("gaveUpUntil", self.gave_up_until)] {
            if let Some(value) = value {
                fields.push((key.into(), Value::Num(value.to_string())));
            }
        }
        fields.push(("blockedBy".into(), Value::Arr(self.blocked_by.iter().map(|&reason| Value::text(reason)).collect())));
        if self.outside_hours {
            fields.push(("outsideHours".into(), Value::Bool(true)));
        }
        if let Some(error) = &self.last_error {
            fields.push(("lastError".into(), Value::text(error)));
        }
        Value::Obj(fields)
    }
}

#[derive(Default)]
struct WaiterState {
    timer: Option<Box<dyn Send>>,
    last_check: i64,
    ready: bool,
    busy: bool,
    wait: WaitMemory,
    blocked_by: Vec<&'static str>,
    last_free: i64,
    applying: bool,
    last_error: Option<String>,
    outside_hours: bool,
}

pub struct InstallWhenFree {
    deps: InstallWhenFreeDeps,
    state: Mutex<WaiterState>,
}

impl InstallWhenFree {
    pub fn new(deps: InstallWhenFreeDeps) -> Arc<Self> {
        Arc::new(Self { deps, state: Mutex::default() })
    }

    pub fn on(&self) -> bool {
        self.state.lock().unwrap().timer.is_some()
    }

    /// Turns waiting on or off. Enabling starts a look immediately.
    pub fn set(self: &Arc<Self>, on: bool) {
        if !on {
            self.stop();
            return;
        }
        let start = {
            let mut state = self.state.lock().unwrap();
            if state.timer.is_some() {
                return;
            }
            state.last_check = 0;
            state.ready = false;
            let weak = Arc::downgrade(self);
            state.timer = Some(self.deps.timing.interval(
                Duration::from_millis(self.deps.every_ms.unwrap_or(30_000)),
                Box::new(move || {
                    if let Some(waiter) = weak.upgrade() {
                        waiter.tick();
                    }
                }),
            ));
            let start = !state.busy;
            state.busy = true;
            start
        };
        if start {
            let waiter = self.clone();
            self.deps.timing.dispatch(Box::new(move || {
                waiter.finish_tick();
            }));
        }
    }

    pub fn status(&self) -> WhenFreeStatus {
        let now = self.deps.timing.now();
        let state = self.state.lock().unwrap();
        WhenFreeStatus {
            on: state.timer.is_some(),
            waiting_since: state.wait.waiting_since,
            gave_up_until: state.wait.gave_up_until.filter(|&until| now < until),
            blocked_by: state.blocked_by.clone(),
            outside_hours: state.outside_hours,
            last_error: state.last_error.clone(),
        }
    }

    /// Reports a failed install started by this waiter and resumes with a one-hour pause.
    pub fn apply_failed(self: &Arc<Self>, error: &str) {
        let now = self.deps.timing.now();
        {
            let mut state = self.state.lock().unwrap();
            if !state.applying {
                return;
            }
            state.applying = false;
            state.last_error = Some(String::from_utf16_lossy(&error.encode_utf16().take(500).collect::<Vec<_>>()));
            state.wait.waiting_since = None;
            state.wait.gave_up_until = Some(now + RETRY_AFTER_FAIL_MS);
        }
        self.end_drain(false);
        self.set(true);
    }

    pub fn stop(&self) {
        self.halt();
        self.end_drain(false);
    }

    fn halt(&self) {
        let timer = self.state.lock().unwrap().timer.take();
        drop(timer);
    }

    fn end_drain(&self, keep_code: bool) {
        if let Some(drain) = &self.deps.drain {
            drain.end(keep_code);
        }
    }

    fn check<T>(&self, check: &InstallCheck<T>) -> Result<T, String> {
        check().recv_timeout(Duration::from_millis(self.deps.look_ms.unwrap_or(60_000)))
            .map_err(|error| error.to_string())?
    }

    /// Runs one look. An overlapping look returns immediately.
    pub fn tick(self: &Arc<Self>) -> bool {
        {
            let mut state = self.state.lock().unwrap();
            if state.busy || state.timer.is_none() {
                return false;
            }
            state.busy = true;
        }
        self.finish_tick()
    }

    fn finish_tick(self: &Arc<Self>) -> bool {
        let result = self.look();
        if result.is_err() && !self.on() {
            self.end_drain(false);
        }
        self.state.lock().unwrap().busy = false;
        result.unwrap_or(false)
    }

    fn version_ready(&self) -> bool {
        let now = self.deps.timing.check_now();
        {
            let mut state = self.state.lock().unwrap();
            if state.ready && now - state.last_check <= self.deps.check_every_ms.unwrap_or(300_000) {
                return true;
            }
            state.last_check = now;
        }
        let ready = self.check(&self.deps.available).unwrap_or(false);
        self.state.lock().unwrap().ready = ready;
        ready
    }

    fn look(self: &Arc<Self>) -> Result<bool, String> {
        let ready = self.version_ready();
        let outside_hours = self.deps.allowed.as_ref().is_some_and(|allowed| !allowed());
        let now = self.deps.timing.now();
        let (free_due, paused) = {
            let mut state = self.state.lock().unwrap();
            state.outside_hours = outside_hours;
            if outside_hours {
                state.wait.waiting_since = None;
                state.blocked_by.clear();
            }
            (
                self.deps.on_free.is_some() && now - state.last_free >= self.deps.free_every_ms.unwrap_or(3_600_000),
                state.wait.gave_up_until.is_some_and(|until| now < until),
            )
        };
        if outside_hours {
            self.end_drain(true);
            return Ok(false);
        }
        let blocked = if (ready && !paused) || free_due {
            busy_reasons(&self.check(&self.deps.state)?)?
        } else {
            Vec::new()
        };
        let free = blocked.is_empty();
        let now = self.deps.timing.now();
        let step = {
            let mut state = self.state.lock().unwrap();
            state.blocked_by = blocked;
            wait_step(&mut state.wait, now, ready, free, self.deps.give_up_ms, |instant| self.deps.timing.offset_at(instant))
        };
        let drain = self.deps.drain.as_deref();
        if let Some(drain) = drain {
            if matches!(step, WaitStep::Wait | WaitStep::Install) {
                drain.begin();
            } else {
                drain.end(false);
            }
        }
        if step == WaitStep::Idle && free_due && free {
            let now = self.deps.timing.now();
            self.state.lock().unwrap().last_free = now;
            run_optional(&self.deps.on_free);
        }
        if step == WaitStep::Wait && drain.is_some_and(InstallDrain::take_long_notice) {
            run_optional(&self.deps.on_long_drain);
        }
        Ok(step == WaitStep::Install && self.install())
    }

    fn install(self: &Arc<Self>) -> bool {
        self.halt();
        run_optional(&self.deps.before_apply);
        {
            let mut state = self.state.lock().unwrap();
            state.applying = true;
            state.last_error = None;
        }
        if let Err(error) = (self.deps.apply)() {
            self.apply_failed(&error);
            return false;
        }
        true
    }
}

fn run_optional(action: &Option<InstallAction>) {
    if let Some(action) = action {
        let _ = action();
    }
}
