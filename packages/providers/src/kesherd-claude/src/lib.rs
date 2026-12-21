//! Optional Claude API provider for kesherd (bring your own Anthropic key).
//!
//! Off by default. The key is read only through [`KeyStore`] (OS keyring / Android Keystore adapters), never from
//! config, env, files or logs. The router asks [`Provider::route`] first; the owner's own tasks never use this
//! provider unless `allow_owner_tasks` is on (Roee keeps using his subscription).

use std::fmt;

/// Cheap default model.
pub const DEFAULT_MODEL: &str = "claude-haiku-5-5";
/// Keyring entry name the key lives under.
pub const KEY_NAME: &str = "kesherd/anthropic-api-key";

/// A secret that never prints its value.
pub struct Secret(String);

impl Secret {
    pub fn new(v: impl Into<String>) -> Self {
        Secret(v.into())
    }
    /// The only way to the value: for the HTTP header, nowhere else.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

impl fmt::Display for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

/// Where the key comes from: the OS keyring or the Android Keystore. Nothing else implements this in production.
pub trait KeyStore {
    fn get(&self, name: &str) -> Option<Secret>;
}

/// Settings. No key field on purpose.
#[derive(Debug, Clone)]
pub struct Config {
    pub enabled: bool,
    pub model: String,
    pub allow_owner_tasks: bool,
    /// Daily cap in tokens (input + output).
    pub daily_token_cap: u64,
}

impl Default for Config {
    fn default() -> Self {
        Config { enabled: false, model: DEFAULT_MODEL.into(), allow_owner_tasks: false, daily_token_cap: 200_000 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    He,
    En,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Who {
    Owner,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    Use,
    Skip(&'static str),
}

/// Content of a request: text, images, tool use and results.
#[derive(Debug, Clone, PartialEq)]
pub enum Block {
    Text(String),
    Image { media_type: String, base64: String },
    ToolUse { id: String, name: String, input_json: String },
    ToolResult { id: String, content: String },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub model: String,
    pub blocks: Vec<Block>,
    pub tools_json: Option<String>,
}

/// One streamed event.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    TextDelta(String),
    ToolUse { id: String, name: String, input_json: String },
    Usage { input: u64, output: u64 },
    Done,
}

/// The wire: the official anthropic-sdk-rust implements this in the optional build. `key` is passed per call.
pub trait Transport {
    fn stream(&self, key: &Secret, req: &Request, on_event: &mut dyn FnMut(Event)) -> Result<(), String>;
}

pub struct Provider<K: KeyStore> {
    cfg: Config,
    keys: K,
    used_today: u64,
}

impl<K: KeyStore> Provider<K> {
    pub fn new(cfg: Config, keys: K) -> Self {
        Provider { cfg, keys, used_today: 0 }
    }

    /// Router decision: off, owner, no key and cap are all reasons to skip.
    pub fn route(&self, who: Who) -> Route {
        if !self.cfg.enabled {
            return Route::Skip("off");
        }
        if who == Who::Owner && !self.cfg.allow_owner_tasks {
            return Route::Skip("owner");
        }
        if self.keys.get(KEY_NAME).is_none() {
            return Route::Skip("no-key");
        }
        if self.used_today >= self.cfg.daily_token_cap {
            return Route::Skip("cap");
        }
        Route::Use
    }

    /// Streams one request; counts usage against the daily cap.
    pub fn run(
        &mut self,
        who: Who,
        blocks: Vec<Block>,
        tools_json: Option<String>,
        t: &dyn Transport,
        on_event: &mut dyn FnMut(Event),
    ) -> Result<(), String> {
        if let Route::Skip(why) = self.route(who) {
            return Err(format!("claude provider skipped: {why}"));
        }
        let key = self.keys.get(KEY_NAME).ok_or("no-key")?;
        let req = Request { model: self.cfg.model.clone(), blocks, tools_json };
        let mut used = 0u64;
        t.stream(&key, &req, &mut |e| {
            if let Event::Usage { input, output } = &e {
                used += input + output;
            }
            on_event(e);
        })?;
        self.used_today += used;
        Ok(())
    }

    /// Reset at local midnight.
    pub fn new_day(&mut self) {
        self.used_today = 0;
    }

    /// Quota label for the settings page.
    pub fn quota_label(&self, lang: Lang) -> String {
        let (u, c) = (self.used_today, self.cfg.daily_token_cap);
        match lang {
            Lang::He => format!("נוצלו {u} מתוך {c} אסימונים היום"),
            Lang::En => format!("{u} of {c} tokens used today"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Keys(Option<&'static str>);
    impl KeyStore for Keys {
        fn get(&self, name: &str) -> Option<Secret> {
            if name == KEY_NAME {
                self.0.map(Secret::new)
            } else {
                None
            }
        }
    }

    struct Fake;
    impl Transport for Fake {
        fn stream(&self, key: &Secret, _r: &Request, f: &mut dyn FnMut(Event)) -> Result<(), String> {
            assert_eq!(key.expose(), "sk-test");
            f(Event::TextDelta("hi".into()));
            f(Event::Usage { input: 10, output: 5 });
            f(Event::Done);
            Ok(())
        }
    }

    fn on() -> Config {
        Config { enabled: true, ..Config::default() }
    }

    #[test]
    fn off_by_default_with_cheap_model() {
        let c = Config::default();
        assert!(!c.enabled && !c.allow_owner_tasks);
        assert_eq!(c.model, "claude-haiku-5-5");
        assert_eq!(Provider::new(c, Keys(Some("sk-test"))).route(Who::Other), Route::Skip("off"));
    }

    #[test]
    fn owner_tasks_need_opt_in() {
        let p = Provider::new(on(), Keys(Some("sk-test")));
        assert_eq!(p.route(Who::Owner), Route::Skip("owner"));
        let p = Provider::new(Config { allow_owner_tasks: true, ..on() }, Keys(Some("sk-test")));
        assert_eq!(p.route(Who::Owner), Route::Use);
    }

    #[test]
    fn key_only_from_keystore() {
        assert_eq!(Provider::new(on(), Keys(None)).route(Who::Other), Route::Skip("no-key"));
        let mut p = Provider::new(on(), Keys(Some("sk-test")));
        let mut got = vec![];
        p.run(Who::Other, vec![Block::Text("x".into())], None, &Fake, &mut |e| got.push(e)).unwrap();
        assert_eq!(got.len(), 3);
        assert!(!format!("{:?}", Secret::new("sk-test")).contains("sk-test"));
        assert!(!format!("{:?}", on()).contains("sk-"));
    }

    #[test]
    fn daily_cap_and_labels() {
        let mut p = Provider::new(Config { daily_token_cap: 15, ..on() }, Keys(Some("sk-test")));
        p.run(Who::Other, vec![], None, &Fake, &mut |_| {}).unwrap();
        assert_eq!(p.route(Who::Other), Route::Skip("cap"));
        assert!(p.run(Who::Other, vec![], None, &Fake, &mut |_| {}).is_err());
        assert_eq!(p.quota_label(Lang::En), "15 of 15 tokens used today");
        assert!(p.quota_label(Lang::He).contains("מתוך"));
        p.new_day();
        assert_eq!(p.route(Who::Other), Route::Use);
    }
}
