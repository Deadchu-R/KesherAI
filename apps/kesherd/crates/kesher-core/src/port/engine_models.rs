//! `POST /api/models/suggest` (K62, part): the scoring behind `GET /api/models/suggest` (`suggestModel`, `scoreModel`,
//! `toolFit` and `paramsOf` in packages/shared/src/model-fit.ts, and `estimatePerformance` in
//! packages/downloads/src/hardware.ts). Pure arithmetic: nothing is read from the disk and no program is started, so no
//! model is ever loaded here. The app does the parts that need this computer (the loaded model, the model files, the
//! cards, `gpuBandwidth`) and the "Start here" list, and sends them in the body; the answer is the route's
//! `{ suggestion, loaded }`. Anything unexpected is declined and the app answers itself. Change both sides together.
//!
//! Body: `{ tool, hebrew, loaded: { name?, size?, slotTokens? }, local: [{ name, path, size }], hw: { card, ram, unified,
//! gpuBw }, recommended: [{ id, name, sizeGb, activeFraction?, goodForCode }] }` (bytes, GB/s).

use crate::api::{Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/models/suggest", handle: |req, _| suggest(req).unwrap_or_else(Response::declined) }];

/// How much better another model must score to be offered.
const MARGIN: f64 = 8.0;
/// System memory bandwidth in GB/s (`CPU_BANDWIDTH`).
const CPU_BANDWIDTH: f64 = 50.0;
const GB: f64 = 1024.0 * 1024.0 * 1024.0;
/// The largest list the route takes.
const MAX_LIST: usize = 5000;

/// `Math.round`: halves go up.
fn round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 {
        low + 1.0
    } else {
        low
    }
}

/// Bytes in GB, one decimal.
fn gb(bytes: f64) -> f64 {
    round(bytes / 1e9 * 10.0) / 10.0
}

/// The name in lower case with only `a-z` and `0-9` kept.
fn key(name: &str) -> String {
    name.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect()
}

/// A letter whose lower case JavaScript and Rust may not agree on (they decide what `key` keeps).
fn odd_case(name: &str) -> bool {
    name.contains(['\u{130}', '\u{212a}'])
}

/// What a tool needs from the chat model (`ToolNeed`).
struct Need {
    hebrew: bool,
    tools: bool,
    min_context: f64,
    uses_local_by_self: bool,
    /// `TOOL_IDS`: the keys of the recommended models marked `goodForCode`.
    tool_ids: Vec<String>,
}

/// `toolNeed`; `None` for a tool it does not know (a 400).
fn tool_need(tool: &str, hebrew: bool) -> Option<Need> {
    Some(match tool {
        "study" => Need { hebrew, tools: false, min_context: 16_384.0, uses_local_by_self: true, tool_ids: Vec::new() },
        "chat-report" => Need { hebrew, tools: false, min_context: 65_536.0, uses_local_by_self: false, tool_ids: Vec::new() },
        "code" => Need { hebrew: false, tools: true, min_context: 32_768.0, uses_local_by_self: false, tool_ids: Vec::new() },
        _ => return None,
    })
}

/// This computer's numbers for the speed estimate.
struct Hardware {
    /// The largest card's memory.
    card: f64,
    ram: f64,
    unified: bool,
    /// `gpuBandwidth` (0: no usable card).
    gpu_bw: f64,
}

/// A speed estimate: tokens a second (0: does not fit) and whether it all fits on the card.
struct Speed {
    tokens_per_second: f64,
    fits_gpu: bool,
}

impl Hardware {
    /// `estimatePerformance(sizeGb GiB)`'s writing speed, and `suggest`'s own fit on the largest card.
    fn speed(&self, size_gb: f64, active_fraction: Option<f64>) -> Speed {
        let bytes = size_gb * GB;
        let vram = if self.unified { self.ram * 0.75 } else { self.card };
        let too_big = !(bytes * 1.2 <= vram * 0.9 || bytes * 1.2 <= vram + self.ram * 0.7);
        let active = size_gb * active_fraction.unwrap_or(1.0).clamp(0.02, 1.0);
        let usable = (vram / GB * 0.9 - 1.0).max(0.0);
        let share = if self.gpu_bw > 0.0 { (usable / (size_gb * 1.1)).min(1.0) } else { 0.0 };
        let per_token = active * share / if self.gpu_bw != 0.0 { self.gpu_bw } else { 1.0 } + active * (1.0 - share) / CPU_BANDWIDTH;
        let tokens = if too_big { 0.0 } else { (0.6 / per_token).max(0.1) };
        let card_gb = self.card / GB;
        Speed { tokens_per_second: round(tokens * 10.0) / 10.0, fits_gpu: card_gb * 0.9 - 1.0 >= size_gb * 1.1 }
    }
}

/// The digits (and one fraction) of a number at `at` in `text`, with the position after it.
fn number_at(text: &[u8], at: usize) -> Option<(f64, usize)> {
    let mut end = at;
    while text.get(end).is_some_and(u8::is_ascii_digit) {
        end += 1;
    }
    if end == at {
        return None;
    }
    if text.get(end) == Some(&b'.') && text.get(end + 1).is_some_and(u8::is_ascii_digit) {
        end += 1;
        while text.get(end).is_some_and(u8::is_ascii_digit) {
            end += 1;
        }
    }
    Some((std::str::from_utf8(&text[at..end]).ok()?.parse().ok()?, end))
}

/// `/(?<![a-z])(\d+(?:\.\d+)?)b(?![a-z])/gi` over `text` (lower case), or the same led by `a` for an active part.
fn sizes_in(text: &[u8], lead: Option<u8>) -> Vec<f64> {
    let (mut out, mut at) = (Vec::new(), 0);
    while at < text.len() {
        let start = at;
        at += 1;
        if start > 0 && text[start - 1].is_ascii_lowercase() {
            continue;
        }
        let digits = match lead {
            Some(l) if text[start] == l => start + 1,
            Some(_) => continue,
            None => start,
        };
        let Some((value, end)) = number_at(text, digits) else { continue };
        if text.get(end) == Some(&b'b') && !text.get(end + 1).is_some_and(u8::is_ascii_lowercase) {
            out.push(value);
            at = end + 1;
        }
    }
    out
}

/// `paramsOf`: billions of parameters, from the name or else from the file size.
fn params_of(name: &str, size_gb: f64) -> f64 {
    let low = name.to_ascii_lowercase();
    let text = low.as_bytes();
    // `(\d+)x(\d+(?:\.\d+)?)b`, the leftmost one.
    for start in 0..text.len() {
        let mut end = start;
        while text.get(end).is_some_and(u8::is_ascii_digit) {
            end += 1;
        }
        if end == start || text.get(end) != Some(&b'x') {
            continue;
        }
        if let Some((per, after)) = number_at(text, end + 1) {
            if text.get(after) == Some(&b'b') {
                let count: f64 = std::str::from_utf8(&text[start..end]).ok().and_then(|n| n.parse().ok()).unwrap_or(f64::NAN);
                return count * per;
            }
        }
    }
    sizes_in(text, None).into_iter().filter(|x| (0.5..=1000.0).contains(x)).fold(None, |m: Option<f64>, x| Some(m.map_or(x, |m| m.max(x)))).unwrap_or_else(|| (size_gb / 0.6).max(0.5))
}

/// `toolFit`: the tool-fit part, 0 to 35.
fn tool_fit(name: &str, need: &Need) -> f64 {
    let k = key(name);
    let has = |words: &[&str]| words.iter().any(|w| k.contains(w));
    let mut points: f64 = 20.0;
    if need.hebrew {
        points = if k.contains("dicta") {
            35.0
        } else if has(&["gemma", "qwen3", "aya", "command"]) {
            18.0
        } else {
            8.0
        };
    } else if need.tools {
        let qwen_new = k.match_indices("qwen3").any(|(i, _)| k.as_bytes().get(i + 5).is_some_and(|c| (b'5'..=b'9').contains(c)));
        points = if has(&["coder", "devstral", "gptoss"]) {
            35.0
        } else if k.contains("gemma4") || qwen_new || need.tool_ids.iter().any(|id| k.contains(id.as_str())) {
            26.0
        } else {
            8.0
        };
    }
    if need.min_context >= 65_536.0 && has(&["dicta", "nemotron", "qwen3", "gemma4"]) {
        points = (points + 5.0).min(35.0);
    }
    points
}

/// What a model scores for a tool on this computer (`ModelScore`).
struct Score {
    total: f64,
    quality: f64,
    fit: f64,
    speed: f64,
    tokens_per_second: f64,
    fits_gpu: bool,
}

impl Score {
    fn json(&self) -> Json {
        let n = Json::number;
        Json::Obj(vec![
            ("total".into(), n(self.total)),
            ("quality".into(), n(self.quality)),
            ("fit".into(), n(self.fit)),
            ("speed".into(), n(self.speed)),
            ("tokensPerSecond".into(), n(self.tokens_per_second)),
            ("fitsGpu".into(), Json::Bool(self.fits_gpu)),
        ])
    }
}

/// `scoreModel`.
fn score_model(name: &str, size_gb: f64, need: &Need, hw: &Hardware, active_fraction: Option<f64>) -> Score {
    let share = active_fraction.or_else(|| sizes_in(name.to_ascii_lowercase().as_bytes(), Some(b'a')).first().map(|a| (a / params_of(name, size_gb)).min(1.0)));
    let est = hw.speed(size_gb, share.filter(|s| *s != 0.0));
    if est.tokens_per_second <= 0.0 {
        return Score { total: 0.0, quality: 0.0, fit: 0.0, speed: 0.0, tokens_per_second: 0.0, fits_gpu: false };
    }
    let quality = round(40f64.min(13.0 + 17.0 * (params_of(name, size_gb) / 4.0).log2() / 7.5f64.log2())).max(0.0);
    let fit = tool_fit(name, need);
    let fast = round(25.0 * (est.tokens_per_second / 40.0).min(1.0));
    Score { total: quality + fit + fast, quality, fit, speed: fast, tokens_per_second: est.tokens_per_second, fits_gpu: est.fits_gpu }
}

/// `pretty`: the name without `.gguf` and the quantisation.
fn pretty(name: &str) -> String {
    let mut chars: Vec<char> = name.chars().collect();
    let low: String = name.to_ascii_lowercase();
    if low.ends_with(".gguf") {
        chars.truncate(chars.len() - 5);
    }
    let low: Vec<char> = chars.iter().map(char::to_ascii_lowercase).collect();
    let word = |c: &char| c.is_ascii_alphanumeric() || *c == '_';
    // One of `Q\d\w*`, `IQ\d\w*`, `BF16`, `F16`, `mxfp4` from `at` to the end.
    let quant = |at: usize| -> bool {
        let rest = &low[at.min(low.len())..];
        let tail = |skip: usize| rest.len() > skip && rest[skip].is_ascii_digit() && rest[skip + 1..].iter().all(word);
        let text: String = rest.iter().collect();
        (rest.first() == Some(&'q') && tail(1)) || (text.starts_with("iq") && tail(2)) || text == "bf16" || text == "f16" || text == "mxfp4"
    };
    let cut = (0..=low.len()).find(|&i| (matches!(low.get(i), Some('-' | '_' | '.')) && quant(i + 1)) || quant(i));
    chars[..cut.unwrap_or(chars.len())].iter().collect()
}

/// One model file on the computer.
struct Local {
    name: String,
    path: String,
    size: f64,
}

/// One "Start here" model.
struct Recommended {
    id: String,
    name: String,
    size_gb: f64,
    active_fraction: Option<f64>,
}

/// The best of `items` by `total`; the first of equals (a stable descending sort's first).
fn best<T>(items: impl Iterator<Item = (T, Score)>) -> Option<(T, Score)> {
    items.fold(None, |top, item| match top {
        Some(t) if t.1.total >= item.1.total => Some(t),
        _ => Some(item),
    })
}

/// `suggestModel`: the suggestion's JSON, or `None` when the loaded model is as good as any.
fn suggest_model(need: &Need, loaded: (Option<&str>, f64, f64), local: &[Local], list: &[Recommended], hw: &Hardware) -> Option<Json> {
    let (loaded_name, loaded_size, slot_tokens) = loaded;
    let loaded_name = loaded_name.filter(|n| !n.is_empty());
    let files: Vec<&Local> = local.iter().filter(|m| !m.name.to_lowercase().contains("mmproj")).collect();
    let loaded_key = loaded_name.map(key);
    let loaded_file = loaded_key.as_ref().and_then(|k| files.iter().find(|m| key(&m.name) == *k));
    let loaded_gb = if loaded_size != 0.0 { Some(gb(loaded_size)) } else { loaded_file.map(|m| gb(m.size)) }.filter(|g| *g != 0.0);
    let now = loaded_name.zip(loaded_gb).map(|(n, g)| score_model(n, g, need, hw, None));
    let own = files.iter().filter(|m| need.uses_local_by_self && tool_fit(&m.name, need) >= 35.0).map(|m| score_model(&m.name, gb(m.size), need, hw, None).total);
    let base = own.fold(now.as_ref().map_or(0.0, |s| s.total), f64::max);
    let mut members = vec![("options".to_string(), Json::Arr(Vec::new()))];
    if let (Some(score), Some(name)) = (&now, loaded_name) {
        members.push(("loaded".into(), Json::Obj(vec![("name".into(), Json::text(pretty(name))), ("score".into(), score.json())])));
    }
    let here = best(files.iter().filter(|m| loaded_key.as_ref() != Some(&key(&m.name))).map(|m| (*m, score_model(&m.name, gb(m.size), need, hw, None))));
    let mut options = Vec::new();
    let mut top_here = 0.0;
    if let Some((m, score)) = &here {
        top_here = score.total;
        if score.total >= base + MARGIN {
            let name = Json::text(pretty(&m.name));
            options.push(Json::Obj(vec![("kind".into(), Json::text("switch")), ("name".into(), name), ("path".into(), Json::text(m.path.as_str())), ("sizeGb".into(), Json::number(gb(m.size))), ("score".into(), score.json())]));
        }
    }
    let bar = base.max(top_here) + MARGIN;
    let download = list
        .iter()
        .filter(|r| !files.iter().any(|m| key(&m.name).contains(&key(&r.id))))
        .map(|r| (r, score_model(&format!("{} {}", r.id, r.name), r.size_gb, need, hw, r.active_fraction)))
        .filter(|(_, s)| s.total >= bar);
    if let Some((r, score)) = best(download) {
        options.push(Json::Obj(vec![("kind".into(), Json::text("download")), ("name".into(), Json::text(r.name.as_str())), ("id".into(), Json::text(r.id.as_str())), ("sizeGb".into(), Json::number(r.size_gb)), ("score".into(), score.json())]));
    }
    let context = need.min_context != 0.0 && !need.uses_local_by_self && slot_tokens != 0.0 && slot_tokens < need.min_context;
    if options.is_empty() && !context {
        return None;
    }
    members[0].1 = Json::Arr(options);
    if context {
        members.push(("context".into(), Json::Obj(vec![("have".into(), Json::number(slot_tokens)), ("want".into(), Json::number(need.min_context))])));
    }
    Some(Json::Obj(members))
}

/// A finite number member (absent: `None`).
fn number(body: &Json, name: &str) -> Option<Option<f64>> {
    match body.get(name) {
        None | Some(Json::Null) => Some(None),
        Some(v) => v.as_f64().filter(|x| x.is_finite() && *x >= 0.0).map(Some),
    }
}

fn list<'a>(body: &'a Json, name: &str) -> Option<&'a [Json]> {
    match body.get(name)? {
        Json::Arr(items) if items.len() <= MAX_LIST => Some(items),
        _ => None,
    }
}

/// The route.
fn suggest(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let hebrew = matches!(body.get("hebrew"), Some(Json::Bool(true)));
    let Some(mut need) = tool_need(body.get("tool")?.as_str()?, hebrew) else { return Some(Response::error(400, "Unknown tool.")) };
    let hw = body.get("hw")?;
    let hardware = Hardware { card: number(hw, "card")??, ram: number(hw, "ram")??, unified: matches!(hw.get("unified"), Some(Json::Bool(true))), gpu_bw: number(hw, "gpuBw")?? };
    let loaded = body.get("loaded")?;
    let name = match loaded.get("name") {
        None | Some(Json::Null) => None,
        Some(v) => Some(v.as_str()?),
    };
    let files = list(&body, "local")?
        .iter()
        .map(|m| Some(Local { name: m.get("name")?.as_str()?.to_string(), path: m.get("path")?.as_str()?.to_string(), size: number(m, "size")??.max(1.0) }))
        .collect::<Option<Vec<_>>>()?;
    let recommended = list(&body, "recommended")?
        .iter()
        .map(|r| Some(Recommended { id: r.get("id")?.as_str()?.to_string(), name: r.get("name")?.as_str()?.to_string(), size_gb: number(r, "sizeGb")??.max(f64::MIN_POSITIVE), active_fraction: number(r, "activeFraction")? }))
        .collect::<Option<Vec<_>>>()?;
    need.tool_ids = list(&body, "recommended")?.iter().filter(|r| matches!(r.get("goodForCode"), Some(Json::Bool(true)))).filter_map(|r| r.get("id")?.as_str().map(key)).collect();
    // A name whose lower case differs between the two languages, or a file of no size, is left to the app.
    let names = files.iter().map(|m| m.name.as_str()).chain(recommended.iter().flat_map(|r| [r.id.as_str(), r.name.as_str()])).chain(name);
    if names.into_iter().any(odd_case) || list(&body, "local")?.iter().any(|m| number(m, "size").flatten().is_none_or(|s| s <= 0.0)) {
        return None;
    }
    let suggestion = suggest_model(&need, (name, number(loaded, "size")?.unwrap_or(0.0), number(loaded, "slotTokens")?.unwrap_or(0.0)), &files, &recommended, &hardware);
    Some(Response::ok(&Json::Obj(vec![("suggestion".into(), suggestion.unwrap_or(Json::Null)), ("loaded".into(), name.filter(|n| !n.is_empty()).map_or(Json::Null, Json::text))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hardware(card_gb: f64) -> Hardware {
        Hardware { card: card_gb * GB, ram: 32.0 * GB, unified: false, gpu_bw: 500.0 }
    }

    fn code() -> Need {
        tool_need("code", false).unwrap()
    }

    #[test]
    fn sizes_come_from_the_name_as_the_app_reads_them() {
        assert_eq!(params_of("Qwen3-30B-A3B-Q4_K_M.gguf", 18.0), 30.0);
        assert_eq!(params_of("mixtral-8x7B.gguf", 26.0), 56.0);
        assert_eq!(params_of("gemma-3-1.5b-it", 1.0), 1.5);
        assert_eq!(params_of("model-Q4", 6.0), 10.0);
        assert_eq!(params_of("tiny-0.1b", 0.0), 0.5);
        assert_eq!(sizes_in(b"qwen3-30b-a3b", Some(b'a')), vec![3.0]);
    }

    #[test]
    fn a_name_loses_its_quantisation() {
        assert_eq!(pretty("Qwen3-8B-Q4_K_M.gguf"), "Qwen3-8B");
        assert_eq!(pretty("model.IQ3_XS.GGUF"), "model");
        assert_eq!(pretty("gpt-oss-20b-mxfp4.gguf"), "gpt-oss-20b");
        assert_eq!(pretty("Llama-3-F16"), "Llama-3");
        assert_eq!(pretty("plain"), "plain");
    }

    #[test]
    fn the_tool_fit_follows_the_tool() {
        assert_eq!(tool_fit("Qwen2.5-Coder-7B", &code()), 35.0);
        assert_eq!(tool_fit("qwen3.6-27b", &code()), 26.0);
        let mut listed = code();
        listed.tool_ids.push(key("qwen3-14b"));
        assert_eq!(tool_fit("qwen3-14b-Q4_K_M.gguf", &listed), 26.0, "a recommended code model");
        assert_eq!(tool_fit("DictaLM-3.0-12B", &tool_need("chat-report", true).unwrap()), 35.0);
        assert_eq!(tool_fit("llama", &tool_need("study", false).unwrap()), 20.0);
    }

    #[test]
    fn a_model_that_does_not_fit_scores_nothing() {
        let score = score_model("huge-400b", 240.0, &code(), &hardware(8.0), None);
        assert_eq!((score.total, score.tokens_per_second, score.fits_gpu), (0.0, 0.0, false));
        let score = score_model("qwen3-8b", 5.0, &code(), &hardware(24.0), None);
        assert!(score.total > 0.0 && score.fits_gpu);
    }

    fn ask(body: &str) -> Response {
        use crate::api::FakeHost;
        let head = crate::protocol::Request { method: "POST".into(), path: "/api/models/suggest".into(), query: String::new(), headers: Vec::new() };
        let req = Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() };
        (ROUTES[0].handle)(&req, &FakeHost::default())
    }

    const HW: &str = r#""hw":{"card":25769803776,"ram":34359738368,"unified":false,"gpuBw":936}"#;

    #[test]
    fn the_route_answers_as_the_app_does() {
        let rec = r#"[{"id":"qwen3-8b","name":"Qwen3 8B","sizeGb":5,"goodForCode":true}]"#;
        let body = format!(r#"{{"tool":"code","hebrew":false,"loaded":{{"name":"tiny-1b.gguf","size":600000000,"slotTokens":8192}},"local":[],"recommended":{rec},{HW}}}"#);
        let got = ask(&body);
        assert_eq!(got.status, 200);
        let json = Json::parse(&got.body).unwrap();
        assert_eq!(json.get("loaded").unwrap().as_str(), Some("tiny-1b.gguf"));
        let suggestion = json.get("suggestion").unwrap();
        let Some(Json::Arr(options)) = suggestion.get("options") else { panic!("no options in {}", got.body) };
        assert_eq!(options[0].get("kind").unwrap().as_str(), Some("download"));
        assert_eq!(options[0].get("id").unwrap().as_str(), Some("qwen3-8b"));
        assert_eq!(suggestion.get("context").unwrap().get("want").unwrap().as_f64(), Some(32768.0));
        assert_eq!(suggestion.get("loaded").unwrap().get("name").unwrap().as_str(), Some("tiny-1b"));
    }

    #[test]
    fn nothing_better_is_null_and_a_bad_tool_is_a_400() {
        let body = format!(r#"{{"tool":"study","hebrew":false,"loaded":{{}},"local":[],"recommended":[],{HW}}}"#);
        assert_eq!(ask(&body).body, r#"{"suggestion":null,"loaded":null}"#);
        let bad = body.replace("study", "poetry");
        let got = ask(&bad);
        assert_eq!((got.status, got.body.as_str()), (400, r#"{"error":"Unknown tool."}"#));
        assert_eq!(ask("{}").status, 503);
    }
}
