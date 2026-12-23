//! Which model answers, and which models are gone (K136), as packages/core/src/model-router.ts and model-gone.ts have
//! them: change them together. `tests/engine_router.rs` replays what the TypeScript chooses. The download job list
//! (model-jobs.ts) waits for the file fit (K126).

use std::collections::{HashMap, VecDeque};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, js_space, pattern};
use crate::json::{Value, Wire};
use crate::{record, string_union};

macro_rules! is {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, true)), $text)
    }};
}

string_union! {
    /// What a model is good at, in the order listed.
    Strength { Tools => "tools", Hebrew => "hebrew", Code => "code", Research => "research", Vision => "vision", Fast => "fast", }
}

const STRENGTHS: [Strength; 6] = [Strength::Tools, Strength::Hebrew, Strength::Code, Strength::Research, Strength::Vision, Strength::Fast];
/// Turns a choice is kept.
pub const STICKY_TURNS: f64 = 3.0;

record! {
    /// A model the router may choose. `place` is `local`, `server` or `cloud`.
    RouteCandidate {
        id: String => "id",
        name: String => "name",
        place: String => "where",
        strengths: Vec<Strength> => "strengths",
        ready: bool => "ready",
        load_sec: Option<f64> => "loadSec",
    }
}

record! {
    /// What a message needs.
    RouteNeed { need: Option<Strength> => "need", strong: bool => "strong", }
}

record! {
    /// A choice kept for the next turns.
    StickyChoice { model_id: String => "modelId", need: Option<Strength> => "need", left: f64 => "left", }
}

record! {
    /// The chosen model. `why` is a strength or `general`.
    ModelPick { model_id: String => "modelId", why: String => "why", swap: bool => "swap", load_sec: Option<f64> => "loadSec", }
}

fn version_small(s: &str) -> bool {
    // Active-parameter marks (`-a3b`) are not the size.
    let chars: Vec<char> = s.chars().collect();
    let digits = |mut i: usize| {
        while chars.get(i).is_some_and(char::is_ascii_digit) {
            i += 1;
        }
        i
    };
    let number = |i: usize| {
        let mut end = digits(i);
        if end > i && chars.get(end) == Some(&'.') && digits(end + 1) > end + 1 {
            end = digits(end + 1);
        }
        end
    };
    let mut kept = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '-' && chars.get(i + 1) == Some(&'a') {
            let end = number(i + 2);
            if end > i + 2 && chars.get(end) == Some(&'b') {
                i = end + 1;
                continue;
            }
        }
        kept.push(chars[i]);
        i += 1;
    }
    // Only the first size in the name counts, as the expression finds it.
    let size = |start: usize| {
        if start > 0 && (kept[start - 1].is_ascii_digit() || kept[start - 1] == '.') {
            return None;
        }
        let digits = |mut i: usize| {
            while kept.get(i).is_some_and(char::is_ascii_digit) {
                i += 1;
            }
            i
        };
        let mut end = digits(start);
        if end == start {
            return None;
        }
        if kept.get(end) == Some(&'.') && digits(end + 1) > end + 1 {
            end = digits(end + 1);
        }
        let mut b = end;
        if kept.get(b).is_some_and(|&c| js_space(c)) {
            b += 1;
        }
        let ends = !kept.get(b + 1).is_some_and(|&c| c.is_ascii_alphanumeric() || c == '_');
        (kept.get(b) == Some(&'b') && ends).then(|| kept[start..end].iter().collect::<String>())
    };
    (0..kept.len()).find_map(size).and_then(|n| n.parse::<f64>().ok()).is_some_and(|n| n <= 4.0)
}

/// What a model is good at, by its id and name.
pub fn default_strengths(id: &str, name: &str) -> Vec<Strength> {
    let s = format!("{id} {name}").to_lowercase();
    let mut out = Vec::new();
    let dicta = s.contains("dicta");
    if dicta {
        out.push(Strength::Hebrew);
    }
    if (is!(&s, r"qwen-?[0-9]") && !dicta) || is!(&s, r"gpt-oss|gpt-?[45]|{B}o[134]{B}|claude|mistral-(large|medium)|glm-4\.[5-9]|kimi") {
        out.extend([Strength::Tools, Strength::Code]);
    }
    if is!(&s, r"coder|codestral|devstral|deepseek-coder") {
        out.push(Strength::Code);
    }
    if s.contains("gemini") {
        out.extend([Strength::Research, Strength::Vision]);
        if s.contains("flash") {
            out.push(Strength::Fast);
        }
        if s.contains("pro") {
            out.push(Strength::Code);
        }
    }
    if is!(&s, r"claude|gpt-4o|gpt-[45]\.|[-_ ]vl{B}|-vl-|vision|llava|pixtral|minicpm-v") {
        out.push(Strength::Vision);
    }
    if version_small(&s) {
        out.push(Strength::Fast);
    }
    STRENGTHS.into_iter().filter(|x| out.contains(x)).collect()
}

/// What the router decides from.
pub struct DecideInput<'a> {
    /// What the message needs.
    pub need: RouteNeed,
    /// The models.
    pub candidates: &'a [RouteCandidate],
    /// The model in use.
    pub current: &'a str,
    /// The kept choice.
    pub sticky: Option<&'a StickyChoice>,
    /// Nothing may go to the cloud.
    pub no_cloud: bool,
    /// What the cloud may be used for when there is a local model.
    pub cloud_kinds: &'a [Strength],
}

/// Chooses the model.
pub fn decide_model(d: &DecideInput) -> ModelPick {
    let need = d.need.need;
    let strong = d.need.strong;
    let cloud = |c: &RouteCandidate| c.place == "cloud";
    let has_local = d.candidates.iter().any(|c| !cloud(c));
    let pool: Vec<&RouteCandidate> = d.candidates.iter().filter(|c| !cloud(c) || (!d.no_cloud && (!has_local || need.is_some_and(|n| d.cloud_kinds.contains(&n))))).collect();
    let has = |c: &RouteCandidate, s: Option<Strength>| s.is_some_and(|s| c.strengths.contains(&s));
    let why_of = |c: &RouteCandidate| need.filter(|_| has(c, need)).map_or_else(|| "general".to_string(), |n| n.as_str().to_string());
    let pick = |c: &RouteCandidate, why: String| ModelPick { model_id: c.id.clone(), why, swap: !c.ready, load_sec: c.load_sec.filter(|s| !c.ready && *s != 0.0) };
    let unchanged = |why: String| ModelPick { model_id: d.current.to_string(), why, swap: false, load_sec: None };
    let cur = pool.iter().copied().find(|c| c.id == d.current);
    let stay = || unchanged(cur.map_or_else(|| "general".to_string(), why_of));
    let fallback = || {
        let c = pool.iter().find(|x| x.ready && !cloud(x)).or_else(|| pool.iter().find(|x| x.ready)).or_else(|| pool.first());
        c.map_or_else(|| unchanged("general".to_string()), |c| pick(c, why_of(c)))
    };
    if pool.is_empty() {
        return unchanged("general".to_string());
    }
    let rank = |c: &RouteCandidate| if !c.ready { 2 } else { u8::from(cloud(c)) };
    let best = pool.iter().copied().filter(|c| has(c, need)).min_by_key(|c| rank(c));
    let named = |c: &RouteCandidate| pick(c, need.map_or("general", Strength::as_str).to_string());

    if need == Some(Strength::Vision) {
        return match (cur, best) {
            (Some(c), _) if has(c, need) => stay(),
            (_, Some(best)) => named(best),
            (Some(_), None) => stay(),
            (None, None) => fallback(),
        };
    }
    let kept = d.sticky.filter(|s| s.left > 0.0).and_then(|s| pool.iter().find(|c| c.id == s.model_id).map(|c| (*c, s)));
    if let Some((kept, sticky)) = kept.filter(|(k, _)| need.is_none() || !strong || has(k, need)) {
        let why = need.filter(|_| has(kept, need)).or(sticky.need).map_or("general", Strength::as_str);
        return pick(kept, why.to_string());
    }
    let Some(cur) = cur else {
        return best.filter(|b| b.ready || strong).map_or_else(fallback, named);
    };
    match best {
        Some(best) if need.is_some() && !has(cur, need) && (best.ready || strong) => named(best),
        _ => stay(),
    }
}

/// The choice to keep after this turn.
pub fn next_sticky(prev: Option<&StickyChoice>, p: &ModelPick, strong: bool) -> Option<StickyChoice> {
    if p.swap || (strong && p.why != "general") {
        return Some(StickyChoice { model_id: p.model_id.clone(), need: Strength::from_value(&Value::text(&p.why)), left: STICKY_TURNS });
    }
    prev.filter(|s| s.model_id == p.model_id && s.left > 1.0).map(|s| StickyChoice { left: s.left - 1.0, ..s.clone() })
}

/// What is known about a message besides its words.
#[derive(Default)]
pub struct NeedContext {
    /// Tool groups it asks for.
    pub groups: Vec<String>,
    /// It has a picture.
    pub image: bool,
    /// The chat is about music.
    pub music: bool,
    /// A short simple message.
    pub simple: bool,
}

const RESEARCH: &str = r"{B}(research|deep research|look into|find sources|compare (?:the )?(?:latest|prices|reviews)){B}|מחקר|תחקור|תחקר|חקור|מקורות|השווה מחירים|חפש ברשת|חפש באינטרנט";
const CODE: &str = r"```|{B}(code|function|class|bug|stack trace|typescript|python|c\+\+|c#|javascript|regex|sql|compile|refactor){B}|קוד|באג|פונקצי|מחלקה|קומפייל|ריפקטור";
const WRITE_HE: &str = r"(?:\A|{S})(?:ת?כתו?ב|תכתבי|כתבי|ת?חבר|תחברי|ת?נסח|תנסחי|ערוך|תערוך|שכתב|תשכתב|תרגם לעברית)";
const LONG_TEXT_HE: &str = r"שיר|מילים ל|פזמון|בית ופזמון|מכתב|סיפור|מאמר|חיבור|נאום|פוסט|ברכה|הספד|דרשה|שירה|פרק|עמוד|ארוך|מפורט|תסריט|מונולוג";

/// The need as the words alone show it.
pub fn need_by_words(text: &str, c: &NeedContext) -> RouteNeed {
    let t = text.trim_matches(js_space);
    let need = |need, strong| RouteNeed { need: Some(need), strong };
    if c.image {
        return need(Strength::Vision, true);
    }
    let work = c.groups.iter().filter(|g| !["memory", "timers", "web"].contains(&g.as_str())).count();
    let group = |name: &str| c.groups.iter().any(|g| g == name);
    let code = is!(t, CODE);
    let writes = t.chars().any(|ch| ('\u{590}'..='\u{5ff}').contains(&ch)) && !code && (is!(t, WRITE_HE) || c.music);
    if writes && (is!(t, LONG_TEXT_HE) || c.music || t.encode_utf16().count() > 400) {
        need(Strength::Hebrew, true)
    } else if work >= 2 || group("helpers") {
        need(Strength::Tools, true)
    } else if is!(t, RESEARCH) {
        need(Strength::Research, true)
    } else if code && (t.contains("```") || group("files")) {
        need(Strength::Code, true)
    } else if work == 1 {
        need(Strength::Tools, false)
    } else if writes {
        need(Strength::Hebrew, false)
    } else if group("web") {
        need(Strength::Research, false)
    } else if code {
        need(Strength::Code, false)
    } else if c.simple {
        need(Strength::Fast, false)
    } else {
        RouteNeed { need: None, strong: false }
    }
}

/// The classifier's instructions.
pub const SYSTEM: &str = r#"You route a chat message to the kind of model that should answer it. Answer only JSON.
need: "tools" (needs actions or several tools), "hebrew" (writing a text in Hebrew: a letter, story, song lyrics, an article), "code" (programming), "research" (looking things up on the web), "fast" (a greeting, thanks, a short fact), or "general".
long: true when the answer is a long or careful text."#;
/// The shape of its answer.
pub const SCHEMA: &str = r#"{"type":"object","properties":{"need":{"type":"string","enum":["tools","hebrew","code","research","fast","general"]},"long":{"type":"boolean"}},"required":["need","long"]}"#;

/// The classifier's answer.
pub fn parse_need(raw: &str) -> Option<RouteNeed> {
    let j = Value::parse(raw.get(raw.find('{')?..raw.rfind('}')? + 1)?)?;
    let word = j.get("need")?.as_str()?;
    if word == "general" {
        return Some(RouteNeed { need: None, strong: false });
    }
    let need = Strength::from_value(&Value::text(word)).filter(|n| *n != Strength::Vision)?;
    let long = j.get("long") == Some(&Value::Bool(true));
    Some(RouteNeed { need: Some(need), strong: long && matches!(need, Strength::Hebrew | Strength::Code) })
}

fn clip(text: &str, n: usize) -> String {
    let mut used = 0;
    text.chars().take_while(|c| {
        used += c.len_utf16();
        used <= n
    }).collect()
}

/// Gives the user text to a small model and answers its reply.
pub type Ask<'a> = &'a mut dyn FnMut(&str) -> Option<String>;

/// Asks a small model when the words are not enough, and remembers its answers.
pub struct NeedClassifier {
    cache: HashMap<String, RouteNeed>,
    order: VecDeque<String>,
    size: usize,
}

impl Default for NeedClassifier {
    fn default() -> Self {
        NeedClassifier::new(200)
    }
}

impl NeedClassifier {
    /// Keeping at most `size` answers.
    pub fn new(size: usize) -> Self {
        NeedClassifier { cache: HashMap::new(), order: VecDeque::new(), size }
    }

    /// The need of a message. `ask` answers nothing on failure.
    pub fn classify(&mut self, text: &str, c: &NeedContext, recent: Option<&str>, ask: Option<Ask>) -> RouteNeed {
        let by_words = need_by_words(text, c);
        let t = text.trim_matches(js_space);
        let Some(ask) = ask.filter(|_| !by_words.strong && t.encode_utf16().count() >= 3) else { return by_words };
        let message = clip(t, 1500);
        let earlier = recent.map(|r| clip(r, 300)).unwrap_or_default();
        let key = format!("{earlier}\n{message}");
        let by_model = self.cache.get(&key).cloned().or_else(|| {
            let user = if recent.is_some_and(|r| !r.is_empty()) { format!("Earlier message: {earlier}\nMessage: {message}") } else { message.clone() };
            let answer = parse_need(&ask(&user)?)?;
            self.cache.insert(key.clone(), answer.clone());
            self.order.push_back(key.clone());
            if self.order.len() > self.size {
                if let Some(old) = self.order.pop_front() {
                    self.cache.remove(&old);
                }
            }
            Some(answer)
        });
        by_model.filter(|m| m.need.is_some()).unwrap_or(by_words)
    }
}

/// How long a retired model stays marked.
pub const GONE_TTL_MS: u64 = 6 * 60 * 60 * 1000;

/// An error that says the model is retired.
pub fn is_model_gone(message: &str) -> bool {
    is!(message, r"no longer available|has been (?:retired|deprecated|shut ?down)|is (?:deprecated|retired)|{B}404{B}{D}*(?:model|not found)|model{D}*{B}404{B}|models/[A-Za-z0-9_.-]+ is not found|model_not_found|model {D}{0,60} (?:does not exist|not found)")
}

/// Models that are retired or out of quota, and until when.
#[derive(Default)]
pub struct GoneModels {
    gone: HashMap<String, u64>,
    cooling: HashMap<String, u64>,
}

impl GoneModels {
    /// Marks a retired model.
    pub fn mark_gone(&mut self, id: &str, now: u64) {
        self.gone.insert(id.to_string(), now + GONE_TTL_MS);
    }

    /// Marks a model out of quota until `retry_at`.
    pub fn mark_cooldown(&mut self, id: &str, retry_at: u64, now: u64) {
        if retry_at > now {
            self.cooling.insert(id.to_string(), retry_at);
        }
    }

    /// Whether the model is to be left out now.
    pub fn is_marked(&mut self, id: &str, now: u64) -> bool {
        for list in [&mut self.gone, &mut self.cooling] {
            match list.get(id) {
                Some(&until) if until > now => return true,
                Some(_) => {
                    list.remove(id);
                }
                None => {}
            }
        }
        false
    }

    /// Forgets all marks.
    pub fn clear(&mut self) {
        self.gone.clear();
        self.cooling.clear();
    }
}
