//! Optional Claude API provider for kesherd (bring your own Anthropic key).
//!
//! Rules: off by default; never picked for the owner's own tasks unless turned on;
//! the key is read only through [`KeyStore`] (OS keyring / Android Keystore) and is
//! never stored in config, logs or `Debug` output; cheap default model; daily cap.

use std::fmt;

/// Cheap default model (Haiku class).
pub const DEFAULT_MODEL: &str = "claude-haiku-5-5";
/// Default daily cap in US cents.
pub const DEFAULT_DAILY_CAP_CENTS: u32 = 100;
/// Keyring entry names.
pub const KEYRING_SERVICE: &str = "kesherd-claude";
pub const KEYRING_ACCOUNT: &str = "anthropic-api-key";

/// The only place the API key is read from.
pub trait KeyStore {
    fn get_key(&self) -> Option<String>;
}

/// A secret that never prints itself.
pub struct Secret(String);
impl Secret {
    pub fn expose(&self) -> &str {
        &self.0
    }
}
impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

/// Capabilities the router can ask for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Capability {
    Streaming,
    ToolUse,
    Images,
}

/// Who a task belongs to. The owner uses a subscription, not the API.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskOwner {
    Owner,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderConfig {
    pub enabled: bool,
    /// Owner's own tasks may use the API only when this is also set.
    pub allow_owner_tasks: bool,
    pub model: String,
    pub daily_cap_cents: u32,
}

impl Default for ProviderConfig {
    fn default() -> Self {
        ProviderConfig {
            enabled: false,
            allow_owner_tasks: false,
            model: DEFAULT_MODEL.to_string(),
            daily_cap_cents: DEFAULT_DAILY_CAP_CENTS,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    Disabled,
    OwnerTaskNotAllowed,
    NoKey,
    DailyCapReached,
}

/// Quota numbers shown in the settings (Hebrew + English labels).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Quota {
    pub spent_cents: u32,
    pub cap_cents: u32,
}
impl Quota {
    pub fn remaining_cents(&self) -> u32 {
        self.cap_cents.saturating_sub(self.spent_cents)
    }
    pub fn label_en(&self) -> String {
        format!("Claude API today: {} of {} cents", self.spent_cents, self.cap_cents)
    }
    pub fn label_he(&self) -> String {
        format!("Claude API היום: {} מתוך {} סנט", self.spent_cents, self.cap_cents)
    }
}

pub struct ClaudeProvider<K: KeyStore> {
    config: ProviderConfig,
    keys: K,
    spent_cents: u32,
}

impl<K: KeyStore> ClaudeProvider<K> {
    pub fn new(config: ProviderConfig, keys: K) -> Self {
        ClaudeProvider { config, keys, spent_cents: 0 }
    }

    pub fn capabilities(&self) -> &'static [Capability] {
        &[Capability::Streaming, Capability::ToolUse, Capability::Images]
    }

    pub fn quota(&self) -> Quota {
        Quota { spent_cents: self.spent_cents, cap_cents: self.config.daily_cap_cents }
    }

    pub fn record_spend(&mut self, cents: u32) {
        self.spent_cents = self.spent_cents.saturating_add(cents);
    }

    pub fn reset_day(&mut self) {
        self.spent_cents = 0;
    }

    /// Router check: may this provider take the task? Does not read the key unless needed last.
    pub fn check(&self, owner: TaskOwner) -> Result<(), Refusal> {
        if !self.config.enabled {
            return Err(Refusal::Disabled);
        }
        if owner == TaskOwner::Owner && !self.config.allow_owner_tasks {
            return Err(Refusal::OwnerTaskNotAllowed);
        }
        if self.spent_cents >= self.config.daily_cap_cents {
            return Err(Refusal::DailyCapReached);
        }
        if self.keys.get_key().is_none() {
            return Err(Refusal::NoKey);
        }
        Ok(())
    }

    /// The key for one request, read from the keyring at call time.
    pub fn key_for_request(&self, owner: TaskOwner) -> Result<Secret, Refusal> {
        self.check(owner)?;
        self.keys.get_key().map(Secret).ok_or(Refusal::NoKey)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    struct FakeKeyring {
        key: Option<String>,
        reads: Cell<u32>,
    }
    impl KeyStore for FakeKeyring {
        fn get_key(&self) -> Option<String> {
            self.reads.set(self.reads.get() + 1);
            self.key.clone()
        }
    }
    fn ring(key: Option<&str>) -> FakeKeyring {
        FakeKeyring { key: key.map(String::from), reads: Cell::new(0) }
    }
    fn on() -> ProviderConfig {
        ProviderConfig { enabled: true, ..ProviderConfig::default() }
    }

    #[test]
    fn off_by_default_and_cheap_model() {
        let c = ProviderConfig::default();
        assert!(!c.enabled && !c.allow_owner_tasks);
        assert!(c.model.contains("haiku"));
        let p = ClaudeProvider::new(c, ring(Some("k")));
        assert_eq!(p.check(TaskOwner::Other), Err(Refusal::Disabled));
        assert_eq!(p.keys.reads.get(), 0);
    }

    #[test]
    fn owner_tasks_need_explicit_opt_in() {
        let p = ClaudeProvider::new(on(), ring(Some("k")));
        assert_eq!(p.check(TaskOwner::Owner), Err(Refusal::OwnerTaskNotAllowed));
        assert_eq!(p.check(TaskOwner::Other), Ok(()));
        let c = ProviderConfig { allow_owner_tasks: true, ..on() };
        assert_eq!(ClaudeProvider::new(c, ring(Some("k"))).check(TaskOwner::Owner), Ok(()));
    }

    #[test]
    fn key_is_read_only_from_keyring() {
        let p = ClaudeProvider::new(on(), ring(Some("sk-test")));
        let s = p.key_for_request(TaskOwner::Other).unwrap();
        assert_eq!(s.expose(), "sk-test");
        assert!(p.keys.reads.get() >= 1);
        assert_eq!(format!("{:?}", s), "Secret(***)");
        assert!(!format!("{:?}", p.config).contains("sk-test"));
        let none = ClaudeProvider::new(on(), ring(None));
        assert_eq!(none.check(TaskOwner::Other), Err(Refusal::NoKey));
    }

    #[test]
    fn daily_cap_and_quota_labels() {
        let mut p = ClaudeProvider::new(ProviderConfig { daily_cap_cents: 10, ..on() }, ring(Some("k")));
        p.record_spend(10);
        assert_eq!(p.check(TaskOwner::Other), Err(Refusal::DailyCapReached));
        assert_eq!(p.quota().remaining_cents(), 0);
        assert!(p.quota().label_he().contains("סנט"));
        assert!(p.quota().label_en().contains("10 of 10"));
        p.reset_day();
        assert_eq!(p.check(TaskOwner::Other), Ok(()));
    }

    #[test]
    fn supports_streaming_tools_images() {
        let p = ClaudeProvider::new(on(), ring(None));
        assert_eq!(p.capabilities().len(), 3);
    }
}
