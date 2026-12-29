//! The model's browser tools (`browserTools` of `browser-bridge.ts` and `browser-cdp-tools.ts`): what they are, what an
//! approval card says, the site a saved "Always" covers, and the steps, with the sign-in hand-off around the page tools.

use std::cell::RefCell;
use std::collections::HashMap;

use super::bridge::{tab_id, tabs_of, Bridge, Tab};
use super::page::{Failed, Frame, Page, Place};
use super::{descriptions as d, num, obj, round, text, Abort};
use crate::browser_safety::{
    choose_browser, host_of, redact_url, resolve_sign_in, secret_field_kind, untrusted, upload_refusal, BrowserChoice, SignInCard, SignInDeps, SignInMarkers,
};
use crate::control::gate::Target;
use crate::js_coerce;
use crate::json::Value;
use crate::privacy_small::{is_card_label, secret_field_refusal, SecretFieldKind};
use kesher_base::js;

/// The files and pictures the tools need.
pub trait ToolHost {
    /// Keeps a picture or a recording as an asset; its id.
    fn save_asset(&self, data: &[u8], mime: &str) -> Option<String>;
    /// Whether a path is a file, and its size; `None` when there is nothing.
    fn stat(&self, path: &str) -> Option<(bool, u64)>;
    /// A recording as a GIF or WebM: the file, its type, and a note.
    fn encode_recording(&self, frames: &[Frame], webm: bool) -> Result<(Vec<u8>, String, Option<String>), String>;
}

/// What a call knows about its chat.
#[derive(Default)]
pub struct Context<'a> {
    /// The user's last message.
    pub last_user: Option<String>,
    /// Shows the "Sign in needed" card and waits for the answer; `None` when no one can answer.
    pub hand_over: Option<&'a dyn Fn(&SignInCard<'_>) -> String>,
    /// The chat's stop.
    pub abort: Option<Abort>,
}

/// One tool as the model sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct Spec {
    /// Its name.
    pub name: String,
    /// `read`, `write` or `exec`.
    pub risk: String,
    /// What it does.
    pub description: String,
    /// Its input.
    pub input_schema: Value,
}

/// What a step gives back.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Output {
    /// The text.
    pub output: String,
    /// Pictures: type and base64 data.
    pub images: Vec<(String, String)>,
    /// Assets the chat shows.
    pub asset_ids: Vec<String>,
}

impl Output {
    fn said(output: impl Into<String>) -> Output {
        Output { output: output.into(), ..Output::default() }
    }

    /// As the TypeScript's object.
    pub fn to_value(&self) -> Value {
        let mut out = vec![("output".to_string(), text(&self.output))];
        if !self.images.is_empty() {
            let images = self.images.iter().map(|(m, data)| obj([("mimeType", text(m)), ("data", text(data))])).collect();
            out.push(("images".into(), Value::Arr(images)));
        }
        if !self.asset_ids.is_empty() {
            out.push(("assetIds".into(), Value::Arr(self.asset_ids.iter().map(text).collect())));
        }
        Value::Obj(out)
    }
}

const PAGE_TOOLS: [&str; 11] = ["browser_read", "browser_open", "browser_click", "browser_type", "browser_snapshot", "browser_hover", "browser_select", "browser_press_key", "browser_click_at", "browser_wait", "browser_navigate"];

/// The tools asked about every time, in every mode, and why.
pub fn ask_first(tool: &str) -> Option<&'static str> {
    match tool {
        "browser_eval" => Some("Runs code inside the web page: it can read and change anything on the page, so it is asked every time."),
        "browser_upload" => Some("Sends a file from this computer to the web site, so it is asked every time."),
        "browser_download" => Some("Downloads a file to this computer, so it is asked every time."),
        _ => None,
    }
}

const TAB_ID: &str = r#""tabId":{"type":"number","description":"The tab's id from browser_tabs. Leave out for the tab in front."}"#;
const BROWSER: &str = r#""browser":{"type":"string","enum":["pane","chrome"],"description":"pane: KesherAI's own browser, which the user watches. chrome: the user's own browser, for sites where they are signed in. Leave out to use the user's setting."}"#;
const REF_ARG: &str = r#""ref":{"type":"string","description":"The element's ref from browser_snapshot, e.g. e12."}"#;
const ACT_REF: &str = r#""ref":{"type":"string","description":"e12 from browser_snapshot, or a number from browser_read."}"#;

/// The tools, or none when no browser is connected. `find_visual` is the vision tool, when a vision model is there.
pub fn specs(b: &Bridge, find_visual: Option<Spec>) -> Vec<Spec> {
    let (pane, extension) = b.connected();
    if !pane && !extension {
        return Vec::new();
    }
    let both = pane && extension;
    let cdp = pane || b.extension_cdp();
    let tab = if both { format!("{TAB_ID},{BROWSER}") } else { TAB_ID.to_string() };
    let spec = |name: &str, risk: &str, description: &str, props: &[&str], required: &str| {
        let props = props.iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join(",");
        let required = if required.is_empty() { String::new() } else { format!(r#","required":[{required}]"#) };
        let schema = format!(r#"{{"type":"object","properties":{{{props}}}{required}}}"#);
        Spec { name: name.into(), risk: risk.into(), description: description.into(), input_schema: Value::parse(&schema).unwrap_or(Value::Null) }
    };
    let when = |on: bool, s: &'static str| if on { s } else { "" };
    let mut out = vec![
        spec("browser_tabs", "read", if pane { d::TABS } else { d::TABS_PLAIN }, &[if both { BROWSER } else { "" }], ""),
        spec("browser_read", "write", d::READ, &[&tab], ""),
        spec("browser_screenshot", "write", if cdp { d::SCREENSHOT } else { d::SCREENSHOT_PLAIN }, &[&tab, when(cdp, r#""full":{"type":"boolean"},"ref":{"type":"string"}"#)], ""),
        spec("browser_open", "exec", d::OPEN, &[r#""url":{"type":"string"}"#, &tab], r#""url""#),
        spec("browser_click", "exec", if cdp { d::CLICK } else { d::CLICK_PLAIN }, &[ACT_REF, when(cdp, r#""double":{"type":"boolean"}"#), &tab], r#""ref""#),
        spec("browser_type", "exec", d::TYPE, &[ACT_REF, r#""text":{"type":"string"},"submit":{"type":"boolean"}"#, &tab], r#""ref","text""#),
    ];
    if cdp {
        out.extend([
            spec("browser_snapshot", "write", d::SNAPSHOT, &[&tab], ""),
            spec("browser_hover", "exec", d::HOVER, &[REF_ARG, &tab], r#""ref""#),
            spec("browser_select", "exec", d::SELECT, &[REF_ARG, r#""values":{"type":"array","items":{"type":"string"}}"#, &tab], r#""ref","values""#),
            spec("browser_scroll", "write", d::SCROLL, &[REF_ARG, r#""direction":{"type":"string","enum":["up","down","left","right"]},"screens":{"type":"number"}"#, &tab], ""),
            spec("browser_press_key", "exec", d::PRESS_KEY, &[r#""key":{"type":"string"}"#, &tab], r#""key""#),
            spec("browser_click_at", "exec", d::CLICK_AT, &[r#""x":{"type":"number"},"y":{"type":"number"}"#, &tab], r#""x","y""#),
            spec("browser_wait", "read", d::WAIT, &[r#""text":{"type":"string"},"gone":{"type":"string"},"ms":{"type":"number"},"timeoutMs":{"type":"number"}"#, &tab], ""),
            spec("browser_navigate", "exec", d::NAVIGATE, &[r#""action":{"type":"string","enum":["back","forward","reload","front"]}"#, &tab], r#""action""#),
            spec("browser_close_tab", "exec", d::CLOSE_TAB, &[&tab], ""),
            spec("browser_console", "write", d::CONSOLE, &[r#""errors":{"type":"boolean"},"clear":{"type":"boolean"},"last":{"type":"number"}"#, &tab], ""),
            spec("browser_network", "write", d::NETWORK, &[r#""filter":{"type":"string"},"failed":{"type":"boolean"},"last":{"type":"number"}"#, &tab], ""),
            spec("browser_network_request", "write", d::NETWORK_REQUEST, &[r#""id":{"type":"number"}"#, &tab], r#""id""#),
            spec("browser_dialog", "exec", d::DIALOG, &[r#""accept":{"type":"boolean"},"text":{"type":"string"}"#, &tab], r#""accept""#),
            spec("browser_eval", "exec", d::EVAL, &[r#""expression":{"type":"string"}"#, &tab], r#""expression""#),
            spec("browser_upload", "exec", d::UPLOAD, &[REF_ARG, r#""paths":{"type":"array","items":{"type":"string"}}"#, &tab], r#""ref","paths""#),
            spec("browser_inspect", "write", d::INSPECT, &[REF_ARG, r#""x":{"type":"number"},"y":{"type":"number"}"#, &tab], ""),
            spec("browser_emulate", "write", d::EMULATE, &[r#""device":{"type":"string","enum":["phone","desktop","reset"]},"scheme":{"type":"string","enum":["dark","light","auto"]}"#, &tab], ""),
            spec("browser_try_change", "exec", d::TRY_CHANGE, &[&tab], ""),
            spec("browser_record", "write", d::RECORD, &[r#""action":{"type":"string","enum":["start","stop"]},"format":{"type":"string","enum":["gif","webm"]}"#, &tab], r#""action""#),
        ]);
        out.extend(find_visual);
    }
    out
}

// The input, read as JavaScript reads it.

fn said(input: &Value, key: &str) -> String {
    input.get(key).map_or_else(|| "undefined".into(), js_coerce::string)
}

fn given(input: &Value, key: &str) -> Option<String> {
    input.get(key).filter(|v| !matches!(v, Value::Null)).map(js_coerce::string)
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|n| n != 0.0 && !n.is_nan()),
        Some(_) => true,
    }
}

fn some_text(input: &Value, key: &str) -> Option<String> {
    input.get(key).filter(|v| truthy(Some(v))).map(js_coerce::string)
}

fn number(input: &Value, key: &str) -> f64 {
    input.get(key).map_or(f64::NAN, js_coerce::number)
}

fn typed_number(input: &Value, key: &str) -> Option<f64> {
    match input.get(key) {
        Some(v @ Value::Num(_)) => v.as_f64(),
        _ => None,
    }
}

fn flag(input: &Value, key: &str) -> bool {
    input.get(key) == Some(&Value::Bool(true))
}

fn list(input: &Value, key: &str) -> Vec<String> {
    match input.get(key) {
        Some(Value::Arr(a)) => a.iter().map(js_coerce::string).collect(),
        other => vec![other.map_or_else(|| "undefined".into(), js_coerce::string)],
    }
}

/// The members of `input` with these names, in this order.
fn pick(input: &Value, keys: &[&str]) -> Vec<(String, Value)> {
    keys.iter().filter_map(|k| input.get(k).map(|v| (k.to_string(), v.clone()))).collect()
}

fn args(first: Vec<(&str, Value)>, input: &Value) -> Value {
    let mut out: Vec<(String, Value)> = first.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    out.extend(pick(input, &["tabId", "browser"]));
    Value::Obj(out)
}

fn is_cdp_ref(input: &Value) -> bool {
    let Some(Value::Str(s)) = input.get("ref") else { return false };
    js::trim(s).strip_prefix('e').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn via_cdp(b: &Bridge, input: &Value) -> bool {
    is_cdp_ref(input) && b.can_cdp(input)
}

fn label_key(b: &Bridge, input: &Value, tab: Option<i64>) -> String {
    format!("{}:{}", b.target(input), tab.map_or_else(|| "front".into(), |t| t.to_string()))
}

/// The ref and its words from a line of `browser_read`'s list.
fn element_line(line: &str) -> Option<(String, String)> {
    let rest = line.strip_prefix('[').unwrap_or(line);
    let word = |s: &str| s.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(s.len());
    let rest = rest.strip_prefix("ref=").unwrap_or(rest);
    let at = &rest[..word(rest)];
    let after = rest[at.len()..].strip_prefix(']').unwrap_or(&rest[at.len()..]).strip_prefix(':')?;
    let what = js::trim(after);
    (!at.is_empty() && !what.is_empty() && !what.contains('\n')).then(|| (at.to_string(), js::head(what, 120).to_string()))
}

/// Keeps what each ref is (for cards), then gives the page to the model as untrusted data.
fn page_text(b: &mut Bridge, r: &Value, input: &Value) -> String {
    let elements: Vec<String> = match r.get("elements") {
        Some(Value::Arr(a)) => a.iter().map(js_coerce::string).collect(),
        _ => Vec::new(),
    };
    let refs: Vec<(String, String)> = elements.iter().filter_map(|e| element_line(e)).collect();
    if input.get("tabId").is_none() {
        let key = label_key(b, input, None);
        b.labels.insert(key, refs.clone());
    }
    let key = label_key(b, input, tab_id(input));
    b.labels.insert(key, refs);
    let url = said(r, "url");
    let joined = elements.join("\n");
    let joined = if joined.is_empty() { "(none)".to_string() } else { joined };
    let body = format!("{}\n{url}\n\n{}\n\nElements you can use (ref: what it is):\n{joined}", said(r, "title"), said(r, "text"));
    untrusted(&host_of(&url).unwrap_or_else(|| url.clone()), &body, "a web page")
}

/// The page after an action: title, address and the snapshot, marked untrusted.
fn snapshot_text(page: &mut Page, note: &str) -> Result<String, Failed> {
    let (url, title) = page.whereabouts()?;
    let (tree, _) = page.snapshot(false)?;
    let dialog = page.dialog.as_ref().map(|(kind, message, _)| format!("\n\n(A {kind} pop-up is open: \"{}\". Answer it with browser_dialog.)", js::head(message, 300))).unwrap_or_default();
    let body = format!("{title}\n{url}\n\n{tree}{dialog}");
    let note = if note.is_empty() { String::new() } else { format!("{note}\n") };
    Ok(format!("{note}{}", untrusted(&host_of(&url).unwrap_or_else(|| url.clone()), &body, "a web page")))
}

fn source(page: &mut Page, what: &str) -> Result<String, Failed> {
    let (url, _) = page.whereabouts()?;
    Ok(format!("{what} of {}", host_of(&url).unwrap_or_else(|| "the page".into())))
}

/// What a ref is, from the last read or snapshot of that tab: `button "Send" (ref e3)`, or `element 7`.
fn label_of(b: &mut Bridge, input: &Value, abort: Option<&Abort>) -> String {
    let at = js::trim(&given(input, "ref").unwrap_or_default()).to_string();
    let label = if via_cdp(b, input) {
        let tab = b.cdp_tab_id(input, abort).ok();
        tab.and_then(|t| b.cdp_label(t, &at, b.target(input)))
    } else {
        let refs = b.labels.get(&label_key(b, input, tab_id(input))).or_else(|| b.labels.get(&label_key(b, input, None)));
        refs.and_then(|m| m.iter().rev().find(|(r, _)| *r == at)).map(|(_, l)| l.clone())
    };
    match label {
        Some(l) if !l.is_empty() => format!("{l} (ref {at})"),
        _ => format!("element {at}"),
    }
}

/// The label of the CDP tools' cards.
fn cdp_label_of(b: &mut Bridge, input: &Value, abort: Option<&Abort>) -> String {
    let at = given(input, "ref").unwrap_or_default();
    let tab = b.cdp_tab_id(input, abort).ok();
    match tab.and_then(|t| b.cdp_label(t, &at, b.target(input))) {
        Some(l) if !l.is_empty() => format!("{l} (ref {at})"),
        _ => format!("element {at}"),
    }
}

fn tabs(b: &mut Bridge, input: &Value, abort: Option<&Abort>) -> Result<Vec<Tab>, String> {
    Ok(tabs_of(&b.call("tabs", Value::Obj(pick(input, &["browser"])), abort)?))
}

fn chosen(list: &[Tab], tab: Option<i64>) -> Option<&Tab> {
    list.iter().find(|t| tab.map_or(t.active, |id| t.id == id))
}

fn tab_site(b: &mut Bridge, input: &Value, abort: Option<&Abort>) -> Result<Option<String>, String> {
    let list = tabs(b, input, abort)?;
    Ok(chosen(&list, tab_id(input)).and_then(|t| Bridge::site_of(&t.url)))
}

fn on_site(b: &mut Bridge, input: &Value, abort: Option<&Abort>) -> String {
    tab_site(b, input, abort).ok().flatten().map(|s| format!(" on {}", &s[5..])).unwrap_or_default()
}

/// Fills in the browser when the model did not say; `Err` when the user named one that is not there.
fn with_browser(b: &Bridge, input: &Value, ctx: &Context<'_>) -> Result<Value, String> {
    let (pane, extension) = b.connected();
    let Value::Obj(members) = input else { return Ok(input.clone()) };
    if !(pane && extension) || input.get("browser").is_some() {
        return Ok(input.clone());
    }
    match choose_browser(Some(&b.preferred), pane, extension, ctx.last_user.as_deref()) {
        BrowserChoice::Ask(ask) => Err(ask),
        BrowserChoice::Use(browser) => {
            let mut out = members.clone();
            out.push(("browser".into(), text(browser)));
            Ok(Value::Obj(out))
        }
    }
}

/// The card's words; `None` when the tool has none of its own.
pub fn preview(b: &mut Bridge, tool: &str, input: &Value, ctx: &Context<'_>) -> Option<String> {
    let i = with_browser(b, input, ctx).unwrap_or_else(|_| input.clone());
    let abort = ctx.abort.as_ref();
    let front = || given(&i, "tabId").unwrap_or_else(|| "in front".into());
    let at = || format!("({}, {})", js_number(round(number(&i, "x"))), js_number(round(number(&i, "y"))));
    // The words first (they may look at the tabs), then the site, in the TypeScript's order.
    let words = match tool {
        "browser_read" => format!("Read the page in tab {}", front()),
        "browser_screenshot" => {
            let what = if truthy(i.get("ref")) {
                label_of(b, &i, abort)
            } else if truthy(i.get("full")) {
                "the whole page".into()
            } else {
                format!("tab {}", front())
            };
            format!("Take a picture of {what}")
        }
        "browser_open" => return Some(format!("Open {} in {}", said(&i, "url"), if b.target(&i) == "pane" { "KesherAI's browser" } else { "your browser" })),
        "browser_click" => format!("{} {}", if truthy(i.get("double")) { "Double-click" } else { "Click" }, label_of(b, &i, abort)),
        "browser_type" => {
            let what = label_of(b, &i, abort);
            let site = on_site(b, &i, abort);
            let enter = if truthy(i.get("submit")) { " and press Enter" } else { "" };
            return Some(format!("Type \"{}\" into {what}{site}{enter}", js::head(&said(&i, "text"), 200)));
        }
        "browser_snapshot" => "Read the page".into(),
        "browser_hover" => format!("Hover over {}", cdp_label_of(b, &i, abort)),
        "browser_select" => {
            let values: Vec<String> = list(&i, "values").iter().map(|v| format!("\"{}\"", js::head(v, 80))).collect();
            format!("Choose {} in {}", values.join(", "), cdp_label_of(b, &i, abort))
        }
        "browser_scroll" => {
            let to = if truthy(i.get("ref")) { format!("to {}", cdp_label_of(b, &i, abort)) } else { given(&i, "direction").unwrap_or_else(|| "down".into()) };
            format!("Scroll {to}")
        }
        "browser_press_key" => format!("Press {}", js::head(&said(&i, "key"), 40)),
        "browser_click_at" => format!("Click at {}", at()),
        "browser_navigate" => match said(&i, "action").as_str() {
            "back" => "Go back".into(),
            "forward" => "Go forward".into(),
            "reload" => "Reload".into(),
            "front" => "Bring to the front".into(),
            _ => "Navigate".into(),
        },
        "browser_close_tab" => "Close the tab".into(),
        "browser_console" => "Read the console".into(),
        "browser_network" => "Read the network requests".into(),
        "browser_network_request" => format!("Read network request #{}", js_number(number(&i, "id"))),
        "browser_dialog" => {
            let press = if truthy(i.get("accept")) { "Press OK" } else { "Press Cancel" };
            let with = i.get("text").map(|t| format!(" with \"{}\"", js::head(&js_coerce::string(t), 80))).unwrap_or_default();
            format!("{press} on the page's pop-up{with}")
        }
        "browser_eval" => {
            let site = on_site(b, &i, abort);
            return Some(format!("Run this code in the page{site}:\n{}", js::head(&given(&i, "expression").unwrap_or_default(), 1500)));
        }
        "browser_upload" => {
            let paths = if matches!(i.get("paths"), Some(Value::Arr(_))) { list(&i, "paths") } else { Vec::new() };
            format!("Upload {} into {}", paths.join(", "), cdp_label_of(b, &i, abort))
        }
        "browser_inspect" => {
            let what = if truthy(i.get("ref")) { cdp_label_of(b, &i, abort) } else { format!("the element at {}", at()) };
            format!("Inspect {what}")
        }
        "browser_emulate" => {
            let device = some_text(&i, "device").map(|d| match d.as_str() {
                "phone" => "a 390 px phone".to_string(),
                "desktop" => "a desktop".into(),
                "reset" => "its own size".into(),
                _ => String::new(),
            });
            let scheme = some_text(&i, "scheme").map(|s| format!("{s} colors"));
            let both: Vec<String> = [device, scheme].into_iter().flatten().filter(|s| !s.is_empty()).collect();
            format!("Show the page as {}", if both.is_empty() { "it is".into() } else { both.join(", ") })
        }
        "browser_try_change" => "Reload and check the page at 390 px and on a desktop".into(),
        "browser_record" => format!("{} the tab", if said(&i, "action") == "stop" { "Stop recording" } else { "Record" }),
        _ => return None,
    };
    Some(format!("{words}{}", on_site(b, &i, abort)))
}

fn js_number(n: f64) -> String {
    if n.is_nan() {
        "NaN".into()
    } else {
        js_coerce::string(&num(n))
    }
}

/// The site a saved "Always" covers (`site:host`); `None` for a tool without one.
pub fn scope(b: &mut Bridge, tool: &str, input: &Value, ctx: &Context<'_>) -> Option<Result<Option<String>, String>> {
    if tool == "browser_tabs" {
        return None;
    }
    let i = with_browser(b, input, ctx).unwrap_or_else(|_| input.clone());
    Some(if tool == "browser_open" {
        Ok(Bridge::site_of(&given(&i, "url").unwrap_or_default()))
    } else {
        tab_site(b, &i, ctx.abort.as_ref())
    })
}

/// The tools of one chat.
pub struct Tools<H: ToolHost> {
    /// The files.
    pub host: H,
    /// Calls the gate let through without a card because they type into a password or code field: they never type.
    held: HashMap<String, &'static str>,
}

struct SignIn<'a, 'c> {
    b: RefCell<&'a mut Bridge>,
    input: &'a Value,
    ctx: &'a Context<'c>,
}

impl SignInDeps for SignIn<'_, '_> {
    fn markers(&self) -> Option<SignInMarkers> {
        let b = &mut **self.b.borrow_mut();
        if !b.can_cdp(self.input) {
            return None;
        }
        b.with_cdp(self.input, self.ctx.abort.as_ref(), |p, _| Ok(p.sign_in_markers())).ok().flatten()
    }

    fn reread(&self) -> Result<String, String> {
        let b = &mut **self.b.borrow_mut();
        let abort = self.ctx.abort.as_ref();
        if b.can_cdp(self.input) {
            return b.with_cdp(self.input, abort, |p, _| snapshot_text(p, "")).map_err(|e| e.message());
        }
        let r = b.call("read", args(Vec::new(), self.input), abort)?;
        Ok(page_text(b, &r, self.input))
    }

    fn url(&self) -> Option<String> {
        let list = tabs(&mut self.b.borrow_mut(), self.input, None).ok()?;
        chosen(&list, tab_id(self.input)).map(|t| t.url.clone())
    }

    fn hand_over(&self, card: &SignInCard<'_>) -> Option<String> {
        self.ctx.hand_over.map(|ask| ask(card))
    }
}

/// The browser's answer as the model reads it after the user gave the pane back.
fn gave_back(b: &mut Bridge, abort: Option<&Abort>) -> Output {
    let pane = obj([("browser", text("pane"))]);
    let list = tabs(b, &pane, abort).unwrap_or_default();
    let url = list.iter().find(|t| t.active).or_else(|| list.first()).map(|t| t.url.clone()).unwrap_or_default();
    let look = b.call("read", pane.clone(), abort).map(|r| page_text(b, &r, &pane)).unwrap_or_default();
    Output::said(format!("[KesherAI] The user took over and gave back: {url}\nYour last command did not run: look at the page below and go on from here.\n{look}"))
}

/// The address a step's page shows on a line of its own.
fn shown_url(output: &str) -> Option<&str> {
    let mut lines = output.split('\n').skip(1).peekable();
    while let Some(line) = lines.next() {
        let lower = line.to_ascii_lowercase();
        if (lower.starts_with("http://") || lower.starts_with("https://")) && !line.contains(char::is_whitespace) && lines.peek().is_some() {
            return Some(line);
        }
    }
    None
}

impl<H: ToolHost> Tools<H> {
    /// The tools over their files.
    pub fn new(host: H) -> Tools<H> {
        Tools { host, held: HashMap::new() }
    }

    /// Where a call acts, for the gate and its card. A field that takes a password or a code marks the call.
    pub fn place(&mut self, b: &mut Bridge, input0: &Value, ctx: &Context<'_>) -> Target {
        let input = with_browser(b, input0, ctx).unwrap_or_else(|_| input0.clone());
        let abort = ctx.abort.as_ref();
        let mut url = input.get("url").and_then(Value::as_str).map(str::to_string);
        if url.is_none() {
            let list = tabs(b, &input, abort).unwrap_or_default();
            url = chosen(&list, tab_id(&input)).map(|t| t.url.clone());
        }
        let url = url.filter(|u| !u.is_empty());
        let label = some_text(&input, "ref").map(|_| label_of(b, &input, abort));
        let typed = input.get("text").and_then(Value::as_str);
        let secret = typed.and_then(|_| secret_field_kind(label.as_deref()));
        match secret {
            Some(wall) => self.held.insert(input0.write(), wall),
            None => self.held.remove(&input0.write()),
        };
        Target {
            site: url.as_deref().and_then(host_of),
            url,
            target: label,
            browser: Some(b.target(&input).to_string()),
            secret_field: secret.is_some(),
            typed_chars: typed.map(|t| js::len(t) as u64),
            ..Target::default()
        }
    }

    /// The picture for the card: the element's own, or the area around a point. At most 1.5 MB.
    pub fn crop(&mut self, b: &mut Bridge, input0: &Value, ctx: &Context<'_>) -> Option<Vec<u8>> {
        let input = with_browser(b, input0, ctx).unwrap_or_else(|_| input0.clone());
        let at = some_text(&input, "ref");
        let shot = if at.is_some() && via_cdp(b, &input) {
            b.with_cdp(&input, ctx.abort.as_ref(), |p, _| p.screenshot(false, at.as_deref(), None))
        } else if at.is_none() && typed_number(&input, "x").is_some() && typed_number(&input, "y").is_some() && b.can_cdp(&input) {
            let area = [number(&input, "x") - 120.0, number(&input, "y") - 75.0, 240.0, 150.0];
            b.with_cdp(&input, ctx.abort.as_ref(), |p, _| p.screenshot(false, None, Some(area)))
        } else {
            return None;
        };
        shot.ok().map(|s| s.data).filter(|d| d.len() <= 3 << 19)
    }

    /// Runs one call: waits while the user has the pane, picks the browser, and logs the step.
    pub fn run(&mut self, b: &mut Bridge, tool: &str, input0: &Value, ctx: &Context<'_>) -> Result<Output, Failed> {
        let abort = ctx.abort.as_ref();
        if b.wait_for_give_back(abort)? {
            return Ok(gave_back(b, abort));
        }
        let input = with_browser(b, input0, ctx)?;
        // The gate marked the original arguments: the copy with the browser filled in carries it on.
        let wall = self.held.get(&input0.write()).or_else(|| self.held.get(&input.write())).copied();
        let what = match some_text(&input, "url") {
            Some(url) => Some(url),
            None => input.get("ref").is_some().then(|| label_of(b, &input, abort)),
        };
        match self.checked(b, tool, &input, ctx, wall) {
            Ok(out) => {
                let site = shown_url(&out.output).and_then(host_of);
                b.note(tool, true, site, what.filter(|w| !w.is_empty()), None);
                Ok(out)
            }
            Err(e) => {
                b.note(tool, false, None, what.filter(|w| !w.is_empty()), Some(e.message()));
                Err(e)
            }
        }
    }

    /// The step with its guards: a held call types nothing, and a page that asks to sign in goes to the user.
    fn checked(&mut self, b: &mut Bridge, tool: &str, input: &Value, ctx: &Context<'_>, wall: Option<&'static str>) -> Result<Output, Failed> {
        if tool == "browser_tabs" {
            return self.step(b, tool, input, ctx);
        }
        let held = match wall {
            Some(wall) => Err(Failed::Secret(wall)),
            None => self.step(b, tool, input, ctx),
        };
        if !PAGE_TOOLS.contains(&tool) {
            return held;
        }
        let (mut out, forced) = match held {
            Ok(out) => (out, None),
            Err(Failed::Secret(wall)) => (Output::said(Failed::Secret(wall).message()), Some(wall)),
            Err(e) => return Err(e),
        };
        let browser = b.target(input);
        let deps = SignIn { b: RefCell::new(b), input, ctx };
        out.output = resolve_sign_in(&out.output, browser, &deps, forced)?;
        Ok(out)
    }

    fn step(&mut self, b: &mut Bridge, tool: &str, input: &Value, ctx: &Context<'_>) -> Result<Output, Failed> {
        let abort = ctx.abort.as_ref();
        let out = match tool {
            "browser_tabs" => {
                let lines: Vec<String> = tabs(b, input, abort)?.iter().map(|t| format!("{}{}: {} — {}", t.id, if t.active { " (in front)" } else { "" }, t.title, t.url)).collect();
                let lines = lines.join("\n");
                Output::said(if lines.is_empty() { "No tabs.".into() } else { lines })
            }
            "browser_read" => {
                let r = b.call("read", args(Vec::new(), input), abort)?;
                Output::said(page_text(b, &r, input))
            }
            "browser_screenshot" => self.picture(b, input, abort)?,
            "browser_open" => {
                let url = given(input, "url").unwrap_or_default();
                let lower = url.to_ascii_lowercase();
                if !lower.starts_with("http://") && !lower.starts_with("https://") {
                    return Err("Only http and https addresses.".into());
                }
                let r = b.call("open", args(vec![("url", text(url))], input), abort)?;
                Output::said(page_text(b, &r, input))
            }
            "browser_click" => {
                if via_cdp(b, input) {
                    let (at, double) = (said(input, "ref"), flag(input, "double"));
                    Output::said(b.with_cdp(input, abort, |p, _| p.click(&at, double, "left").and_then(|()| snapshot_text(p, "")))?)
                } else {
                    let r = b.call("click", args(vec![("ref", num(number(input, "ref")))], input), abort)?;
                    Output::said(page_text(b, &r, input))
                }
            }
            "browser_type" => {
                let label = label_of(b, input, abort);
                if let Some(wall) = secret_field_kind(Some(&label)) {
                    return Err(Failed::Secret(wall));
                }
                if is_card_label(Some(&label)) {
                    return Err(secret_field_refusal(SecretFieldKind::Card, true).into());
                }
                let words = given(input, "text").unwrap_or_default();
                let submit = truthy(input.get("submit"));
                if via_cdp(b, input) {
                    let at = said(input, "ref");
                    Output::said(b.with_cdp(input, abort, |p, _| p.type_text(&at, &words, submit).and_then(|()| snapshot_text(p, "")))?)
                } else {
                    let first = vec![("ref", num(number(input, "ref"))), ("text", text(words)), ("submit", Value::Bool(submit))];
                    let r = b.call("type", args(first, input), abort)?;
                    Output::said(page_text(b, &r, input))
                }
            }
            "browser_close_tab" => Output::said(format!("Closed tab {}.", b.close_tab(input, abort)?)),
            "browser_navigate" => {
                let what = said(input, "action");
                if !["back", "forward", "reload", "front"].contains(&what.as_str()) {
                    return Err("action is back, forward, reload or front.".into());
                }
                if what == "front" {
                    b.front_tab(input, abort)?;
                }
                Output::said(b.with_cdp(input, abort, |p, _| {
                    if what != "front" {
                        p.history(&what)?;
                    }
                    snapshot_text(p, "")
                })?)
            }
            "browser_upload" => {
                let mut paths = if matches!(input.get("paths"), Some(Value::Arr(_))) { list(input, "paths") } else { Vec::new() };
                paths.truncate(10);
                if paths.is_empty() {
                    return Err("Give the files' full paths.".into());
                }
                for path in &paths {
                    if let Some(why) = upload_refusal(path, self.host.stat(path)) {
                        return Err(why.into());
                    }
                }
                let at = said(input, "ref");
                let note = format!("Put {} file(s) in the field.", paths.len());
                Output::said(b.with_cdp(input, abort, |p, _| p.upload(&at, &paths).and_then(|()| snapshot_text(p, &note)))?)
            }
            "browser_try_change" => self.tried(b, input, abort)?,
            "browser_record" => self.record(b, input, abort)?,
            _ => Output::said(cdp_step(b, tool, input, abort)?),
        };
        Ok(out)
    }

    fn picture(&mut self, b: &mut Bridge, input: &Value, abort: Option<&Abort>) -> Result<Output, Failed> {
        let full = flag(input, "full");
        let at = is_cdp_ref(input).then(|| said(input, "ref"));
        let mut mime = "image/png".to_string();
        let mut data = None;
        if b.can_cdp(input) {
            match b.with_cdp(input, abort, |p, _| p.screenshot(full, at.as_deref(), None)) {
                Ok(shot) => data = Some(crate::websocket::base64(&shot.data)),
                Err(e) if truthy(input.get("full")) || truthy(input.get("ref")) => return Err(e),
                Err(_) => {}
            }
        }
        let data = match data {
            Some(d) => d,
            None => {
                let r = b.call("screenshot", args(Vec::new(), input), abort)?;
                let url = said(&r, "dataUrl");
                let parts = url.strip_prefix("data:").and_then(|u| u.split_once(";base64,")).filter(|(m, d)| !m.is_empty() && !m.contains(';') && !d.contains('\n'));
                match parts {
                    Some((m, d)) => {
                        mime = m.to_string();
                        d.to_string()
                    }
                    None => String::new(),
                }
            }
        };
        let id = if data.is_empty() { None } else { self.host.save_asset(&crate::parts_manifest::base64(&data), &mime) };
        Ok(Output { output: "(the screenshot)".into(), images: vec![(mime, data)], asset_ids: id.into_iter().collect() })
    }

    fn tried(&mut self, b: &mut Bridge, input: &Value, abort: Option<&Abort>) -> Result<Output, Failed> {
        let r = b.with_cdp(input, abort, |p, _| p.try_change())?;
        let mut lines = vec![format!("Reloaded {}.", redact_url(&r.url))];
        lines.push(if r.errors.is_empty() {
            "Console: no errors or warnings.".into()
        } else {
            let each: Vec<String> = r.errors.iter().map(|l| format!("[{}] {}{}", l.level, l.text, l.place.as_ref().map(|w| format!(" ({w})")).unwrap_or_default())).collect();
            format!("Console errors and warnings ({}):\n{}", r.errors.len(), each.join("\n"))
        });
        lines.push(if r.failed.is_empty() {
            "Network: no failed requests.".into()
        } else {
            let each: Vec<String> = r
                .failed
                .iter()
                .map(|q| {
                    let why = q.failed().map_or_else(|| q.0.get("status").map_or_else(|| "undefined".into(), js_coerce::string), |f| format!("FAILED ({f})"));
                    format!("#{} {} {why} {}", q.number("n").unwrap_or(0.0), q.str("method").unwrap_or_default(), redact_url(q.str("url").unwrap_or_default()))
                })
                .collect();
            format!("Failed requests ({}):\n{}", r.failed.len(), each.join("\n"))
        });
        for v in &r.views {
            let name = if v.device == "phone" { "Phone, 390 px" } else { "Desktop, 1280 px" };
            let fits = if v.overflow == 0.0 { "fits the width".into() } else { format!("{} px wider than the screen (side scroll or cut content)", js_number(v.overflow)) };
            lines.push(format!("{name}: {fits}."));
        }
        lines.push("The two pictures follow: the phone first, then the desktop.".into());
        let images = r.views.iter().map(|v| ("image/png".to_string(), crate::websocket::base64(&v.shot.data))).collect();
        let asset_ids = r.views.iter().filter_map(|v| self.host.save_asset(&v.shot.data, "image/png")).collect();
        Ok(Output { output: untrusted(&host_of(&r.url).unwrap_or_else(|| "the page".into()), &lines.join("\n\n"), "a web page"), images, asset_ids })
    }

    fn record(&mut self, b: &mut Bridge, input: &Value, abort: Option<&Abort>) -> Result<Output, Failed> {
        let action = said(input, "action");
        if action == "start" {
            b.with_cdp(input, abort, |p, _| p.start_recording())?;
            return Ok(Output::said("Recording. Do the steps, then browser_record with action stop."));
        }
        if action != "stop" {
            return Err("action is start or stop.".into());
        }
        let frames = b.with_cdp(input, abort, |p, _| p.stop_recording())?;
        let (data, mime, note) = self.host.encode_recording(&frames, said(input, "format") == "webm")?;
        let id = self.host.save_asset(&data, &mime);
        let kind = if mime == "video/webm" { "WebM video" } else { "GIF" };
        let note = note.map(|n| format!("{n} ")).unwrap_or_default();
        let shown = if id.is_some() { "; it is shown in the chat" } else { "" };
        Ok(Output { output: format!("{note}Recorded {} frames as a {kind}{shown}.", frames.len()), images: Vec::new(), asset_ids: id.into_iter().collect() })
    }
}

/// The CDP tools that only answer in words.
fn cdp_step(b: &mut Bridge, tool: &str, input: &Value, abort: Option<&Abort>) -> Result<String, Failed> {
    let at = said(input, "ref");
    match tool {
        "browser_snapshot" => b.with_cdp(input, abort, |p, _| snapshot_text(p, "")),
        "browser_hover" => b.with_cdp(input, abort, |p, _| p.hover(&at).and_then(|()| snapshot_text(p, ""))),
        "browser_select" => {
            let values = list(input, "values");
            b.with_cdp(input, abort, |p, _| {
                let chosen = p.select(&at, &values)?;
                snapshot_text(p, &format!("Chosen: {}.", chosen.join(", ")))
            })
        }
        "browser_scroll" => {
            let to = some_text(input, "ref");
            let direction = some_text(input, "direction");
            let screens = typed_number(input, "screens");
            b.with_cdp(input, abort, |p, _| p.scroll(to.as_deref(), direction.as_deref(), screens).map(|()| "Scrolled.".to_string()))
        }
        "browser_press_key" => {
            let key = given(input, "key").unwrap_or_default();
            b.with_cdp(input, abort, |p, _| p.press_key(&key).and_then(|()| snapshot_text(p, "")))
        }
        "browser_click_at" => {
            let (x, y) = (number(input, "x"), number(input, "y"));
            b.with_cdp(input, abort, |p, _| p.click_at(x, y).and_then(|()| snapshot_text(p, "")))
        }
        "browser_wait" => {
            let (words, gone) = (some_text(input, "text"), some_text(input, "gone"));
            let (ms, limit) = (typed_number(input, "ms"), typed_number(input, "timeoutMs"));
            b.with_cdp(input, abort, |p, _| p.wait_for(words.as_deref(), gone.as_deref(), ms, limit))
        }
        "browser_console" => {
            let (errors, clear, last) = (flag(input, "errors"), flag(input, "clear"), typed_number(input, "last"));
            b.with_cdp(input, abort, |p, _| {
                let lines: Vec<String> = p.console_lines(errors, clear, last).iter().map(|l| format!("[{}] {}{}", l.level, l.text, l.place.as_ref().map(|w| format!(" ({w})")).unwrap_or_default())).collect();
                let empty = if truthy(input.get("errors")) { "(no errors or warnings)" } else { "(the console is empty)" };
                let body = if lines.is_empty() { empty.to_string() } else { lines.join("\n") };
                Ok(untrusted(&source(p, "console")?, &body, "a web page"))
            })
        }
        "browser_network" => {
            let (filter, failed, last) = (some_text(input, "filter"), flag(input, "failed"), typed_number(input, "last"));
            b.with_cdp(input, abort, |p, _| {
                let lines: Vec<String> = p
                    .requests(filter.as_deref(), failed, last)
                    .iter()
                    .map(|r| {
                        let status = r.failed().map_or_else(|| r.0.get("status").map_or_else(|| "…".into(), js_coerce::string), |f| format!("FAILED ({f})"));
                        let size = r.number("size").map(|s| format!(" {} KB", js_number(round(s / 102.4) / 10.0))).unwrap_or_default();
                        format!("#{} {} {status} {}{size} {}", r.number("n").unwrap_or(0.0), r.str("method").unwrap_or_default(), r.str("type").unwrap_or_default(), redact_url(r.str("url").unwrap_or_default()))
                    })
                    .collect();
                let body = if lines.is_empty() { "(no requests)".to_string() } else { lines.join("\n") };
                Ok(untrusted(&source(p, "network")?, &body, "a web page"))
            })
        }
        "browser_network_request" => {
            let n = number(input, "id");
            b.with_cdp(input, abort, |p, _| {
                let from = source(p, "network")?;
                Ok(untrusted(&from, &p.request_detail(n)?, "a web page"))
            })
        }
        "browser_dialog" => {
            let accept = flag(input, "accept");
            let words = input.get("text").map(js_coerce::string);
            b.with_cdp(input, abort, |p, _| p.answer_dialog(accept, words.as_deref()))
        }
        "browser_eval" => {
            let code = given(input, "expression").unwrap_or_default();
            b.with_cdp(input, abort, |p, _| {
                let from = source(p, "code result")?;
                Ok(untrusted(&from, &p.evaluate(&code)?, "a web page"))
            })
        }
        "browser_inspect" => {
            let place = match some_text(input, "ref") {
                Some(at) => Place { at_ref: Some(at), ..Place::default() },
                None => Place { x: number(input, "x"), y: number(input, "y"), ..Place::default() },
            };
            b.with_cdp(input, abort, |p, _| {
                let from = source(p, "element")?;
                Ok(untrusted(&from, &inspect_text(&p.inspect(&place)?), "a web page"))
            })
        }
        "browser_emulate" => {
            let device = match input.get("device").and_then(Value::as_str) {
                Some("reset") => Some("none"),
                Some("phone") => Some("phone"),
                Some("desktop") => Some("desktop"),
                _ => None,
            };
            let scheme = match input.get("scheme").and_then(Value::as_str) {
                Some("dark") => Some("dark"),
                Some("light") => Some("light"),
                Some("auto") => Some("auto"),
                _ => None,
            };
            if device.is_none() && scheme.is_none() {
                return Err("Give device (phone, desktop, reset) or scheme (dark, light, auto).".into());
            }
            b.with_cdp(input, abort, |p, _| {
                let e = p.emulate(device, scheme)?;
                let size = match e.device {
                    "none" => "the browser's own size",
                    "phone" => "a 390 px phone",
                    _ => "a 1280 px desktop",
                };
                let colors = if e.scheme == "auto" { "the page's own colors".to_string() } else { format!("{} colors", e.scheme) };
                snapshot_text(p, &format!("Now: {size}, {colors}."))
            })
        }
        _ => Err(format!("There is no tool {tool}.").into()),
    }
}

/// One inspected element as text for the model.
fn inspect_text(i: &Value) -> String {
    let members = |key: &str| match i.get(key) {
        Some(Value::Obj(m)) => m.clone(),
        _ => Vec::new(),
    };
    let attrs: String = members("attributes").iter().map(|(k, v)| format!(" {k}=\"{}\"", js_coerce::string(v))).collect();
    let at = |key: &str| i.get("box").and_then(|b| b.get(key)).map_or_else(|| "undefined".into(), js_coerce::string);
    let styles: Vec<String> = members("styles").iter().map(|(k, v)| format!("{k}: {}", js_coerce::string(v))).collect();
    let styles = if styles.is_empty() { "(defaults)".to_string() } else { styles.join("; ") };
    let tag = said(i, "tag");
    let mut out = vec![
        format!("<{tag}{attrs}>"),
        format!("Box: x {}, y {}, {}×{} px (CSS pixels of the visible area)", at("x"), at("y"), at("width"), at("height")),
        format!("Styles: {styles}"),
        if truthy(i.get("cut")) { "Cut: yes, its content is wider or taller than its box and is hidden (text may be cut off)." } else { "Cut: no" }.to_string(),
    ];
    if truthy(i.get("text")) {
        out.push(format!("Text: {}", said(i, "text")));
    }
    out.push(format!("HTML: {}", said(i, "html")));
    out.join("\n")
}
