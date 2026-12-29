//! The engine itself (K61, K63's router): its state, the graphics cards, loading and stopping, the second model and
//! updates.

use super::calc;
use super::host::*;
use crate::agent_rules::{found, pattern};
use crate::engines::gguf::match_recommended;
use crate::engines::gpus::{plan_gpus, Gpu, GpuMode, GpuPrefs};
use crate::engines::jobs::{pick_starter_models, MemoryBudget};
use crate::json::Value;

const RELEASES: &str = "https://api.github.com/repos/ggml-org/llama.cpp/releases";
/// A model this big is a heavy job.
const HEAVY_BYTES: u64 = 8 * 1024 * 1024 * 1024;

fn reason(kind: &str) -> &'static str {
    match kind {
        "chosen" => "chosen on the Models page or through the API",
        "settings" => "reload after a settings change",
        "update" => "back after an update",
        "calibration" => "back after calibration",
        "benchmark" => "a speed test",
        "setup" => "first-run setup",
        _ => "a request needed the model (not a chat: a title, a report, a pipeline or the phone)",
    }
}

/// `loadModel`: loads, registers the provider, remembers the model and makes it the chat model when none is set.
pub(super) fn load_model(host: &dyn Host, path: &str, name: Option<&str>, kind: &str) -> Result<String, String> {
    let file = base_name(path);
    host.note(&format!("loading {file} ({})", reason(kind)));
    // Before and after: the idle guard must not stop a server that is loading or just loaded.
    host.touch_guard();
    let heavy = (host.file_size(path) >= HEAVY_BYTES).then(|| (format!("loading {file}"), format!("טעינת המודל {file}")));
    host.load(path, kind, heavy)?;
    host.touch_guard();
    host.register_provider();
    let name = name.unwrap_or(file);
    let stem = if name.to_lowercase().ends_with(".gguf") { &name[..name.len() - 5] } else { name };
    let mut id = String::from("llamacpp/");
    let mut gap = false;
    for c in stem.chars() {
        let blank = crate::agent_rules::js_space(c) || c == '/';
        if !blank {
            id.push(c);
        } else if !gap {
            id.push('-');
        }
        gap = blank;
    }
    // Another load finished after this one began: the settings keep that one.
    if str_at(&host.status(), &["modelPath"]) != Some(path) {
        return Ok(id);
    }
    host.set(&["engines", "lastModel"], Some(text(path)));
    host.set(&["engines", "lastUnloaded"], Some(Value::Bool(false)));
    let chat = host.config();
    if str_at(&chat, &["activeModels", "chat"]).is_none_or(|c| c.is_empty() || c.starts_with("llamacpp/")) {
        host.set(&["activeModels", "chat"], Some(text(id.clone())));
    }
    host.save();
    Ok(id)
}

/// The NVIDIA cards, as the card routes list them.
fn nvidia_cards(info: &Value) -> Vec<Gpu> {
    static NAMES: std::sync::OnceLock<grep_regex::RegexMatcher> = std::sync::OnceLock::new();
    let names = NAMES.get_or_init(|| pattern("nvidia|geforce|rtx|gtx|quadro|tesla", true));
    list(info.get("gpus"))
        .iter()
        .filter(|g| found(names, str_at(g, &["name"]).unwrap_or("")))
        .enumerate()
        .map(|(i, g)| Gpu {
            index: num_at(g, &["index"]).map_or(i as u32, |n| n as u32),
            name: str_at(g, &["name"]).unwrap_or("").to_string(),
            vram_total: num_at(g, &["vramTotal"]).unwrap_or(0.0),
            vram_free: num_at(g, &["vramFree"]).unwrap_or(0.0),
            compute_cap: num_at(g, &["computeCap"]).filter(|c| *c != 0.0),
        })
        .collect()
}

fn prefs(config: &Value) -> GpuPrefs {
    let cards = |key: &str| at(config, &["engines", "gpus", key]).map(|v| list(Some(v)).iter().filter_map(Value::as_f64).collect::<Vec<_>>());
    GpuPrefs {
        mode: match str_at(config, &["engines", "gpus", "mode"]) {
            Some("fastest") => GpuMode::Fastest,
            Some("all") => GpuMode::All,
            _ => GpuMode::Auto,
        },
        used: cards("use").map(|c| c.into_iter().map(|x| x as u32).collect()),
        split: cards("split"),
        main: num_at(config, &["engines", "gpus", "main"]).map(|x| x as u32),
    }
}

/// The card that would lead with one card only: the fastest.
fn fastest(cards: &[Gpu]) -> Option<u32> {
    let alone = GpuPrefs { mode: GpuMode::Fastest, used: None, split: None, main: None };
    plan_gpus(cards, &alone, 0.0, 0.0).cards.first().copied()
}

fn cards_view(host: &dyn Host, call: &Call) -> Value {
    let cards = nvidia_cards(&host.hardware().info);
    let config = host.config();
    let lead = fastest(&cards);
    let asked = call.query("modelGb").map_or(0.0, |s| js_number(&text(s)));
    let mut sizes = vec![if asked == 0.0 || asked.is_nan() { 8.0 } else { asked }];
    for size in [30.0, 70.0] {
        if !sizes.contains(&size) {
            sizes.push(size);
        }
    }
    let examples = sizes.into_iter().map(|size| {
        let plan = plan_gpus(&cards, &prefs(&config), size * GB, 2.5 * GB);
        let parts = plan.parts.iter().map(|(i, share)| obj(vec![("index", num(f64::from(*i))), ("share", num(*share))])).collect();
        obj(vec![("modelGb", num(size)), ("leader", plan.cards.first().map_or(Value::Null, |c| num(f64::from(*c)))), ("parts", Value::Arr(parts))])
    });
    let gpus = cards.iter().map(|g| {
        let mut out = obj(vec![("index", num(f64::from(g.index))), ("name", text(g.name.clone())), ("vramTotal", num(g.vram_total)), ("vramFree", num(g.vram_free))]);
        if let Some(cap) = g.compute_cap {
            out = with(out, "computeCap", num(cap));
        }
        with(out, "fastest", Value::Bool(Some(g.index) == lead))
    });
    let or_null = |path: &[&str]| at(&config, path).cloned().unwrap_or(Value::Null);
    obj(vec![
        ("gpus", Value::Arr(gpus.collect())),
        ("prefs", or_null(&["engines", "gpus"])),
        ("comfyGpu", or_null(&["comfyui", "gpu"])),
        ("visionGpu", or_null(&["computer", "visionGpu"])),
        ("examples", Value::Arr(examples.collect())),
        ("current", host.status().get("gpus").cloned().unwrap_or(Value::Null)),
    ])
}

fn set_cards(host: &dyn Host, call: &Call) -> Reply {
    if truthy(call.field("mode")) {
        if !["auto", "fastest", "all"].contains(&call.string("mode")) {
            return refuse(400, "mode is auto, fastest or all");
        }
        host.set(&["engines", "gpus", "mode"], call.field("mode").cloned());
    }
    if let Some(v) = call.field("vision") {
        match v.as_f64().filter(|n| matches!(v, Value::Num(_)) && n.fract() == 0.0 && (-1.0..=15.0).contains(n)) {
            Some(card) => host.set(&["computer", "visionGpu"], Some(num(card))),
            None => return refuse(400, "vision is a card number, or -1"),
        }
    }
    for key in ["use", "split", "main"] {
        if let Some(v) = call.field(key) {
            host.set(&["engines", "gpus", key], Some(v.clone()).filter(|v| *v != Value::Null));
        }
    }
    host.save();
    (200, obj(vec![("ok", Value::Bool(true)), ("prefs", at(&host.config(), &["engines", "gpus"]).cloned().unwrap_or(Value::Null))]))
}

fn split_cards(host: &dyn Host, call: &Call) -> Reply {
    let cards: Vec<f64> = nvidia_cards(&host.hardware().info).iter().map(|g| f64::from(g.index)).collect();
    let (chat, comfy) = (call.field("chat"), call.field("comfy"));
    let card = |v: Option<&Value>| v.filter(|v| matches!(v, Value::Num(_))).and_then(Value::as_f64).filter(|n| cards.contains(n));
    if chat == Some(&Value::Null) && comfy == Some(&Value::Null) {
        host.set(&["engines", "gpus", "use"], None);
        host.set(&["engines", "gpus", "split"], None);
        host.set(&["comfyui", "gpu"], None);
    } else {
        let (Some(chat), Some(comfy)) = (card(chat), card(comfy)) else { return refuse(400, "Choose two different graphics cards.") };
        if chat == comfy {
            return refuse(400, "Choose two different graphics cards.");
        }
        host.set(&["engines", "gpus", "use"], Some(Value::Arr(vec![num(chat)])));
        host.set(&["engines", "gpus", "split"], None);
        host.set(&["comfyui", "gpu"], Some(num(comfy)));
    }
    host.save();
    let restarted = host.restart_comfy();
    let config = host.config();
    let or_null = |path: &[&str]| at(&config, path).cloned().unwrap_or(Value::Null);
    (200, obj(vec![("ok", Value::Bool(true)), ("chat", or_null(&["engines", "gpus", "use"])), ("comfy", or_null(&["comfyui", "gpu"])), ("restartedComfy", Value::Bool(restarted))]))
}

fn gpu_check(host: &dyn Host) -> Value {
    static LINES: std::sync::OnceLock<grep_regex::RegexMatcher> = std::sync::OnceLock::new();
    static OWN: std::sync::OnceLock<grep_regex::RegexMatcher> = std::sync::OnceLock::new();
    let lines = LINES.get_or_init(|| pattern("vulkan|ggml_vk|offload|gpu|device|layers to", true));
    let own = OWN.get_or_init(|| pattern("^KesherAI:", false));
    let info = host.hardware().info;
    let status = host.status();
    let gpus = list(info.get("gpus")).iter().map(|g| {
        obj(vec![
            ("name", g.get("name").cloned().unwrap_or(Value::Null)),
            ("vendor", text(str_at(g, &["vendor"]).unwrap_or(""))),
            ("vramGb", num(round1(num_at(g, &["vramTotal"]).unwrap_or(0.0) / GB))),
        ])
    });
    let libs = str_at(&status, &["binaryPath"]).map_or_else(Vec::new, |bin| host.engine_files(bin));
    let log: Vec<&Value> = list(status.get("log")).iter().filter(|l| l.as_str().is_some_and(|l| found(own, l) || found(lines, l))).collect();
    obj(vec![
        ("gpus", Value::Arr(gpus.collect())),
        ("platform", host.platform()),
        ("vulkanDrivers", Value::Arr(host.vulkan_drivers().into_iter().map(text).collect())),
        ("build", text(str_at(&host.config(), &["engines", "llamaBuild"]).unwrap_or(""))),
        ("engineLibs", Value::Arr(libs.into_iter().filter(|f| f.to_lowercase().contains("ggml")).map(text).collect())),
        ("engineLog", Value::Arr(log[log.len().saturating_sub(25)..].iter().map(|l| (*l).clone()).collect())),
    ])
}

/// `budgetOf`.
pub(super) fn budget(info: &Value) -> MemoryBudget {
    let ram = num_at(info, &["ramTotal"]).unwrap_or(0.0);
    if truthy(info.get("unifiedMemory")) {
        return MemoryBudget { vram: ram * 0.75, ram, unified: true };
    }
    let vram = calc::largest_card(info);
    MemoryBudget { vram: if vram >= 2.0 * GB { vram } else { 0.0 }, ram, unified: false }
}

/// The view of "Set up by itself" (`autoSetupView`), with the starter model for this computer.
fn auto_setup(host: &dyn Host) -> Value {
    let catalog = host.catalog();
    let models = list(catalog.get("recommended"));
    let pick = pick_starter_models(models, &budget(&host.hardware().info), &[], false).first().map(|p| p.0.clone());
    let starter = pick.and_then(|id| models.iter().find(|m| str_at(m, &["id"]) == Some(&id)));
    let config = host.config();
    let consent = calc::consent_gb(num_at(&config, &["engines", "autoModelGb"]).unwrap_or(0.0)).unwrap_or(0.0);
    let installed = truthy(host.status().get("binaryPath"));
    let size = starter.and_then(|m| num_at(m, &["sizeGb"])).filter(|s| *s > 0.0);
    let model = if consent <= 0.0 {
        "ask-first"
    } else if truthy(at(&config, &["activeModels", "chat"])) {
        "have-model"
    } else {
        match size {
            None => "no-starter",
            Some(s) if s > consent => "too-big",
            Some(s) if host.free_disk_gb().is_none_or(|free| free < s + 5.0) => "no-room",
            Some(_) if !installed => "waiting-engine",
            Some(_) if host.game_running() => "game",
            Some(_) => "ready",
        }
    };
    let mut choices = vec![0.0, 8.0, 16.0, 32.0, 64.0];
    if let Some(s) = size {
        let own = s.ceil().min(calc::AUTO_MODEL_MAX_GB);
        if !choices.contains(&own) {
            choices.push(own);
        }
    }
    choices.sort_by(f64::total_cmp);
    let mut out = vec![
        ("installOn", Value::Bool(at(&config, &["engines", "autoInstall"]) != Some(&Value::Bool(false)))),
        ("engineInstalled", Value::Bool(installed)),
        ("consentGb", num(consent)),
        ("model", text(model)),
    ];
    if let (Some(m), Some(s)) = (starter, size) {
        out.push(("starter", obj(vec![("name", m.get("name").cloned().unwrap_or(Value::Null)), ("sizeGb", num(s))])));
    }
    out.push(("choices", Value::Arr(choices.into_iter().map(num).collect())));
    obj(out)
}

fn set_auto_setup(host: &dyn Host, call: &Call) -> Reply {
    let install = call.field("autoInstall");
    if install.is_some_and(|v| !matches!(v, Value::Bool(_))) {
        return refuse(400, "Install the engine by itself: on or off.");
    }
    let gb = match call.field("autoModelGb") {
        None => None,
        Some(v) => match Some(v).filter(|v| matches!(v, Value::Num(_))).and_then(Value::as_f64).and_then(calc::consent_gb) {
            Some(gb) => Some(gb),
            None => return refuse(400, "Starter model size: a number from 0 to 200 GB."),
        },
    };
    if let Some(on) = install {
        host.set(&["engines", "autoInstall"], Some(on.clone()));
    }
    if let Some(gb) = gb {
        host.set(&["engines", "autoModelGb"], (gb != 0.0).then(|| num(gb)));
    }
    host.save();
    (200, auto_setup(host))
}

fn load_rules(host: &dyn Host) -> Value {
    let on = at(&host.config(), &["engines", "noDayLoads"]) != Some(&Value::Bool(false));
    let out = obj(vec![("noDayLoads", Value::Bool(on))]);
    match host.last_refusal() {
        Some(refusal) => with(out, "lastRefusal", refusal),
        None => out,
    }
}

/// `GET /api/engines/llamacpp`.
fn state_view(host: &dyn Host) -> Value {
    let config = host.config();
    let setting = |key: &str, or: Value| at(&config, &["engines", key]).cloned().unwrap_or(or);
    let last = str_at(&config, &["engines", "lastModel"]).filter(|m| !m.is_empty()).map_or(Value::Null, |m| text(base_name(m)));
    let out = with(host.status(), "fitTargetMiB", setting("fitTargetMiB", num(2048.0)));
    let out = with(out, "kvAuto", setting("kvAuto", Value::Bool(true)));
    with(with(out, "draftModel", setting("draftModel", Value::Null)), "lastModel", last)
}

fn router_state(host: &dyn Host, state: &State) -> Value {
    let catalog = host.catalog();
    let router = catalog.get("router").cloned().unwrap_or(Value::Null);
    let member = |key: &str| router.get(key).cloned().unwrap_or(Value::Null);
    let found = host.models_on_computer();
    let downloaded = matches!(match_recommended(&found, str_at(&router, &["repo"]).unwrap_or(""), str_at(&router, &["filePattern"]).unwrap_or("")), Ok(Some(_)));
    let beside = host.side_status();
    let id = beside.get("modelId").filter(|id| truthy(beside.get("running")) && truthy(Some(id))).cloned().unwrap_or(Value::Null);
    let out = obj(vec![
        ("model", obj(vec![("name", member("name")), ("sizeGb", member("sizeGb")), ("note", member("note"))])),
        ("downloaded", Value::Bool(downloaded)),
        ("beside", id),
    ]);
    match state.router_job.lock().expect("the router job").clone() {
        Some(job) => with(out, "job", job),
        None => out,
    }
}

fn set_up_router(host: &dyn Host, state: &State) -> Reply {
    {
        let mut job = state.router_job.lock().expect("the router job");
        if job.as_ref().is_some_and(|j| str_at(j, &["phase"]) != Some("error")) {
            return refuse(409, "Already setting it up.");
        }
        if !truthy(host.status().get("binaryPath")) {
            return refuse(409, "Install the engine first (Models → Chat).");
        }
        *job = Some(obj(vec![("phase", text("downloading"))]));
    }
    host.start(Job::Router);
    (202, router_state(host, state))
}

/// A path a model may be loaded from, or why not.
fn loadable<'a>(host: &dyn Host, call: &'a Call, not_gguf: &str) -> Result<&'a str, Reply> {
    let path = call.string("modelPath");
    if !allowed(host, path) {
        return Err(refuse(400, "Only models in KesherAI's models folder or a folder you added can be loaded"));
    }
    if !is_gguf(host, path) {
        return Err(refuse(400, not_gguf));
    }
    Ok(path)
}

fn load(host: &dyn Host, call: &Call) -> Reply {
    let path = match loadable(host, call, "llama.cpp loads GGUF files") {
        Ok(path) => path,
        Err(refusal) => return refusal,
    };
    match load_model(host, path, call.field("name").and_then(Value::as_str), "chosen") {
        Ok(id) => (200, with(host.status(), "modelId", text(id))),
        Err(e) => refuse(500, &e),
    }
}

fn load_beside(host: &dyn Host, call: &Call) -> Reply {
    let path = match loadable(host, call, "Only GGUF files load in the engine") {
        Ok(path) => path,
        Err(refusal) => return refusal,
    };
    if str_at(&host.status(), &["modelPath"]) == Some(path) {
        return refuse(400, "This model is already the main one.");
    }
    match host.side_load(path) {
        Ok(id) => (200, obj(vec![("modelId", text(id))])),
        Err(e) => refuse(500, &e),
    }
}

/// `findLlamaRelease`: the newest release that has programs to download.
fn latest_release(host: &dyn Host) -> Result<String, String> {
    let get = |url: String| match host.get_json(&url)? {
        (200..=299, value) => Ok(value),
        (status, _) => Err(format!("GitHub answered {status} for {url}")),
    };
    let has_programs = |release: &Value| list(release.get("assets")).iter().any(|a| str_at(a, &["name"]).is_some_and(|n| n.contains("-bin-")));
    let tag = |release: &Value| str_at(release, &["tag_name"]).unwrap_or("").to_string();
    let latest = get(format!("{RELEASES}/latest"))?;
    if has_programs(&latest) {
        return Ok(tag(&latest));
    }
    if let Some(nightly) = str_at(&latest, &["body"]).and_then(nightly_tag) {
        return Ok(tag(&get(format!("{RELEASES}/tags/{nightly}"))?));
    }
    let (_, recent) = host.get_json(&format!("{RELEASES}?per_page=10"))?;
    list(Some(&recent)).iter().find(|r| has_programs(r)).map(tag).ok_or_else(|| "Could not find a llama.cpp release with downloadable binaries".to_string())
}

/// `/Nightly build:\*?\*?\s*\[(b\d+)\]/i`.
fn nightly_tag(body: &str) -> Option<String> {
    let lower = body.to_ascii_lowercase();
    let mut rest = &lower[lower.find("nightly build:")? + "nightly build:".len()..];
    rest = rest.strip_prefix('*').unwrap_or(rest);
    rest = rest.strip_prefix('*').unwrap_or(rest);
    let number = rest.trim_start().strip_prefix("[b")?;
    let digits = &number[..number.find(|c: char| !c.is_ascii_digit())?];
    (!digits.is_empty() && number[digits.len()..].starts_with(']')).then(|| format!("b{digits}"))
}

/// The number of a build named like `b1000`.
fn build_number(version: &str) -> u64 {
    version.split('b').skip(1).find_map(|s| s.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()).unwrap_or(0)
}

fn newer(host: &dyn Host) -> Reply {
    match latest_release(host) {
        Ok(latest) => {
            let installed = str_at(&host.config(), &["engines", "llamaVersion"]).map(str::to_string);
            let is_newer = installed.as_deref().is_some_and(|i| !i.is_empty() && build_number(&latest) > build_number(i));
            (200, obj(vec![("installed", installed.map_or(Value::Null, text)), ("latest", text(latest)), ("newer", Value::Bool(is_newer))]))
        }
        Err(e) => refuse(502, &e),
    }
}

pub(super) fn answer(host: &dyn Host, state: &State, call: &Call) -> Option<Reply> {
    let ok = |value: Value| (200, value);
    Some(match (call.method.as_str(), call.path.as_str()) {
        ("GET", "/api/engines/llamacpp") => ok(state_view(host)),
        ("GET", "/api/engines/gpu-check") => ok(gpu_check(host)),
        ("GET", "/api/engines/gpus") => ok(cards_view(host, call)),
        ("PUT", "/api/engines/gpus") => set_cards(host, call),
        ("PUT", "/api/engines/gpu-split") => split_cards(host, call),
        ("GET", "/api/engines/load-rules") => ok(load_rules(host)),
        ("PUT", "/api/engines/load-rules") => match call.field("noDayLoads") {
            Some(on @ Value::Bool(_)) => {
                host.set(&["engines", "noDayLoads"], Some(on.clone()));
                host.save();
                ok(load_rules(host))
            }
            _ => refuse(400, "No loads by day: on or off."),
        },
        ("GET", "/api/engines/auto-setup") => ok(auto_setup(host)),
        ("PUT", "/api/engines/auto-setup") => set_auto_setup(host, call),
        ("POST", "/api/engines/llamacpp/load") => load(host, call),
        ("POST", "/api/engines/llamacpp/stop") => {
            host.stop();
            host.set(&["engines", "lastUnloaded"], Some(Value::Bool(true)));
            host.save();
            ok(host.status())
        }
        ("POST", "/api/engines/llamacpp/install") => {
            host.start(Job::Install);
            ok(host.status())
        }
        ("GET", "/api/engines/llamacpp/update") => newer(host),
        ("POST", "/api/engines/llamacpp/update") => {
            if busy(&host.status()) {
                return Some(refuse(409, BUSY));
            }
            host.start(Job::Update);
            (202, host.status())
        }
        ("GET", "/api/engines/beside") => ok(host.side_status()),
        ("POST", "/api/engines/beside/load") => load_beside(host, call),
        ("POST", "/api/engines/beside/stop") => {
            host.side_stop();
            ok(host.side_status())
        }
        ("GET", "/api/model-router/router") => ok(router_state(host, state)),
        ("POST", "/api/model-router/router/setup") => set_up_router(host, state),
        _ => return None,
    })
}
