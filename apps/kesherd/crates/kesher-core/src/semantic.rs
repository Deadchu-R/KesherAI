//! Search by meaning, the parts that need no engine (`packages/core/src/semantic.ts`): the model KesherAI downloads,
//! the words some embedding models want before a text, and the arguments of the built-in embedding engine. Starting
//! the engine, the download and the provider stay in TypeScript for now; they would go behind a small trait.

use grep_matcher::Matcher;

/// The built-in embedding engine's provider id.
pub const EMBED_PROVIDER: &str = "llamacpp-embed";

/// The embedding engine's host-RAM prompt cache when the setting is missing (MiB).
pub const EMBED_CACHE_MIB: f64 = 1024.0;

/// The model KesherAI downloads for it (`EMBEDDING_MODEL`); its two patterns are case-insensitive.
pub struct EmbeddingModel {
    /// The Hugging Face repository.
    pub repo: &'static str,
    /// The file to prefer (`Q8_0\.gguf$`, any case).
    pub pattern: &'static str,
    /// Any model file (`\.gguf$`, any case).
    pub fallback: &'static str,
    /// The name shown to the user.
    pub name: &'static str,
    /// The size in GB.
    pub size_gb: f64,
}

/// `EMBEDDING_MODEL`.
pub const EMBEDDING_MODEL: EmbeddingModel = EmbeddingModel { repo: "Qwen/Qwen3-Embedding-0.6B-GGUF", pattern: r"Q8_0\.gguf$", fallback: r"\.gguf$", name: "Qwen3 Embedding 0.6B", size_gb: 0.64 };

fn has(pattern: &str, text: &str) -> bool {
    kesher_base::js::pattern(pattern, true).is_match(text.as_bytes()).unwrap_or(false)
}

/// `embedText`: the words some embedding models want before a question (`query`) or a passage (not a query).
pub fn embed_text(model_id: &str, text: &str, query: bool) -> String {
    if has("qwen3-embedding", model_id) {
        return if query { format!("Instruct: Given a question, retrieve passages that answer it\nQuery: {text}") } else { text.to_string() };
    }
    if has("e5", model_id) {
        return format!("{}: {text}", if query { "query" } else { "passage" });
    }
    if has("nomic-embed", model_id) {
        return format!("{}: {text}", if query { "search_query" } else { "search_document" });
    }
    text.to_string()
}

/// The build number of a tag like `b12110`; 0 when it is not one.
fn build_number(version: Option<&str>) -> f64 {
    match version.and_then(|v| v.strip_prefix('b')) {
        Some(digits) if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) => digits.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

/// `embeddingArgs`: on the processor, one 8192-token batch, and a small host-RAM prompt cache. `cache_mib` is the
/// setting (`None`, not finite or negative: [`EMBED_CACHE_MIB`]); a known build older than b6730 has no `--cache-ram`.
pub fn embedding_args(cache_mib: Option<f64>, version: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = ["--embedding", "-ngl", "0", "-c", "8192", "-ub", "8192", "-b", "8192"].iter().map(|s| s.to_string()).collect();
    let build = build_number(version);
    if build > 0.0 && build < 6730.0 {
        return args;
    }
    let mib = match cache_mib {
        // `Math.round` rounds halves up; adding 0.0 turns -0 into 0 as `String(-0)` does.
        Some(x) if x.is_finite() && x >= 0.0 => (x + 0.5).floor().min(20_480.0) + 0.0,
        _ => EMBED_CACHE_MIB,
    };
    args.push("--cache-ram".to_string());
    args.push(format!("{mib}"));
    args
}
