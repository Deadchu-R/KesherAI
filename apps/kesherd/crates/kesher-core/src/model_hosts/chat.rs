//! The model a run in kesherd asks ([`HostModel`], a [`ChatModel`]): the chat's own choice ([`choice`]), one call over
//! [`Transport`] in the request the app's provider would send ([`tool_request_for`], [`Presets`]), with what
//! [`run_turn`] decides around it: the privacy guard of the app's settings, one retry of a dropped connection, the error
//! texts. The connection's key is asked of [`KeySource`] for each call and kept nowhere, and no error repeats it.
//!
//! Stricter than the app: a model on this computer is asked only through a [`LocalGate`] (the app's games and memory
//! gate), and without one it is refused. Not here yet: the free cloud helpers, the next model of a route after a model
//! is retired, the connection's fallback models on a quota error, personas.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::choice::{choose, option_limit, Api, Choice};
use super::limits;
use super::presets::Presets;
use crate::agent::api::{ModelReply, ModelRequest};
use crate::json::{Value, Wire};
use crate::leak_guard::{redact, Context};
use crate::model_turn::{run_turn, tool_request_for, OnText, TurnError, TurnHooks, TurnHost};
use crate::net::loopback::{Limits, Loopback};
use crate::net::url::Url;
use crate::privacy_rules::{clean_never_send, code_may_train, privacy_mode_of, training_risk, Guard};
use crate::providers::anthropic_request::{self, Settings, API_VERSION};
use crate::providers::anthropic_stream;
use crate::providers::api::{HttpRequest, Location, ProviderConfig, ToolChatRequest, Transport};
use crate::providers::cache::TtlMode;
use crate::providers::openai_call::{self, Endpoint};
use crate::providers::stream::SseReader;
use crate::providers::transport::Net;
use crate::reroute_offer::SlowWatch;
use crate::tasks::app_link::AppLink;
use crate::turns::chat_run::ChatModel;
use crate::turns::model::new_id;

/// Where a call's key comes from: what the app handed over.
pub trait KeySource: Send + Sync {
    /// Puts the key in place of the settings' sealed text ([`crate::tasks::keys::Keys::fill`]). On an error the
    /// connection has no key and nothing is sent.
    fn fill(&self, config: &mut ProviderConfig) -> Result<(), &'static str>;
}

impl KeySource for &'static AppLink {
    fn fill(&self, config: &mut ProviderConfig) -> Result<(), &'static str> {
        self.fill_key(config)
    }
}

/// The way to a model server.
pub trait Transports: Send + Sync {
    /// For one call to the connection at `base`.
    fn open(&self, base: &str) -> Result<Box<dyn Transport>, String>;
}

/// What the app does around a model on this computer (a game running, memory): held for the length of one call.
pub trait LocalGate: Send + Sync {
    /// Waits or refuses; what it returns is dropped when the call ends.
    fn enter(&self, provider_id: &str, stop: &AtomicBool) -> Result<Box<dyn Send>, String>;
}

/// No gate is known, so no model on this computer is started.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoGate;

impl LocalGate for NoGate {
    fn enter(&self, _: &str, _: &AtomicBool) -> Result<Box<dyn Send>, String> {
        Err("kesherd does not start work on a model of this computer yet. Open KesherAI and run the turn there.".to_string())
    }
}

/// Real connections: `https` and this computer through [`Net`], a home-network server by its address.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemTransports;

impl Transports for SystemTransports {
    fn open(&self, base: &str) -> Result<Box<dyn Transport>, String> {
        if base.starts_with("http://") && Loopback::parse(base).is_err() {
            Loopback::home(base)?;
            return Ok(Box::new(HomeLink));
        }
        Ok(Box::new(Net::system()?))
    }
}

/// A model server of the home network: plain `http`, no redirects, no proxy.
struct HomeLink;

/// The longest one call may take, and the most of its answer.
const HOME_LIMITS: Limits = Limits { timeout: Duration::from_secs(3600), max: 64 * 1024 * 1024 };

impl Transport for HomeLink {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        let url = Url::parse(&request.url).filter(|u| u.protocol == "http:").ok_or("bad address")?;
        let authority = url.port.map_or_else(|| url.host.clone(), |p| format!("{}:{p}", url.host));
        let server = Loopback::home(&format!("http://{authority}"))?;
        let headers: Vec<(&str, &str)> = request.headers.iter().map(|(n, v)| (n.as_str(), v.as_str())).collect();
        let response = server.stream_until(request.method, &url.path, &headers, &request.body, HOME_LIMITS, stop, &mut |piece| {
            on_bytes(piece);
            !stop.load(Ordering::Relaxed)
        });
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped.".to_string());
        }
        response.map(|r| r.status)
    }
}

/// What the model of every chat is given.
pub struct Env {
    /// The app's data folder: `config.json`.
    pub app: PathBuf,
    /// This computer's user name, for the privacy guard.
    pub username: Option<String>,
    /// This computer's home folder, for the privacy guard.
    pub home: Option<String>,
    /// The keys.
    pub keys: Box<dyn KeySource>,
    /// The connections.
    pub transports: Box<dyn Transports>,
    /// The gate of the models on this computer.
    pub gate: Box<dyn LocalGate>,
}

impl Env {
    /// With this computer's names and the real connections; no gate. `keys` is [`super::app_keys::TURN_APP`].
    pub fn system(app: &Path, keys: &'static AppLink) -> Env {
        let var = |names: [&str; 2]| names.iter().find_map(|n| std::env::var(n).ok()).filter(|v| !v.is_empty());
        Env { app: app.to_path_buf(), username: var(["USERNAME", "USER"]), home: var(["USERPROFILE", "HOME"]), keys: Box::new(keys), transports: Box::new(SystemTransports), gate: Box::new(NoGate) }
    }
}

/// What a chat's record says about its model.
#[derive(Debug, Clone, Default, PartialEq)]
struct Facts {
    model_id: String,
    thinking: Option<String>,
    incognito: bool,
    /// A code chat's folder: its content goes to a model that trains only with the user's yes.
    code_folder: Option<String>,
    /// A code chat whose folder is not known here: its content goes to no model that trains.
    folder_unknown: bool,
}

impl Facts {
    fn of(record: &Value) -> Facts {
        let text = |key: &str| record.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
        Facts {
            model_id: text("modelId").unwrap_or_default(),
            thinking: text("thinking"),
            incognito: record.get("incognito") == Some(&Value::Bool(true)),
            code_folder: limits::code_folder(record).map(Option::unwrap_or_default),
            folder_unknown: limits::code_folder(record) == Some(None),
        }
    }
}

/// The model of the chats: [`ChatModel::for_chat`] gives the one of a chat.
pub struct HostModel {
    env: Arc<Env>,
    facts: Facts,
}

impl HostModel {
    /// With no chat named, so it asks nothing.
    pub fn new(env: Env) -> HostModel {
        HostModel { env: Arc::new(env), facts: Facts::default() }
    }
}

impl ChatModel for HostModel {
    fn for_chat(&self, record: &Value) -> Option<Arc<dyn ChatModel>> {
        Some(Arc::new(HostModel { env: Arc::clone(&self.env), facts: Facts::of(record) }))
    }

    fn turn(&self, request: &ModelRequest, stop: &AtomicBool) -> Result<ModelReply, String> {
        self.turn_streaming(request, stop, &mut |_| {})
    }

    fn turn_streaming(&self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let choice = choose(&self.env.app, &self.facts.model_id)?;
        let settings = std::fs::read_to_string(self.env.app.join("config.json")).ok().and_then(|t| Value::parse(&t)).ok_or("the settings could not be read, so nothing is sent")?;
        let named = choice.config.name.clone().unwrap_or_else(|| choice.config.id.clone());
        if let Some(why) = limits::refused(&self.env.app, &settings, &choice.config.id, &named) {
            return Err(why);
        }
        let mut call = Call { env: &self.env, facts: &self.facts, choice, settings, stop, held: None };
        let started = Instant::now();
        let clock = move || 1.0 + started.elapsed().as_secs_f64() * 1000.0;
        let reply = run_turn(&mut call, &TurnHooks::default(), &self.facts.model_id, &request.to_value(), &clock, &mut |text| on_text(text)).map_err(|e| e.message)?;
        ModelReply::from_value(&reply).ok_or_else(|| "the model's answer could not be read".to_string())
    }
}

/// The most of a refusal that is kept.
const ERROR_KEPT: usize = 64 * 1024;

/// The key's least part that is looked for where a cut answer may end with it.
const KEY_PART: usize = 4;

/// A failure's text without the key, which a server may repeat, and without anything else that looks like one.
fn without_key(message: &str, key: Option<&str>) -> String {
    let mut out = message.to_string();
    if let Some(key) = key.map(str::trim).filter(|k| k.len() >= KEY_PART) {
        out = out.replace(key, "[hidden]");
        // The refusal's text is cut short, maybe inside the key.
        if let Some(cut) = (KEY_PART..key.len()).rev().find(|&n| key.get(..n).is_some_and(|part| out.ends_with(part))) {
            out.truncate(out.len() - cut);
            out.push_str("[hidden]");
        }
    }
    redact(&out, &Context::default()).map_or_else(|_| "The model call failed.".to_string(), |(hidden, _)| hidden)
}

/// One turn's calls.
struct Call<'a> {
    env: &'a Env,
    facts: &'a Facts,
    choice: Choice,
    settings: Value,
    stop: &'a AtomicBool,
    /// Why the privacy guard lets nothing be sent.
    held: Option<String>,
}

impl Call<'_> {
    fn at(&self, path: &[&str]) -> Option<&Value> {
        path.iter().try_fold(&self.settings, |v, k| v.get(k))
    }

    /// The guard of the app's settings, with `code_may_train` asked of them.
    fn guarded<T>(&self, run: impl FnOnce(&Guard<'_>) -> T) -> T {
        let never_send = self.at(&["privacy", "neverSend"]).map(clean_never_send).unwrap_or_default();
        let may = |folder: &str, model: &str, unattended: bool| !self.facts.folder_unknown && code_may_train(&self.settings, folder, model, unattended);
        let context = Context { username: self.env.username.clone(), home: self.env.home.clone(), never_send, windows: None };
        run(&Guard { mode: privacy_mode_of(self.at(&["privacy", "mode"])), context, code_may_train: Some(&may) })
    }

    /// The request as the app's provider would send it.
    fn asked(&self, req: &Value) -> Result<ToolChatRequest, String> {
        let location = match self.choice.location {
            Location::Local => "local",
            Location::Server => "server",
            Location::Cloud => "cloud",
        };
        let provider = self.choice.config.id.as_str();
        let request = tool_request_for(&Presets, &TurnHooks::default(), provider, &self.choice.model, Some(location), req, None, None, self.facts.thinking.as_deref());
        let mut asked = ToolChatRequest::from_value(&request).ok_or("the request could not be built")?;
        if self.choice.api == Api::OpenAi {
            asked.max_tokens = asked.max_tokens.or_else(|| option_limit(&self.choice.config, "maxTokens"));
        }
        Ok(asked)
    }

    fn openai(&self, asked: &ToolChatRequest, key: Option<&str>, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let mut transport = self.env.transports.open(&self.choice.base)?;
        let endpoint = Endpoint { base_url: &self.choice.base, headers: &[], key };
        openai_call::tool_turn(transport.as_mut(), endpoint, asked, self.stop, &mut new_id, on_text).map_err(|failure| failure.message)
    }

    fn anthropic(&self, asked: &ToolChatRequest, key: &str, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        let config = &self.choice.config;
        let defaults = Settings::default();
        let settings = Settings {
            default_max_tokens: option_limit(config, "defaultMaxTokens").unwrap_or(defaults.default_max_tokens),
            prompt_cache: config.options.as_ref().and_then(|o| o.get("promptCache")) != Some(&Value::Bool(false)),
        };
        let headers = [("x-api-key", key), ("anthropic-version", API_VERSION), ("content-type", "application/json"), ("user-agent", "KesherAI/1.0")];
        let request = HttpRequest {
            method: "POST",
            url: format!("{}/messages", self.choice.base),
            headers: headers.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect(),
            body: anthropic_request::tool_body(asked, &self.choice.model, &settings, TtlMode::Short, false).into_bytes(),
        };
        // Read as it comes. A refusal's body holds no event, so its text is kept beside for the error.
        let mut answer = Vec::new();
        let (mut reader, mut turn) = (SseReader::default(), anthropic_stream::ToolTurn::default());
        let mut failed = None;
        let status = self.env.transports.open(&self.choice.base)?.send(&request, self.stop, &mut |piece| {
            answer.extend_from_slice(&piece[..piece.len().min(ERROR_KEPT.saturating_sub(answer.len()))]);
            for data in reader.push(piece) {
                if failed.is_none() {
                    failed = turn.push(&data, on_text).err();
                }
            }
        })?;
        if !(200..300).contains(&status) {
            let said = without_key(&String::from_utf8_lossy(&answer), Some(key));
            return Err(format!("{status}: {}", kesher_base::js::head(&said, 300)));
        }
        if let Some(data) = reader.end() {
            if failed.is_none() {
                failed = turn.push(&data, on_text).err();
            }
        }
        failed.map_or_else(|| Ok(turn.finish()), Err)
    }
}

impl TurnHost for Call<'_> {
    fn call(&mut self, req: &Value, on_text: &mut OnText) -> Result<Value, TurnError> {
        if let Some(why) = &self.held {
            return Err(why.clone().into());
        }
        if self.stop.load(Ordering::Relaxed) {
            return Err("Stopped.".to_string().into());
        }
        let asked = self.asked(req)?;
        let mut config = self.choice.config.clone();
        self.env.keys.fill(&mut config).map_err(str::to_string)?;
        let _gate = match self.choice.location {
            Location::Local => Some(self.env.gate.enter(&config.id, self.stop)?),
            _ => None,
        };
        let key = config.api_key.as_ref().map(|k| k.0.as_str());
        let reply = match self.choice.api {
            Api::OpenAi => self.openai(&asked, key, on_text),
            Api::Anthropic => self.anthropic(&asked, key.ok_or(crate::tasks::keys::NO_KEY.to_string())?, on_text),
        };
        match reply {
            Ok(reply) => Ok(reply.to_value()),
            Err(message) => {
                let code = message.contains("could not connect").then(|| "ECONNREFUSED".to_string());
                Err(TurnError { message: without_key(&message, key), code })
            }
        }
    }

    fn no_cloud(&self) -> bool {
        self.facts.incognito
    }

    // A hosted chat is one its owner watches.
    fn unattended(&self) -> bool {
        false
    }

    fn code_held_back(&self, model_id: &str, unattended: bool) -> bool {
        self.guarded(|guard| guard.code_held_back(model_id, self.facts.code_folder.as_deref(), unattended))
    }

    fn assert_code_may_go(&self, model_id: &str, unattended: bool) -> Result<(), String> {
        self.guarded(|guard| guard.assert_code_may_go(model_id, self.facts.code_folder.as_deref(), unattended).map_err(|blocked| blocked.0))
    }

    fn training_risk(&self, model_id: &str) -> bool {
        training_risk(model_id).is_some()
    }

    fn refresh_published(&mut self) {}

    fn guard_messages(&mut self, model_id: &str, messages: Option<&Value>, unattended: bool) -> Option<Value> {
        let Some(Value::Arr(messages)) = messages else {
            self.held = Some("the messages could not be read, so nothing is sent".to_string());
            return None;
        };
        match self.guarded(|guard| guard.messages(model_id, messages, unattended, self.facts.code_folder.as_deref())) {
            Ok(guarded) => (guarded.hidden > 0).then_some(Value::Arr(guarded.messages)),
            // The call that follows sends nothing.
            Err(blocked) => {
                self.held = Some(blocked.0);
                None
            }
        }
    }

    fn redirect(&mut self, _: &Value, _: &mut OnText) -> Option<Result<Value, TurnError>> {
        None
    }

    // The app's mark steers its routes; kesherd picks no route yet.
    fn mark_model_gone(&mut self, _: &str) {}

    fn gone(&mut self, _: &str, _: &Value, _: &mut OnText) -> Option<Result<Value, TurnError>> {
        None
    }

    fn fallback(&mut self, _: &Value, _: &mut OnText) -> Option<Result<Value, TurnError>> {
        None
    }

    fn can_offer(&self) -> bool {
        false
    }

    fn offer(&mut self, _: &str) {}

    fn watch_first_word(&mut self) -> Option<SlowWatch> {
        None
    }

    fn aborted(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    fn is_local(&self, _: &str) -> bool {
        self.choice.location == Location::Local
    }

    fn sleep_ms(&mut self, ms: u64) {
        let end = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < end && !self.stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}
