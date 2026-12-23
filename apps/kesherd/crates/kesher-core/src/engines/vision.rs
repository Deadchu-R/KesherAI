//! The local vision model (packages/core/src/vision-ground.ts, vision-local.ts and vision-service.ts): the prompt that
//! asks where a thing is on a screenshot, reading the point out of the answer, which models on the computer can see,
//! and the request to the vision slot through a [`Transport`]. Downloading, loading llama.cpp and the idle unload
//! stay with the app. Change it together with the TypeScript.

use crate::v8_math;
use std::sync::atomic::AtomicBool;

use super::js::{head, truthy};
use crate::agent_rules::{found, js_space, pattern};
use crate::json::Value;
use crate::providers::api::{HttpRequest, Transport};

fn is(source: &str, text: &str) -> bool {
    found(&pattern(source, true), text)
}

/// A vision model of the catalog (packages/shared/src/vision-models.ts), or one found on the computer.
#[derive(Debug, Clone, PartialEq)]
pub struct VisionModel {
    /// Stable id.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Hugging Face repository ("" for a found model).
    pub repo: String,
    /// Picks the model file.
    pub file_pattern: String,
    /// Picks the projector file.
    pub mmproj_pattern: String,
    /// Both files in GB.
    pub size_gb: f64,
    /// How it writes a point.
    pub coords: Coords,
    /// The Install button's id.
    pub install_id: String,
}

/// How a model writes the point it found.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Coords {
    /// 0 to 1000 of the picture's width and height.
    Rel1000,
    /// Pixels of the picture as the model's own resize made it.
    Abs28,
}

impl Coords {
    /// The name the TypeScript uses.
    pub fn name(self) -> &'static str {
        match self {
            Coords::Rel1000 => "rel1000",
            Coords::Abs28 => "abs28",
        }
    }
}

/// The catalog, the default first.
pub fn catalog() -> Vec<VisionModel> {
    let model = |id: &str, name: &str, repo: &str, file: &str, mmproj: &str, size_gb: f64, coords, install: &str| VisionModel {
        id: id.into(),
        name: name.into(),
        repo: repo.into(),
        file_pattern: file.into(),
        mmproj_pattern: mmproj.into(),
        size_gb,
        coords,
        install_id: install.into(),
    };
    vec![
        model("qwen3-vl-8b", "Qwen3-VL 8B", "Qwen/Qwen3-VL-8B-Instruct-GGUF", r"Qwen3VL-8B-Instruct-Q4_K_M\.gguf$", r"^mmproj-.*F16\.gguf$", 5.03 + 1.16, Coords::Rel1000, "vision-model"),
        model("ui-tars-1.5-7b", "UI-TARS-1.5 7B", "Mungert/UI-TARS-1.5-7B-GGUF", r"UI-TARS-1\.5-7B-q4_k_m\.gguf$|UI-TARS-1\.5-7B-q4_k\.gguf$", "mmproj", 4.78 + 0.85, Coords::Abs28, "vision-model-uitars"),
    ]
}

/// The model a setting (`auto` or an id) means: `auto` takes the first installed catalog model, else the found one.
pub fn chosen_model(choice: &str, installed: &[String], local: Option<&VisionModel>) -> Option<VisionModel> {
    let auto = choice == "auto";
    catalog()
        .into_iter()
        .find(|m| (auto || m.id == choice) && installed.contains(&m.id))
        .or_else(|| local.filter(|_| auto).cloned())
}

fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Qwen2.5-VL's resize: both sides multiples of 28, the area kept between the limits.
pub fn smart_resize(width: f64, height: f64) -> (f64, f64) {
    let (min, max, f) = (56.0 * 56.0, 16384.0 * 28.0 * 28.0, 28.0);
    let mut w = (round(width / f) * f).max(f);
    let mut h = (round(height / f) * f).max(f);
    if w * h > max {
        let beta = (width * height / max).sqrt();
        w = ((width / beta / f).floor() * f).max(f);
        h = ((height / beta / f).floor() * f).max(f);
    } else if w * h < min {
        let beta = (min / (width * height)).sqrt();
        w = (width * beta / f).ceil() * f;
        h = (height * beta / f).ceil() * f;
    }
    (w, h)
}

/// The system and user text that ask one model where `query` is.
pub fn ground_prompt(coords: Coords, query: &str) -> (Option<&'static str>, String) {
    let words: Vec<&str> = query.split(js_space).filter(|w| !w.is_empty()).collect();
    let q = head(&words.join(" "), 300).to_string();
    if coords == Coords::Abs28 {
        return (None, format!("Output only the coordinate of one point in your response. What element matches the following task: {q}"));
    }
    let user = format!("Find this on the screenshot: \"{q}\". Answer {{\"point_2d\": [x, y], \"bbox_2d\": [x1, y1, x2, y2]}} with every number from 0 to 1000 of the picture's width and height, or {{\"none\": true}} when it is not on the screenshot.");
    (Some("You locate user-interface elements on screenshots. Answer with JSON only, no other words."), user)
}

/// The answer without `<think>` blocks and code fences.
fn cleaned(text: &str) -> String {
    let mut t = text.to_string();
    let mut from = 0;
    loop {
        let low = t.to_ascii_lowercase();
        let Some(open) = low[from..].find("<think>").map(|i| i + from) else { break };
        let Some(close) = low[open..].find("</think>").map(|i| i + open) else { break };
        t.replace_range(open..close + 8, "");
        from = open;
    }
    let mut at = 0;
    while let Some(fence) = t[at..].find("```").map(|i| i + at) {
        let json = t[fence + 3..].get(..4).is_some_and(|w| w.eq_ignore_ascii_case("json"));
        t.replace_range(fence..fence + if json { 7 } else { 3 }, "");
        at = fence;
    }
    t.trim_matches(js_space).to_string()
}

/// `Number(text)`, NaN when it is not one.
fn number(s: &str) -> f64 {
    if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        return u64::from_str_radix(hex, 16).map_or(f64::NAN, |n| n as f64);
    }
    s.parse().unwrap_or(f64::NAN)
}

/// The numbers inside the first `"key": [ ... ]`.
fn listed(t: &str, key: &str) -> Vec<f64> {
    let low = t.to_ascii_lowercase();
    let wanted = format!("\"{key}\"");
    for (at, _) in low.match_indices(&wanted) {
        let rest = t[at + wanted.len()..].trim_start_matches(js_space);
        let Some(rest) = rest.strip_prefix(':').map(|r| r.trim_start_matches(js_space)).and_then(|r| r.strip_prefix('[')) else { continue };
        let Some((inside, _)) = rest.split_once(']') else { continue };
        return inside.split(|c: char| c == ',' || js_space(c)).filter(|s| !s.is_empty()).map(number).filter(|n| n.is_finite()).collect();
    }
    Vec::new()
}

/// `\s*(-?[\d.]+)\s*`: the number's text and what follows.
fn one_number(s: &str) -> Option<(f64, &str)> {
    let s = s.trim_start_matches(js_space);
    let sign = usize::from(s.starts_with('-'));
    let len = s[sign..].find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(s.len() - sign);
    if len == 0 {
        return None;
    }
    let (text, rest) = s.split_at(sign + len);
    Some((number(text), rest.trim_start_matches(js_space)))
}

fn two_numbers(s: &str) -> Option<([f64; 2], &str)> {
    let (a, rest) = one_number(s)?;
    let (b, rest) = one_number(rest.strip_prefix(',')?)?;
    Some(([a, b], rest))
}

/// The first `(x,y)` or `(x1,y1,x2,y2)` in the given brackets.
fn bracketed(t: &str, open: char, close: char) -> Option<Vec<f64>> {
    t.match_indices(open).find_map(|(at, _)| {
        let (first, rest) = two_numbers(&t[at + 1..])?;
        if let Some((second, after)) = rest.strip_prefix(',').and_then(two_numbers) {
            if after.starts_with(close) {
                return Some([first, second].concat());
            }
        }
        rest.starts_with(close).then(|| first.to_vec())
    })
}

/// A point (and box) in picture pixels.
#[derive(Debug, Clone, PartialEq)]
pub struct Ground {
    /// Across.
    pub x: f64,
    /// Down.
    pub y: f64,
    /// x, y, width, height.
    pub bbox: Option<[f64; 4]>,
}

/// Reads the point out of a model's answer; the error says why there is none.
pub fn parse_ground(text: &str, coords: Coords, width: f64, height: f64) -> Result<Ground, String> {
    let t = cleaned(text);
    if is(r#""none"\s*:\s*true|(?-u:\b)not (?:found|visible|on the screen(?:shot)?)(?-u:\b)"#, &t) {
        return Err("The model says it is not on the screen.".to_string());
    }
    let map = |x: f64, y: f64| match coords {
        Coords::Rel1000 => (x / 1000.0 * width, y / 1000.0 * height),
        Coords::Abs28 => {
            let (w, h) = smart_resize(width, height);
            (x * width / w, y * height / h)
        }
    };
    let (mut point, mut bbox) = (listed(&t, "point_2d"), listed(&t, "bbox_2d"));
    if point.len() < 2 && bbox.len() < 4 {
        if let Some(v) = bracketed(&t, '(', ')').or_else(|| bracketed(&t, '[', ']')) {
            match v.len() {
                4 => bbox = v,
                _ => point = v,
            }
        }
    }
    let bbox = (bbox.len() >= 4).then(|| {
        let (a, b) = map(bbox[0], bbox[1]);
        let (c, d) = map(bbox[2], bbox[3]);
        [a.min(c), b.min(d), (c - a).abs(), (d - b).abs()]
    });
    let (x, y) = if point.len() >= 2 {
        map(point[0], point[1])
    } else if let Some(b) = bbox {
        (b[0] + b[2] / 2.0, b[1] + b[3] / 2.0)
    } else {
        return Err("The model's answer had no point.".to_string());
    };
    if x < 0.0 || y < 0.0 || x > width || y > height {
        return Err(format!("The model pointed outside the picture ({},{}).", round(x), round(y)));
    }
    Ok(Ground { x: round(x), y: round(y), bbox: bbox.map(|b| b.map(round)) })
}

/// The geometric mean of the probabilities of the `(token, logprob)` pairs that carry digits, to two places.
pub fn confidence_of(tokens: &[(String, f64)]) -> Option<f64> {
    let digits: Vec<f64> = tokens.iter().filter(|(t, p)| t.bytes().any(|b| b.is_ascii_digit()) && p.is_finite()).map(|(_, p)| *p).collect();
    if digits.is_empty() {
        return None;
    }
    let mean = digits.iter().sum::<f64>() / digits.len() as f64;
    Some(round(v8_math::exp(mean).clamp(0.0, 1.0) * 100.0) / 100.0)
}

const LOOK_WORDS: [&str; 47] = [
    "the", "a", "an", "button", "icon", "link", "field", "box", "menu", "item", "tab", "on", "at", "in", "of", "top", "bottom", "left", "right", "blue", "red",
    "green", "grey", "gray", "white", "black", "big", "small", "little", "את", "של", "כפתור", "הכפתור", "אייקון", "האייקון", "קישור", "שדה", "תפריט", "לשונית",
    "כחול", "הכחול", "אדום", "ירוק", "אפור", "למעלה", "למטה", "בצד",
];

fn name_words(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| js_space(c) || "\"'“”‘’()[]{}.,:;!?".contains(c))
        .filter(|w| !w.is_empty() && !LOOK_WORDS.contains(w))
        .map(str::to_string)
        .collect()
}

/// The index of the control whose name matches a description best: every naming word must be in the name.
pub fn best_name_match<S: AsRef<str>>(query: &str, names: &[S]) -> Option<usize> {
    let want = name_words(query);
    if want.is_empty() {
        return None;
    }
    let mut best: Option<(usize, i64)> = None;
    for (i, name) in names.iter().enumerate() {
        let have = name_words(name.as_ref());
        let all = want.iter().all(|w| have.iter().any(|h| h == w || (w.encode_utf16().count() > 2 && h.starts_with(w.as_str()))));
        if have.is_empty() || !all {
            continue;
        }
        let exact = if have.join(" ") == want.join(" ") { 5 } else { 0 };
        let score = 10 - (have.len() as i64 - want.len() as i64).min(9) + exact;
        if best.is_none_or(|(_, s)| score > s) {
            best = Some((i, score));
        }
    }
    best.map(|(i, _)| i)
}

/// The tools' words for a found point.
pub fn found_text(point: &Ground, confidence: Option<f64>, model: &str, ms: f64, click_tool: &str) -> String {
    let sure = confidence.map_or("confidence unknown".to_string(), |c| format!("confidence {}%", round(c * 100.0)));
    let unsure = if confidence.is_some_and(|c| c < 0.5) { " The model was unsure: look at the attached crop before clicking, or describe it differently." } else { "" };
    let (x, y) = (Value::number(point.x).write(), Value::number(point.y).write());
    format!("Found at x={x}, y={y} in the screenshot's pixels ({sure}, {model}, {:.1} s). To click it: {click_tool} with x={x}, y={y}.{unsure}", ms / 1000.0)
}

fn base_name(p: &str) -> &str {
    p.rsplit(['/', '\\']).next().unwrap_or(p)
}

fn folder_of(p: &str) -> &str {
    p.rfind(['/', '\\']).map_or("", |i| &p[..i])
}

fn ends_ci<'a>(s: &'a str, end: &str) -> Option<&'a str> {
    let at = s.len().checked_sub(end.len())?;
    s.get(at..).filter(|tail| tail.eq_ignore_ascii_case(end)).map(|_| &s[..at])
}

/// The point format of a model file, from its name; `None` for a family not known to work.
pub fn vision_coords_of(file: &str) -> Option<Coords> {
    let n = base_name(file);
    if is(r"qwen[-_. ]?3(?:[-_.]?[0-9]+)?[-_. ]?vl", n) {
        return Some(Coords::Rel1000);
    }
    is(r"qwen[-_. ]?2(?:[-_.]?5)?[-_. ]?vl|ui[-_. ]?tars", n).then_some(Coords::Abs28)
}

fn rank(name: &str) -> u8 {
    if is(r"gemma[-_. ]?4[-_. ]?12b", name) {
        0
    } else if is(r"qwen[-_. ]?3(?:[-_.]?[0-9]+)?[-_. ]?vl", name) {
        1
    } else if vision_coords_of(name).is_some() {
        2
    } else {
        3
    }
}

/// A vision model found on the computer.
#[derive(Debug, Clone, PartialEq)]
pub struct LocalVision {
    /// The file name without `.gguf`.
    pub name: String,
    /// The model file.
    pub model: String,
    /// Its projector.
    pub mmproj: String,
    /// How it writes a point.
    pub coords: Coords,
}

/// The usable models among GGUF files (those with an `mmproj` file beside them), the preferred first, and the known
/// vision models that have no projector.
pub fn pick_local_vision<S: AsRef<str>>(files: &[S]) -> (Vec<LocalVision>, Vec<String>) {
    let (mut usable, mut without) = (Vec::new(), Vec::new());
    for model in files.iter().map(AsRef::as_ref) {
        let n = base_name(model);
        if n.to_ascii_lowercase().contains("mmproj") {
            continue;
        }
        let mut projectors: Vec<&str> = files
            .iter()
            .map(AsRef::as_ref)
            .filter(|f| folder_of(f) == folder_of(model))
            .filter(|f| {
                let low = base_name(f).to_ascii_lowercase();
                low.starts_with("mmproj") && low.ends_with(".gguf")
            })
            .collect();
        projectors.sort_by_key(|f| (!base_name(f).to_ascii_lowercase().contains("f16"), base_name(f).encode_utf16().count()));
        let known = vision_coords_of(n);
        if let Some(mmproj) = projectors.first() {
            let name = ends_ci(n, ".gguf").unwrap_or(n).to_string();
            usable.push(LocalVision { name, model: model.to_string(), mmproj: mmproj.to_string(), coords: known.unwrap_or(Coords::Rel1000) });
        } else if known.is_some() {
            without.push(model.to_string());
        }
    }
    usable.sort_by(|a, b| rank(&a.name).cmp(&rank(&b.name)).then_with(|| a.name.cmp(&b.name)));
    (usable, without)
}

/// The description the service uses for a found model.
pub fn local_vision_model(v: &LocalVision) -> VisionModel {
    VisionModel {
        id: "local-vl".into(),
        name: v.name.clone(),
        repo: String::new(),
        file_pattern: String::new(),
        mmproj_pattern: String::new(),
        size_gb: 0.0,
        coords: v.coords,
        install_id: "vision-model".into(),
    }
}

/// The model and projector among the file names of a catalog model's folder.
pub fn installed_files<'a>(model: &VisionModel, names: &'a [String]) -> Option<(&'a str, &'a str)> {
    let weights = names.iter().find(|n| is(&model.file_pattern, n))?;
    let projector = names.iter().find(|n| is(r"^mmproj.*\.gguf$", n))?;
    Some((weights, projector))
}

/// The file a catalog pattern picks from a repository's paths: F16 first, then the shorter path.
pub fn pick_hub_file<'a, S: AsRef<str>>(paths: &'a [S], source: &str) -> Option<&'a str> {
    let matcher = pattern(source, true);
    let mut all: Vec<&str> = paths.iter().map(AsRef::as_ref).filter(|p| found(&matcher, p.rsplit('/').next().unwrap_or(p))).collect();
    all.sort_by_key(|p| (!p.to_ascii_lowercase().contains("f16"), p.encode_utf16().count()));
    all.first().copied()
}

/// The name a downloaded file is saved under: only safe characters, projectors always `mmproj-….gguf`.
pub fn saved_name(path: &str, mmproj: bool) -> String {
    let safe: String = base_name(path)
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || "_.+-".contains(c) { c.to_string() } else { "_".repeat(c.len_utf16()) })
        .collect();
    let base = match safe.trim_start_matches('.') {
        "" => "model.gguf",
        b => b,
    };
    if !mmproj {
        return base.to_string();
    }
    let stem = ends_ci(base, ".gguf").or_else(|| ends_ci(base, ".mmproj")).unwrap_or(base);
    if stem.to_ascii_lowercase().starts_with("mmproj") {
        format!("{stem}.gguf")
    } else {
        format!("mmproj-{stem}.gguf")
    }
}

/// llama-server's arguments for the vision slot.
pub fn vision_args(mmproj: &str) -> [&str; 8] {
    ["-c", "8192", "--flash-attn", "on", "--ubatch-size", "512", "--mmproj", mmproj]
}

/// One question to the vision slot.
pub struct Ask<'a> {
    /// The instructions.
    pub system: Option<&'a str>,
    /// The question.
    pub user: &'a str,
    /// The picture as `(media type, base64)`.
    pub picture: Option<(&'a str, &'a str)>,
    /// The longest answer in tokens (96 for a point).
    pub max_tokens: Option<f64>,
}

/// What the model answered.
#[derive(Debug, PartialEq)]
pub struct Answer {
    /// Its text.
    pub text: String,
    /// `(token, logprob)`, when the engine sends them.
    pub tokens: Vec<(String, f64)>,
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The request of one question, to the slot at `base_url` with its key.
pub fn vision_request(base_url: &str, api_key: &str, ask: &Ask<'_>) -> HttpRequest {
    let mut messages = Vec::new();
    if let Some(system) = ask.system.filter(|s| !s.is_empty()) {
        messages.push(object(vec![("role", Value::text("system")), ("content", Value::text(system))]));
    }
    let mut content = Vec::new();
    if let Some((mime, data)) = ask.picture {
        let url = object(vec![("url", Value::text(format!("data:{mime};base64,{data}")))]);
        content.push(object(vec![("type", Value::text("image_url")), ("image_url", url)]));
    }
    content.push(object(vec![("type", Value::text("text")), ("text", Value::text(ask.user))]));
    messages.push(object(vec![("role", Value::text("user")), ("content", Value::Arr(content))]));
    let body = object(vec![
        ("messages", Value::Arr(messages)),
        ("temperature", Value::number(0.0)),
        ("max_tokens", Value::number(ask.max_tokens.unwrap_or(96.0))),
        ("logprobs", Value::Bool(true)),
        ("top_logprobs", Value::number(1.0)),
    ]);
    HttpRequest {
        method: "POST",
        url: format!("{}/v1/chat/completions", base_url.strip_suffix('/').unwrap_or(base_url)),
        headers: vec![("content-type".into(), "application/json".into()), ("authorization".into(), format!("Bearer {api_key}"))],
        body: body.write().into_bytes(),
    }
}

/// Sends a question and reads the answer.
pub fn vision_ask(transport: &mut dyn Transport, request: &HttpRequest, stop: &AtomicBool) -> Result<Answer, String> {
    let mut bytes = Vec::new();
    let status = transport.send(request, stop, &mut |b| bytes.extend_from_slice(b))?;
    let text = String::from_utf8_lossy(&bytes);
    if !(200..300).contains(&status) {
        return Err(format!("The vision model answered {status}: {}", head(&text, 200)));
    }
    let body = Value::parse(&text).ok_or("The vision model's answer was not JSON")?;
    let choice = match body.get("choices") {
        Some(Value::Arr(c)) => c.first(),
        _ => None,
    };
    let content = choice.and_then(|c| c.get("message")).and_then(|m| m.get("content")).and_then(Value::as_str).unwrap_or("");
    let tokens = match choice.and_then(|c| c.get("logprobs")).and_then(|l| l.get("content")).filter(|v| truthy(v)) {
        Some(Value::Arr(list)) => list.iter().filter_map(|t| Some((t.get("token")?.as_str()?.to_string(), t.get("logprob")?.as_f64()?))).collect(),
        _ => Vec::new(),
    };
    Ok(Answer { text: content.to_string(), tokens })
}
