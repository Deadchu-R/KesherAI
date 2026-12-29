//! The privacy guard's and business mode's decisions: `core/privacy-guard.ts`, `core/code-consent.ts`, the checks of
//! `core/routes/privacy.ts`, `core/routes/copilot.ts` (business) and the registry's refusal. Built on
//! [`crate::leak_guard`]; `tests/privacy_rules.rs` replays what the TypeScript refuses and hides. Library only:
//! nothing calls it.
//!
//! Where the input has a shape the TypeScript never sends (a message whose text is not a string, a saved folder answer
//! that is not `true` or `false`), the request is refused or the folder's code is held back.

use std::path::{Component, Path, PathBuf};

use crate::json::Value;
use crate::leak_guard::{looks_fake_key, redact, Context, Hit, Kind};
use crate::privacy_small::{managed_policy, BusinessPolicy};
use kesher_base::js;

/// The start of every error the guard gives (the task inbox and the chat recognise it).
pub const PRIVACY_ERROR: &str = "Privacy guard:";

/// The model Copilot is in the chat.
const COPILOT_CHAT: &str = "copilot/m365-copilot";

/// A file route's refusal while business mode forbids ComfyUI.
pub const COMFY_ROUTE_REFUSAL: &str = "ComfyUI is turned off by business mode.";

/// A media tool's answer while business mode forbids ComfyUI.
pub const COMFY_TOOL_REFUSAL: &str = "ComfyUI is turned off by the organisation's business mode.";

const HIDDEN_NOTE: &str = "Some values in this conversation were hidden by KesherAI's privacy guard (shown as [key hidden], [password hidden], [email hidden], [home hidden] and the like). Never write these placeholders into a file; leave the lines that hold them as they are.";

/// Why a request must not be sent. The message starts with [`PRIVACY_ERROR`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blocked(pub String);

impl Blocked {
    /// `isPrivacySkip`: the task moves to a model that does not train.
    pub fn is_skip(&self) -> bool {
        self.0.strip_prefix(PRIVACY_ERROR).is_some_and(|rest| rest.starts_with(" skip"))
    }
}

/// `trainingRiskOf`: `"yes"` or `"may"` for a model whose service may train on what it is sent (shared
/// training-risk.ts: change them together).
pub fn training_risk(model_id: &str) -> Option<&'static str> {
    let (connection, model) = model_id.split_once('/').filter(|(c, _)| !c.is_empty())?;
    match connection {
        "nvidia-nim" | "fc-mistral" => Some("yes"),
        "opencode-go" => model.ends_with("contributor-free").then_some("yes"),
        "gemini" | "mistral" | "ghostcli" | "fc-openrouter" => Some("may"),
        "openrouter" => {
            let free = model.strip_suffix(":free").is_some_and(|m| {
                let last = m.rsplit('/').next().unwrap_or_default();
                !last.is_empty() && last.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            });
            (free || model == "openrouter/free").then_some("may")
        }
        _ => None,
    }
}

/// `privacyModeOf`: anything unknown is the ask mode.
pub fn privacy_mode_of(v: Option<&Value>) -> &'static str {
    match v.and_then(Value::as_str) {
        Some("auto-hide") => "auto-hide",
        Some("block-training-providers") => "block-training-providers",
        _ => "ask",
    }
}

/// Whether a code folder's content may go to a training model: `(folder, model id, unattended)`.
pub type CodeConsent<'a> = dyn Fn(&str, &str, bool) -> bool + 'a;

/// What the guard is given (read by the host on every request).
pub struct Guard<'a> {
    /// The mode, as [`privacy_mode_of`] gives it.
    pub mode: &'a str,
    pub context: Context,
    /// `None`: not checked.
    pub code_may_train: Option<&'a CodeConsent<'a>>,
}

/// What a request would send, and how much was hidden.
#[derive(Debug, Clone, PartialEq)]
pub struct Guarded {
    pub messages: Vec<Value>,
    pub hidden: usize,
}

/// Each kind with its count, the most frequent first (ties: the first found).
fn summary(hits: &[Kind]) -> Vec<(Kind, usize)> {
    let mut counts: Vec<(Kind, usize)> = Vec::new();
    for &kind in hits {
        match counts.iter_mut().find(|(k, _)| *k == kind) {
            Some((_, n)) => *n += 1,
            None => counts.push((kind, 1)),
        }
    }
    counts.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    counts
}

fn describe(hits: &[Kind]) -> String {
    let label = |k: Kind| match k {
        Kind::PrivateKey => "private key",
        Kind::Key => "key or token",
        Kind::Password => "password",
        Kind::Email => "email address",
        Kind::Phone => "phone number",
        Kind::IdNumber => "ID number",
        Kind::Card => "card number",
        Kind::Path => "your user folder",
        Kind::User => "your computer user name",
        Kind::NeverSend => "an item on your never-send list",
    };
    summary(hits).iter().map(|(k, n)| format!("{n} {}", label(*k))).collect::<Vec<_>>().join(", ")
}

fn unchecked(e: impl std::fmt::Display) -> Blocked {
    Blocked(format!("{PRIVACY_ERROR} blocked. {e}."))
}

fn hide(text: &str, ctx: &Context) -> Result<(String, Vec<Hit>), Blocked> {
    redact(text, ctx).map_err(unchecked)
}

/// Hides hits in every string inside a tool call's arguments.
fn redact_args(v: &Value, ctx: &Context, found: &mut Vec<Kind>) -> Result<Value, Blocked> {
    Ok(match v {
        Value::Str(s) => {
            let (text, hits) = hide(s, ctx)?;
            found.extend(hits.iter().map(|h| h.kind));
            Value::Str(text)
        }
        Value::Arr(items) => Value::Arr(items.iter().map(|x| redact_args(x, ctx, found)).collect::<Result<_, _>>()?),
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, x)| Ok((k.clone(), redact_args(x, ctx, found)?))).collect::<Result<_, Blocked>>()?),
        other => other.clone(),
    })
}

fn set(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = value,
        None => members.push((key.to_string(), value)),
    }
}

impl Guard<'_> {
    /// `codeHeldBack`: the folder's content must stay away from this model's service.
    pub fn code_held_back(&self, model_id: &str, folder: Option<&str>, unattended: bool) -> bool {
        match (folder, self.code_may_train) {
            (Some(folder), Some(may)) => !may(folder, model_id, unattended),
            _ => false,
        }
    }

    /// `assertCodeMayGo`.
    pub fn assert_code_may_go(&self, model_id: &str, folder: Option<&str>, unattended: bool) -> Result<(), Blocked> {
        if !self.code_held_back(model_id, folder, unattended) {
            return Ok(());
        }
        let service = model_id.split('/').next().unwrap_or_default();
        Err(Blocked(if unattended {
            format!("{PRIVACY_ERROR} skip. The code of this folder may not go to {service}, which may train on it. The task goes to a model that does not train.")
        } else {
            format!("{PRIVACY_ERROR} blocked. {service} may train on what it is sent, and you did not allow it for this folder's code, so nothing was sent. Answer the question under the folder on the Code page, or choose a model that does not train. / {service} עשוי להתאמן על מה שנשלח אליו, ולא אישרת זאת לקוד של התיקייה הזו, ולכן לא נשלח דבר. אפשר לענות על השאלה ליד התיקייה בדף הקוד, או לבחור מודל שלא מתאמן.")
        }))
    }

    /// `guardMessages`: the messages to send to `model_id`, or why nothing is sent.
    pub fn messages(&self, model_id: &str, messages: &[Value], unattended: bool, code_folder: Option<&str>) -> Result<Guarded, Blocked> {
        if training_risk(model_id).is_none() {
            return Ok(Guarded { messages: messages.to_vec(), hidden: 0 });
        }
        self.assert_code_may_go(model_id, code_folder, unattended)?;
        let ctx = &self.context;
        let unreadable = || unchecked("a message could not be read, so it is not sent");
        let mut all: Vec<Kind> = Vec::new();
        let mut in_tools: Vec<Kind> = Vec::new();
        let mut out: Vec<Value> = Vec::with_capacity(messages.len());
        for message in messages {
            let Value::Obj(members) = message else { return Err(unreadable()) };
            let Some(content) = message.get("content").and_then(Value::as_str) else { return Err(unreadable()) };
            let (text, hits) = hide(content, ctx)?;
            let mut arg_hits = Vec::new();
            let tool_calls = match message.get("toolCalls") {
                None | Some(Value::Null) => None,
                Some(Value::Arr(calls)) => {
                    let mut hidden = Vec::with_capacity(calls.len());
                    for call in calls {
                        let Value::Obj(call_members) = call else { return Err(unreadable()) };
                        let mut call_members = call_members.clone();
                        if let Some(arguments) = call.get("arguments") {
                            let arguments = redact_args(arguments, ctx, &mut arg_hits)?;
                            set(&mut call_members, "arguments", arguments);
                        }
                        hidden.push(Value::Obj(call_members));
                    }
                    Some(Value::Arr(hidden))
                }
                Some(_) => return Err(unreadable()),
            };
            if message.get("role").and_then(Value::as_str) == Some("tool") {
                in_tools.extend(hits.iter().filter(|h| !(h.kind == Kind::Key && looks_fake_key(&content[h.start..h.end]))).map(|h| h.kind));
            }
            if hits.is_empty() && arg_hits.is_empty() {
                out.push(message.clone());
                continue;
            }
            all.extend(hits.iter().map(|h| h.kind));
            all.extend(arg_hits);
            let mut members = members.clone();
            set(&mut members, "content", Value::Str(text));
            if let Some(tool_calls) = tool_calls {
                set(&mut members, "toolCalls", tool_calls);
            }
            out.push(Value::Obj(members));
        }
        if all.is_empty() {
            return Ok(Guarded { messages: out, hidden: 0 });
        }
        let service = model_id.split('/').next().unwrap_or_default();
        if self.mode == "block-training-providers" {
            return Err(Blocked(format!("{PRIVACY_ERROR} blocked. This request holds {}, and {service} may train on what it is sent, so nothing was sent. Choose a local model or one that does not train, or change Settings › Privacy.", describe(&all))));
        }
        in_tools.retain(|k| !matches!(k, Kind::Path | Kind::User));
        if unattended && !in_tools.is_empty() {
            return Err(Blocked(format!("{PRIVACY_ERROR} skip. A file this run read holds {}; it is not sent to {service}, which may train on it. The task goes to a model that does not train.", describe(&in_tools))));
        }
        match out.iter_mut().find(|m| m.get("role").and_then(Value::as_str) == Some("system")) {
            Some(Value::Obj(members)) => {
                let content = members.iter().rev().find(|(k, _)| k == "content").and_then(|(_, v)| v.as_str()).unwrap_or_default();
                let content = format!("{content}\n\n{HIDDEN_NOTE}");
                set(members, "content", Value::Str(content));
            }
            _ => out.insert(0, Value::Obj(vec![("role".to_string(), Value::text("system")), ("content".to_string(), Value::text(HIDDEN_NOTE))])),
        }
        Ok(Guarded { messages: out, hidden: all.len() })
    }

    /// `checkText`: the chat's question before sending, as the route answers it.
    pub fn check_text(&self, model_id: &str, text: &str) -> Result<Value, Blocked> {
        let risk = training_risk(model_id);
        let (found, hidden) = match risk {
            None => (Vec::new(), text.to_string()),
            Some(_) => {
                let (hidden, hits) = hide(text, &self.context)?;
                (summary(&hits.iter().map(|h| h.kind).collect::<Vec<_>>()), hidden)
            }
        };
        let found = found.into_iter().map(|(kind, count)| Value::Obj(vec![("kind".to_string(), Value::text(kind.name())), ("count".to_string(), Value::number(count as f64))])).collect();
        Ok(Value::Obj(vec![
            ("risk".to_string(), risk.map_or(Value::Null, Value::text)),
            ("mode".to_string(), Value::text(self.mode)),
            ("found".to_string(), Value::Arr(found)),
            ("hidden".to_string(), Value::Str(hidden)),
        ]))
    }
}

/// `path.resolve` against the working folder, by the letters alone.
fn resolved(folder: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for part in std::env::current_dir().unwrap_or_default().join(Path::new(folder)).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// `codeFolderKey`: what a folder's answer is saved under.
pub fn code_folder_key(folder: &str) -> String {
    let full = resolved(folder).to_string_lossy().into_owned();
    if cfg!(windows) {
        full.to_lowercase()
    } else {
        full
    }
}

fn at<'a>(value: &'a Value, path: &[&str]) -> Option<&'a Value> {
    path.iter().try_fold(value, |v, k| v.get(k))
}

fn is_true(value: &Value, path: &[&str]) -> bool {
    matches!(at(value, path), Some(Value::Bool(true)))
}

/// `codeFolderAnswer`: `None` while the folder was not asked about. A saved answer that is not `true` is a no.
pub fn code_folder_answer(settings: &Value, folder: &str) -> Option<bool> {
    at(settings, &["privacy", "codeFolders"])?.get(&code_folder_key(folder)).map(|v| matches!(v, Value::Bool(true)))
}

/// `codeMayTrain`: the folder's own answer, else the install-wide setting, else (unattended) the Task inbox's switch.
pub fn code_may_train(settings: &Value, folder: &str, model_id: &str, unattended: bool) -> bool {
    let answer = if folder.is_empty() { None } else { code_folder_answer(settings, folder) };
    answer.unwrap_or_else(|| {
        let inbox = if model_id.starts_with("gemini/") { "geminiCode" } else { "opencode" };
        is_true(settings, &["privacy", "codeToTraining"]) || (unattended && is_true(settings, &["taskInbox", inbox, "freeTrainingOk"]))
    })
}

/// The code-folder routes' folder: a text of at most 1,000 UTF-16 units, trimmed; empty is refused.
pub fn request_folder(v: Option<&str>) -> Result<&str, &'static str> {
    let folder = v.filter(|s| s.encode_utf16().count() <= 1000).map(js::trim).unwrap_or_default();
    if folder.is_empty() {
        Err("A folder is needed.")
    } else {
        Ok(folder)
    }
}

/// `PUT /api/privacy/code-folder`: the folder and the answer to save.
pub fn request_answer(body: &Value) -> Result<(&str, bool), &'static str> {
    match (request_folder(body.get("folder").and_then(Value::as_str)), body.get("allow")) {
        (Ok(folder), Some(Value::Bool(allow))) => Ok((folder, *allow)),
        _ => Err("A folder and allow (true or false) are needed."),
    }
}

/// `cleanNeverSend`: trimmed lines of 2–200 characters, no duplicates, at most 200.
pub fn clean_never_send(v: &Value) -> Vec<String> {
    let Value::Arr(items) = v else { return Vec::new() };
    let mut out: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in items.iter().filter_map(Value::as_str) {
        let t = js::trim(item);
        if (2..=200).contains(&t.encode_utf16().count()) && seen.insert(t.to_lowercase()) {
            out.push(t.to_string());
        }
        if out.len() >= 200 {
            break;
        }
    }
    out
}

/// `POST /api/privacy/check`: the model id and the text.
pub fn request_check(body: &Value) -> Result<(String, &str), &'static str> {
    let units: Vec<u16> = body.get("modelId").and_then(Value::as_str).unwrap_or_default().encode_utf16().take(300).collect();
    let model_id = String::from_utf16_lossy(&units);
    let text = body.get("text").and_then(Value::as_str).unwrap_or_default();
    if model_id.is_empty() || text.encode_utf16().count() > 400_000 {
        return Err("A model id and a text of at most 400,000 characters are needed.");
    }
    Ok((model_id, text))
}

/// The business policy in force and whether an administrator set it: `policy.json` of the data folder wins.
pub fn business_in_force(data_dir: &Path, settings: &BusinessPolicy) -> (BusinessPolicy, bool) {
    match managed_policy(data_dir) {
        Some(policy) => (policy, true),
        None => (settings.clone(), false),
    }
}

/// The registry's refusal of a model of a provider business mode does not allow.
pub fn provider_refusal(policy: &BusinessPolicy, provider_id: &str, name: &str) -> Option<String> {
    (!policy.allows(provider_id)).then(|| format!("{name} is turned off by your organisation's business mode."))
}

/// `PUT /api/business`: the settings' policy after the request, or the status and words of the refusal.
pub fn put_business(local: bool, managed: bool, settings: &BusinessPolicy, body: &Value) -> Result<BusinessPolicy, (u16, &'static str)> {
    if !local {
        return Err((403, "Business mode changes only on the computer that runs KesherAI."));
    }
    if managed {
        return Err((423, "Business mode is set by your organisation (policy.json) and cannot be changed here."));
    }
    let mut next = settings.clone();
    if let Some(Value::Bool(enabled)) = body.get("enabled") {
        next.enabled = *enabled;
    }
    if let Some(Value::Arr(items)) = body.get("allowed") {
        next.allowed = Vec::new();
        let id = |s: &&str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        for item in items.iter().filter_map(Value::as_str).filter(id) {
            if !next.allowed.iter().any(|a| a == item) {
                next.allowed.push(item.to_string());
            }
        }
    }
    Ok(next)
}

/// The chat model once business mode changed: it must be one that is still allowed.
pub fn chat_model_after(policy: &BusinessPolicy, chat: Option<&str>, copilot_connected: bool) -> Option<String> {
    let chat = chat?;
    if !policy.enabled || chat.is_empty() || policy.allows(chat.split('/').next().unwrap_or_default()) {
        return Some(chat.to_string());
    }
    (policy.allows("copilot") && copilot_connected).then(|| COPILOT_CHAT.to_string())
}
