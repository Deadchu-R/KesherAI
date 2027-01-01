//! Long-term approvals and who may answer a card: `core/approval-grants.ts`, the deciding parts of
//! `core/hub-approvals.ts`, `askRisk` of `core/notify.ts` and the classifying parts of `core/approval-broker.ts`.
//! Library only: nothing calls it. Rules are the config's own objects, so members it does not read are kept.
//!
//! Stricter than the TypeScript in one place, as [`crate::approval_rules`]: a rule whose `until` is not an ISO date
//! counts as ended (it is dropped from the list and not shown as active).

use crate::agent_rules::{classify_command, classify_file_change, RiskLevel, RiskVerdict};
use crate::json::Value;
use crate::sessions_usage::iso_ms;
use kesher_base::js;

/// The guard's words for a command that always asks end so (`DANGER`).
const DANGER_END: &str = ", so it always needs your approval.";
/// A guest's action.
const GUEST: &str = "(a guest) asked for this";
/// delegate.ts `HELPER_RULE`.
const HELPER_RULE: &str = "helper:";
/// permissions.ts `POLICY_REASON`.
const POLICY_REASON: &str = "changes KesherAI's own safety rules";
/// The longest command start kept, in UTF-16 units.
const COMMAND_MAX: usize = 200;

/// The waiting request, as far as granting needs it.
#[derive(Debug, Clone, Copy)]
pub struct Request<'a> {
    pub name: &'a str,
    pub input: Option<&'a Value>,
    pub reason: &'a str,
    /// The browser's `site:<host>` scope.
    pub scope: Option<&'a str>,
    pub helper: bool,
    pub no_always: bool,
}

impl<'a> Request<'a> {
    /// Reads an `approval_request` event's (or the same shaped) object.
    pub fn read(value: &'a Value) -> Request<'a> {
        let text = |key: &str| value.get(key).and_then(Value::as_str);
        let truthy = |key: &str| !matches!(value.get(key), None | Some(Value::Null | Value::Bool(false)));
        Request {
            name: text("name").unwrap_or_default(),
            input: value.get("input"),
            reason: text("reason").unwrap_or_default(),
            scope: text("scope"),
            helper: truthy("helper"),
            no_always: truthy("noAlways"),
        }
    }
}

/// Tools whose calls are never granted for longer than once (`NEVER_GRANTED`).
fn never_granted(name: &str) -> bool {
    let name = name.strip_prefix(HELPER_RULE).unwrap_or(name);
    ["delete_", "remove_", "trash_", "uninstall_", "system_settings", "set_system", "computer_type_secret", "browser_fill_password", "pay_"].iter().any(|p| name.starts_with(p))
}

/// `alwaysAsks`: why no choice on this card may last past this one time.
pub fn always_asks(r: &Request<'_>) -> Option<&'static str> {
    // Wider than the TypeScript's `^This command .+,`: any reason that says it in these words.
    let dangerous = r.reason.starts_with("This command ") && r.reason.ends_with(DANGER_END);
    if r.no_always {
        Some("This step is always asked.")
    } else if dangerous {
        Some("Dangerous commands are always asked.")
    } else if r.reason.contains(GUEST) {
        Some("A guest's actions are always asked.")
    } else if never_granted(r.name) {
        Some("Deleting and system changes are always asked.")
    } else {
        None
    }
}

/// `folderOf`: the folder a path is in, `None` with a `..`.
fn folder_of(path: &str) -> Option<String> {
    let p = js::trim(path).replace('\\', "/");
    if p.is_empty() || p.split('/').any(|part| part == "..") {
        return None;
    }
    Some(match p.rfind('/') {
        None => ".".to_string(),
        Some(0) => "/".to_string(),
        Some(i) => p[..i].to_string(),
    })
}

/// `targetOf`: where a call acts, as a rule target.
pub fn target_of(tool: &str, input: Option<&Value>, scope: Option<&str>) -> Option<String> {
    if let Some(site) = scope.filter(|s| s.starts_with("site:") && s.len() > 5) {
        return Some(site.to_string());
    }
    let of = |key: &str| js::trim(input.and_then(|i| i.get(key)).and_then(Value::as_str).unwrap_or_default());
    if tool == "computer_use_app" && !of("app").is_empty() {
        return Some(format!("app:{}", head(&of("app").to_lowercase(), 80)));
    }
    let path = ["path", "file", "dest"].iter().map(|k| of(k)).find(|p| !p.is_empty())?;
    let writes = ["write_file", "edit_file", "multi_edit", "apply_patch", "create_file", "move_file", "copy_file", "download_file"];
    writes.contains(&tool).then(|| folder_of(path).map(|f| format!("folder:{f}"))).flatten()
}

/// `slice(0, units)` without half a character.
fn head(text: &str, units: usize) -> &str {
    let mut used = 0;
    for (at, c) in text.char_indices() {
        used += c.len_utf16();
        if used > units {
            return &text[..at];
        }
    }
    text
}

fn object(members: Vec<(&str, String)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), Value::text(v))).collect())
}

/// `grantFor`: the rule for a choice on a card, or `None` when nothing is kept. An unknown choice keeps nothing.
pub fn grant_for(r: &Request<'_>, choice: &str, chat: &str, now: u64, command: Option<&str>) -> Option<Value> {
    if !matches!(choice, "chat" | "hour" | "day" | "revoke") || always_asks(r).is_some() {
        return None;
    }
    let choice = if r.helper && choice == "revoke" { "chat" } else { choice };
    let target = target_of(r.name, r.input, r.scope);
    // A command grant is a start of the command asked about, as whole words, never another command.
    let asked = r.input.and_then(|i| i.get("command")).and_then(Value::as_str).map(|c| js::one_space(js::trim(c)));
    let mut command = command.map(|c| head(&js::one_space(js::trim(c)), COMMAND_MAX).to_string()).filter(|c| !c.is_empty());
    if let (Some(start), Some(asked)) = (&command, &asked) {
        if asked != start && !asked.starts_with(&format!("{start} ")) {
            command = Some(head(asked, COMMAND_MAX).to_string()).filter(|c| !c.is_empty());
        }
    }
    let site = r.scope.is_some_and(|s| s.starts_with("site:")) && r.name.starts_with("browser_");
    let tool = format!("{}{}", if r.helper { HELPER_RULE } else { "" }, if site { "browser_*" } else { r.name });
    let everywhere = choice == "revoke";
    let mut rule = vec![("tool", tool), ("scope", if everywhere { "everywhere" } else { "conversation" }.to_string())];
    if !everywhere {
        rule.push(("conversationId", chat.to_string()));
    }
    rule.push(("createdAt", iso(now)));
    let lasts = match choice {
        "hour" => Some(60),
        "day" => Some(24 * 60),
        _ => None,
    };
    rule.extend(lasts.map(|minutes| ("until", iso(now + minutes * 60_000))));
    rule.extend(target.map(|t| ("target", t)));
    rule.extend(command.map(|c| ("command", c)));
    Some(object(rule))
}

fn iso(ms: u64) -> String {
    crate::date::iso(ms as f64)
}

/// The end of a rule: `None` for no end, `Some(None)` for one that is not understood.
fn end_of(rule: &Value) -> Option<Option<f64>> {
    let until = rule.get("until").and_then(Value::as_str).filter(|u| !u.is_empty())?;
    Some(if until.len() == 10 { iso_ms(format!("{until}T00:00:00Z").as_bytes()) } else { iso_ms(until.as_bytes()) })
}

fn ended(rule: &Value, now: u64) -> bool {
    end_of(rule).is_some_and(|end| end.is_none_or(|end| end <= now as f64))
}

fn without_same(rules: &[Value], rule: &Value, keys: &[&str], now: u64) -> Vec<Value> {
    let mut out: Vec<Value> = rules.iter().filter(|old| !(keys.iter().all(|k| old.get(k) == rule.get(k)) || ended(old, now))).cloned().collect();
    out.push(rule.clone());
    out
}

/// `withGrant`: the rules after adding one; the same grant is replaced and ended rules are dropped.
pub fn with_grant(rules: &[Value], rule: &Value, now: u64) -> Vec<Value> {
    without_same(rules, rule, &["tool", "scope", "conversationId", "modelId", "command", "target"], now)
}

/// An "Always" answer's and "Allow for a while"'s saving: a rule of the same tool, scope, chat, model and command is
/// replaced, whatever place it was limited to, and ended rules are dropped.
pub fn with_always(rules: &[Value], rule: &Value, now: u64) -> Vec<Value> {
    without_same(rules, rule, &["tool", "scope", "conversationId", "modelId", "command"], now)
}

/// The saved "Always" rules and grants (`config.permissions`).
pub trait SavedRules: Send + Sync {
    /// The rules as saved.
    fn list(&self) -> Vec<Value>;
    /// Reads, changes and saves the rules in one turn.
    ///
    /// # Errors
    /// Nothing was saved.
    fn change(&self, change: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String>;
}

/// `activeGrants`: the grants still in force, for the settings page.
pub fn active_grants(rules: &[Value], now: u64) -> Vec<Value> {
    rules
        .iter()
        .enumerate()
        .filter(|(_, rule)| !ended(rule, now))
        .map(|(index, rule)| {
            let helper = rule.get("tool").and_then(Value::as_str).is_some_and(|t| t.starts_with(HELPER_RULE));
            let mut entry = vec![("index".to_string(), Value::number(index as f64)), ("rule".to_string(), rule.clone()), ("kind".to_string(), Value::text(if helper { "helper" } else { "chat" }))];
            entry.extend(end_of(rule).flatten().map(|end| ("leftMs".to_string(), Value::number(end - now as f64))));
            Value::Obj(entry)
        })
        .collect()
}

/// `userOnlyApproval`: only the person may allow this card, never a connected app.
pub fn user_only(tool: &str, reason: &str, why: &[&str]) -> bool {
    reason.to_ascii_lowercase().contains("always needs your approval") || tool == "computer_use_app" || why.iter().any(|w| matches!(*w, "sensitive" | "always-ask" | "js"))
}

/// `askRisk`: whether the ask is high risk for a phone or watch.
pub fn high_risk_ask(ask: &Value) -> bool {
    let r = Request::read(ask);
    has_control(ask) || user_only(r.name, r.reason, &[])
}

fn has_control(step: &Value) -> bool {
    !matches!(step.get("control"), None | Some(Value::Null | Value::Bool(false)))
}

fn verdict(level: RiskLevel, blocked: bool, reason: impl Into<String>) -> RiskVerdict {
    RiskVerdict { level, blocked, reason: reason.into(), parts: Vec::new() }
}

/// `classifyApproval`: how risky the step on a card is.
pub fn classify_approval(step: &Value, force_high: bool) -> RiskVerdict {
    let r = Request::read(step);
    let input = |key: &str| r.input.and_then(|i| i.get(key)).and_then(Value::as_str);
    let folder = step.get("folder").and_then(Value::as_str);
    let mut v = match (r.name, input("command"), input("path")) {
        _ if has_control(step) => verdict(RiskLevel::High, false, "a browser or computer step"),
        ("run_command", Some(command), _) => classify_command(command, folder),
        ("write_file" | "edit_file", _, Some(path)) if r.reason.contains(POLICY_REASON) => verdict(RiskLevel::High, true, format!("{POLICY_REASON} ({path})")),
        ("write_file" | "edit_file", _, Some(path)) => classify_file_change(path),
        _ => verdict(RiskLevel::Medium, false, "a step that needs approval"),
    };
    if force_high {
        v.level = RiskLevel::High;
    }
    v
}

/// `remoteMayApprove`.
pub fn remote_may_approve(level: RiskLevel, blocked: bool) -> bool {
    level != RiskLevel::High && !blocked
}

/// `phoneApproveBlocked`: with the setting on, a yes from another device to a high-risk step is refused.
pub fn phone_approve_blocked(step: &Value, setting: bool, local: bool, decision: &str, force_high: bool) -> bool {
    if !setting || local || decision == "deny" {
        return false;
    }
    let v = classify_approval(step, force_high);
    !remote_may_approve(v.level, v.blocked)
}

/// `allowsForWhile`: never for a site's step or a dangerous command.
pub fn allows_for_while(request: &Value) -> bool {
    let r = Request::read(request);
    // Wider than the TypeScript's `^This command ...`: any reason with these words.
    r.scope.is_none_or(str::is_empty) && !r.reason.contains("so it always needs your approval")
}

/// `answerFromHub`'s saved part: the rules after "Allow for a while", or `None` when the answer counts once.
/// `decision` and the request are the caller's to answer.
pub fn hub_rules(request: &Value, rules: &[Value], decision: &str, minutes: Option<f64>, chat: &str, now: u64) -> Option<Vec<Value>> {
    let minutes = minutes.filter(|m| decision == "allow" && *m > 0.0)?;
    if !allows_for_while(request) {
        return None;
    }
    let r = Request::read(request);
    let minutes = (minutes.floor() as u64).clamp(1, 366 * 24 * 60);
    let tool = format!("{}{}", if r.helper { HELPER_RULE } else { "" }, r.name);
    let rule = object(vec![("tool", tool), ("scope", "conversation".to_string()), ("conversationId", chat.to_string()), ("createdAt", iso(now)), ("until", iso(now + minutes * 60_000))]);
    Some(without_same(rules, &rule, &["tool", "scope", "conversationId", "modelId", "command"], now))
}
