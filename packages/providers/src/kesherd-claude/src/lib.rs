//! Optional Claude API provider for kesherd (bring your own key).
//!
//! Off by default. The key is read only through [`KeyStore`] (OS keyring / Android Keystore),
//! never from env vars, config files or logs. This module has no dependency on the core crate.

use std::fmt;

/// Cheap default model (Haiku class).
pub const DEFAULT_MODEL: &str = "claude-haiku-5-5";

/// Where a task comes from. Owner and self-work use Roee's subscription, not this provider.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskSource {
    Owner,
    SelfWork,
    User,
}

/// Plain config (the key is not part of it).
#[derive(Clone, Debug, PartialEq)]
pub struct ProviderConfig {
    pub enabled: bool,
    pub model: String,
    pub daily_cap_usd: f64,
    pub daily_cap_tokens: u64,
}

impl Default for ProviderConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            model: DEFAULT_MODEL.to_string(),
            daily_cap_usd: 1.0,
            daily_cap_tokens: 500_000,
        }
    }
}

/// Secret storage. The real one wraps the OS keyring; tests use a fake.
pub trait KeyStore {
    fn get(&self, name: &str) -> Option<String>;
    fn set(&mut self, name: &str, value: &str);
    fn delete(&mut self, name: &str);
}

/// Name of the keyring entry.
pub const KEY_NAME: &str = "kesherd.claude-api";

/// Replace anything that looks like an Anthropic key before it reaches a log line.
pub fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("sk-ant-") {
        out.push_str(&rest[..i]);
        out.push_str("[redacted]");
        let tail = &rest[i..];
        let end = tail
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'))
            .unwrap_or(tail.len());
        rest = &tail[end..];
    }
    out.push_str(rest);
    out
}

/// Day totals from the API `usage` field.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Usage {
    pub tokens: u64,
    pub usd: f64,
}

impl Usage {
    pub fn add(&mut self, tokens: u64, usd: f64) {
        self.tokens += tokens;
        self.usd += usd;
    }
}

/// Holds the key only when asked; `Debug` never prints it.
pub struct ClaudeApiProvider<K: KeyStore> {
    pub config: ProviderConfig,
    keys: K,
    pub today: Usage,
}

impl<K: KeyStore> fmt::Debug for ClaudeApiProvider<K> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ClaudeApiProvider")
            .field("config", &self.config)
            .field("key", &"[hidden]")
            .field("today", &self.today)
            .finish()
    }
}

impl<K: KeyStore> ClaudeApiProvider<K> {
    pub fn new(config: ProviderConfig, keys: K) -> Self {
        Self { config, keys, today: Usage::default() }
    }

    /// The key, read at request time from the keystore only.
    pub fn api_key(&self) -> Option<String> {
        self.keys.get(KEY_NAME).filter(|k| !k.is_empty())
    }

    pub fn under_cap(&self) -> bool {
        self.today.usd < self.config.daily_cap_usd && self.today.tokens < self.config.daily_cap_tokens
    }

    /// Router rule: on, key present, under the daily cap, and never for owner or self-work tasks.
    pub fn eligible(&self, source: TaskSource) -> bool {
        self.config.enabled
            && source == TaskSource::User
            && self.api_key().is_some()
            && self.under_cap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Fake(HashMap<String, String>);
    impl KeyStore for Fake {
        fn get(&self, n: &str) -> Option<String> {
            self.0.get(n).cloned()
        }
        fn set(&mut self, n: &str, v: &str) {
            self.0.insert(n.into(), v.into());
        }
        fn delete(&mut self, n: &str) {
            self.0.remove(n);
        }
    }

    fn on() -> ProviderConfig {
        ProviderConfig { enabled: true, ..Default::default() }
    }

    fn with_key(cfg: ProviderConfig) -> ClaudeApiProvider<Fake> {
        let mut k = Fake::default();
        k.set(KEY_NAME, "sk-ant-test-123");
        ClaudeApiProvider::new(cfg, k)
    }

    #[test]
    fn default_config_is_disabled() {
        let c = ProviderConfig::default();
        assert!(!c.enabled);
        assert_eq!(c.model, DEFAULT_MODEL);
    }

    #[test]
    fn router_skips_provider_when_disabled() {
        let p = with_key(ProviderConfig::default());
        assert!(!p.eligible(TaskSource::User));
    }

    #[test]
    fn router_skips_for_owner_tasks_even_when_enabled() {
        let p = with_key(on());
        assert!(p.eligible(TaskSource::User));
        assert!(!p.eligible(TaskSource::Owner));
        assert!(!p.eligible(TaskSource::SelfWork));
    }

    #[test]
    fn key_is_read_only_from_keystore() {
        std::env::set_var("KESHER_CLAUDE_API_KEY", "sk-ant-from-env");
        let p = ClaudeApiProvider::new(on(), Fake::default());
        assert_eq!(p.api_key(), None);
        assert!(!p.eligible(TaskSource::User));
        let p = with_key(on());
        assert_eq!(p.api_key().as_deref(), Some("sk-ant-test-123"));
        assert!(!format!("{:?}", p).contains("sk-ant"));
    }

    #[test]
    fn daily_cap_blocks_next_request() {
        let mut p = with_key(on());
        assert!(p.eligible(TaskSource::User));
        p.today.add(10, 5.0);
        assert!(!p.eligible(TaskSource::User));
    }

    #[test]
    fn redact_hides_keys() {
        assert_eq!(redact("x-api-key: sk-ant-abc_1-2 ok"), "x-api-key: [redacted] ok");
    }
}
