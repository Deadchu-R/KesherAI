//! The arguments of llama-server (K124), as the static argument functions of packages/core/src/llamacpp.ts make them:
//! change them together. `tests/engine_llama.rs` replays what the TypeScript writes. The automatic launch presets
//! (memory offload plans, the context-type choice) and the load settings are not ported.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, js_space, pattern};

const RAM_CACHE_BUILD: u32 = 6730;
const KV_UNIFIED_BUILD: u32 = 6730;
const KIND_SLOTS: u32 = 3;
const IDLE_SLOTS_BUILD: u32 = 8950;
const RAM_CACHE_MIB: u32 = 20_480;
const RAM_CACHE_MIN_GIB: f64 = 63.0;

macro_rules! is {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, true)), $text)
    }};
}

fn has(args: &[String], any: &[&str]) -> bool {
    args.iter().any(|a| any.contains(&a.as_str()))
}

fn owned(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

/// `Number()` of the argument after the first of `flags`; `None` when it is not a number or there is none.
fn value_of(args: &[String], flags: &[&str]) -> Option<f64> {
    let at = args.iter().position(|a| flags.contains(&a.as_str()))?;
    let s = args.get(at + 1)?.trim_matches(js_space);
    if s.is_empty() {
        return Some(0.0);
    }
    s.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// The number of a `b1234` build tag, 0 for any other.
pub fn build_of(version: Option<&str>) -> u32 {
    version.and_then(|v| v.strip_prefix('b')).filter(|d| d.bytes().all(|b| b.is_ascii_digit())).and_then(|d| d.parse().ok()).unwrap_or(0)
}

/// Whether the build fits a model to memory by itself.
pub fn fits(version: Option<&str>) -> bool {
    build_of(version) >= 7400
}

/// The slot count of an argument list (llama.cpp's default is 1).
pub fn slots_in(args: &[String]) -> u64 {
    value_of(args, &["-np", "--parallel"]).map(|n| (n + 0.5).floor()).filter(|n| *n >= 1.0).map_or(1, |n| n as u64)
}

/// The context of one slot by the arguments.
pub fn slot_from_args(args: &[String]) -> Option<u64> {
    let context = value_of(args, &["-c", "--ctx-size"]).map(|n| (n + 0.5).floor()).filter(|n| *n > 0.0)? as u64;
    Some(context / if has(args, &["--kv-unified", "-kvu"]) { 1 } else { slots_in(args) })
}

/// The layer arguments for the build: one that fits drops the old default; an older one gets it.
pub fn gpu_args(args: &[String], version: Option<&str>) -> Vec<String> {
    let fits = fits(version);
    if fits && args == ["-ngl", "99"] {
        return Vec::new();
    }
    let mut out = args.to_vec();
    if !fits && !has(args, &["-ngl", "--n-gpu-layers", "--gpu-layers"]) {
        out.extend(owned(&["-ngl", "99"]));
    }
    out
}

/// The model card's sampling for the models that have one, without what the user set.
pub fn sampling_args(model_name: &str, args: &[String]) -> Vec<String> {
    let values: &[(&str, &str)] = if is!(model_name, r"qwen3\.[89]") {
        &[("--temp", "1.0"), ("--top-p", "0.95"), ("--top-k", "20"), ("--min-p", "0")]
    } else if is!(model_name, r"qwen3\.[5-7]") {
        &[("--temp", "0.6"), ("--top-p", "0.95"), ("--top-k", "20"), ("--min-p", "0")]
    } else if is!(model_name, r"qwen3-coder") {
        &[("--temp", "0.7"), ("--top-p", "0.8"), ("--top-k", "20"), ("--min-p", "0"), ("--repeat-penalty", "1.05")]
    } else {
        &[]
    };
    values
        .iter()
        .filter(|(flag, _)| !has(args, &[flag]) && !(*flag == "--temp" && has(args, &["--temperature"])))
        .flat_map(|(flag, value)| [flag.to_string(), value.to_string()])
        .collect()
}

/// The arguments without the checkpoint step, which the fitting tool does not know.
pub fn fit_args(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut items = args.iter();
    while let Some(a) = items.next() {
        if a == "--checkpoint-min-step" || a == "-cms" {
            items.next();
        } else {
            out.push(a.clone());
        }
    }
    out
}

/// More checkpoints for the hybrid models.
pub fn hybrid_args(model_name: &str, args: &[String], version: Option<&str>) -> Vec<String> {
    if build_of(version) < 12000 || !is!(model_name, r"qwen3\.[5-9]|qwen3-?next") || has(args, &["-cms", "--checkpoint-min-step"]) {
        return Vec::new();
    }
    owned(&["--checkpoint-min-step", "1024"])
}

fn has_spec(args: &[String]) -> bool {
    args.iter().any(|a| a.starts_with("--spec")) || has(args, &["-md", "--model-draft"])
}

/// The guesses ahead of a model with multi-token prediction layers (`draft` 0 turns it off, unset is 2).
pub fn mtp_args(mtp_layers: u32, args: &[String], version: Option<&str>, draft: Option<u32>) -> Vec<String> {
    if build_of(version) < 12000 || has_spec(args) || draft == Some(0) || mtp_layers == 0 {
        return Vec::new();
    }
    owned(&["--spec-type", "draft-mtp", "--spec-draft-n-max", &draft.unwrap_or(2).to_string()])
}

/// What [`speed_args`] looks at.
#[derive(Debug, Clone, Default)]
pub struct Speed<'a> {
    /// `Some(false)` turns lookup decoding off.
    pub lookup: Option<bool>,
    /// The model reads pictures.
    pub vision: bool,
    /// `Some(false)` turns the RAM prompt cache off.
    pub ram_cache: Option<bool>,
    /// The computer's memory, GiB.
    pub ram_gib: f64,
    /// A slot for each kind of agent.
    pub kind_slots: bool,
    /// A small draft model.
    pub draft_model: Option<&'a str>,
    /// The sampling temperature.
    pub temp: Option<f64>,
    /// The output must follow a grammar.
    pub strict_json: bool,
}

/// The temperature and grammar of the arguments, for [`Speed`].
pub fn spec_hints(args: &[String]) -> (Option<f64>, bool) {
    (value_of(args, &["--temp"]), has(args, &["--json-schema", "-j", "--json-schema-file", "-jf", "--grammar", "--grammar-file"]))
}

/// One slot per kind of agent, when the user chose no slots of their own.
pub fn kind_slot_args(args: &[String], build: u32, on: bool) -> Vec<String> {
    if !on || build < KV_UNIFIED_BUILD || has(args, &["-np", "--parallel", "--kv-unified", "-kvu", "--no-kv-unified"]) {
        return Vec::new();
    }
    owned(&["-np", &KIND_SLOTS.to_string(), "--kv-unified"])
}

/// The speed arguments of a build, and their names.
pub fn speed_args(args: &[String], version: Option<&str>, o: &Speed<'_>) -> (Vec<String>, Vec<String>) {
    let build = build_of(version);
    let (mut add, mut features) = (Vec::new(), Vec::new());
    if build >= 3000 && !o.vision && !has(args, &["--cache-reuse"]) {
        add.extend(owned(&["--cache-reuse", "256"]));
        features.push("prompt reuse".to_string());
    }
    let spec = has_spec(args);
    let draft_allowed = !o.vision && o.temp.unwrap_or(0.0) <= 0.8 && !o.strict_json;
    let draft = o.draft_model.filter(|d| !d.is_empty());
    if let Some(model) = draft.filter(|_| draft_allowed && !spec) {
        add.extend(owned(&["-md", model]));
        features.push(format!("draft model {}", model.rsplit(['/', std::path::MAIN_SEPARATOR]).next().unwrap_or_default()));
    }
    if build >= 12000 && o.lookup != Some(false) && !o.vision && !spec && !(draft.is_some() && draft_allowed) {
        add.extend(owned(&["--spec-type", "ngram-simple", "--spec-draft-n-max", "16"]));
        features.push("lookup decoding".to_string());
    }
    if build >= RAM_CACHE_BUILD && !has(args, &["--cache-ram", "-cram"]) {
        if o.ram_cache == Some(false) {
            add.extend(owned(&["--cache-ram", "0"]));
            features.push("RAM prompt cache off".to_string());
        } else if o.ram_gib >= RAM_CACHE_MIN_GIB {
            add.extend(owned(&["--cache-ram", &RAM_CACHE_MIB.to_string()]));
            if build >= IDLE_SLOTS_BUILD && !args.iter().any(|a| a.ends_with("cache-idle-slots")) {
                add.push("--cache-idle-slots".to_string());
            }
            features.push(format!("RAM prompt cache {} GB", RAM_CACHE_MIB / 1024));
        }
    }
    let kind = kind_slot_args(args, build, o.kind_slots);
    if !kind.is_empty() {
        add.extend(kind);
        features.push(format!("a slot per agent kind ({KIND_SLOTS})"));
    }
    (add, features)
}

/// The config's arguments with `--jinja`, the slots, a context with room for each and the context memory's type.
pub fn server_args(extra: &[String], with_jinja: bool, parallel: u64, fits: bool, fit_target_mib: u64, kv_type: &str) -> Vec<String> {
    let mut args = extra.to_vec();
    if with_jinja && !has(&args, &["--jinja"]) {
        args.push("--jinja".to_string());
    }
    let own = has(&args, &["-np", "--parallel"]);
    if parallel > 1 && !own {
        args.extend(owned(&["-np", &parallel.to_string()]));
    }
    if !has(&args, &["-c", "--ctx-size"]) {
        if fits {
            args.extend(owned(&["--fit-ctx", "32768"]));
        }
        if fits && !has(&args, &["-fitt", "--fit-target"]) {
            args.extend(owned(&["--fit-target", &fit_target_mib.to_string()]));
        } else {
            // As the TypeScript has it: also when the build fits and the user set the target.
            let context = 32768 + 16384 * if own { 0 } else { parallel as i64 - 1 };
            args.extend(owned(&["-c", &context.to_string()]));
        }
    }
    if !args.iter().any(|a| a.starts_with("--cache-type")) && !has(&args, &["-ctk", "-ctv"]) {
        args.extend(owned(&["--cache-type-k", kv_type, "--cache-type-v", kv_type]));
    }
    args
}
