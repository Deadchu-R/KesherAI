//! The safety gate in front of every `browser_*` and `computer_*` tool of a chat (`control-gate.ts`): each call is
//! decided by the rules, the local reviewer (Auto mode) or the user on an approval card, and every decision goes to the
//! action log.

use kesher_base::date::iso;
use kesher_base::js::{self, js_space};

use super::handover::{self, Watch, Why, HUMAN_YIELD_REASON};
use super::reviewer::Meta;

use crate::agent::execute::{Gated, Permission};
use crate::agent::finish::Verdict;
use crate::control_policy::{self as policy, Answer, Call, Class, Decision, Entry, Family, Log, Settings};
use crate::json::Value;
use crate::page_address::Address;
use crate::privacy_small::is_card_label;

/// Where a call acts, as its tool knows it.
#[derive(Debug, Clone, Default)]
pub struct Target {
    /// The site's host.
    pub site: Option<String>,
    /// The page's address, or the address to open.
    pub url: Option<String>,
    /// The app's process name.
    pub app: Option<String>,
    /// Its window.
    pub window: Option<String>,
    /// What it acts on, e.g. `button "Send"`.
    pub target: Option<String>,
    /// The user already let this chat use the app.
    pub granted: bool,
    /// For typing: how many characters.
    pub typed_chars: Option<u64>,
    /// Typing into a password or code field: the tool itself refuses it.
    pub secret_field: bool,
    /// The take-over card's browser: `pane` when none.
    pub browser: Option<String>,
}

/// What one tool knows about its calls. A tool that knows nothing keeps the defaults.
pub trait Place {
    /// Where this call acts.
    fn target(&self, _input: &Value) -> Target {
        Target::default()
    }
    /// The tool's own always-ask reason.
    fn ask_first(&self, _input: &Value) -> Option<String> {
        None
    }
    /// Whether the person used the mouse or keyboard since the agent's last input.
    fn human_used(&self) -> bool {
        false
    }
    /// The person answered the card about that.
    fn human_resume(&self) {}
    /// The number of the monitor in front, with more than one.
    fn monitor(&self) -> Option<u32> {
        None
    }
    /// A picture of the target (PNG), for the card.
    fn crop(&self) -> Option<Vec<u8>> {
        None
    }
}

/// What the take-over card shows besides its question.
#[derive(Debug, Clone, PartialEq)]
pub struct HandOver {
    /// The site or app.
    pub site: String,
    /// `pane` or `chrome`.
    pub browser: String,
    /// Why.
    pub takeover: Why,
    /// The step left to the user.
    pub step: Option<String>,
    /// The app.
    pub app: Option<String>,
    /// The monitor.
    pub monitor: Option<u32>,
}

/// What the gate needs from the chat.
pub trait Chat {
    /// The owner's settings, read on every call.
    fn settings(&self) -> Settings;
    /// Milliseconds since 1970.
    fn now(&self) -> f64;
    /// The local reviewer's answer; none when there is no reviewer or it failed.
    fn review(&self, meta: &Meta) -> Option<Verdict>;
    /// Keeps the card's picture; its id.
    fn save_crop(&self, png: &[u8]) -> Option<String>;
    /// Shows the take-over card and waits. None: nobody can be asked (the step does not run either way).
    fn hand_over(&self, question: &str, card: &HandOver, watch: Option<Watch>) -> Option<String>;
}

/// What the loop knows about the call.
#[derive(Debug, Clone, Default)]
pub struct CallFacts {
    /// A saved "Always" covers it.
    pub always: bool,
    /// The user's last messages.
    pub asked: Vec<String>,
    /// The chat is in plan mode.
    pub plan: bool,
    /// The helper who asks.
    pub helper: Option<String>,
    /// The scope the card would remember (`site:…`).
    pub scope: Option<String>,
}

/// One chat's gate.
pub struct Session<'a> {
    /// The chat's id, for the action log.
    pub chat_id: &'a str,
    /// This computer's name.
    pub own: &'a str,
    /// The chat.
    pub chat: &'a dyn Chat,
    /// The action log.
    pub log: &'a mut Log,
    /// Sites the user approved in this chat.
    pub sites: &'a mut Vec<String>,
}

/// What the gate answers.
#[derive(Debug)]
pub enum Outcome {
    /// Runs.
    Allow {
        /// Why.
        reason: String,
        /// A line for the chat (the reviewer approved it).
        note: Option<String>,
    },
    /// Does not run.
    Deny {
        /// What the model reads.
        reason: String,
    },
    /// The user answers a card.
    Ask(Box<Card>),
}

impl Outcome {
    /// What the agent loop reads.
    pub fn gated(&self) -> Gated {
        match self {
            Outcome::Allow { note, .. } => Gated { verdict: Permission::Allow, note: note.clone(), no_always: false, control: None },
            Outcome::Deny { reason } => Gated { verdict: Permission::Deny(reason.clone()), note: None, no_always: false, control: None },
            Outcome::Ask(c) => Gated { verdict: Permission::Ask(c.reason.clone()), note: None, no_always: c.no_always, control: Some(c.control.clone()) },
        }
    }
}

/// An approval card, with what its answer and an edit of it need.
#[derive(Debug)]
pub struct Card {
    /// Why it is asked.
    pub reason: String,
    /// The card offers no "Always".
    pub no_always: bool,
    /// What the card shows.
    pub control: Value,
    /// The input field the owner may edit.
    pub edit_field: Option<&'static str>,
    entry: Entry,
    tool: String,
    kind: Family,
    site: Option<String>,
    app: Option<String>,
    url: Option<String>,
    sensitive: bool,
    task_sites: Vec<String>,
    named_sites: Vec<String>,
    plan: bool,
}

fn filled(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty())
}

/// The field each editable tool takes (`controlEditField`); it must already be text in the input.
pub fn edit_field(tool: &str, input: &Value) -> Option<&'static str> {
    let field = match tool {
        "browser_open" => "url",
        "browser_type" | "computer_type" | "computer_clipboard_write" => "text",
        "browser_press_key" => "key",
        "computer_set_value" => "value",
        "computer_key" => "keys",
        _ => return None,
    };
    input.get(field).and_then(Value::as_str).map(|_| field)
}

/// Short words for what a tool does.
pub fn verb_of(tool: &str) -> String {
    tool.strip_prefix("browser_").or_else(|| tool.strip_prefix("computer_")).unwrap_or(tool).replace('_', " ")
}

/// Approvals only the user may give (`userOnlyApproval`).
fn user_only(tool: &str, d: &Decision) -> bool {
    d.reason.to_ascii_lowercase().contains("always needs your approval") || tool == "computer_use_app" || d.why.iter().any(|w| ["sensitive", "always-ask", "js"].contains(w))
}

/// A target without its trailing `(ref …)`.
fn without_ref(target: &str) -> &str {
    let Some(body) = target.strip_suffix(')') else { return target };
    let from = body.rfind(')').map_or(0, |i| i + 1);
    body[from..].find("(ref ").map_or(target, |i| body[..from + i].trim_end_matches(js_space))
}

struct Facts<'a> {
    tool: &'a str,
    kind: Family,
    input: &'a Value,
    place: &'a Target,
    site: Option<&'a str>,
    app: Option<&'a str>,
}

impl Facts<'_> {
    /// The rules' view of this call (or of an edit of it).
    #[allow(clippy::too_many_arguments)]
    fn decide(&self, s: &Settings, own: &str, url: Option<&str>, always: bool, task_sites: &[String], named_sites: &[String], must_ask: Option<&str>, plan: bool, helper: Option<&str>) -> Decision {
        let text = |key: &str| self.input.get(key).and_then(Value::as_str);
        let computer = self.kind == Family::Computer;
        let call = Call {
            kind: self.kind,
            tool: self.tool,
            action: policy::class_of(self.tool, text("url").is_some()),
            site: self.site,
            url,
            app: self.app,
            helper,
            always,
            task_sites,
            named_sites,
            must_ask,
            plan,
            target: filled(&self.place.target),
            window: filled(&self.place.window),
            keys: text("keys"),
            text: text("text").filter(|_| computer),
            verb: text("action").filter(|_| computer),
        };
        policy::decide(&call, s, own)
    }
}

impl Session<'_> {
    fn note(&mut self, mut entry: Entry, decision: &'static str, by: &'static str, reason: &str) {
        entry.decision = decision;
        entry.by = by;
        entry.reason = Some(reason.to_string());
        self.log.add(entry, self.chat.now());
    }

    fn approve_site(&mut self, site: &str) {
        if !self.sites.iter().any(|x| policy::host_matches(site, x)) {
            self.sites.push(site.to_string());
        }
    }

    /// Decides one call of `tool`, or none when the gate does not cover that tool.
    pub fn gate(&mut self, tool: &str, place: &dyn Place, input: &Value, facts: &CallFacts) -> Option<Outcome> {
        let kind = policy::family_of(tool)?;
        let target = place.target(input);
        if target.secret_field {
            return Some(Outcome::Allow { reason: "Nothing is typed: the tool refuses password and code fields and asks the user to sign in.".to_string(), note: None });
        }
        let site = filled(&target.site).or_else(|| filled(&facts.scope).and_then(|s| s.strip_prefix("site:"))).filter(|s| !s.is_empty()).map(str::to_string);
        let app = filled(&target.app).map(str::to_string);
        let (site_of, app_of) = (site.as_deref(), app.as_deref());
        let settings = self.chat.settings();
        let action = policy::class_of(tool, input.get("url").and_then(Value::as_str).is_some());
        let named_sites = policy::sites_in_text(&facts.asked);
        let mut task_sites = named_sites.clone();
        for s in self.sites.iter() {
            if !task_sites.contains(s) {
                task_sites.push(s.clone());
            }
        }
        let must_ask = place.ask_first(input).filter(|a| !a.is_empty());
        let helper = filled(&facts.helper);
        let entry = Entry {
            chat_id: Some(self.chat_id.to_string()),
            helper: helper.map(str::to_string),
            kind: if kind == Family::Browser { "browser" } else { "computer" },
            tool: tool.to_string(),
            ..Entry::default()
        };
        // The person took the mouse or keyboard: this step does not run until they give the computer back.
        if kind == Family::Computer && action != Class::Read && place.human_used() {
            let label = app_of.unwrap_or("this computer");
            let card = HandOver { site: label.to_string(), browser: "pane".to_string(), takeover: Why::Human, step: None, app: app.clone(), monitor: None };
            let answer = self.chat.hand_over(&handover::question(Why::Human, label, None), &card, None);
            place.human_resume();
            let said = answer.as_deref().map_or_else(String::new, |a| format!(" ({a})"));
            self.note(entry, "deny", "policy", &format!("Take-over: {HUMAN_YIELD_REASON}{said}"));
            return Some(Outcome::Deny { reason: handover::result(Why::Human, HUMAN_YIELD_REASON, true, answer.as_deref()) });
        }
        let call = Facts { tool, kind, input, place: &target, site: site_of, app: app_of };
        let url = filled(&target.url);
        let always = facts.always || target.granted;
        let decided = call.decide(&settings, self.own, url, always, &task_sites, &named_sites, must_ask.as_deref(), facts.plan, helper);
        let entry = Entry { site: site.clone(), app: app.clone(), target: filled(&target.target).map(str::to_string), ..entry };
        match decided.action {
            Answer::Allow => {
                if action != Class::Read {
                    let by = match decided.why.first() {
                        Some(&"always") => "always",
                        Some(&"skip") => "skip",
                        _ => "policy",
                    };
                    self.note(entry, "allow", by, &decided.reason);
                }
                return Some(Outcome::Allow { reason: decided.reason, note: None });
            }
            Answer::Deny => {
                self.note(entry, "deny", "policy", &decided.reason);
                return Some(Outcome::Deny { reason: decided.reason });
            }
            _ => {}
        }
        if let Some(step_kind) = decided.takeover.filter(|_| decided.action == Answer::Takeover) {
            let why = Why::Step(step_kind);
            let desktop = kind == Family::Computer;
            let step = filled(&target.target).map(|t| js::head(without_ref(t), 160).to_string()).filter(|s| !s.is_empty());
            let from = if desktop { filled(&target.window) } else { url };
            let watch = from.map(|from| Watch::new(from, self.own, desktop, step_kind == crate::takeover::Kind::Submit));
            let monitor = desktop.then(|| place.monitor()).flatten().filter(|m| *m != 0);
            let card = HandOver {
                site: site_of.or(app_of).unwrap_or("").to_string(),
                browser: filled(&target.browser).unwrap_or("pane").to_string(),
                takeover: why,
                step,
                app: app.clone().filter(|_| desktop),
                monitor,
            };
            let answer = self.chat.hand_over(&handover::question(why, site_of.or(app_of).unwrap_or("this page"), monitor), &card, watch);
            let said = answer.as_deref().map_or_else(String::new, |a| format!(" ({a})"));
            self.note(entry, "deny", "policy", &format!("Take-over: {}{said}", decided.reason));
            return Some(Outcome::Deny { reason: handover::result(why, &decided.reason, desktop, answer.as_deref()) });
        }
        let mut reason = decided.reason.clone();
        if decided.action == Answer::Review {
            let meta = Meta {
                asked: facts.asked.clone(),
                helper: helper.map(str::to_string),
                kind,
                tool: tool.to_string(),
                target: filled(&target.target).map(str::to_string),
                site: site.clone(),
                app: app.clone(),
                typed_chars: target.typed_chars,
            };
            let verdict = self.chat.review(&meta);
            if let Some(v) = verdict.as_ref().filter(|v| v.allow) {
                let at = filled(&target.target).map_or_else(String::new, |t| format!(" {t}"));
                let on = site_of.map(|s| format!(" on {s}")).or_else(|| app_of.map(|a| format!(" in {a}"))).unwrap_or_default();
                let why = if v.reason.is_empty() { String::new() } else { format!(" ({})", v.reason) };
                let note = format!("✓ Approved by the local reviewer: {}{at}{on}{why}", verb_of(tool));
                self.note(entry, "allow", "reviewer", &v.reason);
                return Some(Outcome::Allow { reason: v.reason.clone(), note: Some(note) });
            }
            reason = verdict.map_or_else(
                || "No local model to review it, so you decide.".to_string(),
                |v| format!("The local reviewer left it to you: {}.", if v.reason.is_empty() { "unsure" } else { &v.reason }),
            );
        }
        let crop = place.crop().filter(|png| !png.is_empty()).and_then(|png| self.chat.save_crop(&png));
        // Only the chat's own actions may be edited; a helper's card is relayed from its own session.
        let edit = if helper.is_some() { None } else { edit_field(tool, input) };
        let mut control = vec![("kind", Value::text(entry.kind)), ("verb", Value::text(verb_of(tool)))];
        let mut add = |key: &'static str, value: Option<&str>| {
            if let Some(v) = value.filter(|v| !v.is_empty()) {
                control.push((key, Value::text(v)));
            }
        };
        add("site", site_of);
        add("app", app_of);
        add("window", filled(&target.window).map(|w| js::head(w, 120)));
        add("target", filled(&target.target).map(|t| js::head(t, 160)));
        add("crop", crop.as_deref());
        control.push(("why", Value::Arr(decided.why.iter().map(|w| Value::text(*w)).collect())));
        if let Some(kind) = decided.sensitive {
            control.push(("sensitive", Value::text(kind.as_str())));
        }
        control.push(("expiresAt", Value::text(iso(self.chat.now() + policy::APPROVAL_MS as f64))));
        if let Some(field) = edit {
            control.push(("editField", Value::text(field)));
        }
        // A payment-card field is refused by the tool after any answer, so the card says so up front.
        if is_card_label(filled(&target.target)) {
            control.push(("secret", Value::text("card")));
        }
        Some(Outcome::Ask(Box::new(Card {
            // "Always in this app" is computer_use_app's grant, never a whole computer tool.
            no_always: decided.no_always || (kind == Family::Computer && tool != "computer_use_app"),
            reason,
            control: Value::Obj(control.into_iter().map(|(k, v)| (k.to_string(), v)).collect()),
            edit_field: edit,
            entry,
            tool: tool.to_string(),
            kind,
            site,
            app,
            url: url.map(str::to_string),
            sensitive: decided.sensitive.is_some(),
            task_sites,
            named_sites,
            plan: facts.plan,
        })))
    }

    /// The card was answered (`allow`, `always`, `deny` or `expired`; `by` `user` or `timeout`).
    pub fn decided(&mut self, card: &Card, decision: &'static str, by: &'static str) {
        self.note(card.entry.clone(), decision, by, &card.reason);
        // A site the user let it act on joins the task's sites.
        if let Some(site) = card.site.as_deref().filter(|_| matches!(decision, "allow" | "always") && card.kind == Family::Browser && !card.sensitive) {
            self.approve_site(site);
        }
    }

    /// Checks the owner's edit with the same rules as the agent's own call (never as "Always"). `by_app`: a connected
    /// app answered. A card without an edit field refuses every edit. `Err`: why it does not run.
    pub fn recheck(&mut self, card: &Card, place: &dyn Place, edited: &Value, summary: &str, by_app: bool) -> Result<String, String> {
        let Some(field) = card.edit_field else { return Err("This action has no Edit answer.".to_string()) };
        let target = place.target(edited);
        let url = edited.get("url").and_then(Value::as_str).map(str::to_string).or_else(|| card.url.clone()).filter(|u| !u.is_empty());
        let site = target.site.clone().or_else(|| match url.as_deref() {
            Some(url) if field == "url" => Address::read(url).map(|a| a.host).filter(|h| !h.is_empty()),
            _ => card.site.clone(),
        });
        let site = site.filter(|s| !s.is_empty());
        let must_ask = place.ask_first(edited).filter(|a| !a.is_empty());
        let call = Facts { tool: &card.tool, kind: card.kind, input: edited, place: &target, site: site.as_deref(), app: card.app.as_deref() };
        let settings = self.chat.settings();
        let again = call.decide(&settings, self.own, url.as_deref(), false, &card.task_sites, &card.named_sites, must_ask.as_deref(), card.plan, None);
        let mut entry = card.entry.clone();
        entry.site = site.clone().or(entry.site);
        entry.target = filled(&target.target).map(str::to_string).or(entry.target);
        entry.edited = Some(summary.to_string());
        let refused = match again.action {
            Answer::Deny => Some(again.reason.clone()),
            Answer::Takeover => Some(format!("{} Do this step yourself in the browser.", again.reason)),
            _ if again.sensitive.is_some() && !card.sensitive => Some("The edited action is on a sensitive site: deny this one and let the agent ask for it on its own card.".to_string()),
            _ if by_app && user_only(&card.tool, &again) => Some("The edited action is one only the user may allow, in KesherAI.".to_string()),
            _ => None,
        };
        if let Some(why) = refused {
            self.note(entry, "deny", "policy", &why);
            return Err(why);
        }
        let reason = if by_app { "Edited by a connected app you let answer cards, then allowed once." } else { "Edited by you, then allowed once." };
        self.note(entry, "allow", "user", reason);
        if let Some(site) = site.as_deref().filter(|_| !by_app && card.kind == Family::Browser && again.sensitive.is_none()) {
            self.approve_site(site);
        }
        Ok(reason.to_string())
    }
}
