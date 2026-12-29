//! The model lists (K62): "Start here", the best model per task, one-click setup, the other kinds of model and the
//! models-per-job card.

use std::path::Path;

use super::calc;
use super::engine::budget;
use super::host::*;
use crate::engines::gguf::{match_recommended, ModelFormat};
use crate::engines::jobs::{build_model_jobs, setup_all_plan};
use crate::json::Value;

fn recommended(host: &dyn Host) -> Value {
    let hardware = host.hardware();
    let found = host.models_on_computer();
    let catalog = host.catalog();
    let rows = list(catalog.get("recommended")).iter().map(|m| {
        let copy = match_recommended(&found, str_at(m, &["repo"]).unwrap_or(""), str_at(m, &["filePattern"]).unwrap_or("")).ok().flatten();
        let mut out = with(m.clone(), "downloaded", Value::Bool(copy.is_some()));
        if let Some(copy) = copy {
            out = with(out, "foundIn", text(copy.source.clone()));
        }
        with(out, "estimate", calc::estimate(num_at(m, &["sizeGb"]).unwrap_or(0.0) * GB, &hardware, num_at(m, &["activeFraction"])))
    });
    Value::Arr(rows.collect())
}

/// This computer's memory in GB and the curated list, with a newer `curated-models.json` over it.
fn picks_basis(host: &dyn Host) -> (f64, f64, Vec<Value>) {
    let info = host.hardware().info;
    let update = host.read_data_file("curated-models.json").and_then(|t| Value::parse(&t)).map_or_else(Vec::new, |v| calc::parse_curated(&v));
    let models = calc::merge_picks(list(host.catalog().get("pickModels")), update);
    (calc::largest_card(&info) / GB, num_at(&info, &["ramTotal"]).unwrap_or(0.0) / GB, models)
}

fn picks(host: &dyn Host) -> Value {
    let (vram, ram, models) = picks_basis(host);
    let catalog = host.catalog();
    let tasks = calc::PICK_TASKS.iter().map(|task| {
        let rows = calc::rank(task, vram, ram, &models).into_iter().take(3).map(|r| {
            let member = |key: &str| r.model.get(key).cloned().unwrap_or(Value::Null);
            obj(vec![
                ("id", member("id")),
                ("name", member("name")),
                ("quant", member("quant")),
                ("score", num(r.score)),
                ("fitsVram", Value::Bool(r.fits)),
                ("contextTokens", num(r.context)),
                ("needGb", num(r.need)),
                ("tokensPerSecond", num(r.tps)),
                ("canApply", Value::Bool(calc::plan_pick(&r, task, &catalog).is_some())),
                ("downloadGb", member("weightsGb")),
            ])
        });
        obj(vec![("task", text(*task)), ("rows", Value::Arr(rows.collect()))])
    });
    obj(vec![("vramGb", num(round1(vram))), ("ramGb", num(round1(ram))), ("tasks", Value::Arr(tasks.collect()))])
}

/// Starts a setup unless the engine is busy.
fn set_up(host: &dyn Host, models: Vec<Value>, settings: Option<Value>) -> Reply {
    if busy(&host.status()) {
        return refuse(409, BUSY);
    }
    host.start(Job::SetUp { models, settings });
    (202, host.status())
}

fn apply_pick(host: &dyn Host, call: &Call) -> Reply {
    let id = call.field("id").and_then(Value::as_str);
    let task = call.field("task").and_then(Value::as_str).filter(|t| calc::PICK_TASKS.contains(t));
    let (Some(id), Some(task)) = (id, task) else { return refuse(400, "Choose a model and a job") };
    let (vram, ram, models) = picks_basis(host);
    let row = calc::rank(task, vram, ram, &models).into_iter().find(|r| str_at(r.model, &["id"]) == Some(id));
    match row.and_then(|r| calc::plan_pick(&r, task, &host.catalog())) {
        Some((model, settings)) => set_up(host, vec![model], Some(settings)),
        None => refuse(404, "This model cannot be set up from here yet"),
    }
}

/// The "Start here" model with this id.
fn known(catalog: &Value, id: &str) -> Option<Value> {
    list(catalog.get("recommended")).iter().find(|m| str_at(m, &["id"]) == Some(id)).cloned()
}

fn set_up_chosen(host: &dyn Host, call: &Call) -> Option<Reply> {
    let ids = match call.field("ids") {
        None | Some(Value::Null) => &[],
        Some(Value::Arr(ids)) => ids.as_slice(),
        _ => return None,
    };
    let catalog = host.catalog();
    let models: Option<Vec<Value>> = ids.iter().map(|id| known(&catalog, id.as_str()?)).collect();
    Some(match models.filter(|m| !m.is_empty()) {
        Some(models) => set_up(host, models, None),
        None => refuse(400, "Choose at least one known model"),
    })
}

/// The members of `from` that are there, under their own names.
fn copy(out: Value, from: &Value, keys: &[&str]) -> Value {
    keys.iter().fold(out, |out, key| match from.get(key) {
        Some(v) => with(out, key, v.clone()),
        None => out,
    })
}

/// The last part of a model's path or id.
fn leaf(value: Option<&Value>) -> Option<Value> {
    value.and_then(Value::as_str).filter(|m| !m.is_empty()).map(|m| text(base_name(m)))
}

/// Whether a service's `phase` is one of these.
fn phase_in(service: &Value, phases: &[&str]) -> bool {
    str_at(service, &["phase"]).is_some_and(|p| phases.contains(&p))
}

/// `ready`, `busy` and `model` of the speech-to-text engine.
fn speech_ready(stt: &Value) -> (bool, bool, Option<Value>) {
    (truthy(stt.get("engine")) && truthy(stt.get("model")), truthy(stt.get("busy")), leaf(stt.get("model")))
}

fn kinds(host: &dyn Host) -> Value {
    let catalog = host.catalog();
    let (video, stt, tts, embed) = (host.service("video"), host.service("whisper"), host.service("kokoro"), host.service("semantic"));
    let member = |v: &Value, path: &[&str]| at(v, path).cloned().unwrap_or(Value::Null);
    let flag = |v: &Value, key: &str| Value::Bool(truthy(v.get(key)));

    let mut pictures = obj(vec![("ready", flag(&video, "ready")), ("busy", flag(&video, "downloading"))]);
    pictures = copy(pictures, &video, &["model"]);
    for (key, value) in [
        ("name", member(&catalog, &["video", "name"])),
        ("sizeGb", num(7.2)),
        ("setup", text("/api/models/setup/media/video")),
        ("active", member(&host.config(), &["activeModels", "video"])),
        ("comfy", host.service("comfyWan")),
    ] {
        pictures = with(pictures, key, value);
    }

    let (ready, busy, model) = speech_ready(&stt);
    let mut speech = obj(vec![("ready", Value::Bool(ready)), ("busy", Value::Bool(busy))]);
    if truthy(stt.get("error")) {
        speech = copy(speech, &stt, &["error"]);
    }
    if let Some(model) = model {
        speech = with(speech, "model", model);
    }
    speech = with(speech, "name", text(format!("whisper.cpp · {}", str_at(&stt, &["recommended", "label"]).unwrap_or(""))));
    speech = with(speech, "sizeGb", member(&stt, &["recommended", "sizeGb"]));
    speech = with(speech, "setup", if truthy(stt.get("localPossible")) { text("/api/speech/stt/setup") } else { Value::Null });

    let voice = obj(vec![
        ("ready", member(&tts, &["ready"])),
        ("busy", member(&tts, &["busy"])),
        ("name", text("Kokoro")),
        ("sizeGb", num(num_at(&tts, &["sizeMb"]).unwrap_or(0.0) / 1024.0)),
        ("setup", text("/api/speech/tts/local/setup")),
        ("voices", member(&tts, &["voices"])),
    ]);

    let mut embedding = obj(vec![("ready", member(&embed, &["usable"])), ("busy", Value::Bool(phase_in(&embed, &["downloading", "loading"])))]);
    if phase_in(&embed, &["error"]) && truthy(embed.get("message")) {
        embedding = with(embedding, "error", member(&embed, &["message"]));
    }
    if let Some(model) = leaf(embed.get("active")) {
        embedding = with(embedding, "model", model);
    }
    embedding = with(embedding, "name", member(&embed, &["model", "name"]));
    embedding = with(embedding, "sizeGb", member(&embed, &["model", "sizeGb"]));
    embedding = with(embedding, "setup", text("/api/knowledge/semantic/setup"));

    obj(vec![("video", pictures), ("speech-to-text", speech), ("text-to-speech", voice), ("embedding", embedding)])
}

/// The facts the models-per-job card is built from (`ModelJobFacts`).
fn job_facts(host: &dyn Host, call: &Call) -> Value {
    let config = host.config();
    let catalog = host.catalog();
    let found = host.models_on_computer();
    let engine = host.status();
    let memory = budget(&host.hardware().info);
    let member = |v: &Value, path: &[&str]| at(v, path).cloned().unwrap_or(Value::Null);

    let chats = found.iter().filter(|m| m.format == ModelFormat::Gguf).map(|m| obj(vec![("path", text(m.path.to_string_lossy())), ("name", text(m.name.clone())), ("size", num(m.size as f64))]));
    let missing = str_at(&config, &["activeModels", "image"]).and_then(|i| i.starts_with("sdcpp/").then(|| &i[6..])).is_some_and(|file| !host.file_exists(&host.paths().models.join("image").join(Path::new(file))));

    let (video, stt, tts) = (host.service("video"), host.service("whisper"), host.service("kokoro"));
    let (hebrew, embed) = (host.service("f5Hebrew"), host.service("semantic"));
    let mut video_facts = obj(vec![("ready", member(&video, &["ready"])), ("busy", member(&video, &["downloading"]))]);
    video_facts = copy(video_facts, &video, &["model"]);
    video_facts = with(with(video_facts, "name", member(&catalog, &["video", "name"])), "sizeGb", num(7.2));

    let (ready, busy_stt, model) = speech_ready(&stt);
    let mut stt_facts = obj(vec![("ready", Value::Bool(ready)), ("busy", Value::Bool(busy_stt))]);
    if let Some(model) = model {
        stt_facts = with(stt_facts, "model", model);
    }
    for (key, value) in [("possible", member(&stt, &["localPossible"])), ("label", member(&stt, &["recommended", "label"])), ("sizeGb", member(&stt, &["recommended", "sizeGb"]))] {
        stt_facts = with(stt_facts, key, value);
    }

    let mut hebrew_facts = obj(vec![("engine", member(&config, &["speech", "ttsHebrew"])), ("installed", member(&hebrew, &["installed"])), ("busy", Value::Bool(phase_in(&hebrew, &["installing"])))]);
    hebrew_facts = copy(hebrew_facts, &hebrew, &["model", "sizeGb"]);

    let mut embedding = obj(vec![("ready", member(&embed, &["usable"])), ("busy", Value::Bool(phase_in(&embed, &["downloading", "loading"])))]);
    if let Some(model) = leaf(embed.get("active")) {
        embedding = with(embedding, "model", model);
    }
    embedding = with(with(embedding, "name", member(&embed, &["model", "name"])), "sizeGb", member(&embed, &["model", "sizeGb"]));
    if let Some(name) = at(&host.service("semanticOnComputer"), &["name"]) {
        embedding = with(embedding, "onComputer", name.clone());
    }

    let translator = config.get("translator").cloned().unwrap_or_else(|| text("main"));
    let mut facts = obj(vec![
        ("active", member(&config, &["activeModels"])),
        ("budget", obj(vec![("vram", num(memory.vram)), ("ram", num(memory.ram)), ("unified", Value::Bool(memory.unified))])),
        ("hebrew", Value::Bool(call.query("lang") == Some("he"))),
        ("local", Value::Bool(call.local)),
        ("chatFiles", Value::Arr(chats.collect())),
        ("engineBusy", Value::Bool(busy(&engine))),
        ("engineInstalled", Value::Bool(truthy(engine.get("binaryPath")))),
        ("image", obj(vec![("fileMissing", Value::Bool(missing)), ("busy", Value::Bool(truthy(Some(&host.service("imagePending")))))])),
        ("video", video_facts),
        ("stt", stt_facts),
        ("tts", obj(vec![("ready", member(&tts, &["ready"])), ("busy", member(&tts, &["busy"])), ("sizeGb", num(num_at(&tts, &["sizeMb"]).unwrap_or(0.0) / 1024.0))])),
        ("hebrewTts", hebrew_facts),
        ("embedding", embedding),
        ("translator", translator),
        ("vision", member(&config, &["computer", "visionModel"])),
    ]);
    let router = member(&catalog, &["router"]);
    if let Ok(Some(model)) = match_recommended(&found, str_at(&router, &["repo"]).unwrap_or(""), str_at(&router, &["filePattern"]).unwrap_or("")) {
        facts = with(facts, "routerFile", text(model.name.clone()));
    }
    for (key, service) in [("speechUnused", "speechUnused"), ("visionState", "vision")] {
        let value = host.service(service);
        if value != Value::Null {
            facts = with(facts, key, value);
        }
    }
    facts
}

/// `GET /api/models/jobs`.
fn jobs(host: &dyn Host, call: &Call) -> Value {
    let facts = job_facts(host, call);
    let catalog = host.catalog();
    let pick_image = |vram_gb: f64| {
        let id = if vram_gb >= 12.0 { "qwen-image-2512" } else { "flux-schnell" };
        let model = list(catalog.get("imageModels")).iter().find(|m| str_at(m, &["id"]) == Some(id));
        (model.and_then(|m| str_at(m, &["name"])).unwrap_or("").to_string(), model.and_then(|m| num_at(m, &["sizeGb"])).unwrap_or(0.0))
    };
    let router = catalog.get("router").cloned().unwrap_or(Value::Null);
    let rows = build_model_jobs(&facts, list(catalog.get("recommended")), &router, &pick_image);
    let (plan, total) = setup_all_plan(&rows);
    let ids = plan.iter().filter_map(|j| j.get("id").cloned()).collect();
    let out = obj(vec![("jobs", Value::Arr(rows)), ("plan", obj(vec![("ids", Value::Arr(ids)), ("totalGb", num(total))]))]);
    match host.free_disk_gb() {
        Some(free) => with(out, "freeGb", num(round1(free))),
        None => out,
    }
}

pub(super) fn answer(host: &dyn Host, call: &Call) -> Option<Reply> {
    Some(match (call.method.as_str(), call.path.as_str()) {
        ("GET", "/api/models/recommended") => (200, recommended(host)),
        ("GET", "/api/models/picks") => (200, picks(host)),
        ("POST", "/api/models/picks/apply") => apply_pick(host, call),
        ("POST", "/api/models/setup") => return set_up_chosen(host, call),
        ("POST", "/api/models/setup/skip") => {
            if host.skip_setup() {
                (200, host.status())
            } else {
                refuse(409, "Nothing is downloading for setup.")
            }
        }
        ("GET", "/api/models/kinds") => (200, kinds(host)),
        ("GET", "/api/models/jobs") => (200, jobs(host, call)),
        ("POST", path) => {
            if let Some(kind) = path.strip_prefix("/api/models/setup/media/") {
                // Pictures and video start sd.cpp's downloads: the app's.
                return (!["image", "video"].contains(&kind) && !kind.contains('/')).then(|| refuse(400, "image or video"));
            }
            let id = path.strip_prefix("/api/models/recommended/")?.strip_suffix("/run")?;
            match known(&host.catalog(), id) {
                Some(model) => set_up(host, vec![model], None),
                None => refuse(404, "Unknown model"),
            }
        }
        _ => return None,
    })
}
