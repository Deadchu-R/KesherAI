//! Business mode's policy file and the browser tools' locked fields: `core/business.ts` and `core/secret-fields.ts`.
//! Library only: nothing calls it.
//!
//! The patterns are the TypeScript's with JavaScript's meaning written out: `\s` without U+0085, `.` without line ends
//! and characters that take two UTF-16 units, and `/i` as ASCII case only (the text is lowered first). One difference:
//! a `policy.json` nested more than 128 deep is not read.

use std::path::Path;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::json::Value;
use kesher_base::js;

/// JavaScript's `\s`, inside a class.
const SPACE: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

/// Business mode: which connections may be used (`BusinessPolicy`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BusinessPolicy {
    pub enabled: bool,
    /// Provider ids that stay on.
    pub allowed: Vec<String>,
}

/// As `JSON.parse`: of a repeated member, the last.
fn member<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// `managedPolicy`: the administrator's `policy.json` of a data folder; `None` when there is no valid file.
pub fn managed_policy(data_dir: &Path) -> Option<BusinessPolicy> {
    let bytes = std::fs::read(data_dir.join("policy.json")).ok()?;
    let value = Value::parse(&String::from_utf8_lossy(&bytes))?;
    let business = member(&value, "business")?;
    let Some(Value::Bool(enabled)) = member(business, "enabled") else { return None };
    let id = |s: &&str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let allowed = match member(business, "allowed") {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).filter(id).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    Some(BusinessPolicy { enabled: *enabled, allowed })
}

impl BusinessPolicy {
    /// `policyCheck`: whether a provider may be used.
    pub fn allows(&self, provider_id: &str) -> bool {
        !self.enabled || self.allowed.iter().any(|a| a == provider_id)
    }
}

/// What kind of secret a field takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretFieldKind {
    Password,
    Otp,
    Card,
}

impl SecretFieldKind {
    /// The TypeScript's name.
    pub fn as_str(self) -> &'static str {
        match self {
            SecretFieldKind::Password => "password",
            SecretFieldKind::Otp => "otp",
            SecretFieldKind::Card => "card",
        }
    }
}

/// What the browser knows about a field (`FieldFacts`).
#[derive(Debug, Clone, Default)]
pub struct FieldFacts {
    /// Tag name, any case.
    pub tag: Option<String>,
    /// Attributes by lower-case name.
    pub attrs: Vec<(String, String)>,
    /// Its accessible name or label.
    pub label: Option<String>,
}

impl FieldFacts {
    /// An attribute, the last one of the name.
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().rev().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

struct Patterns {
    card_auto: RegexMatcher,
    password_auto: RegexMatcher,
    otp_auto: RegexMatcher,
    card: RegexMatcher,
    password: RegexMatcher,
    otp: RegexMatcher,
}

/// The patterns, compiled once. `~` in a source is JavaScript's `.`.
fn patterns() -> &'static Patterns {
    static PATTERNS: OnceLock<Patterns> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        let compile = |source: &str| {
            let dot = r"[^\n\r\x{2028}\x{2029}\x{10000}-\x{10FFFF}]";
            js::pattern(&source.replace('~', dot).replace("{SPACE}", SPACE), false)
        };
        let token = |names: &str| compile(&format!(r"(?:^|[{{SPACE}}])(?:{names})(?:[{{SPACE}}]|$)"));
        Patterns {
            card_auto: token("cc-(?:number|csc|exp|exp-month|exp-year)"),
            password_auto: token("current-password|new-password"),
            otp_auto: token("one-time-code"),
            card: compile(
                r"card~?(?:num|no{B}|number)|credit~?card|(?:^|[^a-z])cc~?(?:num|number)|cvv|cvc|cvn|{B}csc{B}|card~?(?:code|verification|security)|card~?exp|exp(?:iry|iration)?~?(?:date|month|year)|{B}mm[{SPACE}]*/[{SPACE}]*yy|מספר~?(?:ה)?כרטיס|כרטיס~?אשראי|תוקף~?(?:ה)?כרטיס|קוד~?(?:ה)?אבטחה|ספרות~?(?:ה)?אבטחה",
            ),
            password: compile(r"passw|passwd|(?:^|[^a-z])pwd(?:[^a-z]|$)|pass~?code|pass~?phrase|סיסמ"),
            otp: compile(r"one~?time~?(?:code|pass)|(?:^|[^a-z])otp(?:[^a-z]|$)|verification~?code|2fa|mfa~?code|קוד~?(?:חד~?פעמי|אימות)"),
        }
    })
}

/// A pattern with `/i`: it is written in lower case, so only the text's ASCII letters are lowered.
fn found_any_case(pattern: &RegexMatcher, text: &str) -> bool {
    js::found(pattern, &text.to_ascii_lowercase())
}

const FIELD_TAGS: [&str; 3] = ["input", "textarea", "select"];
const NOT_SECRET_TYPES: [&str; 10] = ["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden", "range", "color"];

/// `secretFieldOf`: whether a field takes a password, a one-time code or a payment-card value.
pub fn secret_field_of(f: &FieldFacts) -> Option<SecretFieldKind> {
    use SecretFieldKind::{Card, Otp, Password};
    let tag = f.tag.as_deref().map(str::to_lowercase).filter(|t| !t.is_empty());
    let editable = f.attr("contenteditable").is_some_and(|v| v.is_empty() || v.eq_ignore_ascii_case("true") || v.eq_ignore_ascii_case("plaintext-only"));
    let textbox = f.attr("role").unwrap_or_default().to_lowercase() == "textbox";
    if tag.as_deref().is_some_and(|t| !FIELD_TAGS.contains(&t)) && !editable && !textbox {
        return None;
    }
    let kind = f.attr("type").unwrap_or_default().to_lowercase();
    if tag.as_deref() == Some("input") && NOT_SECRET_TYPES.contains(&kind.as_str()) {
        return None;
    }
    if kind == "password" {
        return Some(Password);
    }
    let p = patterns();
    let auto = f.attr("autocomplete").unwrap_or_default().to_lowercase();
    for (pattern, secret) in [(&p.password_auto, Password), (&p.otp_auto, Otp), (&p.card_auto, Card)] {
        if js::found(pattern, &auto) {
            return Some(secret);
        }
    }
    let words = [f.attr("name"), f.attr("id"), f.attr("aria-label"), f.attr("placeholder"), f.attr("data-testid"), f.label.as_deref()];
    let words = words.into_iter().flatten().filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    if words.is_empty() {
        return None;
    }
    [(&p.card, Card), (&p.password, Password), (&p.otp, Otp)].into_iter().find(|(pattern, _)| found_any_case(pattern, &words)).map(|(_, secret)| secret)
}

/// The first `"…"` of a label, without a line break inside.
fn quoted(label: &str) -> Option<&str> {
    label.match_indices('"').find_map(|(at, _)| {
        let rest = &label[at + 1..];
        let end = rest.find(['"', '\n'])?;
        rest[end..].starts_with('"').then(|| &rest[..end])
    })
}

/// `isCardLabel`: whether a snapshot or read label names a payment-card field.
pub fn is_card_label(label: Option<&str>) -> bool {
    let Some(label) = label.filter(|l| !l.is_empty()) else { return false };
    found_any_case(&patterns().card, quoted(label).unwrap_or(label))
}

/// `secretFieldRefusal`: what the browser tools answer for a secret field; `write` or else reading.
pub fn secret_field_refusal(kind: SecretFieldKind, write: bool) -> String {
    let what = match kind {
        SecretFieldKind::Card => "a payment-card field (card number, CVV/CVC or expiry)",
        SecretFieldKind::Otp => "a one-time code field",
        SecretFieldKind::Password => "a password field",
    };
    let verb = if write { "types into, fills or changes" } else { "reads" };
    format!("Refused: this is {what}. KesherAI never {verb} password, code or card fields; ask the user to do it themselves.")
}

const MOVE_KEYS: [&str; 11] = ["Tab", "Escape", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"];

/// `keyAllowedInSecretField`: whether a key press neither writes nor reads a focused secret field.
pub fn key_allowed_in_secret_field(combo: &str) -> bool {
    let mut parts: Vec<&str> = combo.split('+').map(js::trim).filter(|p| !p.is_empty()).collect();
    let key = parts.pop().unwrap_or_default();
    parts.iter().all(|m| m.eq_ignore_ascii_case("shift")) && MOVE_KEYS.contains(&key)
}
