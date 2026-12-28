//! Which model a helper runs on: `core/helper-model.ts`. Library only: nothing calls it.

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

use crate::json::Value;
use kesher_base::js;

/// Memory a loaded model takes besides its file (context, buffers), GiB.
const OVERHEAD_GIB: f64 = 1.5;

/// A helper's type (`HelperKind`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Research,
    Build,
    Lookup,
}

/// A chat model file on this computer.
#[derive(Debug, Clone, Default)]
pub struct LocalModel {
    pub path: String,
    /// The file's name, e.g. `Qwen3-4B-Q4_K_M.gguf`.
    pub name: String,
    pub size_gib: f64,
}

/// The chat's model, with its file when it is the engine's loaded GGUF.
#[derive(Debug, Clone, Default)]
pub struct Lead {
    pub model_id: String,
    pub path: Option<String>,
    pub size_gib: Option<f64>,
}

/// What the choice depends on.
#[derive(Debug, Clone)]
pub struct Input {
    pub kind: Kind,
    /// `auto`, `inherit`, `small`, `strong`, or a model id.
    pub choice: String,
    /// The largest graphics card's memory (GiB); 0 = none.
    pub vram_gib: f64,
    pub lead: Lead,
    pub local: Vec<LocalModel>,
    /// Cloud model ids the user has a key for.
    pub cloud: Vec<String>,
}

/// Two short lines, Hebrew and English.
#[derive(Debug, Clone, PartialEq)]
pub struct Why {
    pub he: String,
    pub en: String,
}

/// The choice.
#[derive(Debug, Clone, PartialEq)]
pub enum Pick {
    /// The chat's model. `no_swap`: the model it wanted but would not swap for.
    Inherit { model_id: String, why: Why, no_swap: Option<String> },
    /// A file loaded beside the chat's model, or instead of it (`swap`).
    Load { swap: bool, path: String, name: String, size_gib: f64, why: Why },
    /// Another model id.
    Id { model_id: String, cloud: bool, why: Why },
}

impl Pick {
    fn why_mut(&mut self) -> &mut Why {
        match self {
            Pick::Inherit { why, .. } | Pick::Load { why, .. } | Pick::Id { why, .. } => why,
        }
    }

    /// The object the TypeScript returns.
    pub fn to_value(&self) -> Value {
        let text = |k: &str, v: &str| (k.to_string(), Value::text(v));
        let why = |w: &Why| ("why".to_string(), Value::Obj(vec![text("he", &w.he), text("en", &w.en)]));
        Value::Obj(match self {
            Pick::Inherit { model_id, why: w, no_swap } => {
                let mut out = vec![text("how", "inherit"), text("modelId", model_id), why(w)];
                out.extend(no_swap.iter().map(|n| text("noSwap", n)));
                out
            }
            Pick::Load { swap, path, name, size_gib, why: w } => {
                vec![text("how", if *swap { "swap" } else { "beside" }), text("path", path), text("name", name), ("sizeGiB".to_string(), Value::number(*size_gib)), why(w)]
            }
            Pick::Id { model_id, cloud, why: w } => vec![text("how", "id"), text("modelId", model_id), ("cloud".to_string(), Value::Bool(*cloud)), why(w)],
        })
    }
}

/// `n.toFixed(1)` for a number that is not negative: a tie goes up, where Rust's formatting goes to the even digit.
pub fn to_fixed1(n: f64) -> String {
    let quarters = n * 4.0;
    if quarters.fract() == 0.0 && quarters % 2.0 == 1.0 {
        return format!("{:.1}", ((n * 10.0).floor() + 1.0) / 10.0);
    }
    format!("{n:.1}")
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn found(cell: &'static OnceLock<RegexMatcher>, source: &str, text: &str) -> bool {
    js::found(cell.get_or_init(|| js::pattern(source, false)), text)
}

fn base_name(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

fn without_gguf(name: &str) -> &str {
    let cut = name.len().wrapping_sub(5);
    match name.get(cut..) {
        Some(end) if end.eq_ignore_ascii_case(".gguf") => &name[..cut],
        _ => name,
    }
}

/// `shortModelName`: `Qwen3-4B-Q4_K_M.gguf` is `Qwen3-4B`.
pub fn short_model_name(id_or_file: &str) -> String {
    static QUANT: OnceLock<RegexMatcher> = OnceLock::new();
    let base = base_name(id_or_file);
    let name = without_gguf(base);
    let quant = QUANT.get_or_init(|| js::pattern(r"(?i-u:[-_.](?:UD[-_])?(?:I?Q[0-9][A-Za-z0-9_]*|F16|BF16|F32))$", false));
    let cut = quant.find(name.as_bytes()).ok().flatten().map_or(name.len(), |m| m.start());
    let short = &name[..cut];
    if short.is_empty() { base } else { short }.to_string()
}

/// `engineIdOf`: the engine's model id for a file.
pub fn engine_id_of(file: &str) -> String {
    let mut out = String::from("llamacpp/");
    let mut gap = false;
    for c in without_gguf(base_name(file)).chars() {
        let joined = js::js_space(c) || c == '/';
        if !joined {
            out.push(c);
        } else if !gap {
            out.push('-');
        }
        gap = joined;
    }
    out
}

/// `loadSeconds`: about how long a file takes to load.
pub fn load_seconds(size_gib: f64) -> f64 {
    round(size_gib * 2.4).max(5.0)
}

fn fits_alone(size: f64, vram: f64) -> bool {
    vram > 0.0 && size + OVERHEAD_GIB <= vram
}

fn fits_beside(size: f64, lead: f64, vram: f64) -> bool {
    vram > 0.0 && size + lead + 2.0 * OVERHEAD_GIB <= vram
}

fn gb(n: f64) -> String {
    let number = if n < 10.0 { to_fixed1(n) } else { Value::number(round(n)).write() };
    format!("{number} GB")
}

fn why(he: String, en: String) -> Why {
    Why { he, en }
}

fn inherit(i: &Input, why: Why) -> Pick {
    Pick::Inherit { model_id: i.lead.model_id.clone(), why, no_swap: None }
}

/// `pickHelperModel`: the choice and a short reason for the screen.
pub fn pick_helper_model(i: &Input) -> Pick {
    let mut picked = pick(i);
    // No chat model yet (a new install): "same as the chat", without an empty name.
    if i.lead.model_id.is_empty() {
        let why = picked.why_mut();
        why.he = why.he.replace(" ()", "");
        why.en = why.en.replace(" ()", "");
    }
    picked
}

fn may_load(i: &Input, lead_name: &str, m: &LocalModel, kind: Why) -> Pick {
    let load = |swap: bool, why: Why| Pick::Load { swap, path: m.path.clone(), name: short_model_name(&m.name), size_gib: m.size_gib, why };
    let size = gb(m.size_gib);
    if fits_beside(m.size_gib, i.lead.size_gib.unwrap_or(0.0), i.vram_gib) {
        return load(false, why(format!("{} · {size}, נכנס ליד המודל הראשי, בלי החלפה", kind.he), format!("{} · {size}, fits beside the chat's model, no swap", kind.en)));
    }
    if i.kind == Kind::Build && fits_alone(m.size_gib, i.vram_gib) {
        let seconds = load_seconds(m.size_gib);
        return load(true, why(
            format!("{} · לא נכנס יחד עם הראשי: מחליף פעם אחת לעבודה ומחזיר בסוף (~{seconds} שנ׳ לכל כיוון)", kind.he),
            format!("{} · does not fit with the chat's model: swaps once for the job and back at the end (~{seconds} s each way)", kind.en),
        ));
    }
    let name = short_model_name(&m.name);
    let why = why(format!("רץ על {lead_name}, בלי החלפה ({name} לא נכנס ליד הראשי)"), format!("runs on {lead_name}, no swap ({name} does not fit beside the chat's model)"));
    Pick::Inherit { model_id: i.lead.model_id.clone(), why, no_swap: (!name.is_empty()).then_some(name) }
}

fn pick(i: &Input) -> Pick {
    static NOT_CHAT: OnceLock<RegexMatcher> = OnceLock::new();
    static CODE_MODEL: OnceLock<RegexMatcher> = OnceLock::new();
    let lead_name = short_model_name(&i.lead.model_id);
    let same = why(format!("כמו הצ׳אט ({lead_name}) · כבר טעון, בלי החלפה"), format!("same as the chat ({lead_name}) · already loaded, no swap"));
    let same_as_chat = |he: &str, en: &str| inherit(i, why(format!("כמו הצ׳אט ({lead_name}){he}"), format!("same as the chat ({lead_name}){en}")));
    let trimmed = js::trim(&i.choice);
    let choice = if trimmed.is_empty() { "auto" } else { trimmed };
    if choice == "inherit" {
        return inherit(i, same);
    }
    let lead_path = i.lead.path.as_deref();
    let local: Vec<&LocalModel> = i.local.iter().filter(|m| !found(&NOT_CHAT, r"(?i-u:embed|rerank|whisper|mmproj|tts|vae|clip|lora)", &m.name) && Some(m.path.as_str()) != lead_path).collect();
    let lead_size = i.lead.size_gib.unwrap_or(0.0);
    let arrow = |m: &LocalModel| {
        let line = format!("→ {}", short_model_name(&m.name));
        why(line.clone(), line)
    };
    // A model by id: the engine's own files are loaded like the tiers; any other id runs as it is.
    if !["auto", "small", "strong"].contains(&choice) {
        if choice == i.lead.model_id {
            return inherit(i, same);
        }
        if let Some(file) = local.iter().find(|m| engine_id_of(&m.name) == choice || m.path == choice) {
            let name = short_model_name(&file.name);
            return may_load(i, &lead_name, file, why(format!("נבחר: {name}"), format!("chosen: {name}")));
        }
        let cloud = i.cloud.iter().any(|c| c == choice);
        let name = short_model_name(choice);
        let why = if cloud {
            why(format!("☁ {name} בענן (נבחר בהגדרות)"), format!("☁ {name} in the cloud (chosen in Settings)"))
        } else {
            why(format!("נבחר: {name}"), format!("chosen: {name}"))
        };
        return Pick::Id { model_id: choice.to_string(), cloud, why };
    }
    // The tiers choose among the engine's files, so they need the chat to be on the engine.
    if lead_path.is_none_or(str::is_empty) {
        return same_as_chat("", "");
    }
    let tier = match (choice, i.kind) {
        ("auto", Kind::Lookup) => "small",
        ("auto", Kind::Build) => "strong",
        ("auto", Kind::Research) => "inherit",
        (other, _) => other,
    };
    if tier == "inherit" {
        return inherit(i, same);
    }
    if tier == "small" {
        let small_max = (i.vram_gib * 0.25).max(3.0);
        if lead_size != 0.0 && lead_size <= small_max {
            return same_as_chat(" · המודל הראשי כבר קטן", " · the chat's model is already small");
        }
        if i.vram_gib == 0.0 {
            return same_as_chat(" · אין כרטיס מסך לשני מודלים", " · no graphics card for two models");
        }
        let small = local.iter().filter(|m| m.size_gib <= small_max).min_by(|a, b| a.size_gib.total_cmp(&b.size_gib));
        return match small {
            None => same_as_chat(" · אין מודל קטן מותקן", " · no small model installed"),
            Some(small) => may_load(i, &lead_name, small, arrow(small)),
        };
    }
    // strong: the largest file that fits on the card alone and is larger than the chat's; a build prefers code models.
    let mut bigger: Vec<&LocalModel> = local.iter().copied().filter(|m| m.size_gib > lead_size && fits_alone(m.size_gib, i.vram_gib)).collect();
    bigger.sort_by(|a, b| b.size_gib.total_cmp(&a.size_gib));
    let code = (i.kind == Kind::Build).then(|| bigger.iter().find(|m| found(&CODE_MODEL, r"(?i-u:coder|code|devstral|codestral|starcoder)", &m.name))).flatten();
    match code.or_else(|| bigger.first().filter(|_| choice == "strong")) {
        None => same_as_chat(" · אין מודל חזק יותר שנכנס בכרטיס", " · no stronger model that fits the card"),
        Some(strong) => may_load(i, &lead_name, strong, arrow(strong)),
    }
}

/// `helperLimit`: how many local helpers run at once.
pub fn helper_limit(vram_gib: f64, setting: Option<f64>) -> f64 {
    match setting.filter(|s| *s != 0.0 && s.is_finite()) {
        Some(setting) => round(setting).clamp(1.0, 4.0),
        None if vram_gib > 8.0 => 2.0,
        None => 1.0,
    }
}

/// `maySwap`: only a build helper may swap the loaded model.
pub fn may_swap(kind: Kind) -> bool {
    kind == Kind::Build
}
