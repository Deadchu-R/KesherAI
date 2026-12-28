//! The local model test harness (MD2.6): the TypeScript's `model-harness.ts`. Nothing here downloads or loads a model:
//! the caller passes the call into the loaded one, the clock and the video-memory reader. Library only.

use kesher_base::js;
use kesher_base::json::Value;

/// The three input sizes (tokens) the speed is measured at.
pub const HARNESS_CONTEXTS: [u32; 3] = [512, 8192, 32768];

/// A tool-call check: the model must answer with JSON that has these keys.
#[derive(Debug, Clone, Copy)]
pub struct JsonCheck {
    /// What is asked.
    pub prompt: &'static str,
    /// The keys the object must have.
    pub keys: &'static [&'static str],
}

/// The JSON suite.
pub const JSON_CHECKS: [JsonCheck; 20] = [
    JsonCheck { prompt: "Reply with only JSON: {\"tool\":\"read_file\",\"path\":\"src/a.ts\"} but for the file docs/x.md.", keys: &["tool", "path"] },
    JsonCheck { prompt: "Reply with only JSON for a call to \"run_tests\" with fields \"pattern\" (string) and \"watch\" (boolean false).", keys: &["tool", "pattern", "watch"] },
    JsonCheck { prompt: "Reply with only JSON with keys \"tool\" (\"web_search\") and \"query\" (the Hebrew word for apple).", keys: &["tool", "query"] },
    JsonCheck { prompt: "Reply with only JSON for a \"write_file\" call: \"path\" is \"notes/todo.txt\", \"content\" is \"buy milk\".", keys: &["tool", "path", "content"] },
    JsonCheck { prompt: "Reply with only JSON for a \"list_dir\" call on \"src\" with \"recursive\" set to true.", keys: &["tool", "path", "recursive"] },
    JsonCheck { prompt: "Reply with only JSON for a \"run_command\" call: \"command\" is \"git status\", \"timeoutSec\" is 30 (a number).", keys: &["tool", "command", "timeoutSec"] },
    JsonCheck { prompt: "Reply with only JSON for a \"get_weather\" call for the city Haifa with \"units\" set to \"metric\".", keys: &["tool", "city", "units"] },
    JsonCheck { prompt: "Reply with only JSON for a \"set_timer\" call: \"minutes\" is 15 (a number), \"label\" is \"tea\".", keys: &["tool", "minutes", "label"] },
    JsonCheck { prompt: "Reply with only JSON for a \"search_files\" call: \"pattern\" is \"TODO\", \"glob\" is \"*.ts\", \"limit\" is 20 (a number).", keys: &["tool", "pattern", "glob", "limit"] },
    JsonCheck { prompt: "Reply with only JSON for an \"edit_file\" call: \"path\" \"a.ts\", \"old\" \"foo\", \"new\" \"bar\".", keys: &["tool", "path", "old", "new"] },
    JsonCheck { prompt: "Reply with only JSON for an \"open_url\" call with \"url\" \"https://example.com\" and \"newTab\" false.", keys: &["tool", "url", "newTab"] },
    JsonCheck { prompt: "Reply with only JSON for a \"translate\" call: \"text\" \"good morning\", \"from\" \"en\", \"to\" \"he\".", keys: &["tool", "text", "from", "to"] },
    JsonCheck { prompt: "Reply with only JSON for a \"send_message\" call with \"to\" \"team\" and \"body\" \"build is green\".", keys: &["tool", "to", "body"] },
    JsonCheck { prompt: "Reply with only JSON for a \"create_task\" call: \"title\" \"fix login\", \"priority\" \"high\", \"tags\" an array with \"bug\".", keys: &["tool", "title", "priority", "tags"] },
    JsonCheck { prompt: "Reply with only JSON for a \"read_file\" call with \"path\" \"package.json\", \"offset\" 0 and \"limit\" 40 (numbers).", keys: &["tool", "path", "offset", "limit"] },
    JsonCheck { prompt: "Reply with only JSON for a \"generate_image\" call: \"prompt\" \"a red kite\", \"width\" 512, \"height\" 512 (numbers).", keys: &["tool", "prompt", "width", "height"] },
    JsonCheck { prompt: "Reply with only JSON for a \"memory_read\" call with \"key\" \"favourite_color\".", keys: &["tool", "key"] },
    JsonCheck { prompt: "Reply with only JSON for a \"delete_file\" call with \"path\" \"tmp/old.log\" and \"confirm\" true.", keys: &["tool", "path", "confirm"] },
    JsonCheck { prompt: "Reply with only JSON for a \"convert_units\" call: \"value\" 5 (a number), \"from\" \"km\", \"to\" \"mi\".", keys: &["tool", "value", "from", "to"] },
    JsonCheck { prompt: "Reply with only JSON for a \"calendar_add\" call: \"title\" \"dentist\", \"date\" \"2026-12-10\", \"time\" \"09:30\".", keys: &["tool", "title", "date", "time"] },
];

/// What a Hebrew check looks at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Axis {
    /// `instruction`.
    Instruction,
    /// `mixed`.
    Mixed,
    /// `rtl-code`.
    RtlCode,
    /// `summary`.
    Summary,
}

impl Axis {
    /// The name.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Instruction => "instruction",
            Self::Mixed => "mixed",
            Self::RtlCode => "rtl-code",
            Self::Summary => "summary",
        }
    }

    /// Whether the answer passes this check.
    pub fn passes(self, text: &str) -> bool {
        let hebrew = |c: char| ('\u{590}'..='\u{5ff}').contains(&c);
        match self {
            // Jerusalem, and no English word.
            Self::Instruction => text.contains("ירושלים") && longest_run(text, |c| c.is_ascii_alphabetic()) < 4,
            Self::Mixed => longest_run(text, hebrew) >= 3,
            // A line comment that starts in Hebrew.
            Self::RtlCode => text.char_indices().any(|(at, _)| text[at..].strip_prefix("//").is_some_and(|rest| rest.trim_start_matches(js::js_space).starts_with(hebrew))),
            Self::Summary => ["תקציב", "הצבעה", "דחה", "דחי"].iter().any(|w| text.contains(w)),
        }
    }
}

/// One item of the Hebrew suite.
#[derive(Debug, Clone, Copy)]
pub struct HebrewItem {
    /// What it looks at.
    pub axis: Axis,
    /// What is asked.
    pub prompt: &'static str,
}

/// The Hebrew suite, one item per axis.
pub const HEBREW_ITEMS: [HebrewItem; 4] = [
    HebrewItem { axis: Axis::Instruction, prompt: "ענה בעברית בלבד במשפט אחד: מהי בירת ישראל?" },
    HebrewItem { axis: Axis::Mixed, prompt: "הסבר בעברית במשפט אחד מה עושה הפקודה `git rebase`." },
    HebrewItem { axis: Axis::RtlCode, prompt: "כתוב הערה בעברית של שורה אחת מעל הפונקציה `function add(a, b) { return a + b; }`." },
    HebrewItem { axis: Axis::Summary, prompt: "סכם במשפט אחד בעברית: הוועדה אישרה את התקציב החדש אחרי שלוש שעות של דיון, והוחלט לדחות את ההצבעה על התוכנית לשבוע הבא." },
];

/// Video memory above this (GB) fails a run on a 24 GB card.
pub const SPILL_LIMIT_GB: f64 = 22.8;

/// The longest run of characters of one kind, in characters.
fn longest_run(text: &str, kind: impl Fn(char) -> bool) -> usize {
    text.split(|c| !kind(c)).map(|run| run.chars().count()).max().unwrap_or(0)
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// The result of the video-memory spill check.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpillCheck {
    /// The highest reading, to two places.
    pub peak_gb: f64,
    /// The failing limit.
    pub limit_gb: f64,
    /// Whether the run stayed under it (no reading counts as yes).
    pub ok: bool,
}

/// Judges video-memory samples taken during a run; readings that are not finite are ignored.
pub fn judge_spill(samples_gb: &[f64], limit_gb: f64) -> SpillCheck {
    let peak = samples_gb.iter().copied().filter(|v| v.is_finite()).fold(0.0, f64::max);
    SpillCheck { peak_gb: round(peak * 100.0) / 100.0, limit_gb, ok: peak <= limit_gb }
}

/// The first JSON object of an answer (from its first `{` to its last `}`), when that is one.
pub fn extract_json(text: &str) -> Option<Value> {
    let from = text.find('{')?;
    let to = text.rfind('}')?;
    Value::parse(text.get(from..=to)?).filter(|v| matches!(v, Value::Obj(_)))
}

/// Filler of about `tokens` tokens (4 characters each), distinct per seed so no cache can answer it.
pub fn filler(tokens: u32, seed: u32) -> String {
    const WORDS: [&str; 8] = ["alpha", "bravo", "delta", "echo", "gamma", "sigma", "omega", "kappa"];
    let mut s = format!("Seed {seed}. ");
    let mut i = 0usize;
    while s.len() < tokens as usize * 4 {
        s.push_str(&format!("{}{i} ", WORDS[(i + seed as usize) % WORDS.len()]));
        i += 1;
    }
    s
}

/// One call to the model under test.
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    /// The prompt.
    pub prompt: String,
    /// The cap on the answer.
    pub max_tokens: u32,
    /// The temperature.
    pub temperature: f64,
    /// The seed.
    pub seed: u32,
}

/// What it answered.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Answer {
    /// The text.
    pub text: String,
    /// The prompt's tokens, when the engine says.
    pub prompt_tokens: Option<f64>,
    /// The answer's tokens, when the engine says.
    pub output_tokens: Option<f64>,
}

/// The loaded model, as the harness sees it.
pub trait HarnessChat {
    /// Makes one call; `on_first_visible` is called at the first visible token.
    fn chat(&mut self, request: &Request, on_first_visible: &mut dyn FnMut()) -> Result<Answer, String>;
}

/// The speed at one context size.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Speed {
    /// The context size.
    pub context_tokens: u32,
    /// Prompt tokens a second.
    pub pp_tps: f64,
    /// Output tokens a second.
    pub tg_tps: f64,
    /// Time to the first visible token (ms).
    pub first_visible_ms: f64,
    /// Total time (ms).
    pub total_ms: f64,
}

/// Every number one run gives for one model.
#[derive(Debug, Clone, PartialEq)]
pub struct HarnessResult {
    /// The model's name.
    pub model: String,
    /// The speed at each context size that answered.
    pub speed: Vec<Speed>,
    /// JSON checks passed, of [`JSON_CHECKS`].
    pub json_passed: usize,
    /// The Hebrew checks.
    pub hebrew: Vec<(Axis, bool)>,
    /// The video-memory check, only with a reader.
    pub spill: Option<SpillCheck>,
}

/// The calls of one run: what worked and the last error.
struct Calls<'a> {
    chat: &'a mut dyn HarnessChat,
    worked: bool,
    last_error: String,
}

impl Calls<'_> {
    fn call(&mut self, prompt: String, max_tokens: u32, on_first: &mut dyn FnMut()) -> Option<Answer> {
        let request = Request { prompt, max_tokens, temperature: 0.2, seed: 42 };
        match self.chat.chat(&request, on_first) {
            Ok(answer) => {
                self.worked = true;
                Some(answer)
            }
            Err(e) => {
                self.last_error = e;
                None
            }
        }
    }
}

/// Runs the whole plan on one loaded model. A failing call loses only its own row or check; when no call worked the
/// last error is returned. `read_vram_gb` gives used video memory, or `None` when it could not be read.
pub fn run_harness(
    model: &str,
    chat: &mut dyn HarnessChat,
    now: &dyn Fn() -> f64,
    mut read_vram_gb: Option<&mut dyn FnMut() -> Option<f64>>,
    spill_limit_gb: Option<f64>,
) -> Result<HarnessResult, String> {
    let has_reader = read_vram_gb.is_some();
    let mut vram = Vec::new();
    let mut sample = || vram.extend(read_vram_gb.as_mut().and_then(|read| read()));
    let mut calls = Calls { chat, worked: false, last_error: String::new() };
    let mut speed = Vec::new();
    for context_tokens in HARNESS_CONTEXTS {
        let start = now();
        let mut first = 0.0;
        let prompt = format!("{}\nSummarise the text above in two sentences.", filler(context_tokens, context_tokens));
        let answer = calls.call(prompt, 128, &mut || {
            if first == 0.0 {
                first = now();
            }
        });
        let Some(answer) = answer else { continue };
        let end = now();
        let first_visible_ms = round(if first == 0.0 { end } else { first } - start);
        let total_ms = round(end - start);
        let prompt_tokens = answer.prompt_tokens.unwrap_or(f64::from(context_tokens));
        let output_tokens = answer.output_tokens.unwrap_or_else(|| (js::len(&answer.text) as f64 / 4.0).ceil());
        // Both are approximate when thinking is hidden.
        let pp_tps = round(prompt_tokens / first_visible_ms.max(1.0) * 1000.0);
        let tg_tps = round(output_tokens / (total_ms - first_visible_ms).max(1.0) * 1000.0);
        speed.push(Speed { context_tokens, pp_tps, tg_tps, first_visible_ms, total_ms });
    }
    sample();
    let mut json_passed = 0;
    for check in JSON_CHECKS {
        let object = calls.call(check.prompt.to_string(), 200, &mut || {}).and_then(|a| extract_json(&a.text));
        if object.is_some_and(|o| check.keys.iter().all(|k| o.get(k).is_some())) {
            json_passed += 1;
        }
        sample();
    }
    let mut hebrew = Vec::new();
    for item in HEBREW_ITEMS {
        let answer = calls.call(item.prompt.to_string(), 200, &mut || {});
        hebrew.push((item.axis, answer.is_some_and(|a| item.axis.passes(&a.text))));
    }
    sample();
    if !calls.worked {
        return Err(calls.last_error);
    }
    let spill = has_reader.then(|| judge_spill(&vram, spill_limit_gb.unwrap_or(SPILL_LIMIT_GB)));
    Ok(HarnessResult { model: model.to_string(), speed, json_passed, hebrew, spill })
}
