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
use std::sync::{mpsc::Receiver, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
