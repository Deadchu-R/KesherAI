//! The one policy that decides every browser and computer call (MC1.2), as a library: the same rules as
//! packages/core/src/control-policy.ts, which stays the one in use: change both together. Nothing calls it yet.
//! `tests/control_policy.rs` replays a fixture that the TypeScript writes (tools/identity/fixtures/control-policy.ts),
//! take-over rules ([`crate::takeover`]) included.
//!
//! Decided by code, never by the model's promise. The computer's own name and the time are given by the caller.

use kesher_base::date::iso;
use kesher_base::js::{self, js_space};

use crate::js_rules::{filled, Rule};
use crate::page_address::Address;
use crate::takeover;

/// How long an approval card waits before it counts as denied, ms.
pub const APPROVAL_MS: u64 = 5 * 60_000;

/// An enum with the TypeScript's words.
macro_rules! words {
    ($(#[$doc:meta])* $name:ident { $($variant:ident = $word:literal),* $(,)? }) => {
        $(#[$doc])*
        #[allow(missing_docs)]
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum $name { $($variant),* }

        impl $name {
            /// The TypeScript's word.
            pub fn as_str(self) -> &'static str {
                match self { $($name::$variant => $word),* }
            }

            /// The value of a word.
            pub fn from_word(word: &str) -> Option<$name> {
                match word { $($word => Some($name::$variant),)* _ => None }
            }
        }
    };
}

words!(
    /// How actions are approved.
    Mode { Manual = "manual", Auto = "auto", Skip = "skip" }
);
words!(
    /// Which family a tool belongs to.
    Family { Browser = "browser", Computer = "computer" }
);
words!(
    /// What a call does.
    Class { Read = "read", Act = "act", Navigate = "navigate", Eval = "eval" }
);
words!(
    /// The policy for JavaScript on pages.
    Scripts { Ask = "ask", Local = "local", Off = "off" }
);
words!(
    /// Why a site is sensitive.
    Sensitive { Bank = "bank", Payment = "payment", Email = "email", Account = "account", Government = "government", User = "user" }
);
words!(
    /// The engine's answer.
    Answer { Allow = "allow", Review = "review", Ask = "ask", Deny = "deny", Takeover = "takeover" }
);

/// The owner's settings.
#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    /// The chat's mode.
    pub mode: Mode,
    /// The helpers' mode (never skip).
    pub helper_mode: Mode,
    /// The owner's yes for Skip.
    pub skip_allowed: bool,
    /// The second yes, for acting without asking.
    pub skip_acts: bool,
    /// JavaScript on pages.
    pub scripts: Scripts,
    /// The user's own sensitive sites.
    pub sensitive: Vec<String>,
    /// Sites never acted on or read.
    pub blocked: Vec<String>,
    /// Whether helpers may use "Always".
    pub helper_always: bool,
}

/// One call, as the engine sees it. An empty string counts as absent where the TypeScript tests truthiness.
#[derive(Debug, Clone)]
pub struct Call<'a> {
    /// Browser or computer.
    pub kind: Family,
    /// The tool's name.
    pub tool: &'a str,
    /// What it does.
    pub action: Class,
    /// The site's host.
    pub site: Option<&'a str>,
    /// The page's address.
    pub url: Option<&'a str>,
    /// The app's process name.
    pub app: Option<&'a str>,
    /// The helper's name, when a helper asks.
    pub helper: Option<&'a str>,
    /// Whether a saved "Always" covers it.
    pub always: bool,
    /// The task's sites; empty: no gate yet.
    pub task_sites: &'a [String],
    /// The sites the user named.
    pub named_sites: &'a [String],
    /// The tool's own always-ask reason.
    pub must_ask: Option<&'a str>,
    /// The chat is in plan mode.
    pub plan: bool,
    /// What the call acts on.
    pub target: Option<&'a str>,
    /// The window title in front.
    pub window: Option<&'a str>,
    /// The keys.
    pub keys: Option<&'a str>,
    /// The typed text.
    pub text: Option<&'a str>,
    /// The call's own `action`.
    pub verb: Option<&'a str>,
}

/// The engine's answer with its reason.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decision {
    /// What happens.
    pub action: Answer,
    /// One sentence.
    pub reason: String,
    /// Short tags.
    pub why: Vec<&'static str>,
    /// The card must not offer "Always".
    pub no_always: bool,
    /// The sensitive list's reason.
    pub sensitive: Option<Sensitive>,
    /// Why the user takes over.
    pub takeover: Option<takeover::Kind>,
}

/// Built-in sensitive sites by kind: a host matches itself and its subdomains.
pub const SENSITIVE_HOSTS: [(Sensitive, &[&str]); 5] = [
    (
        Sensitive::Bank,
        &[
            "leumi.co.il", "bankhapoalim.co.il", "discountbank.co.il", "mizrahi-tefahot.co.il", "fibi.co.il", "bank-yahav.co.il",
            "mercantile.co.il", "pepper.co.il", "onezero.co.il", "max.co.il", "cal-online.co.il", "isracard.co.il",
            "chase.com", "wellsfargo.com", "bankofamerica.com", "citi.com", "hsbc.com", "barclays.co.uk", "santander.com",
            "revolut.com", "wise.com", "n26.com", "monzo.com", "capitalone.com", "usbank.com",
        ],
    ),
    (
        Sensitive::Payment,
        &[
            "paypal.com", "stripe.com", "pay.google.com", "payments.google.com", "venmo.com", "cash.app", "payboxapp.com",
            "bitpay.co.il", "coinbase.com", "binance.com", "kraken.com", "checkout.shopify.com", "klarna.com", "afterpay.com",
        ],
    ),
    (
        Sensitive::Email,
        &[
            "mail.google.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com", "mail.yahoo.com",
            "mail.proton.me", "proton.me", "mail.aol.com", "icloud.com", "gmx.com", "gmx.net", "zoho.com", "fastmail.com",
            "walla.co.il",
        ],
    ),
    (
        Sensitive::Account,
        &[
            "accounts.google.com", "myaccount.google.com", "account.microsoft.com", "login.microsoftonline.com",
            "login.live.com", "appleid.apple.com", "account.apple.com", "id.apple.com", "accountscenter.facebook.com",
        ],
    ),
    (Sensitive::Government, &["gov.il", "gov.uk", "gov", "mil", "europa.eu", "irs.gov", "btl.gov.il"]),
];

/// Host patterns that are sensitive whoever runs them.
static HOST_PATTERNS: [(Sensitive, Rule); 5] = [
    (Sensitive::Government, Rule::new(r"(^|\.)gov(\.[a-z]{2})?$|(^|\.)gob\.[a-z]{2}$|(^|\.)gouv\.[a-z]{2}$|(^|\.)mil$")),
    (Sensitive::Bank, Rule::new(r"(^|[.-])(online)?bank(ing)?([.-]|$)|banking")),
    (Sensitive::Email, Rule::new(r"^(webmail|mail|email|outlook)\.")),
    (Sensitive::Account, Rule::new(r"^(accounts?|login|signin|sso|auth|id)\.")),
    (Sensitive::Payment, Rule::new(r"^(pay|payments?|checkout|billing|wallet)\.")),
];

/// Address paths that are sensitive on any site.
static PATH_PATTERNS: [(Sensitive, Rule); 2] = [
    (Sensitive::Payment, Rule::new(r"/(checkout|payment|payments|billing|pay|purchase|buy)(/|$|\?)")),
    (Sensitive::Account, Rule::new(r"/(settings/(security|account|password|privacy|emails?|billing)|account/(security|settings|password)|security/?(settings)?|password|2fa|two-factor)(/|$|\?)")),
];

/// Lowercase host without "www." and without the port.
fn portless_host(host: &str) -> String {
    let lower = js::trim(host).to_lowercase();
    let h = lower.strip_prefix("www.").unwrap_or(&lower);
    let digits = h.len() - h.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    let cut = h[..h.len() - digits].strip_suffix(':').filter(|_| digits > 0);
    cut.unwrap_or(h).to_string()
}

/// The name the site lists compare: [`portless_host`] without the DNS root dot.
fn bare_host(host: &str) -> String {
    portless_host(js::trim(host).trim_end_matches('.')).trim_end_matches('.').to_string()
}

/// An entry written as an address, without its scheme.
fn without_scheme(entry: &str) -> &str {
    let named = |s: &str| s.starts_with(|c: char| c.is_ascii_alphabetic()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"+.-".contains(&b));
    entry.split_once("://").filter(|(scheme, _)| named(scheme)).map_or(entry, |(_, rest)| rest)
}

/// Whether a host is a list entry or one of its subdomains (`hostMatches`).
pub fn host_matches(host: &str, entry: &str) -> bool {
    let h = bare_host(host);
    let entry = js::trim(entry).to_lowercase();
    let name = without_scheme(&entry).split('/').next().unwrap_or("");
    let e = bare_host(name.strip_prefix("*.").unwrap_or(name));
    !e.is_empty() && (h == e || h.strip_suffix(&e).is_some_and(|rest| rest.ends_with('.')))
}

/// Whether a host is this computer. `own` is this computer's name.
pub fn is_local_site(host: Option<&str>, own: &str) -> bool {
    filled(host).is_some_and(|h| takeover::is_this_computer(&portless_host(h), own))
}

/// Why a site is sensitive, or none (`sensitiveKind`).
pub fn sensitive_kind(host: Option<&str>, url: Option<&str>, extra: &[String], own: &str) -> Option<Sensitive> {
    let host = filled(host).filter(|h| !is_local_site(Some(h), own))?;
    if extra.iter().any(|e| host_matches(host, e)) {
        return Some(Sensitive::User);
    }
    if let Some((kind, _)) = SENSITIVE_HOSTS.iter().find(|(_, list)| list.iter().any(|e| host_matches(host, e))) {
        return Some(*kind);
    }
    let h = bare_host(host);
    if let Some((kind, _)) = HOST_PATTERNS.iter().find(|(_, rule)| rule.guards(&h)) {
        return Some(*kind);
    }
    let path = Address::read(filled(url)?)?.path;
    PATH_PATTERNS.iter().find(|(_, rule)| rule.guards(&path)).map(|(kind, _)| *kind)
}

fn words_of(kind: Sensitive) -> &'static str {
    match kind {
        Sensitive::Bank => "a bank",
        Sensitive::Payment => "payments",
        Sensitive::Email => "email",
        Sensitive::Account => "account settings",
        Sensitive::Government => "a government service",
        Sensitive::User => "your sensitive list",
    }
}

const READ_TOOLS: [&str; 17] = [
    "browser_tabs", "browser_read", "browser_snapshot", "browser_screenshot", "browser_console", "browser_network",
    "browser_network_request", "browser_inspect", "browser_wait", "browser_find_visual",
    "computer_screenshot", "computer_tree", "computer_windows", "computer_cursor_position", "computer_zoom", "computer_wait",
    "computer_find",
];
const NAV_TOOLS: [&str; 5] = ["browser_open", "browser_navigate", "browser_back", "browser_forward", "browser_reload"];

/// What a tool's call does, by its name (`actionClassOf`). `has_url`: its input has a text `url`.
pub fn class_of(tool: &str, has_url: bool) -> Class {
    if tool == "browser_eval" {
        Class::Eval
    } else if NAV_TOOLS.contains(&tool) {
        Class::Navigate
    } else if READ_TOOLS.contains(&tool) {
        Class::Read
    } else if tool.starts_with("browser_") && has_url {
        Class::Navigate
    } else {
        Class::Act
    }
}

/// The family of a tool, or none when the gate does not cover it.
pub fn family_of(tool: &str) -> Option<Family> {
    if tool.starts_with("browser_") {
        Some(Family::Browser)
    } else {
        tool.starts_with("computer_").then_some(Family::Computer)
    }
}

/// The mode that applies to one call (`effectiveMode`).
pub fn effective_mode(s: &Settings, kind: Family, helper: bool) -> Mode {
    if helper {
        return if s.helper_mode == Mode::Auto { Mode::Auto } else { Mode::Manual };
    }
    match s.mode {
        Mode::Skip if !s.skip_allowed => Mode::Manual,
        Mode::Skip if kind == Family::Computer => Mode::Auto,
        mode => mode,
    }
}

fn decision(action: Answer, reason: impl Into<String>, why: &'static str, no_always: bool) -> Decision {
    Decision { action, reason: reason.into(), why: vec![why], no_always, sensitive: None, takeover: None }
}

fn takeover_of(c: &Call<'_>, own: &str) -> Option<takeover::Takeover> {
    if c.kind == Family::Computer {
        if matches!(c.tool, "computer_key" | "computer_hold_key") && takeover::is_move_keys(c.keys) {
            return None;
        }
        let step = takeover::DesktopStep { tool: c.tool, verb: c.verb, app: c.app, window: c.window, target: c.target, keys: c.keys, text: c.text };
        return takeover::classify_desktop(&step);
    }
    let site = filled(c.site).map(|s| format!("https://{s}/"));
    let url = filled(c.url).or(site.as_deref());
    takeover::classify(&takeover::Step { tool: c.tool, url, target: c.target }, own)
}

/// Decides one browser or computer call (`decideControl`). The same call, settings and name always give the same answer.
pub fn decide(c: &Call<'_>, s: &Settings, own: &str) -> Decision {
    let site = filled(c.site);
    let helper = filled(c.helper);
    let place = c.site.or(c.app).unwrap_or("this target");
    let helper_no_always = helper.is_some() && !s.helper_always;
    if let Some(site) = site.filter(|site| s.blocked.iter().any(|b| host_matches(site, b))) {
        return decision(Answer::Deny, format!("{site} is on the blocked list (Settings → Browser and computer): KesherAI never uses it."), "blocked", true);
    }
    if c.plan && c.action != Class::Read {
        return decision(Answer::Deny, "Plan mode: you may only read and look around. Put this step in your plan and finish with present_plan.", "plan", true);
    }
    if c.action == Class::Eval && s.scripts == Scripts::Off {
        return decision(Answer::Deny, "Running JavaScript on pages is turned off (Settings → Browser and computer → JavaScript).", "js", true);
    }
    // Sign-in, payment and a form's final button are the user's own step, in every mode and with every "Always".
    if let Some(t) = takeover_of(c, own) {
        return Decision { takeover: Some(t.kind), ..decision(Answer::Takeover, t.reason, "takeover", true) };
    }
    let sensitive = (c.kind == Family::Browser).then(|| sensitive_kind(c.site, c.url, &s.sensitive, own)).flatten();
    if let Some(kind) = sensitive {
        let reason = format!("{place} is {}, so every action there is asked, in every mode.", words_of(kind));
        return Decision { sensitive, ..decision(Answer::Ask, reason, "sensitive", true) };
    }
    if let Some(reason) = filled(c.must_ask) {
        return decision(Answer::Ask, reason, "always-ask", true);
    }
    if c.action == Class::Eval && (s.scripts == Scripts::Ask || !is_local_site(c.site, own)) {
        return decision(Answer::Ask, format!("Runs JavaScript on {place}, so it is asked every time."), "js", true);
    }
    if c.action == Class::Read {
        return decision(Answer::Allow, "Only looks.", "read", helper_no_always);
    }
    // Opening a site the user named is what they asked for. Clicking and typing there still follow the mode.
    let opens = c.action == Class::Navigate && c.kind == Family::Browser && helper.is_none();
    if let Some(site) = site.filter(|site| opens && c.named_sites.iter().any(|t| host_matches(site, t))) {
        return decision(Answer::Allow, format!("You asked to open {site}."), "named", false);
    }
    let outside = site.filter(|site| c.kind == Family::Browser && !c.task_sites.is_empty() && !is_local_site(Some(site), own) && !c.task_sites.iter().any(|t| host_matches(site, t)));
    if let Some(site) = outside.filter(|_| !c.always) {
        let sites = c.task_sites.iter().take(3).map(String::as_str).collect::<Vec<_>>().join(", ");
        return decision(Answer::Ask, format!("{site} is outside this task's sites ({sites}), so leaving them is asked."), "origin", helper_no_always);
    }
    let mode = effective_mode(s, c.kind, helper.is_some());
    if c.always && !helper_no_always {
        return decision(Answer::Allow, format!("\"Always\" is on for {place}."), "always", false);
    }
    match mode {
        // Looking runs on Skip; acting needs the second yes.
        Mode::Skip if c.action == Class::Navigate || s.skip_acts => decision(Answer::Allow, "Skip mode: runs without asking.", "skip", false),
        Mode::Skip => decision(Answer::Ask, "Skip covers only looking and opening pages; clicks, typing and forms are still asked (Settings → Browser and computer → Skip also acts).", "skip-acts", false),
        Mode::Auto => decision(Answer::Review, "Auto mode: the local reviewer looks at it first.", "review", helper_no_always),
        Mode::Manual => {
            let reason = helper.map_or_else(|| "Manual mode: every action is asked.".to_string(), |h| format!("{h} asks before every action (Manual mode)."));
            decision(Answer::Ask, reason, "manual", helper_no_always)
        }
    }
}

/// The end of a match of `sitesInText`'s expression that starts at `at`: the host and where it ends.
fn site_at(m: &str, at: usize) -> Option<(&str, usize)> {
    let b = m.as_bytes();
    let run = |from: usize, ok: &dyn Fn(u8) -> bool| from + b[from..].iter().take_while(|x| ok(**x)).count();
    let delimiter = |end: usize| m[end..].chars().next().is_none_or(|c| js_space(c) || "/\"'),.!?".contains(c));
    let finish = |end: usize| {
        let digits = run((end + 1).min(b.len()), &|x| x.is_ascii_digit());
        let port = if b.get(end) == Some(&b':') && digits > end + 1 { digits } else { end };
        delimiter(port).then_some(port)
    };
    let scheme = ["https://", "http://"].iter().find(|s| b[at..].get(..s.len()).is_some_and(|p| p.eq_ignore_ascii_case(s.as_bytes()))).map(|s| at + s.len());
    for start in [scheme, Some(at)].into_iter().flatten() {
        // Each label is a whole run before a dot; the last part is the longest run of letters.
        let mut labels = Vec::new();
        let mut from = start;
        loop {
            let end = run(from, &|x| x.is_ascii_alphanumeric() || x == b'-');
            if end == from || b.get(end) != Some(&b'.') {
                break;
            }
            from = end + 1;
            labels.push(from);
        }
        for after in labels.into_iter().rev() {
            let end = run(after, &|x| x.is_ascii_alphabetic());
            if end - after >= 2 {
                if let Some(done) = finish(end) {
                    return Some((&m[start..end], done));
                }
            }
        }
        if b[start..].get(..9).is_some_and(|p| p.eq_ignore_ascii_case(b"localhost")) {
            if let Some(done) = finish(start + 9) {
                return Some((&m[start..start + 9], done));
            }
        }
    }
    None
}

const FILE_ENDINGS: [&str; 24] = ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "ts", "tsx", "js", "jsx", "json", "png", "jpg", "jpeg", "gif", "zip", "exe", "py", "cs", "cpp", "h"];
const PAGE_ENDINGS: [&str; 3] = ["htm", "html", "css"];

/// The task's sites from what the user wrote (`sitesInText`).
pub fn sites_in_text(messages: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    for m in messages {
        let b = m.as_bytes();
        let mut at = 0;
        while at < b.len() {
            let edge = (at > 0 && word(b[at - 1])) != word(b[at]);
            let Some((host, end)) = edge.then(|| site_at(m, at)).flatten() else {
                at += 1;
                continue;
            };
            at = end;
            let host = bare_host(host);
            // File names that look like domains are not sites.
            if host.rsplit_once('.').is_some_and(|(_, ending)| FILE_ENDINGS.iter().chain(&PAGE_ENDINGS).any(|e| *e == ending)) {
                continue;
            }
            if !out.contains(&host) {
                out.push(host);
            }
            // As the TypeScript: this message stops at the limit.
            if out.len() >= 20 {
                break;
            }
        }
    }
    out
}

/// One decision for the action log.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Entry {
    /// The chat.
    pub chat_id: Option<String>,
    /// The helper, or none for the chat itself.
    pub helper: Option<String>,
    /// `browser` or `computer`.
    pub kind: &'static str,
    /// The tool.
    pub tool: String,
    /// The site.
    pub site: Option<String>,
    /// The app.
    pub app: Option<String>,
    /// What it acted on.
    pub target: Option<String>,
    /// `allow`, `deny`, `expired` or `always`.
    pub decision: &'static str,
    /// Who decided.
    pub by: &'static str,
    /// Why.
    pub reason: Option<String>,
    /// What the owner changed on the card.
    pub edited: Option<String>,
}

/// Every decision of the last day, at most 500 (`ControlLog`).
#[derive(Debug, Default)]
pub struct Log {
    items: std::collections::VecDeque<(f64, Entry)>,
}

impl Log {
    /// Adds a decision made at `now`, ms.
    pub fn add(&mut self, mut entry: Entry, now: f64) {
        let cut = |s: &mut Option<String>, n: usize| {
            if let Some(s) = s {
                s.truncate(js::head(s, n).len());
            }
        };
        cut(&mut entry.target, 200);
        cut(&mut entry.reason, 300);
        self.items.push_back((now, entry));
        let day = now - 24.0 * 60.0 * 60_000.0;
        while self.items.len() > 500 || self.items.front().is_some_and(|(at, _)| *at < day) {
            self.items.pop_front();
        }
    }

    /// The newest `n` decisions (0: all), oldest first, each with its ISO time.
    pub fn last(&self, n: usize, chat_id: Option<&str>) -> Vec<(String, &Entry)> {
        let chat = filled(chat_id);
        let of: Vec<&(f64, Entry)> = self.items.iter().filter(|(_, e)| chat.is_none() || e.chat_id.as_deref() == chat).collect();
        let from = if n == 0 { 0 } else { of.len().saturating_sub(n) };
        of[from..].iter().map(|(at, e)| (iso(*at), e)).collect()
    }
}
