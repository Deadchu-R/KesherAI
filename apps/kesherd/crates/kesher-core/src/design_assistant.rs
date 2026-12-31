//! The design assistant and the chat's design status tools, with injected stores and clocks.

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};
use std::{cmp::Ordering, sync::{LazyLock, atomic::AtomicBool}};

pub const DESIGN_CANVAS_KIND: &str = "design-canvas";
pub const DESIGN_PUBLISH_KIND: &str = "design-publish";
const EMPTY_SCHEMA: &str = r#"{"type":"object","properties":{}}"#;

// Use JavaScript's whitespace set for patterns where it affects a captured or removed span.
const JS_SPACE: &str = r"[\t-\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";
static CATEGORY_PREFIX: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^#?/?", false));
static CATEGORY_SPLIT: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(&format!(r"{JS_SPACE}*(?:›|»|>|/|\||·){JS_SPACE}*"), false));
static CATEGORY_BREAKS: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"[\r\n]+", false));
static LABEL_SPACE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(&format!("{JS_SPACE}+"), false));
static THINK_BLOCK: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(&format!(r"<think>[\s\S]*?</think>{JS_SPACE}*"), false));
static HTTP_SCHEME: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^https?:", true));
static PAGE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^#/[A-Za-z0-9_\-/.?=&%:~+]*$", false));
static SHORTCUT_ID: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[A-Za-z0-9_-]{1,40}$", false));
static IMAGE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(
    r"^data:image/(png|x-icon|vnd\.microsoft\.icon|svg\+xml|webp|jpeg|gif);base64,[A-Za-z0-9+/=]+$", false,
));

pub struct DesignTool<'a> {
    pub risk: &'static str,
    pub spec: Value,
    run: Box<ToolAction<'a>>,
}

type ToolAction<'a> = dyn FnMut(&Value) -> Result<Value, String> + 'a;

impl DesignTool<'_> {
    pub fn run(&mut self, input: &Value) -> Result<Value, String> {
        (self.run)(input)
    }
}

fn tool<'a>(
    risk: &'static str,
    name: &str,
    description: impl Into<String>,
    schema: &str,
    mut run: impl FnMut(&Value) -> Value + 'a,
) -> DesignTool<'a> {
    fallible_tool(risk, name, description, schema, move |input| Ok(run(input)))
}

fn fallible_tool<'a>(
    risk: &'static str,
    name: &str,
    description: impl Into<String>,
    schema: &str,
    run: impl FnMut(&Value) -> Result<Value, String> + 'a,
) -> DesignTool<'a> {
    DesignTool {
        risk,
        spec: Value::Obj(vec![
            ("name".into(), Value::Str(name.into())),
            ("description".into(), Value::Str(description.into())),
            ("inputSchema".into(), Value::parse(schema).expect("tool schema")),
        ]),
        run: Box::new(run),
    }
}

fn output(text: String) -> Value {
    Value::Obj(vec![("output".into(), Value::Str(text))])
}

fn error(text: impl Into<String>) -> Value {
    Value::Obj(vec![("output".into(), Value::Str(text.into())), ("isError".into(), Value::Bool(true))])
}

fn surface(text: String, kind: &str, at: f64) -> Value {
    Value::Obj(vec![
        ("output".into(), Value::Str(text)),
        ("surface".into(), Value::Obj(vec![
            ("kind".into(), Value::Str(kind.into())),
            ("data".into(), Value::Obj(vec![("at".into(), Value::number(at))])),
        ])),
    ])
}

fn array(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Str(text)) => text.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Arr(items)) => items.iter().map(|item| {
            if matches!(item, Value::Null) { String::new() } else { string(Some(item)) }
        }).collect::<Vec<_>>().join(","),
        Some(value) => value.write(),
    }
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(text)) => !text.is_empty(),
        Some(value @ Value::Num(_)) => value.as_f64().is_some_and(|num| num != 0.0 && !num.is_nan()),
        Some(_) => true,
    }
}

fn str_prop<'a>(value: &'a Value, name: &str) -> &'a str {
    value.get(name).and_then(Value::as_str).unwrap_or_default()
}

fn replace_matches(text: &str, pattern: &RegexMatcher, replacement: &str) -> String {
    let mut result = String::new();
    let mut end = 0;
    pattern.find_iter(text.as_bytes(), |m| {
        result.push_str(&text[end..m.start()]);
        result.push_str(replacement);
        end = m.end();
        true
    }).expect("matching text succeeds");
    result.push_str(&text[end..]);
    result
}

fn category(screen: &str) -> &str {
    let start = CATEGORY_PREFIX.find(screen.as_bytes()).expect("matching text succeeds").map_or(0, |m| m.end());
    let screen = &screen[start..];
    let mut start = 0;
    let mut first = "";
    CATEGORY_SPLIT
        .find_iter(screen.as_bytes(), |m| {
            first = js::trim(&screen[start..m.start()]);
            start = m.end();
            first.is_empty()
        }).expect("matching text succeeds");
    js::head(if first.is_empty() { js::trim(&screen[start..]) } else { first }, 40)
}

pub trait MenuStore {
    fn pins(&self) -> Option<Vec<String>>;
    fn set_pins(&mut self, pins: Vec<String>) -> Result<(), String>;
    fn shortcuts(&self) -> Vec<Value>;
    fn set_shortcuts(&mut self, shortcuts: Vec<Value>) -> Result<(), String>;
}

/// Browser URL validation, icon lookup, and UUID generation used by the menu tool.
pub trait ShortcutHost {
    /// Whether JavaScript's URL constructor would accept the URL with an HTTP(S) protocol.
    fn is_http_url(&self, href: &str) -> bool;
    fn site_icon(&mut self, href: &str) -> Result<Option<String>, String>;
    fn uuid(&mut self) -> String;
}

pub struct MenuPage {
    pub href: String,
    pub label: String,
}

const MENU_SCHEMA: &str = r##"{"type":"object","properties":{"pins":{"type":"array","items":{"type":"string"},"description":"Page addresses (#/…), the whole list in order."},"addShortcuts":{"type":"array","items":{"type":"object","properties":{"label":{"type":"string"},"href":{"type":"string","description":"A page (#/…) or a web address (https://…)."},"icon":{"type":"string","description":"One emoji."},"iconFromSite":{"type":"boolean","description":"For a web address: use the site's own icon (fetched from the site) instead of an emoji, when the user asks for its icon."}},"required":["label","href"]}},"removeShortcuts":{"type":"array","items":{"type":"string"},"description":"Names (or addresses) of shortcuts to remove."},"shortcutOrder":{"type":"array","items":{"type":"string"},"description":"Shortcut names, in the order wanted (the rest keep their order after them)."}}}"##;

fn nullish_text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        value => string(value),
    }
}

fn clean_shortcut(
    raw: &Value,
    image: Option<String>,
    host: &mut dyn ShortcutHost,
) -> Result<Value, &'static str> {
    let id = host.uuid();
    let label = nullish_text(raw.get("label"));
    let label = replace_matches(&label, &LABEL_SPACE, " ");
    let label = js::head(js::trim(&label), 40);
    let href = nullish_text(raw.get("href"));
    let href = js::trim(&href);
    if label.is_empty() {
        return Err("A shortcut needs a name.");
    }
    let page = js::found(&PAGE, href);
    let web = js::len(href) <= 500 && host.is_http_url(href);
    if !(page || web) {
        return Err("A shortcut opens a page of KesherAI (#/…) or a web address (https://…).");
    }
    let id = if js::found(&SHORTCUT_ID, &id) { id } else { host.uuid() };
    let mut fields = vec![("id".into(), Value::Str(id)), ("label".into(), Value::text(label))];
    if let Some(icon) = raw.get("icon").filter(|icon| truthy(Some(icon))) {
        let icon: String = js::trim(&string(Some(icon))).chars().take(2).collect();
        if !icon.is_empty() {
            fields.push(("icon".into(), Value::Str(icon)));
        }
    }
    let image = image.as_deref().or_else(|| raw.get("image").and_then(Value::as_str));
    if let Some(image) = image.filter(|image| js::len(image) <= 70_000 && js::found(&IMAGE, image)) {
        fields.push(("image".into(), Value::text(image)));
    }
    fields.push(("href".into(), Value::text(href)));
    Ok(Value::Obj(fields))
}

fn shortcut_matches(shortcut: &Value, name: &str) -> bool {
    str_prop(shortcut, "label").to_lowercase() == name.to_lowercase()
        || str_prop(shortcut, "href") == name
}

fn change_shortcuts(
    input: &Value,
    store: &mut dyn MenuStore,
    host: &mut dyn ShortcutHost,
    said: &mut Vec<String>,
) -> Result<(), String> {
    let mut shortcuts = store.shortcuts();
    let mut changed = false;
    if let Some(Value::Arr(raw)) = input.get("removeShortcuts") {
        let names: Vec<_> = raw.iter().map(|name| string(Some(name))).collect();
        let before = shortcuts.len();
        shortcuts.retain(|shortcut| !names.iter().any(|name| shortcut_matches(shortcut, name)));
        let removed = before - shortcuts.len();
        changed = removed != 0;
        said.push(if changed { format!("Removed {removed} shortcut(s).") } else { "No shortcut has that name.".into() });
    }
    for raw in array(input.get("addShortcuts")) {
        if shortcuts.len() >= 25 {
            said.push("There are already 25 shortcuts (the most the menu takes).".into());
            break;
        }
        if matches!(raw, Value::Null) {
            return Err("Cannot read properties of null (reading 'iconFromSite')".into());
        }
        let href = nullish_text(raw.get("href"));
        let label = nullish_text(raw.get("label"));
        let mut image = None;
        if raw.get("iconFromSite") == Some(&Value::Bool(true))
            && js::found(&HTTP_SCHEME, &href)
        {
            match host.site_icon(&href) {
                Ok(icon) => image = icon.filter(|icon| !icon.is_empty()),
                Err(message) => said.push(format!("No icon from the site for {label}: {message}")),
            }
        }
        match clean_shortcut(raw, image, host) {
            Err(message) => said.push(format!("Not added ({label}): {message}")),
            Ok(shortcut) => {
                let label = str_prop(&shortcut, "label");
                if shortcuts.iter().any(|s| s.get("href") == shortcut.get("href")) {
                    said.push(format!("{label} is already a shortcut."));
                } else {
                    said.push(format!("Added the shortcut {label}."));
                    shortcuts.push(shortcut);
                    changed = true;
                }
            }
        }
    }
    if let Some(Value::Arr(names)) = input.get("shortcutOrder") {
        let mut order = Vec::new();
        for name in names {
            let name = string(Some(name));
            for (index, shortcut) in shortcuts.iter().enumerate() {
                if shortcut_matches(shortcut, &name) && !order.contains(&index) {
                    order.push(index);
                }
            }
        }
        for index in 0..shortcuts.len() {
            if !order.contains(&index) {
                order.push(index);
            }
        }
        if !order.iter().copied().eq(0..shortcuts.len()) {
            shortcuts = order.into_iter().map(|index| shortcuts[index].clone()).collect();
            changed = true;
            said.push("Shortcuts reordered.".into());
        }
    }
    if changed {
        store.set_shortcuts(shortcuts)?;
    }
    Ok(())
}

pub fn menu_tool<'a>(
    store: &'a mut dyn MenuStore,
    pages: &'a [MenuPage],
    fallback_pins: &'a [String],
    host: &'a mut dyn ShortcutHost,
) -> DesignTool<'a> {
    let list = pages.iter().map(|page| format!("{} ({})", page.href, page.label)).collect::<Vec<_>>().join(", ");
    let description = format!("Change KesherAI's side menu (the same menu on the computer and the phone). pins: the tools shown in the menu, top to bottom (give the whole list in the order wanted; leave a page out to take it off the menu). addShortcuts / removeShortcuts / shortcutOrder: the user's own shortcuts. Every field is optional. Pages: {list}.");
    let label = move |href: &str| pages.iter().rev().find(|page| page.href == href).map(|page| page.label.as_str());
    fallible_tool("safe", "change_menu", description, MENU_SCHEMA, move |input| {
        let mut said = Vec::new();
        if let Some(Value::Arr(pins)) = input.get("pins") {
            let mut next = Vec::new();
            let mut unknown = Vec::new();
            for pin in pins {
                if let Some(href) = pin.as_str().filter(|href| label(href).is_some()) {
                    if !next.iter().any(|pin| pin == href) {
                        next.push(href.to_string());
                    }
                } else {
                    unknown.push(string(Some(pin)));
                }
            }
            if !next.is_empty() {
                let labels = next.iter().filter_map(|href| label(href)).collect::<Vec<_>>().join(", ");
                store.set_pins(next)?;
                said.push(format!("The menu now shows, in order: {labels}."));
            }
            if !unknown.is_empty() {
                said.push(format!("Not pages of KesherAI (left out): {}.", unknown.join(", ")));
            }
        }
        change_shortcuts(input, store, host, &mut said)?;
        if !said.is_empty() {
            return Ok(output(said.join(" ")));
        }
        let pins = store.pins();
        let pins = pins.as_deref().unwrap_or(fallback_pins);
        let pins = pins.iter().map(|href| label(href).unwrap_or(href)).collect::<Vec<_>>().join(", ");
        let shortcuts = store.shortcuts();
        let shortcuts = shortcuts.iter().map(|shortcut| str_prop(shortcut, "label")).collect::<Vec<_>>().join(", ");
        let pins = if pins.is_empty() { "(nothing pinned)" } else { &pins };
        let shortcuts = if shortcuts.is_empty() { "(none)" } else { &shortcuts };
        Ok(output(format!("Nothing to change. Now in the menu: {pins}. Shortcuts: {shortcuts}.")))
    })
}

pub struct DesignerOptions<'a> {
    pub text: &'a str,
    pub model_id: &'a str,
    pub state: &'a str,
    pub hebrew: bool,
    pub context_tokens: Option<u32>,
    pub stop: &'a AtomicBool,
}

pub struct DesignerConfig<'a> {
    pub id: String,
    pub model_id: &'a str,
    pub mode: &'static str,
    pub system_prompt: String,
    pub max_steps: usize,
    pub context_tokens: u32,
}

pub enum DesignerEvent {
    Assistant(String),
    ToolCall(String),
    Question(String),
    ApprovalRequest(String),
    Idle,
    Error,
}

/// The session host owns the model and cancellation. Its event stream begins after send.
pub trait DesignerSession {
    fn send(&mut self, config: DesignerConfig<'_>, text: &str, tools: &[DesignTool<'_>]);
    fn next_event(&mut self, stop: &AtomicBool, tools: &mut [DesignTool<'_>]) -> Option<DesignerEvent>;
    fn answer(&mut self, id: &str, answer: &str);
    fn deny(&mut self, id: &str, reason: &str);
}

pub fn run_designer(
    options: DesignerOptions<'_>,
    tools: &mut [DesignTool<'_>],
    session: &mut dyn DesignerSession,
    uuid: impl FnOnce() -> String,
) -> Value {
    let language = if options.hebrew { ", in Hebrew" } else { "" };
    let state = options.state;
    session.send(DesignerConfig {
        id: format!("design-{}", uuid()),
        model_id: options.model_id,
        mode: "auto",
        system_prompt: format!("You are KesherAI's design assistant, in a small panel of the app. The user asks, in a few words, to change how the app looks or how its side menu is arranged. Do it with your tools: change_look for looks (colours, font, text size, corners, spacing, background, icons, a named style), change_menu for the side menu (which tools are pinned and their order, the user's shortcuts). Act at once; do not ask unless the request cannot be understood. Then answer in one short sentence saying what changed{language}. If asked for anything else, say this panel only changes the look and the menu. {state}"),
        max_steps: 6,
        context_tokens: options.context_tokens.unwrap_or(12_000),
    }, options.text, tools);
    let mut last = String::new();
    let mut used = Vec::new();
    while let Some(event) = session.next_event(options.stop, tools) {
        match event {
            DesignerEvent::Assistant(text) => last = text,
            DesignerEvent::ToolCall(name) => used.push(Value::Str(name)),
            DesignerEvent::Question(id) => session.answer(&id, "(Decide yourself and say what you chose.)"),
            DesignerEvent::ApprovalRequest(id) => session.deny(&id, "This panel only changes the look and the menu."),
            DesignerEvent::Idle | DesignerEvent::Error => break,
        }
    }
    let reply = replace_matches(&last, &THINK_BLOCK, "");
    Value::Obj(vec![("reply".into(), Value::text(js::trim(&reply))), ("used".into(), Value::Arr(used))])
}

#[derive(Default)]
struct Category<'a> {
    name: &'a str,
    count: usize,
    waiting: usize,
    approved: usize,
}

/// The host supplies the same locale comparison its UI uses for category names.
pub fn design_canvas_text(raw: &Value, compare_names: &dyn Fn(&str, &str) -> Ordering) -> String {
    let mut categories: Vec<Category<'_>> = Vec::new();
    for proposal in array(Some(raw)) {
        if str_prop(proposal, "id").is_empty() {
            continue;
        }
        let (waiting, approved) = match str_prop(proposal, "state") {
            "superseded" | "rejected" | "closed" => continue,
            "accepted" => (0, 1),
            "published" | "folder" => (0, 0),
            _ => (1, 0),
        };
        let name = category(str_prop(proposal, "screen"));
        let index = categories.iter().position(|cat| cat.name == name).unwrap_or_else(|| {
            categories.push(Category { name, ..Category::default() });
            categories.len() - 1
        });
        categories[index].count += 1;
        categories[index].waiting += waiting;
        categories[index].approved += approved;
    }
    if categories.is_empty() {
        return "The design canvas is empty: no design waits for a decision or to be published.".into();
    }
    categories.sort_by(|a, b| (b.waiting > 0).cmp(&(a.waiting > 0)).then_with(|| compare_names(a.name, b.name)));
    let mut lines = vec!["Design canvas by category (the owner decides with the canvas's buttons; nothing to do in the chat):".into()];
    lines.extend(categories.into_iter().take(20).map(|cat| {
        let name = if cat.name.is_empty() { "General" } else { cat.name };
        let name = replace_matches(name, &CATEGORY_BREAKS, " ");
        format!("- {}: {} waiting for a decision, {} approved, {} on the canvas.",
            js::head(&name, 40), cat.waiting, cat.approved, cat.count)
    }));
    lines.join("\n")
}

pub trait CanvasStore {
    fn list(&self) -> Result<Value, String>;
}

pub fn design_canvas_tools<'a>(
    store: impl Fn() -> Option<&'a dyn CanvasStore> + 'a,
    now: impl Fn() -> f64 + 'a,
    compare_names: impl Fn(&str, &str) -> Ordering + 'a,
) -> Vec<DesignTool<'a>> {
    vec![fallible_tool("read", "design_canvas_status",
        "Shows the design approvals canvas: the design proposals by category as artboards (phone and desktop pictures) with Approve / Reject / Publish to folder buttons the owner presses himself. Returns counts per category. Read only.",
        EMPTY_SCHEMA, move |_| {
            let Some(store) = store() else { return Ok(error("The design store is not ready yet.")) };
            let at = now();
            Ok(surface(design_canvas_text(&store.list()?, &compare_names), DESIGN_CANVAS_KIND, at))
        })]
}

pub fn drive_text(view: &Value) -> String {
    let pending = array(view.get("pending"));
    let mut line = format!("Last batch in Google Drive: {} of {} files",
        string(view.get("uploaded")), string(view.get("total")));
    if truthy(view.get("link")) {
        line.push_str(&format!(", folder {}", string(view.get("link"))));
    }
    line.push_str(&format!(", {} design folders", array(view.get("designs")).len()));
    if !pending.is_empty() {
        let files = pending.iter().take(3).map(|item| {
            let file = string(item.get("file"));
            if truthy(item.get("error")) { format!("{file}: {}", string(item.get("error"))) } else { file }
        }).collect::<Vec<_>>().join(", ");
        let more = if pending.len() > 3 { ", ..." } else { "" };
        line.push_str(&format!("; {} not up yet ({files}{more}), design_drive_retry sends them", pending.len()));
    }
    line.push('.');
    line
}

pub fn design_publish_text(status: &Value) -> String {
    let check = status.get("check").unwrap_or(&Value::Null);
    let drive = status.get("drive").unwrap_or(&Value::Null);
    let default = if truthy(status.get("isDefault")) { " (default)" } else { "" };
    let writable = if truthy(check.get("writable")) {
        "writable".into()
    } else {
        format!("NOT writable: {}", string(check.get("reason")))
    };
    let looks_like_drive = if truthy(check.get("looksLikeDrive")) { "; looks like a Google Drive folder" } else { "" };
    let upload = if truthy(drive.get("on")) { "on" }
        else if truthy(drive.get("available")) { "off" }
        else { "off (not signed in to Google)" };
    let mut lines = vec![
        format!("Publish folder: {}{default}; {writable}{looks_like_drive}.", string(status.get("dir"))),
        format!("Google Drive upload: {upload}."),
        format!("Approved designs waiting to be published: {}.", string(status.get("approved"))),
    ];
    if let Some(view) = status.get("lastDrive").filter(|view| truthy(Some(view))) {
        lines.push(drive_text(view));
    }
    lines.push(match status.get("lastBatch").filter(|batch| truthy(Some(batch))) {
        Some(batch) => {
            let failed = array(batch.get("failed"));
            let first = failed.first().filter(|item| truthy(Some(item)))
                .map_or_else(String::new, |item| format!(" ({})", string(item.get("error"))));
            format!("Last batch {} at {}: {} written, {} failed{first}.",
                string(batch.get("batchId")), string(batch.get("at")), string(batch.get("written")), failed.len())
        }
        None => "No batch has run yet.".into(),
    });
    lines.join("\n")
}

pub trait PublishStore {
    fn publish_status(&self) -> Result<Value, String>;
    fn retry_drive(&self) -> Result<(Value, Value), String>;
}

pub fn design_publish_tools<'a>(
    store: impl Fn() -> Option<&'a dyn PublishStore> + 'a,
    now: impl Fn() -> f64 + 'a,
) -> Vec<DesignTool<'a>> {
    let store = std::rc::Rc::new(store);
    let now = std::rc::Rc::new(now);
    let status_store = store.clone();
    let status_now = now.clone();
    vec![
        fallible_tool("read", "design_publish_status",
            "Shows the Designs tab's publish folder: its path, whether it can be written to, how many approved designs wait to be published and what the last 'Publish all to folder' batch wrote or failed to write. Read only; the batch is a button on the Designs tab.",
            EMPTY_SCHEMA, move |_| {
                let Some(store) = status_store() else { return Ok(error("The design store is not ready yet.")) };
                let at = status_now();
                Ok(surface(design_publish_text(&store.publish_status()?), DESIGN_PUBLISH_KIND, at))
            }),
        tool("write", "design_drive_retry",
            "Finishes the last 'Publish all to folder' batch's copy in the user's Google Drive: only the files that are not in Drive yet are sent (never twice), with the Google sign-in the app already has. Use it when design_publish_status says some files are not up yet.",
            EMPTY_SCHEMA, move |_| {
                let Some(store) = store() else { return error("The design store is not ready yet.") };
                match store.retry_drive() {
                    Ok((run, view)) => {
                        let at = now();
                        let text = format!("{} file(s) uploaded now, {} failed. {}",
                            string(run.get("uploaded")), array(run.get("failed")).len(), drive_text(&view));
                        surface(text, DESIGN_PUBLISH_KIND, at)
                    }
                    Err(message) => error(message),
                }
            }),
    ]
}
