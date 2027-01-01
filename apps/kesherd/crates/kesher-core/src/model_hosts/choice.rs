//! The model choice: a chat's model id (`<connection>/<model>`) and the app's `config.json` to where the call goes and
//! in which of the two wire formats (packages/providers registry.ts `resolve`). The address is only ever the settings'
//! one. A connection kesherd would not ask exactly as the app does is refused, and the app runs the turn.

use std::path::Path;

use crate::json::{Value, Wire};
use crate::net::loopback::Loopback;
use crate::providers::api::{Location, ProviderConfig};
use crate::providers::local::parse_engine_url;
use crate::providers::registry::{is_own_network_url, valid_id};
use crate::turns::cloud::connection;

/// Why kesherd asks no model.
pub const NOT_ASKABLE: &str = "kesherd cannot ask this connection. Open KesherAI and run the turn there.";

/// The wire format of the server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Api {
    /// `/chat/completions`.
    OpenAi,
    /// `/messages`.
    Anthropic,
}

/// A chosen model.
#[derive(Debug, Clone)]
pub struct Choice {
    /// The connection as the settings have it: its key is the file's (sealed) text, which is never sent.
    pub config: ProviderConfig,
    /// The model's name at the service.
    pub model: String,
    /// The wire format.
    pub api: Api,
    /// The address up to the API's version, without a slash at its end.
    pub base: String,
    /// Where it runs.
    pub location: Location,
}

/// `https` anywhere, plain `http` only to this computer or a private address of the home network.
fn safe_address(base: &str) -> bool {
    let plain = base.starts_with("http://") && (Loopback::parse(base).is_ok() || Loopback::home(base).is_ok());
    (base.starts_with("https://") || plain) && !base.contains(['?', '#', '@'])
}

/// The connection and model `model_id` names in the settings of the app data folder `app`.
///
/// # Errors
/// [`NOT_ASKABLE`] for an unknown connection or model, another type of connection, headers of its own, a `llama.cpp`
/// server the app manages, or an address that is not safe.
pub fn choose(app: &Path, model_id: &str) -> Result<Choice, &'static str> {
    let (provider, model) = model_id.split_once('/').filter(|(p, m)| valid_id(p) && !m.is_empty()).ok_or(NOT_ASKABLE)?;
    let entry = connection(app, provider).ok_or(NOT_ASKABLE)?;
    let options = entry.get("options");
    if options.is_some_and(|o| o.get("headers").is_some() || o.get("llamaCpp").is_some()) {
        return Err(NOT_ASKABLE);
    }
    let config = ProviderConfig::from_value(&entry).ok_or(NOT_ASKABLE)?;
    let written = config.base_url.as_deref();
    let (api, base) = match config.kind.as_str() {
        "openai-compatible" => (Api::OpenAi, written.ok_or(NOT_ASKABLE)?.to_string()),
        "anthropic" => (Api::Anthropic, written.unwrap_or("https://api.anthropic.com/v1").to_string()),
        "local-engine" => (Api::OpenAi, parse_engine_url(written.ok_or(NOT_ASKABLE)?).map_err(|_| NOT_ASKABLE)?.url),
        _ => return Err(NOT_ASKABLE),
    };
    let base = base.trim_end_matches('/').to_string();
    if !safe_address(&base) {
        return Err(NOT_ASKABLE);
    }
    let location = match config.kind.as_str() {
        "anthropic" => Location::Cloud,
        "local-engine" => Location::Local,
        // No saved location: an address on the internet is the cloud, else a server of the user's.
        _ => config.location.unwrap_or(if is_own_network_url(&base, "") { Location::Server } else { Location::Cloud }),
    };
    Ok(Choice { config, model: model.to_string(), api, base, location })
}

/// A whole number above zero among a connection's `options`.
pub fn option_limit(config: &ProviderConfig, name: &str) -> Option<f64> {
    config.options.as_ref()?.get(name).and_then(Value::as_f64).filter(|n| n.fract() == 0.0 && *n > 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_safe_connections_are_chosen() {
        let app = std::env::temp_dir().join(format!("kesher-choice-{}", std::process::id()));
        std::fs::create_dir_all(&app).unwrap();
        let entry = |id: &str, kind: &str, url: &str, more: &str| format!(r#"{{"id":"{id}","type":"{kind}","baseUrl":"{url}"{more}}}"#);
        let providers = [
            entry("a", "openai-compatible", "https://api.example.com/v1/", ""),
            entry("here", "openai-compatible", "http://127.0.0.1:1234/v1", ""),
            entry("home", "openai-compatible", "http://192.168.1.5:11434/v1", ""),
            entry("engine", "local-engine", "http://127.0.0.1:8080/v1", ""),
            entry("plain", "openai-compatible", "http://api.example.com/v1", ""),
            entry("user", "openai-compatible", "https://u@api.example.com/v1", ""),
            entry("query", "openai-compatible", "https://api.example.com/v1?k=1", ""),
            entry("own", "openai-compatible", "https://api.example.com/v1", r#","options":{"headers":{}}"#),
            entry("llama", "openai-compatible", "http://127.0.0.1:1/v1", r#","options":{"llamaCpp":true}"#),
            entry("comfy", "comfyui", "http://127.0.0.1:8188", ""),
            r#"{"id":"claude","type":"anthropic"}"#.to_string(),
        ];
        std::fs::write(app.join("config.json"), format!(r#"{{"providers":[{}]}}"#, providers.join(","))).unwrap();
        let found = |id: &str| choose(&app, id).map(|c| (c.base, c.model, c.location));
        assert_eq!(found("a/org/m"), Ok(("https://api.example.com/v1".into(), "org/m".into(), Location::Cloud)));
        assert_eq!(found("here/m").map(|f| f.2), Ok(Location::Server));
        assert_eq!(found("home/m").map(|f| f.2), Ok(Location::Server));
        assert_eq!(found("engine/m").map(|f| f.2), Ok(Location::Local));
        assert_eq!(found("claude/m"), Ok(("https://api.anthropic.com/v1".into(), "m".into(), Location::Cloud)));
        for id in ["plain/m", "user/m", "query/m", "own/m", "llama/m", "comfy/m", "missing/m", "a", "a/", "/m", "../a/m"] {
            assert_eq!(found(id), Err(NOT_ASKABLE), "{id}");
        }
        std::fs::remove_dir_all(&app).unwrap();
    }
}
