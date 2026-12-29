//! The take-over pause, as a library: the same rules as packages/core/src/takeover.ts (with `secretFieldKind` of
//! browser-signin.ts and `isCardLabel` of secret-fields.ts), which stay the ones in use: change both together. Nothing
//! calls it yet; [`crate::control_policy`] uses it, and its fixture covers it.
//!
//! Before an input is sent on a sign-in, payment or final-submit step, the user does that step themselves. The computer's
//! own name is given by the caller. A browser host that may read as another one ([`crate::page_address`]) also pauses.

use crate::js_rules::{filled, quoted, Rule};
use crate::page_address::Address;

static PASSWORD_FIELD: Rule = Rule::new(r#"(?:textbox|input|field|password){B}[^\n]{0,20}"[^"\n]*(?:password|passcode|passphrase|סיסמ)"#);
static PASSWORD_LABEL: Rule = Rule::new(r"^password{B}");
static CODE_FIELD: Rule = Rule::new(r#"(?:textbox|spinbutton|input|field){B}[^\n]{0,20}"[^"\n]*(?:one-time|verification code|security code|authentication code|2fa|6-digit|enter (?:the )?code|קוד אימות|קוד חד[- ]פעמי|קוד בן)"#);
static CARD_WORDS: Rule = Rule::new(r"card{D}?(?:num|no{B}|number)|credit{D}?card|(?:^|[^a-z])cc{D}?(?:num|number)|cvv|cvc|cvn|{B}csc{B}|card{D}?(?:code|verification|security)|card{D}?exp|exp(?:iry|iration)?{D}?(?:date|month|year)|{B}mm{S}*/{S}*yy|מספר{D}?(?:ה)?כרטיס|כרטיס{D}?אשראי|תוקף{D}?(?:ה)?כרטיס|קוד{D}?(?:ה)?אבטחה|ספרות{D}?(?:ה)?אבטחה");
static LOGIN_HOST: Rule = Rule::new(r"^(accounts?|login|signin|sso|auth|idp)\.");
static LOGIN_PATH: Rule = Rule::new(r"/(log-?in|logon|sign-?in|sign_in|signon|auth|authenticate|authorize|oauth2?|sso|session/new)(/|$|\.)");
static PAYMENT_HOST: Rule = Rule::new(r"^(pay|payments?|checkout|billing|wallet)\.|(^|\.)(paypal\.com|stripe\.com|checkout\.shopify\.com|klarna\.com|afterpay\.com|payboxapp\.com|bitpay\.co\.il)$");
static PAYMENT_PATH: Rule = Rule::new(r"/(checkout|payment|payments|billing|pay|purchase|place-?order|order/confirm)(/|$|\.)");
static BUTTON: Rule = Rule::new(r"^{S}*(button|input{S}*\(submit\)|input\[type=submit\]|submit|menuitem){B}");
static FINAL_WORDS: Rule = Rule::new(r"^{S}*(pay{B}|pay now|place (your )?order|complete (the )?(order|purchase|payment)|confirm( and pay| order| purchase| payment| delet[0-9a-z_]*)?{B}|buy( now)?{B}|purchase{B}|checkout{B}|check out{B}|submit( order| payment| form| application)?{B}|delete{B}|delete (account|forever|permanently)|remove account|close account|transfer{B}|send (money|payment)|שלם|לתשלום|תשלום|אישור (הזמנה|תשלום|רכישה)|בצע (הזמנה|תשלום)|השלם (הזמנה|רכישה)|קנה|רכוש|לרכישה|שלח טופס|הגש|מחק|מחיקה|אשר (ושלם|מחיקה|תשלום))");
static PRESSABLE: Rule = Rule::new(r#"^{S}*(button|splitbutton|menuitem|hyperlink){S}+""#);
static MOVE_KEYS: Rule = Rule::new(r"^(tab|shift\+tab|esc|escape|up|down|left|right|home|end|pageup|pagedown|page_up|page_down|alt\+tab)$");
static PRESS_KEYS: Rule = Rule::new(r"(^|\+){S}*((kp_)?enter|return|space)$");
static LOGIN_TITLE: Rule = Rule::new(r"(password|passcode|sign[ -]?in|log[ -]?in|2fa|two-factor|verification code|סיסמ|התחבר|כניסה לחשבון|קוד אימות)");
static SECRET_NAME: Rule = Rule::new(r"pass(word|code|phrase)|{B}pin{B}|{B}otp{B}|one{D}?time|2fa|סיסמ|קוד אימות");
static PAYMENT_TITLE: Rule = Rule::new(r"(bank|payment|checkout|credit card|paypal|wallet|billing|confirm (order|purchase|payment)|תשלום|כרטיס אשראי|בנק|אישור (הזמנה|תשלום|רכישה))");
static FINAL_TITLE: Rule = Rule::new(r"^{S}*(confirm{B}|delete{B}|remove{B}|uninstall{B}|erase{B}|buy{B}|purchase{B}|place (your )?order|complete (the )?(order|purchase)|transfer{B}|send (money|payment)|submit{B}|מחק|מחיק|הסר|אישור|אשר{B}|קנה|רכישה|העבר|שלח (כסף|תשלום)|הגש)");

/// Why a step is handed to the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A sign-in or a code.
    Login,
    /// A payment or a card.
    Payment,
    /// A form's final button.
    Submit,
}

impl Kind {
    /// The TypeScript's word.
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Login => "login",
            Kind::Payment => "payment",
            Kind::Submit => "submit",
        }
    }
}

/// The decision: why, and one sentence for the model and the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Takeover {
    /// Why.
    pub kind: Kind,
    /// The sentence.
    pub reason: String,
}

fn takeover(kind: Kind, reason: String) -> Option<Takeover> {
    Some(Takeover { kind, reason })
}

/// One browser step.
#[derive(Debug, Clone, Copy, Default)]
pub struct Step<'a> {
    /// The tool's name.
    pub tool: &'a str,
    /// The tab's address, or the address the step opens.
    pub url: Option<&'a str>,
    /// What it acts on, from the last read.
    pub target: Option<&'a str>,
}

/// One desktop-app step.
#[derive(Debug, Clone, Copy, Default)]
pub struct DesktopStep<'a> {
    /// The tool's name.
    pub tool: &'a str,
    /// The call's own `action`.
    pub verb: Option<&'a str>,
    /// The app.
    pub app: Option<&'a str>,
    /// The window title in front.
    pub window: Option<&'a str>,
    /// The control it acts on.
    pub target: Option<&'a str>,
    /// The key or shortcut.
    pub keys: Option<&'a str>,
    /// What is typed.
    pub text: Option<&'a str>,
}

/// Whether a host is this computer (a dev server). `own` is this computer's name.
pub fn is_this_computer(host: &str, own: &str) -> bool {
    let loopback = host.strip_prefix("127.").is_some_and(|rest| {
        let parts: Vec<&str> = rest.split('.').collect();
        parts.len() == 3 && parts.iter().all(|p| (1..=3).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
    });
    if matches!(host, "localhost" | "0.0.0.0" | "[::1]") || loopback || host.ends_with(".localhost") {
        return true;
    }
    let own = own.to_lowercase();
    host.ends_with(".local") && host == format!("{}.local", own.strip_suffix(".local").unwrap_or(&own))
}

/// Whether a label names a password or code field: a sign-in when it does.
fn secret_field(label: &str) -> bool {
    PASSWORD_FIELD.guards(label) || PASSWORD_LABEL.guards(label) || CODE_FIELD.guards(label)
}

fn card_label(label: &str) -> bool {
    !label.is_empty() && CARD_WORDS.guards(quoted(label).unwrap_or(label))
}

/// Whether a target label is a final submit, pay, confirm or delete button (`button "Place order" (ref e3)`).
pub fn is_final_button(target: Option<&str>) -> bool {
    filled(target).is_some_and(|t| BUTTON.guards(t) && filled(quoted(t)).is_some_and(|name| FINAL_WORDS.guards(name)))
}

/// Browser tools that send input to the page.
const INPUT_TOOLS: [&str; 8] = ["browser_click", "browser_click_at", "browser_type", "browser_press_key", "browser_select", "browser_upload", "browser_dialog", "browser_eval"];

/// The label without its `(ref …)` at the end.
fn without_ref(target: &str) -> &str {
    let Some(body) = target.strip_suffix(')') else { return target };
    let Some(at) = body.match_indices("(ref ").map(|(at, _)| at).find(|at| !body[at + 5..].contains(')')) else { return target };
    body[..at].trim_end_matches(kesher_base::js::js_space)
}

/// Whether a browser step must pause for the user, before any input is sent (`classifyTakeover`).
pub fn classify(step: &Step<'_>, own: &str) -> Option<Takeover> {
    if !INPUT_TOOLS.contains(&step.tool) {
        return None;
    }
    let address = Address::read(step.url.unwrap_or(""));
    let unclear = address.as_ref().is_some_and(Address::unclear_host);
    let (host, path) = address.map_or_else(Default::default, |a| (a.host, a.path));
    let host = host.strip_prefix("www.").unwrap_or(&host);
    if !host.is_empty() && is_this_computer(host, own) {
        return None;
    }
    let site = if host.is_empty() { "this page" } else { host };
    let target = step.target.unwrap_or("");
    if secret_field(target) {
        return takeover(Kind::Login, format!("{site}: this is a password or code field, so the user signs in themselves."));
    }
    if card_label(target) {
        return takeover(Kind::Payment, format!("{site}: this is a payment-card field, so the user fills it themselves."));
    }
    if unclear || (!host.is_empty() && (LOGIN_HOST.guards(host) || LOGIN_PATH.guards(&path))) {
        return takeover(Kind::Login, format!("{site} is a sign-in page, so the user signs in themselves."));
    }
    if !host.is_empty() && (PAYMENT_HOST.guards(host.trim_end_matches('.')) || PAYMENT_PATH.guards(&path)) {
        return takeover(Kind::Payment, format!("{site} is a payment or checkout page, so the user does this step themselves."));
    }
    if is_final_button(step.target) {
        return takeover(Kind::Submit, format!("{} is the final step of a form (pay, order, confirm, submit or delete), so the user presses it themselves.", without_ref(target)));
    }
    None
}

const DESKTOP_INPUT: [&str; 8] = ["computer_click", "computer_mouse", "computer_invoke", "computer_type", "computer_set_value", "computer_key", "computer_hold_key", "computer_batch"];
const DESKTOP_PRESS: [&str; 3] = ["computer_click", "computer_mouse", "computer_invoke"];
const NO_PRESS: [&str; 5] = ["focus", "expand", "collapse", "up", "middle_click"];

/// Whether keys only move around: never a take-over by themselves.
pub fn is_move_keys(keys: Option<&str>) -> bool {
    filled(keys).is_some_and(|k| MOVE_KEYS.permits(kesher_base::js::trim(k)))
}

/// Whether a window title looks like a sign-in or payment screen (`isSensitiveTitle`).
pub fn is_sensitive_title(title: Option<&str>) -> bool {
    filled(title).is_some_and(|t| LOGIN_TITLE.guards(t) || PAYMENT_TITLE.guards(t))
}

/// Whether a window title looks like a final-step dialog.
pub fn is_final_title(title: Option<&str>) -> bool {
    filled(title).is_some_and(|t| FINAL_TITLE.guards(t))
}

/// The pressable control's label as a button's, when it is one.
fn as_button(target: &str) -> Option<String> {
    if !PRESSABLE.permits(target) {
        return None;
    }
    let at = target.find('"')?;
    Some(format!("button \"{}", &target[at + 1..]))
}

/// The same check for a desktop app (`classifyDesktopTakeover`).
pub fn classify_desktop(step: &DesktopStep<'_>) -> Option<Takeover> {
    if !DESKTOP_INPUT.contains(&step.tool) {
        return None;
    }
    let presses = DESKTOP_PRESS.contains(&step.tool);
    if presses && NO_PRESS.contains(&step.verb.unwrap_or("")) {
        return None;
    }
    let app = filled(step.app).unwrap_or("this app");
    let window = step.window.unwrap_or("");
    let target = step.target.unwrap_or("");
    let button = as_button(target);
    if button.is_none() {
        let name = target.find('"').map_or("", |at| &target[at..]);
        if secret_field(target) || SECRET_NAME.guards(name) {
            return takeover(Kind::Login, format!("{app}: this is a password or code field, so the user signs in themselves."));
        }
        if card_label(target) {
            return takeover(Kind::Payment, format!("{app}: this is a payment-card field, so the user fills it themselves."));
        }
    }
    if presses && button.as_deref().is_some_and(|b| is_final_button(Some(b))) {
        return takeover(Kind::Submit, format!("{target} in {app} is the final step (pay, order, confirm, submit or delete), so the user presses it themselves."));
    }
    // A batch carries no control name per step, so a final-step window pauses the whole batch.
    if step.tool == "computer_batch" && is_final_title(step.window) {
        return takeover(Kind::Submit, format!("{app} (\"{window}\") is a final-step window (confirm, delete, buy, transfer or submit), and a batch cannot name the button it presses, so the user does this step themselves."));
    }
    // Enter or Space in a final-step window presses its button, the same as a click on it.
    let typed = step.text.unwrap_or("");
    let press_key = (matches!(step.tool, "computer_key" | "computer_hold_key") && PRESS_KEYS.guards(kesher_base::js::trim(step.keys.unwrap_or(""))))
        || (step.tool == "computer_type" && (typed.contains(['\r', '\n']) || (!typed.is_empty() && typed.bytes().all(|b| b == b' '))));
    if press_key && is_final_title(step.window) {
        return takeover(Kind::Submit, format!("{app} (\"{window}\") is a final-step window (confirm, delete, buy, transfer or submit) and this key presses its button, so the user does this step themselves."));
    }
    if !presses && !window.is_empty() {
        if LOGIN_TITLE.guards(window) {
            return takeover(Kind::Login, format!("{app} (\"{window}\") is a sign-in screen, so the user signs in themselves."));
        }
        if PAYMENT_TITLE.guards(window) {
            return takeover(Kind::Payment, format!("{app} (\"{window}\") is a payment screen, so the user does this step themselves."));
        }
    }
    None
}
