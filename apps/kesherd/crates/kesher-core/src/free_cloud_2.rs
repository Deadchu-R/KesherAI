//! The free cloud pool and its providers (KS-05), as the second half of packages/core/src/free-cloud.ts has them:
//! change them together. The rules are [`crate::free_cloud`], the catalog [`crate::free_cloud_catalog`], and every
//! message a service that may train would get passes [`crate::privacy_rules`] here, so a host cannot skip it. The
//! settings, keys, stored counts and calls come from a [`PoolHost`]. `tests/free_cloud_2.rs` replays what the
//! TypeScript does. A library nothing calls yet.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::agent::api::{AgentMessage, ModelReply, ToolSpec};
use crate::free_cloud::{classify_provider_error, redact, Blocked, CircuitBreaker, ErrorClass, RateLimiter};
use crate::free_cloud_catalog::{free_provider, model_list_url, paid_model_reason, parse_model_list, FreeProviderInfo, ListedModel, PriceFacts, FREE_PROVIDERS};
use crate::json::{Value, Wire};
use crate::leak_guard::Context;
use crate::privacy_rules::Guard;
use crate::providers::openai_call::Failure;
use crate::providers::api::{Capabilities, ChatRequest, HttpRequest, Location, ModelInfo, Provider, ProviderConfig, StreamEvent, ToolChatRequest, ToolChatResult, Transport};
use kesher_base::js;

const MINUTE: f64 = 60_000.0;

/// The id of the pool's own model: "Free cloud (automatic)".
pub const FREE_POOL_PROVIDER: &str = "freecloud";

/// What the pool is used for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FreeUse {
    /// The user chose "Free cloud" for a chat.
    Pick,
    /// The local model is busy or off.
    Chat,
    /// Background and helper work.
    Background,
}

/// `config.freeCloud`, as much as the pool reads.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settings {
    /// Provider ids, the order they are tried in.
    pub order: Vec<String>,
    /// Providers switched off.
    pub disabled: Vec<String>,
    /// Use the pool when a chat's local model is busy or off.
    pub chat_fallback: bool,
    /// Use the pool for background work.
    pub background_fallback: bool,
    /// The model per provider.
    pub models: Vec<(String, String)>,
}

/// A call that failed.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CallError {
    /// What was said; it may hold the key, the pool removes it.
    pub message: String,
    /// The HTTP status, when the host knows it.
    pub status: Option<u16>,
    /// The answer's rate-limit headers, lower-case names.
    pub headers: Vec<(String, String)>,
    /// Text was already shown: no other provider is tried.
    pub no_fallback: bool,
}

impl From<Failure> for CallError {
    fn from(f: Failure) -> Self {
        CallError { message: f.message, status: f.status, headers: f.headers, no_fallback: false }
    }
}

impl CallError {
    fn said(message: impl Into<String>) -> Self {
        CallError { message: message.into(), ..Default::default() }
    }
}

/// Why the pool gave no answer.
#[derive(Debug, Clone, PartialEq)]
pub enum PoolError {
    /// `FreeCloudUnavailable`: no provider could take it, and the soonest one may be tried again.
    Unavailable {
        /// The text for the user.
        message: String,
        /// Milliseconds until then, when one is only waiting.
        retry_in_ms: Option<f64>,
    },
    /// The call itself failed or was stopped.
    Call(CallError),
}

impl PoolError {
    /// The text.
    pub fn message(&self) -> &str {
        match self {
            PoolError::Unavailable { message, .. } => message,
            PoolError::Call(e) => &e.message,
        }
    }

    fn unavailable(message: impl Into<String>, retry_in_ms: Option<f64>) -> Self {
        PoolError::Unavailable { message: message.into(), retry_in_ms }
    }
}

/// What the pool needs from the app.
pub trait PoolHost {
    /// Milliseconds since 1970.
    fn now(&mut self) -> f64;
    /// 0 to 1, for a wait nothing names.
    fn random(&mut self) -> f64 {
        0.0
    }
    /// The settings, read on every use.
    fn settings(&mut self) -> Settings;
    /// The connection's key, when it has one.
    fn api_key(&mut self, id: &str) -> Option<String>;
    /// Whether the connection exists and can chat.
    fn connected(&mut self, id: &str) -> bool;
    /// One turn on a connection, handing text to `on_text` as it comes.
    fn call(&mut self, id: &str, request: &ToolChatRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, CallError>;
    /// The privacy guard's mode and what it looks for, read on every request.
    fn privacy(&mut self) -> (String, Context);
    /// Keeps the day's counts.
    fn save(&mut self, state: &Value);
}

struct Member {
    info: &'static FreeProviderInfo,
    limiter: RateLimiter,
    breaker: CircuitBreaker,
    last_error: Option<String>,
    last_ok_at: Option<f64>,
}

/// `FreeCloudPool`: the first provider that is set up, allowed and not limited, and the next one on a failure.
pub struct FreeCloudPool<H> {
    /// The app's side.
    pub host: H,
    members: Vec<Member>,
}

impl<H: PoolHost> FreeCloudPool<H> {
    /// With the counts kept from before (`{}` or `None` for none).
    pub fn new(mut host: H, saved: Option<&Value>) -> Self {
        let now = host.now();
        let members = FREE_PROVIDERS
            .iter()
            .map(|info| {
                let mut limiter = RateLimiter::new(info.limits.rpm, info.limits.rpd);
                limiter.restore(saved.and_then(|s| s.get(info.id)), now);
                Member { info, limiter, breaker: CircuitBreaker::default(), last_error: None, last_ok_at: None }
            })
            .collect();
        FreeCloudPool { host, members }
    }

    fn persist(&mut self) {
        let state = Value::Obj(self.members.iter().map(|m| (m.info.id.to_string(), m.limiter.snapshot())).collect());
        self.host.save(&state);
    }

    /// The user's model for a provider, else its default.
    pub fn model_for(&mut self, id: &str) -> String {
        let chosen = self.host.settings().models.into_iter().find(|(k, v)| k == id && !v.is_empty()).map(|(_, v)| v);
        chosen.unwrap_or_else(|| free_provider(id).map_or_else(String::new, |p| p.default_model.to_string()))
    }

    fn allowed(&mut self, use_for: FreeUse) -> bool {
        let s = self.host.settings();
        match use_for {
            FreeUse::Pick => true,
            FreeUse::Chat => s.chat_fallback,
            FreeUse::Background => s.background_fallback,
        }
    }

    /// Member numbers in the user's order, the rest after them.
    fn ordered(&mut self) -> Vec<usize> {
        let order = self.host.settings().order;
        let chosen = order.iter().filter_map(|id| self.members.iter().position(|m| m.info.id == id));
        let rest = (0..self.members.len()).filter(|&i| !order.iter().any(|id| id == self.members[i].info.id));
        let mut out = Vec::new();
        for i in chosen.chain(rest) {
            if !out.contains(&i) {
                out.push(i);
            }
        }
        out
    }

    fn configured(&mut self, id: &str) -> bool {
        self.host.api_key(id).is_some_and(|k| !k.is_empty()) && self.host.connected(id) && !self.host.settings().disabled.iter().any(|d| d == id)
    }

    /// The providers a request may try now.
    pub fn candidates(&mut self, use_for: FreeUse) -> Vec<String> {
        if !self.allowed(use_for) {
            return Vec::new();
        }
        let now = self.host.now();
        let mut out = Vec::new();
        for i in self.ordered() {
            let id = self.members[i].info.id;
            if self.configured(id) && self.members[i].limiter.check(now) == Blocked::Ok && self.members[i].breaker.allow(now) {
                out.push(id.to_string());
            }
        }
        out
    }

    /// Records a failed call on a member; `true` when it was the user stopping.
    fn fail(&mut self, i: usize, error: &CallError, key: Option<&str>) -> bool {
        let now = self.host.now();
        let message = redact(&error.message, &[key.unwrap_or_default()]);
        let status = error.status.or_else(|| status_in(&error.message)).filter(|&s| s != 0);
        let random = self.host.random();
        let member = &mut self.members[i];
        member.last_error = Some(js::head(&message, 240).to_string());
        match classify_provider_error(status, &error.headers, &message, now, &mut || random) {
            ErrorClass::Abort => return true,
            ErrorClass::Auth(status) => {
                member.breaker.failure(now, true);
                member.last_error = Some(format!("The key was rejected ({status}). Check it in Settings."));
            }
            ErrorClass::FailFast(status) => {
                member.breaker.failure(now, true);
                let status = status.map_or_else(|| "limit:0".to_string(), |s| s.to_string());
                member.last_error = Some(format!("Request refused ({status}). Not retried."));
            }
            ErrorClass::Rpd(retry_at) => {
                member.limiter.rejected(&error.headers, "RPD exhausted", now);
                member.limiter.block_until(retry_at);
            }
            ErrorClass::RpmTpm(_) | ErrorClass::Overloaded(_) => {
                member.limiter.rejected(&error.headers, &message, now);
            }
            ErrorClass::Other => member.breaker.failure(now, false),
        }
        false
    }

    /// One turn through the pool. Once text was shown, a failure is not tried elsewhere.
    pub fn turn(&mut self, use_for: FreeUse, messages: &[AgentMessage], tools: &[ToolSpec], stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, PoolError> {
        if !self.allowed(use_for) {
            return Err(PoolError::unavailable("Free cloud helpers are not allowed for this use (Settings › Models › Free cloud helpers).", None));
        }
        let mut ids = Vec::new();
        for i in self.ordered() {
            if self.configured(self.members[i].info.id) {
                ids.push(i);
            }
        }
        if ids.is_empty() {
            return Err(PoolError::unavailable("No free cloud provider is set up: add a key in Settings › Models › Free cloud helpers.", None));
        }
        let mut last = String::new();
        for i in ids {
            if stop.load(Ordering::Relaxed) {
                return Err(PoolError::Call(CallError::said("Stopped.")));
            }
            let id = self.members[i].info.id;
            let key = self.host.api_key(id);
            let model = self.model_for(id);
            // A model that costs money is refused here, before any call.
            if let Some(why) = paid_model_reason(id, &model, PriceFacts::default()) {
                last = format!("Refused: {why}");
                self.members[i].last_error = Some(last.clone());
                continue;
            }
            let now = self.host.now();
            let member = &mut self.members[i];
            if member.limiter.check(now) != Blocked::Ok || !member.breaker.allow(now) {
                continue;
            }
            member.limiter.note(now);
            match self.attempt(id, &model, messages, tools, stop, on_text) {
                Ok(reply) => {
                    let now = self.host.now();
                    let used = reply.usage.as_ref().map_or(0.0, |u| u.input_tokens.unwrap_or(0.0) + u.output_tokens.unwrap_or(0.0));
                    let member = &mut self.members[i];
                    member.limiter.add_tokens(used, now);
                    member.limiter.success();
                    member.breaker.success();
                    member.last_ok_at = Some(now);
                    member.last_error = None;
                    self.persist();
                    return Ok(reply);
                }
                Err(error) => {
                    if stop.load(Ordering::Relaxed) {
                        return Err(PoolError::Call(error));
                    }
                    let aborted = self.fail(i, &error, key.as_deref());
                    self.persist();
                    last = self.members[i].last_error.clone().unwrap_or_default();
                    if error.no_fallback || aborted {
                        return Err(PoolError::Call(error));
                    }
                }
            }
        }
        let now = self.host.now();
        let mut soonest: Option<f64> = None;
        for m in &mut self.members {
            for until in [m.limiter.usage(now).2, m.breaker.until(now)] {
                if until > now {
                    soonest = Some(soonest.map_or(until, |s| s.min(until)));
                }
            }
        }
        let retry = soonest.map(|u| u - now);
        let when = retry.map_or_else(String::new, |r| format!(" Retry in {}m.", (r / MINUTE).ceil().max(1.0)));
        let said = if last.is_empty() { String::new() } else { format!(" Last: {last}") };
        Err(PoolError::unavailable(format!("Free cloud limit reached (429): every free provider is at its limit or paused.{when}{said}"), retry))
    }

    /// The guarded request to one provider.
    fn attempt(&mut self, id: &str, model: &str, messages: &[AgentMessage], tools: &[ToolSpec], stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, CallError> {
        if !self.host.connected(id) {
            return Err(CallError::said(format!("{id} cannot chat.")));
        }
        let (mode, context) = self.host.privacy();
        let guard = Guard { mode: &mode, context, code_may_train: None };
        let written: Vec<Value> = messages.iter().map(Wire::to_value).collect();
        let guarded = guard.messages(&format!("{id}/{model}"), &written, false, None).map_err(|b| CallError::said(b.0))?;
        // Unreadable messages are not sent.
        let messages = guarded.messages.iter().map(AgentMessage::from_value).collect::<Option<Vec<_>>>().ok_or_else(|| CallError::said("Privacy guard: blocked. a message could not be read, so it is not sent."))?;
        let request = tool_request(model, messages, tools.to_vec(), None);
        let mut shown = false;
        let answer = self.host.call(id, &request, stop, &mut |t| {
            shown |= !t.is_empty();
            on_text(t);
        });
        // The text may reach a screen or a log, so the key is taken out here whatever the host's call did.
        let key = self.host.api_key(id).unwrap_or_default();
        answer.map_err(|e| CallError { message: redact(&e.message, &[&key]), no_fallback: e.no_fallback || shown, ..e })
    }

    /// The card's Test button: one tiny request, counted like any other. `{ok, message?, model}`.
    pub fn test(&mut self, id: &str, stop: &AtomicBool) -> Value {
        let model = self.model_for(id);
        let answer = |ok: bool, message: Option<String>| {
            let mut out = vec![("ok".to_string(), Value::Bool(ok))];
            out.extend(message.map(|m| ("message".to_string(), Value::Str(m))));
            out.push(("model".to_string(), Value::text(&*model)));
            Value::Obj(out)
        };
        let key = self.host.api_key(id).filter(|k| !k.is_empty());
        let member = self.members.iter().position(|m| m.info.id == id);
        let (Some(i), Some(key), true) = (member, key, self.host.connected(id)) else { return answer(false, Some("No key is set.".to_string())) };
        if let Some(why) = paid_model_reason(id, &model, PriceFacts::default()) {
            return answer(false, Some(format!("Refused: {why}")));
        }
        let now = self.host.now();
        if let Blocked::Until(until, _) = self.members[i].limiter.check(now) {
            return answer(false, Some(format!("At its free limit; try again in {}m.", ((until - now) / MINUTE).ceil().max(1.0))));
        }
        self.members[i].limiter.note(now);
        // Fixed words of the app's own: nothing for the guard to hide.
        let words = AgentMessage { role: crate::agent::api::Role::User, content: "Reply with: ok".to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None };
        let request = tool_request(&model, vec![words], Vec::new(), Some(1024.0));
        match self.host.call(id, &request, stop, &mut |_| {}) {
            Ok(_) => {
                let now = self.host.now();
                let member = &mut self.members[i];
                member.limiter.success();
                member.breaker.success();
                member.last_ok_at = Some(now);
                member.last_error = None;
                self.persist();
                answer(true, None)
            }
            Err(error) => {
                self.fail(i, &error, Some(&key));
                self.persist();
                answer(false, Some(self.members[i].last_error.clone().unwrap_or_else(|| "Failed.".to_string())))
            }
        }
    }

    /// Every provider's state for the cards, without a key.
    pub fn status(&mut self) -> Vec<Value> {
        let now = self.host.now();
        let disabled = self.host.settings().disabled;
        let mut out = Vec::new();
        for i in self.ordered() {
            let id = self.members[i].info.id;
            let configured = self.host.api_key(id).is_some_and(|k| !k.is_empty()) && self.host.connected(id);
            let model = self.model_for(id);
            let enabled = !disabled.iter().any(|d| d == id);
            let m = &mut self.members[i];
            let (minute, day, _) = m.limiter.usage(now);
            let tokens = m.limiter.tokens(now);
            let block = m.limiter.check(now);
            let paused = m.breaker.until(now);
            let (state, until) = match (configured, enabled, block) {
                (false, _, _) => ("nokey", None),
                (_, false, _) => ("off", None),
                _ if paused > 0.0 => ("paused", Some(paused)),
                (_, _, Blocked::Until(u, _)) => ("limited", Some(u)),
                _ => ("ready", None),
            };
            let pair = |used: f64, limit: u32| Value::Obj(vec![("used".into(), Value::number(used)), ("limit".into(), Value::number(f64::from(limit)))]);
            let mut row = vec![("id", Value::text(id)), ("configured", Value::Bool(configured)), ("enabled", Value::Bool(enabled)), ("state", Value::text(state))];
            row.extend(until.map(|u| ("until", Value::number(u))));
            row.push(("minute", pair(minute as f64, m.info.limits.rpm)));
            row.push(("day", pair(day, m.info.limits.rpd)));
            if tokens != 0.0 {
                row.push(("tokensToday", Value::number(tokens)));
            }
            row.push(("model", Value::Str(model)));
            row.extend(m.last_error.as_ref().filter(|e| !e.is_empty()).map(|e| ("lastError", Value::text(&**e))));
            row.extend(m.last_ok_at.filter(|&t| t != 0.0).map(|t| ("lastOkAt", Value::number(t))));
            out.push(Value::Obj(row.into_iter().map(|(k, v)| (k.to_string(), v)).collect()));
        }
        out
    }
}

/// The status a message names (`→ 401`).
fn status_in(message: &str) -> Option<u16> {
    message.match_indices('→').find_map(|(at, arrow)| {
        let rest = message[at + arrow.len()..].trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
        let digits = rest.get(..3).filter(|d| d.bytes().all(|b| b.is_ascii_digit()))?;
        let word_goes_on = rest.as_bytes().get(3).is_some_and(|&b| b.is_ascii_alphanumeric() || b == b'_');
        digits.parse().ok().filter(|_| !word_goes_on)
    })
}

fn tool_request(model: &str, messages: Vec<AgentMessage>, tools: Vec<ToolSpec>, max_tokens: Option<f64>) -> ToolChatRequest {
    ToolChatRequest {
        provider_model_id: model.to_string(),
        messages,
        tools,
        temperature: None,
        top_p: None,
        top_k: None,
        min_p: None,
        presence_penalty: None,
        stop: None,
        max_tokens,
        logit_bias: None,
        slot_kind: None,
        thinking: None,
        json_schema: None,
        thinking_budget: None,
    }
}

/// `freeCloudFactory`'s type, name and categories.
pub const FACTORY_TYPE: &str = "free-cloud";
/// The name shown for the type.
pub const FACTORY_NAME: &str = "Free cloud helper";
/// What it serves.
pub const FACTORY_CATEGORIES: [&str; 1] = ["chat"];

/// `isFreeCloudModel`: whether a model id goes to the free cloud.
pub fn is_free_cloud_model(model_id: &str) -> bool {
    let connection = model_id.split('/').next().unwrap_or_default();
    connection == FREE_POOL_PROVIDER || free_provider(connection).is_some()
}

fn can_chat_with_tools() -> Capabilities {
    Capabilities { chat: Some(true), image: None, tools: Some(true), video: None }
}

/// `FreeOnlyProvider`: a free cloud connection that lists only free models and refuses to call any other. `inner` is
/// the OpenAI-style provider of the same address; `transport` reads the model list.
pub struct FreeOnlyProvider<P, T> {
    id: String,
    name: String,
    base_url: String,
    api_key: Option<String>,
    inner: P,
    transport: T,
    /// Models the last listing showed as priced.
    priced: HashSet<String>,
}

impl<P: Provider, T: Transport> FreeOnlyProvider<P, T> {
    /// From the connection's settings.
    pub fn new(config: &ProviderConfig, inner: P, transport: T) -> Result<Self, String> {
        if free_provider(&config.id).is_none() {
            return Err(format!("\"{}\" is not a free cloud provider.", config.id));
        }
        let base_url = config.base_url.clone().filter(|u| !u.is_empty()).ok_or_else(|| format!("Provider \"{}\" needs a baseUrl", config.id))?;
        Ok(FreeOnlyProvider {
            id: config.id.clone(),
            name: config.name.clone().unwrap_or_else(|| config.id.clone()),
            base_url,
            api_key: config.api_key.as_ref().map(|k| k.0.clone()).filter(|k| !k.is_empty()),
            inner,
            transport,
            priced: HashSet::new(),
        })
    }

    /// The name shown.
    pub fn name(&self) -> &str {
        &self.name
    }

    fn hidden(&self, text: &str) -> String {
        redact(text, &[self.api_key.as_deref().unwrap_or_default()])
    }

    fn guard(&self, model: &str) -> Result<(), String> {
        match paid_model_reason(&self.id, model, PriceFacts { priced: self.priced.contains(model) }) {
            Some(why) => Err(format!("Refused: {why} KesherAI never uses a paid model.")),
            None => Ok(()),
        }
    }

    /// `listFree`: the provider's list with the free models marked.
    pub fn list_free(&mut self, stop: &AtomicBool) -> Result<Vec<ListedModel>, String> {
        let url = model_list_url(&self.id, &self.base_url);
        let headers = self.api_key.iter().map(|k| ("authorization".to_string(), format!("Bearer {k}"))).collect();
        let request = HttpRequest { method: "GET", url, headers, body: Vec::new() };
        let mut body = Vec::new();
        let status = self.transport.send(&request, stop, &mut |b| body.extend_from_slice(b)).map_err(|e| self.hidden(&e))?;
        let text = String::from_utf8_lossy(&body);
        if !(200..300).contains(&status) {
            return Err(self.hidden(&format!("GET {} → {status} : {}", request.url, js::head(&text, 300))));
        }
        let json = Value::parse(&text).ok_or("the model list is not JSON")?;
        let list = parse_model_list(&self.id, &json);
        self.priced = list.iter().filter(|m| m.reason.as_ref().is_some_and(|r| r.contains("costs money"))).map(|m| m.id.clone()).collect();
        Ok(list)
    }
}

impl<P: Provider, T: Transport> Provider for FreeOnlyProvider<P, T> {
    fn id(&self) -> &str {
        &self.id
    }
    fn location(&self) -> Location {
        Location::Cloud
    }
    fn capabilities(&self) -> Capabilities {
        can_chat_with_tools()
    }
    fn check_health(&mut self, stop: &AtomicBool) -> bool {
        self.list_free(stop).is_ok()
    }
    fn list_models(&mut self, stop: &AtomicBool) -> Result<Vec<ModelInfo>, String> {
        let id = self.id.clone();
        let list = self.list_free(stop)?;
        Ok(list
            .into_iter()
            .filter(|m| m.free)
            .map(|m| ModelInfo { id: format!("{id}/{}", m.id), provider_id: id.clone(), provider_model_id: m.id.clone(), name: m.id, category: "chat".to_string(), location: Location::Cloud, details: None, privacy: None })
            .collect())
    }
    fn chat(&mut self, request: &ChatRequest, stop: &AtomicBool, on_event: &mut dyn FnMut(StreamEvent)) {
        if let Err(why) = self.guard(&request.provider_model_id) {
            return on_event(StreamEvent::Error(why));
        }
        let key = self.api_key.clone().unwrap_or_default();
        self.inner.chat(request, stop, &mut |e| {
            on_event(match e {
                StreamEvent::Error(m) => StreamEvent::Error(redact(&m, &[&key])),
                other => other,
            })
        });
    }
    fn chat_with_tools(&mut self, request: &ToolChatRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ToolChatResult, String> {
        self.guard(&request.provider_model_id)?;
        self.inner.chat_with_tools(request, stop, on_text).map_err(|e| self.hidden(&e))
    }
}

/// `FreeCloudPoolProvider`: the model a chat can pick that goes through the pool.
pub struct FreeCloudPoolProvider<'a, H> {
    /// The pool it goes through.
    pub pool: &'a mut FreeCloudPool<H>,
}

impl<H: PoolHost> Provider for FreeCloudPoolProvider<'_, H> {
    fn id(&self) -> &str {
        FREE_POOL_PROVIDER
    }
    fn location(&self) -> Location {
        Location::Cloud
    }
    fn capabilities(&self) -> Capabilities {
        can_chat_with_tools()
    }
    fn check_health(&mut self, _stop: &AtomicBool) -> bool {
        !self.pool.candidates(FreeUse::Pick).is_empty()
    }
    fn list_models(&mut self, _stop: &AtomicBool) -> Result<Vec<ModelInfo>, String> {
        let yes = |row: &Value, key: &str| row.get(key) == Some(&Value::Bool(true));
        if !self.pool.status().iter().any(|s| yes(s, "configured") && yes(s, "enabled")) {
            return Ok(Vec::new());
        }
        Ok(vec![ModelInfo {
            id: format!("{FREE_POOL_PROVIDER}/auto"),
            provider_id: FREE_POOL_PROVIDER.to_string(),
            provider_model_id: "auto".to_string(),
            name: "Free cloud (automatic)".to_string(),
            category: "chat".to_string(),
            location: Location::Cloud,
            details: None,
            privacy: None,
        }])
    }
    fn chat(&mut self, request: &ChatRequest, stop: &AtomicBool, on_event: &mut dyn FnMut(StreamEvent)) {
        // As the TypeScript: only each message's role and words go on.
        let messages: Vec<AgentMessage> = request.messages.iter().map(|m| AgentMessage { role: m.role, content: m.content.clone(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }).collect();
        match self.pool.turn(FreeUse::Pick, &messages, &[], stop, &mut |_| {}) {
            Ok(reply) => {
                if !reply.text.is_empty() {
                    on_event(StreamEvent::Delta(reply.text));
                }
                on_event(StreamEvent::Done(reply.usage));
            }
            Err(e) => on_event(StreamEvent::Error(e.message().to_string())),
        }
    }
    fn chat_with_tools(&mut self, request: &ToolChatRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ToolChatResult, String> {
        self.pool.turn(FreeUse::Pick, &request.messages, &request.tools, stop, on_text).map_err(|e| e.message().to_string())
    }
}
