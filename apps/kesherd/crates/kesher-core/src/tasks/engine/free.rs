//! The free services and the choice of model of an OpenCode Go run: `FREE_PROVIDERS`, `inboxModelAllowed`,
//! `freeServiceModels` and the model loop of `runOpencodeInner` (packages/shared/src/task-inbox.ts,
//! packages/core/src/inbox-runner.ts): change them together.
//!
//! A service that may train on what it is sent gets a task only when the setting says so, the task is safe for such a
//! service and the privacy scan of its prompt finds nothing. The app checks the same again before it sends.

use std::sync::atomic::{AtomicBool, Ordering};

use super::coder::{model_for, Coder};
use super::idle::is_free;
use super::runs::number;
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::free_cloud::retry_after_ms;
use crate::free_cloud_catalog::is_text_model_id;
use crate::json::Value;
use crate::privacy_rules::training_risk;
use crate::tasks::engine_api::Refusal;
use crate::tasks::failover::{pinned_model, pinned_reason};
use crate::tasks::outcome::is_quota_error;
use crate::tasks::policy::scan_diff;
use crate::tasks::sensitivity::{safe_for_training, task_size};
use crate::tasks::state::{Day, State};
use crate::tasks::task_file;

/// The plan's models that stand in after the settings' two (`OPENCODE_FALLBACKS`).
const FALLBACKS: &[&str] = &["opencode-go/mimo-v2.6-flash", "opencode-go/deepseek-v4.1-flash", "opencode-go/glm-5.3", "opencode-go/mimo-v2.6-pro"];
const SMALL: &str = "opencode-go/mimo-v2.6-flash";
const STRONG: &str = "opencode-go/mimo-v2.6-pro";
/// A free model that failed waits this long; a limit with no time said, the plan's own wait (`OPENCODE_LIMIT_MS`).
const FAILED_MS: f64 = 3_600_000.0;
const LIMIT_MS: f64 = 5.0 * 3_600_000.0;
/// A service's own count of requests is read again after this (`CONN_CACHE_MS`).
const USAGE_MS: f64 = 30_000.0;
/// The app's privacy guard stopped an unattended run at a file it would read.
const PRIVACY_SKIP: &str = "Privacy guard: skip";

/// One free service (`FreeProvider`): its connection, whether its free tier may train, its daily limit.
struct Service {
    id: &'static str,
    trains: bool,
    limit: Option<f64>,
}

const fn service(id: &'static str, trains: bool, limit: Option<f64>) -> Service {
    Service { id, trains, limit }
}

/// `FREE_PROVIDERS`, in the order they are tried.
const SERVICES: [Service; 10] = [
    service("zai", false, None),
    service("openrouter", false, Some(50.0)),
    service("cloudflare-ai", false, None),
    service("gemini", true, None),
    service("mistral", true, None),
    service("nvidia-nim", true, None),
    service("opencode-go", true, None),
    service("fc-zhipu", false, None),
    service("fc-openrouter", false, None),
    service("fc-cloudflare", false, None),
];

const ZAI: [&str; 2] = ["zai/glm-4.7-flash", "zai/glm-4.5-flash"];

/// Letters, digits, `_` and the characters of `also`; at least one.
fn made_of(s: &str, also: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || also.contains(c))
}

/// `<provider>/<model>:free` after the connection.
fn free_route(rest: &str) -> bool {
    rest.strip_suffix(":free").and_then(|m| m.split_once('/')).is_some_and(|(p, m)| made_of(p, ".-") && made_of(m, ".-"))
}

fn contributor_free(id: &str) -> bool {
    id.strip_prefix("opencode-go/").is_some_and(|m| made_of(m, ".-") && m.ends_with("contributor-free"))
}

/// Whether the service's free tier covers the model (`allowed`).
fn covers(service: &str, id: &str) -> bool {
    let rest = |prefix: &str| id.strip_prefix(prefix);
    match service {
        "zai" => ZAI.contains(&id),
        "openrouter" => id == "openrouter/openrouter/free" || rest("openrouter/").is_some_and(free_route),
        "cloudflare-ai" => rest("cloudflare-ai/@cf/").is_some_and(|m| made_of(m, "./:-")),
        "gemini" => {
            let low = id.to_ascii_lowercase();
            let model = low.strip_prefix("gemini/").map(|m| m.strip_prefix("models/").unwrap_or(m)).and_then(|m| m.strip_prefix("gemini-"));
            model.is_some_and(|m| m.contains("flash") && made_of(m, ".-")) && is_text_model_id(id)
        }
        "mistral" => rest("mistral/").is_some_and(|m| made_of(m, ".:-")),
        "nvidia-nim" => rest("nvidia-nim/").is_some_and(|m| made_of(m, "./:-")),
        "opencode-go" => contributor_free(id),
        "fc-zhipu" => {
            let low = id.to_ascii_lowercase();
            low.strip_prefix("fc-zhipu/glm-").and_then(|m| m.strip_suffix("flash")).is_some_and(|m| m.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c)))
        }
        "fc-openrouter" => id == "fc-openrouter/openrouter/free" || rest("fc-openrouter/").is_some_and(free_route),
        "fc-cloudflare" => rest("fc-cloudflare/@cf/").is_some_and(|m| made_of(m, "./:-")),
        _ => false,
    }
}

fn service_of(id: &str) -> Option<&'static Service> {
    SERVICES.iter().find(|s| covers(s.id, id))
}

/// `coderFirst`.
fn coder_first(mut ids: Vec<&String>, max: usize) -> Vec<&String> {
    ids.sort_by_key(|id| {
        let low = id.to_ascii_lowercase();
        !["coder", "devstral", "codestral"].iter().any(|w| low.contains(w))
    });
    ids.truncate(max);
    ids
}

/// The models of a service to try, in order, from those its connection lists (`pick`).
fn picks(service: &str, listed: &[String]) -> Vec<String> {
    let covered = || listed.iter().filter(|m| covers(service, m)).collect::<Vec<_>>();
    let has_coder = |m: &&String| m.to_ascii_lowercase().contains("coder");
    let out: Vec<&String> = match service {
        "zai" => return ZAI.iter().filter(|m| listed.iter().any(|l| l == *m)).take(1).map(|m| (*m).to_string()).collect(),
        "openrouter" | "fc-openrouter" => {
            let router = if service == "openrouter" { "openrouter/openrouter/free" } else { "fc-openrouter/openrouter/free" };
            let (mut first, rest): (Vec<&String>, Vec<&String>) = covered().into_iter().partition(|m| *m == router);
            first.extend(coder_first(rest, 2));
            first
        }
        "cloudflare-ai" => covered().into_iter().filter(has_coder).take(1).collect(),
        "fc-cloudflare" => listed.iter().filter(|m| m.starts_with("fc-cloudflare/@cf/")).filter(has_coder).take(1).collect(),
        "gemini" => {
            let mut all = covered();
            all.sort_by_key(|id| {
                let low = id.to_ascii_lowercase();
                let plain = low.strip_prefix("gemini/models/").map_or_else(|| low.clone(), |m| format!("gemini/{m}"));
                let good = ["gemini/gemini-2.5-flash", "gemini/gemini-2.5-flash-lite"].iter().position(|g| *g == plain).unwrap_or(2);
                (good, low.contains("preview") || low.contains("exp"), low.contains("lite"))
            });
            all.truncate(2);
            all
        }
        "mistral" => coder_first(listed.iter().filter(|m| m.starts_with("mistral/")).collect(), 2),
        "nvidia-nim" => coder_first(listed.iter().filter(|m| m.starts_with("nvidia-nim/")).collect(), 2),
        "opencode-go" => covered().into_iter().take(1).collect(),
        "fc-zhipu" => {
            let mut all = covered();
            all.sort();
            all.reverse();
            all.truncate(1);
            all
        }
        _ => Vec::new(),
    };
    out.into_iter().cloned().collect()
}

/// `inboxModelAllowed`.
pub(super) fn inbox_model_allowed(id: &str, training_ok: bool, relay_ok: bool) -> bool {
    if !is_text_model_id(id) || ["sambanova/", "cohere/", "ollama-cloud/"].iter().any(|p| id.starts_with(p)) {
        return false;
    }
    if id.strip_prefix("ghostcli/").is_some_and(|m| made_of(m, "./:-")) {
        return relay_ok;
    }
    if let Some(s) = service_of(id) {
        return !s.trains || training_ok;
    }
    // A model of a free service's connection that is not one of its free models is never allowed (paid ids included).
    !SERVICES.iter().any(|s| s.id != "opencode-go" && id.split_once('/').is_some_and(|(c, _)| c == s.id)) && !contributor_free(id)
}

/// A model without its connection (`opencodeModelName`).
pub(super) fn model_name(id: &str) -> &str {
    ["opencode-go/", "openrouter/", "mistral/", "nvidia-nim/", "zai/"].iter().find_map(|p| id.strip_prefix(p)).unwrap_or(id)
}

/// `modelLabel`.
fn label(id: &str) -> String {
    let name = match service_of(id).map(|s| s.id) {
        Some("zai") => "Z.ai",
        Some("openrouter") => "OpenRouter",
        Some("cloudflare-ai") => "Cloudflare",
        Some("gemini") => "Gemini",
        Some("mistral") => "Mistral",
        Some("nvidia-nim") => "NVIDIA",
        Some("fc-zhipu") => "Z.ai (free cloud)",
        Some("fc-openrouter") => "OpenRouter (free cloud)",
        Some("fc-cloudflare") => "Cloudflare (free cloud)",
        Some("opencode-go") => "OpenCode Contributor",
        _ => "OpenCode Go",
    };
    format!("{name} · {}", model_name(id))
}

/// `opencodeFreeModel`: the first of `order` that is not cooling down; `first` before the order, `skip` never.
fn open_model(order: &[String], until: &[(String, f64)], first: Option<&str>, skip: &[String]) -> Option<String> {
    let free = |m: &str| !skip.iter().any(|s| s == m) && !until.iter().any(|(k, _)| k == m);
    first.filter(|m| free(m)).map(str::to_string).or_else(|| order.iter().find(|m| free(m)).cloned())
}

/// `opencodeModelOrder`.
fn paid_order(settings: &Value) -> Vec<String> {
    let set_or = |key: &str, default: &str| settings.get("opencode").and_then(|o| o.get(key)).and_then(Value::as_str).filter(|m| !m.is_empty()).unwrap_or(default).to_string();
    let mut out: Vec<String> = Vec::new();
    for m in [set_or("small", SMALL), set_or("strong", STRONG)].into_iter().chain(FALLBACKS.iter().map(|m| (*m).to_string())) {
        if !out.contains(&m) {
            out.push(m);
        }
    }
    out
}

/// The models still cooling down after a limit.
fn cooldowns(st: &State, now: f64) -> Vec<(String, f64)> {
    match st.member("opencode").and_then(|o| o.get("modelUntil")) {
        Some(Value::Obj(m)) => m.iter().filter_map(|(k, v)| v.as_f64().filter(|u| *u > now).map(|u| (k.clone(), u))).collect(),
        _ => Vec::new(),
    }
}

/// `opencodeFamilyUntil`: when every model of the plan is cooling down, the earliest one's return.
pub(super) fn all_cooling_until(st: &State, settings: &Value, now: f64) -> Option<f64> {
    let cool = cooldowns(st, now);
    let order = paid_order(settings);
    if open_model(&order, &cool, None, &[]).is_some() {
        return None;
    }
    order.iter().filter_map(|m| cool.iter().find(|(k, _)| k == m).map(|c| c.1)).reduce(f64::min)
}

/// Today's row of a service in the file's `free` member (`freeDay`).
fn free_day(st: &mut State, id: &str, now: f64, change: impl FnOnce(&mut Value)) {
    let mut all = st.member("free").cloned().unwrap_or(Value::Obj(Vec::new()));
    let date = crate::tasks::state::day(now);
    let mut row = all.get(id).cloned().unwrap_or(Value::Null);
    if word(&row, "date") != date {
        let until = number(&row, "until").filter(|u| *u > now);
        row = Value::Obj(vec![("date".into(), Value::Str(date)), ("used".into(), Value::number(0.0))]);
        if let Some(until) = until {
            set(&mut row, "until", Value::number(until));
        }
    } else if number(&row, "until").is_some_and(|u| u <= now) {
        unset(&mut row, "until");
    }
    change(&mut row);
    set(&mut all, id, row);
    st.set_member("free", all);
}

/// What an OpenCode Go run starts on.
pub(super) struct Choice {
    pub model: String,
    /// The models that may take over, in order.
    pub order: Vec<String>,
    /// The task may go to a service that may train.
    pub train_ok: bool,
}

/// Why no run starts now: the task waits until `retry_at`, or fails.
pub(super) enum Held {
    Wait { retry_at: f64, note: String },
    Fail(String),
}

impl TaskEngine {
    /// A service's own count of today's requests, read at most every half minute (`syncFreeUsage`).
    pub(super) fn sync_free_usage(&self, coder: &dyn Coder, id: &str) {
        let now = self.host.now();
        {
            let mut at = locked(&self.usage_at);
            if at.get(id).is_some_and(|t| now - t < USAGE_MS) {
                return;
            }
            at.insert(id.to_string(), now);
        }
        let Some((used, limit)) = coder.usage_of(id) else { return };
        let saved = self.change(|st| {
            free_day(st, id, now, |row| {
                set(row, "used", Value::number(used));
                set(row, "limit", Value::number(limit));
            });
            Ok(())
        });
        if let Err(e) = saved {
            eprintln!("[tasks] the count of {id} was not saved: {}", e.error);
        }
    }

    /// Whether a free service with a key could take a task (`opencodeFreeOpen`).
    pub(super) fn free_service_ready(&self, coder: &dyn Coder) -> bool {
        let settings = self.host.settings();
        !matches!(settings.get("opencode").and_then(|o| o.get("useFree")), Some(Value::Bool(false))) && SERVICES.iter().any(|s| s.id != "opencode-go" && coder.has_key(s.id))
    }

    /// `freeServiceModels`: what the connected services list now, without those stopped or at their day's limit.
    fn service_models(&self, coder: &dyn Coder, plan_listed: &[String], train_ok: bool) -> Result<Vec<String>, Refusal> {
        let settings = self.host.settings();
        if matches!(settings.get("opencode").and_then(|o| o.get("useFree")), Some(Value::Bool(false))) {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for s in SERVICES.iter().filter(|s| train_ok || !s.trains) {
            let listed = if s.id == "opencode-go" {
                plan_listed.to_vec()
            } else {
                if !coder.has_key(s.id) {
                    continue;
                }
                let listed = coder.models_of(s.id);
                self.sync_free_usage(coder, s.id);
                listed
            };
            let text: Vec<String> = listed.into_iter().filter(|m| is_text_model_id(m)).collect();
            out.extend(picks(s.id, &text));
        }
        let now = self.host.now();
        self.change(|st| {
            let free = st.member("free").cloned().unwrap_or(Value::Obj(Vec::new()));
            let today = crate::tasks::state::day(now);
            out.retain(|m| {
                let Some(s) = service_of(m) else { return false };
                let Some(row) = free.get(s.id) else { return true };
                let used = if word(row, "date") == today { number(row, "used").unwrap_or(0.0) } else { 0.0 };
                let limit = number(row, "limit").filter(|_| word(row, "date") == today).or(s.limit);
                number(row, "until").is_none_or(|u| u <= now) && limit.is_none_or(|l| used < l)
            });
            Ok(())
        })?;
        Ok(out)
    }

    /// Whether the task and its prompt may go to a service that may train (`sendChecks("opencode", …)`).
    fn training_ok(&self, task: &Value, prompt: &str) -> bool {
        let settings = self.host.settings();
        if matches!(settings.get("opencode").and_then(|o| o.get("freeTrainingOk")), Some(Value::Bool(false))) {
            return false;
        }
        let Value::Obj(members) = task else { return false };
        let mut seen = task_file::view(members);
        seen.size = task_size(&seen);
        let me = self.host.me();
        let added: Vec<String> = prompt.split('\n').map(|l| format!("+{l}")).collect();
        safe_for_training(&seen, &["S"]).is_ok() && scan_diff(&added.join("\n"), me.0.as_deref(), me.1.as_deref()).is_empty()
    }

    /// The model an OpenCode Go run starts on, and the ones that may take over; or why none starts.
    pub(super) fn choose_model(&self, coder: &dyn Coder, task: &Value, prompt: &str, cap: f64) -> Result<Result<Choice, Held>, Refusal> {
        let settings = self.host.settings();
        let now = self.host.now();
        let train_ok = self.training_ok(task, prompt);
        let size = match task {
            Value::Obj(members) => task_size(&task_file::view(members)),
            _ => String::new(),
        };
        let used = self.change(|st| Ok(st.used(Day::Opencode, now)))?;
        let cool = self.change(|st| Ok(cooldowns(st, now)))?;
        let paid_left = used < cap;
        let (model, order, free_first) = if let Some(pin) = pinned_model(task) {
            // The set model and nothing else: no free model first, no fallback after it.
            let offered = match service_of(pin) {
                Some(s) if s.id != "opencode-go" => coder.has_key(s.id) && coder.models_of(s.id).iter().any(|m| m == pin),
                _ => pin.starts_with("opencode-go/"),
            };
            if !offered {
                return Ok(Err(Held::Fail(pinned_reason(pin, "OpenCode Go לא מציע אותו", "OpenCode Go does not offer it"))));
            }
            if let Some((_, back)) = cool.iter().find(|(m, _)| m == pin) {
                let at = crate::tasks::schedule::iso(*back);
                return Ok(Err(Held::Wait { retry_at: *back, note: pinned_reason(pin, &format!("מחכים לו עד {at}"), &format!("it waits for it until {at}")) }));
            }
            let free = if is_free(pin) || service_of(pin).is_some() { vec![pin.to_string()] } else { Vec::new() };
            (pin.to_string(), vec![pin.to_string()], free)
        } else {
            let listed = coder.models();
            // The free services take small tasks (a coding agent burns many requests); larger ones once the paid day is used up.
            let mut free_first = if size == "S" || !paid_left { self.service_models(coder, &listed, train_ok)? } else { Vec::new() };
            if !matches!(settings.get("opencode").and_then(|o| o.get("useFree")), Some(Value::Bool(false))) {
                free_first.extend(listed.iter().filter(|m| is_free(m)).cloned());
            }
            let mut order = free_first.clone();
            if paid_left {
                order.extend(paid_order(&settings));
            }
            let wanted = model_for(&settings, word(task, "model"), &size);
            let model = open_model(&free_first, &cool, None, &[]).or_else(|| open_model(&order, &cool, Some(&wanted), &[])).unwrap_or(wanted);
            (model, order, free_first)
        };
        if !paid_left && open_model(&free_first, &cool, None, &[]).is_none() {
            let back = free_first.iter().filter_map(|m| cool.iter().find(|(k, _)| k == m).map(|c| c.1)).reduce(f64::min);
            let midnight = ((now / 86_400_000.0).floor() + 1.0) * 86_400_000.0;
            let when = back.map_or_else(|| " It runs again after midnight.".to_string(), |b| format!(" A free model opens again at {}.", crate::tasks::schedule::iso(b)));
            return Ok(Err(Held::Wait { retry_at: back.unwrap_or(midnight), note: format!("Today's limit of {cap} OpenCode Go tasks is reached, and no free model is open.{when}") }));
        }
        if !std::iter::once(&model).chain(&order).any(|m| inbox_model_allowed(m, train_ok, false)) {
            return Ok(Err(Held::Fail(format!("The task inbox may not use {model}."))));
        }
        Ok(Ok(Choice { model, order, train_ok }))
    }

    /// The attempts of one run through `coder.run`: a limit or a privacy stop hands the task to the next model.
    /// Answers what the last model said, that model, and whether no model is left to try now. `changed` says whether
    /// the work folder holds a change.
    pub(super) fn run_models(&self, coder: &dyn Coder, id: &str, mut ask: Value, choice: &Choice, changed: &dyn Fn() -> bool, stop: &AtomicBool) -> Result<(Result<String, String>, String, bool), Refusal> {
        let mut model = choice.model.clone();
        let mut tried: Vec<String> = Vec::new();
        loop {
            let service = service_of(&model);
            let said = if !inbox_model_allowed(&model, choice.train_ok, false) {
                Err(format!("The task inbox may not use {model}."))
            } else {
                // Every attempt counts toward the service's day, failed ones too.
                if let Some(s) = service {
                    let now = self.host.now();
                    self.change(|st| {
                        free_day(st, s.id, now, |row| {
                            let used = number(row, "used").unwrap_or(0.0);
                            set(row, "used", Value::number(used + 1.0));
                        });
                        Ok(())
                    })?;
                }
                set(&mut ask, "model", Value::text(&model));
                // A model that is not the plan's own is checked again by the app against the task.
                if service.is_some() {
                    set(&mut ask, "task", self.task(id)?);
                } else {
                    unset(&mut ask, "task");
                }
                match coder.run(&ask, stop) {
                    // A free model that ended without changing anything did not do the work.
                    Ok(text) if is_free(&model) && !stop.load(Ordering::SeqCst) && !changed() => {
                        let said = if text.trim().is_empty() { "it answered nothing" } else { "it answered, without changing anything" };
                        Err(format!("{} changed no files ({said}).", model_name(&model)))
                    }
                    other => other,
                }
            };
            let Err(error) = &said else { return Ok((said, model, false)) };
            let privacy = error.starts_with(PRIVACY_SKIP);
            let quota = is_quota_error(error);
            let plan_free = is_free(&model);
            if stop.load(Ordering::SeqCst) || (!privacy && !quota && !plan_free) {
                return Ok((said, model, false));
            }
            let pinned = self.task(id).is_ok_and(|t| pinned_model(&t).is_some());
            if !privacy && !quota && pinned {
                return Ok((said, model, false));
            }
            let now = self.host.now();
            tried.push(model.clone());
            let next = if privacy {
                let safe: Vec<String> = choice.order.iter().filter(|m| training_risk(m).is_none()).cloned().collect();
                let cool = self.change(|st| Ok(cooldowns(st, now)))?;
                let Some(next) = open_model(&safe, &cool, None, &tried) else { return Ok((said, model, false)) };
                next
            } else {
                let lower = error.to_lowercase();
                let pay = service.is_some() && (lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| w == "402") || ["payment required", "insufficient credits", "insufficient balance", "negative balance"].iter().any(|w| lower.contains(w)));
                let wait = if pay {
                    Some(((now / 86_400_000.0).floor() + 1.0) * 86_400_000.0 - now)
                } else if quota {
                    retry_after_ms(&[], error, now)
                } else {
                    Some(FAILED_MS)
                };
                let until = now + wait.filter(|w| *w > 0.0).unwrap_or(LIMIT_MS);
                self.change(|st| {
                    st.used(Day::Opencode, now);
                    let mut blocked = st.member("opencode").and_then(|o| o.get("modelUntil")).cloned().unwrap_or(Value::Obj(Vec::new()));
                    set(&mut blocked, &model, Value::number(until));
                    // A service that answers 402 or 429 cools down as a whole.
                    if let Some(s) = service.filter(|_| pay || quota) {
                        free_day(st, s.id, now, |row| set(row, "until", Value::number(until)));
                        for m in choice.order.iter().filter(|m| service_of(m).is_some_and(|o| o.id == s.id)) {
                            set(&mut blocked, m, Value::number(until));
                        }
                    }
                    let mut day = st.member("opencode").cloned().unwrap_or(Value::Obj(Vec::new()));
                    set(&mut day, "modelUntil", blocked);
                    st.set_member("opencode", day);
                    Ok(())
                })?;
                // At most one paid retry after the free ones.
                let paid_tried = tried.iter().filter(|m| !is_free(m)).count();
                let cool = self.change(|st| Ok(cooldowns(st, now)))?;
                let next = (paid_tried < 2).then(|| open_model(&choice.order, &cool, None, &tried)).flatten();
                let Some(next) = next else { return Ok((said, model, paid_tried < 2 && plan_free)) };
                next
            };
            self.change(|st| {
                if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                    set(t, "modelUsed", Value::Str(label(&next)));
                    set(t, "modelFallback", Value::Str(format!("{} → {}", model_name(&model), model_name(&next))));
                    if training_risk(&next).is_some() {
                        set(t, "mayTrain", Value::Bool(true));
                    } else if yes(t, "mayTrain") {
                        unset(t, "mayTrain");
                    }
                }
                Ok(())
            })?;
            model = next;
        }
    }
}
