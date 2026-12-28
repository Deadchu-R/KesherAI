//! Pages and slide decks: `core/pages.ts` and `core/decks.ts`, with the slide cleaning and text form of
//! `shared/deck.ts` and the version rule of `core/versions.ts`. Library only: nothing calls it. A save is a text in,
//! a text out (the caller owns the file, picks new ids, gives the time and tells the open pages the new revision).
//! Documents are as `JSON.stringify` wrote them.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::json::Value;
use crate::local_time::iso;
use kesher_base::js;

const MAX_SLIDES: usize = 80;
const MAX_BYTES: usize = 20 * 1024 * 1024;
const MAX_VERSIONS: usize = 20;
const SLIDE_LAYOUTS: [&str; 5] = ["title", "bullets", "two", "quote", "picture"];
const DECK_THEMES: [&str; 5] = ["night", "paper", "ocean", "sunset", "forest"];
/// The other names the TypeScript's theme check takes.
const OBJECT_MEMBERS: [&str; 12] = ["constructor", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toString", "valueOf", "toLocaleString", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"];

/// A refusal, with the HTTP status the TypeScript gives it (500 when it gives none).
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    pub status: u16,
    pub message: String,
}

fn refuse(status: u16, message: impl Into<String>) -> Refusal {
    Refusal { status, message: message.into() }
}

fn parse(text: &str) -> Result<Value, Refusal> {
    Value::parse(text).ok_or_else(|| refuse(500, "The file is damaged."))
}

fn text_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `object[key] = value`: in place when the key is there, else at the end.
fn set(object: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = object else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, old)) => *old = value,
        None => members.push((key.to_string(), value)),
    }
}

/// `String(value)`; `None` is `undefined`.
fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Num(n)) => n.clone(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(a)) => a.iter().map(|v| if *v == Value::Null { String::new() } else { js_string(Some(v)) }).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
    }
}

fn word_id(id: &str, max: usize) -> bool {
    (1..=max).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The documents of a folder that can be read, in the order of their file names.
fn documents(dir: &Path, read: impl Fn(&str) -> Result<Option<Value>, Refusal>) -> Vec<Value> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut names: Vec<String> = entries.filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names.iter().filter_map(|n| n.strip_suffix(".json")).filter_map(|id| read(id).ok().flatten()).collect()
}

fn read_document(file: PathBuf) -> Result<Option<Value>, Refusal> {
    match fs::read(file) {
        Ok(bytes) if !bytes.is_empty() => parse(&String::from_utf8_lossy(&bytes)).map(Some),
        _ => Ok(None),
    }
}

fn newest_first(documents: &mut [Value]) {
    documents.sort_by(|a, b| text_of(b, "updatedAt").cmp(&text_of(a, "updatedAt")));
}

// ---- Pages ----

/// One page's file.
pub fn page_file(dir: &Path, id: &str) -> Result<PathBuf, Refusal> {
    if !word_id(id, 64) {
        return Err(refuse(500, "Bad page id"));
    }
    Ok(dir.join(format!("{id}.json")))
}

/// The page, when there is one.
pub fn page(dir: &Path, id: &str) -> Result<Option<Value>, Refusal> {
    read_document(page_file(dir, id)?)
}

/// Every page without its content, with its number of words, newest first.
pub fn list_pages(dir: &Path) -> Vec<Value> {
    let mut pages: Vec<Value> = documents(dir, |id| page(dir, id))
        .into_iter()
        .filter_map(|p| {
            let words = text_of(&p, "content")?.split(|c: char| js::trim(c.encode_utf8(&mut [0; 4])).is_empty()).filter(|w| !w.is_empty()).count();
            let Value::Obj(mut members) = p else { return None };
            members.retain(|(k, _)| k != "content");
            members.push(("words".to_string(), Value::number(words as f64)));
            Some(Value::Obj(members))
        })
        .collect();
    newest_first(&mut pages);
    pages
}

/// What a save of a page is given; a member left out keeps what the page had.
#[derive(Debug, Clone, Copy, Default)]
pub struct PageSave<'a> {
    pub title: Option<&'a str>,
    pub content: Option<&'a str>,
}

/// The file's new text and the page, from the file as it is (`None` for a new page). `id` is the page's id, or a new
/// one the caller picked.
pub fn save_page(old: Option<&str>, id: &str, save: PageSave<'_>, now_ms: f64) -> Result<(String, Value), Refusal> {
    let old = old.filter(|t| !t.is_empty()).map(parse).transpose()?;
    let kept = |key: &str| old.as_ref().and_then(|o| o.get(key)).filter(|v| **v != Value::Null).cloned();
    let now = Value::text(iso(now_ms));
    let title = save.title.map(Value::text).or_else(|| kept("title")).unwrap_or_else(|| Value::text("Untitled"));
    let title = match title {
        Value::Str(t) => Value::text(js::head(&t, 200)),
        other => other,
    };
    let page = obj(vec![
        ("id", kept("id").unwrap_or_else(|| Value::text(id))),
        ("title", title),
        ("content", save.content.map(Value::text).or_else(|| kept("content")).unwrap_or_else(|| Value::text(""))),
        ("createdAt", kept("createdAt").unwrap_or_else(|| now.clone())),
        ("updatedAt", now),
    ]);
    Ok((page.write(), page))
}

/// `PAGE_ACTIONS`: what the writing buttons ask the model for.
pub const PAGE_ACTIONS: [(&str, &str); 7] = [
    ("rewrite", "Rewrite the selected text so it reads better. Keep its meaning, its language and its Markdown."),
    ("shorter", "Make the selected text shorter (about half), keeping every important point, its language and its Markdown."),
    ("longer", "Expand the selected text with more detail and examples that fit the page. Keep its language and its Markdown."),
    ("fix", "Fix spelling, grammar and punctuation in the selected text. Change nothing else."),
    ("formal", "Rewrite the selected text in a more formal, professional tone. Keep its language and its Markdown."),
    ("simple", "Rewrite the selected text in simpler words that anyone can follow. Keep its language and its Markdown."),
    ("translate", "Translate the selected text: Hebrew to English, anything else to Hebrew. Keep its Markdown."),
];

/// `pagePrompt`: the messages of one writing request, as `{role, content}` objects.
pub fn page_prompt(title: &str, content: &str, action: Option<&str>, instruction: Option<&str>, selection: Option<&str>) -> Value {
    let ask = match PAGE_ACTIONS.iter().find(|(name, _)| Some(*name) == action) {
        Some((_, ask)) => ask,
        None => js::trim(instruction.unwrap_or("")),
    };
    let doc = if js::len(content) > 24_000 { format!("{}\n…\n{}", js::head(content, 12_000), js::tail(content, 12_000)) } else { content.to_string() };
    let or = |a: &'static str| if ask.is_empty() { a } else { ask };
    let system = format!("You help write a document called \"{title}\". The user asks for a change or for new text. Answer with ONLY the text to put in the document, in Markdown, with no remarks before or after it and no code fence around it. Write in the document's language unless asked otherwise.");
    let user = match selection.filter(|s| !s.is_empty()) {
        Some(selection) => format!("The document:\n<<<\n{doc}\n>>>\n\nThe selected text:\n<<<\n{selection}\n>>>\n\n{}\nAnswer with the new text for the selection only.", or("Improve the selected text.")),
        None => format!("The document so far:\n<<<\n{}\n>>>\n\n{}\nAnswer with the new text only (it goes where the cursor is).", if doc.is_empty() { "(empty)" } else { &doc }, or("Continue the document with the next section.")),
    };
    let message = |role, content| obj(vec![("role", Value::text(role)), ("content", Value::Str(content))]);
    Value::Arr(vec![message("system", system), message("user", user)])
}

// ---- Slides ----

/// `cleanSlide`: a slide from the editor or the model, checked; `id` when it has none.
pub fn clean_slide(raw: Option<&Value>, id: &str) -> Value {
    static IMAGE: OnceLock<RegexMatcher> = OnceLock::new();
    let get = |key: &str| raw.and_then(|r| r.get(key));
    let cut = |v: Option<&Value>, n: usize| v.and_then(Value::as_str).map_or_else(String::new, |s| js::head(js::trim(&s.replace('\r', "")), n).to_string());
    let list = |v: Option<&Value>| -> Vec<Value> { items(v).iter().map(|x| cut(Some(x), 400)).filter(|s| !s.is_empty()).take(12).map(Value::Str).collect() };
    let layout = get("layout").and_then(Value::as_str).filter(|l| SLIDE_LAYOUTS.contains(l)).unwrap_or("bullets");
    let id = get("id").and_then(Value::as_str).filter(|i| word_id(i, 40)).unwrap_or(id);
    let mut slide = vec![("id", Value::text(id)), ("layout", Value::text(layout)), ("title", Value::Str(cut(get("title"), 200))), ("bullets", Value::Arr(list(get("bullets"))))];
    let more = list(get("more"));
    if !more.is_empty() {
        slide.push(("more", Value::Arr(more)));
    }
    let image = cut(get("image"), 3_000_000);
    let pattern = IMAGE.get_or_init(|| js::pattern(r"^(https://|data:image/(png|jpeg|webp|gif);base64,)", false));
    if js::found(pattern, &image) {
        slide.push(("image", Value::Str(image)));
    }
    let notes = cut(get("notes"), 4000);
    if !notes.is_empty() {
        slide.push(("notes", Value::Str(notes)));
    }
    obj(slide)
}

fn clean_slides(slides: &[Value], stamp: &str) -> Vec<Value> {
    slides.iter().take(MAX_SLIDES).enumerate().map(|(i, s)| clean_slide(Some(s), &format!("{stamp}{i}"))).collect()
}

/// `describeDeck`: a deck as text for the model.
pub fn describe_deck(deck: &Value) -> String {
    let slides = items(deck.get("slides"));
    let mut lines = vec![format!("Deck \"{}\" (theme {}), {} slides:", js_string(deck.get("title")), js_string(deck.get("theme")), slides.len())];
    for (i, x) in slides.iter().enumerate() {
        let mut line = format!("{}. [{}] {}: {}", i + 1, js_string(x.get("id")), js_string(x.get("layout")), js_string(x.get("title")));
        let joined = |key: &str, between: &str| items(x.get(key)).iter().map(|v| js_string(Some(v))).collect::<Vec<_>>().join(between);
        if !items(x.get("bullets")).is_empty() {
            line += &format!("\n   - {}", joined("bullets", "\n   - "));
        }
        if !items(x.get("more")).is_empty() {
            line += &format!("\n   (more) {}", joined("more", " | "));
        }
        if let Some(notes) = text_of(x, "notes").filter(|n| !n.is_empty()) {
            line += &format!("\n   notes: {}", js::head(notes, 200));
        }
        lines.push(line);
    }
    lines.join("\n")
}

/// One deck's file.
pub fn deck_file(dir: &Path, id: &str) -> Result<PathBuf, Refusal> {
    if !word_id(id, 80) {
        return Err(refuse(400, "Bad deck id."));
    }
    Ok(dir.join(format!("{id}.json")))
}

/// The deck, when there is one.
pub fn deck(dir: &Path, id: &str) -> Result<Option<Value>, Refusal> {
    read_document(deck_file(dir, id)?)
}

/// Every deck as the list shows it, newest first.
pub fn list_decks(dir: &Path) -> Vec<Value> {
    let mut decks: Vec<Value> = documents(dir, |id| deck(dir, id))
        .into_iter()
        .filter_map(|d| {
            let Some(Value::Arr(slides)) = d.get("slides") else { return None };
            let mut summary = Vec::new();
            for key in ["id", "title"] {
                summary.extend(d.get(key).map(|v| (key, v.clone())));
            }
            summary.push(("slides", Value::number(slides.len() as f64)));
            summary.extend(d.get("convId").filter(|c| c.as_str() != Some("")).map(|c| ("convId", c.clone())));
            summary.extend(d.get("updatedAt").map(|v| ("updatedAt", v.clone())));
            Some(obj(summary))
        })
        .collect();
    newest_first(&mut decks);
    decks
}

/// The id of a chat's own deck.
pub fn chat_deck_id(conv_id: &str) -> String {
    format!("chat-{conv_id}")
}

/// What a new deck is made of.
#[derive(Debug, Clone, Copy, Default)]
pub struct NewDeck<'a> {
    pub title: &'a str,
    pub slides: &'a [Value],
    pub theme: Option<&'a str>,
    pub conv_id: Option<&'a str>,
}

fn known_theme(theme: &str) -> bool {
    DECK_THEMES.contains(&theme) || OBJECT_MEMBERS.contains(&theme)
}

/// `create`: the deck of `id` (a chat's own: [`chat_deck_id`]) from the file as it is. A file that is there stays as
/// it is, and no new text is given.
pub fn create_deck(old: Option<&str>, id: &str, new: NewDeck<'_>, now_ms: f64) -> Result<(Option<String>, Value), Refusal> {
    if let Some(old) = old.filter(|t| !t.is_empty()) {
        return Ok((None, parse(old)?));
    }
    let title = js::head(js::trim(new.title), 120);
    let slides = new.slides.iter().take(MAX_SLIDES).enumerate().map(|(i, s)| clean_slide(Some(s), &format!("s{}", i + 1))).collect();
    let mut deck = vec![
        ("id", Value::text(id)),
        ("title", Value::text(if title.is_empty() { "Slides" } else { title })),
        ("theme", Value::text(new.theme.filter(|t| known_theme(t)).unwrap_or("night"))),
        ("slides", Value::Arr(slides)),
    ];
    deck.extend(new.conv_id.filter(|c| !c.is_empty()).map(|c| ("convId", Value::text(c))));
    deck.push(("rev", Value::number(0.0)));
    deck.push(("updatedAt", Value::text(iso(now_ms))));
    let deck = obj(deck);
    Ok((Some(deck.write()), deck))
}

/// A deck's version number ("v3").
pub fn version_number(deck: &Value) -> f64 {
    deck.get("ver").and_then(Value::as_f64).unwrap_or_else(|| items(deck.get("versions")).len() as f64 + 1.0)
}

/// How an edit left the list of slides it found, which decides what the kept version holds (as the TypeScript).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Slides {
    Replaced,
    ChangedInPlace,
}

/// `update`: changes the deck in the file, keeps the version before, and counts the revision on.
pub fn update_deck(old: Option<&str>, edit: impl FnOnce(&mut Value) -> Result<Slides, Refusal>, now_ms: f64) -> Result<(String, Value), Refusal> {
    let Some(old) = old.filter(|t| !t.is_empty()) else { return Err(refuse(404, "No such deck.")) };
    let mut deck = parse(old)?;
    let before: Vec<(&str, Option<Value>)> = [("rev", "rev"), ("at", "updatedAt"), ("slides", "slides"), ("theme", "theme"), ("title", "title")].map(|(to, from)| (to, deck.get(from).cloned())).into();
    let slides = edit(&mut deck)?;
    if items(deck.get("slides")).len() > MAX_SLIDES {
        return Err(refuse(413, format!("A deck holds at most {MAX_SLIDES} slides.")));
    }
    let ver = version_number(&deck);
    set(&mut deck, "sealed", Value::Bool(true));
    let mut entry: Vec<(&str, Value)> = before.into_iter().filter_map(|(key, v)| v.map(|v| (key, v))).collect();
    if slides == Slides::ChangedInPlace {
        if let Some((_, kept)) = entry.iter_mut().find(|(k, _)| *k == "slides") {
            *kept = deck.get("slides").cloned().unwrap_or(Value::Null);
        }
    }
    entry.push(("ver", Value::number(ver)));
    let mut versions = items(deck.get("versions")).to_vec();
    versions.push(obj(entry));
    versions.drain(..versions.len().saturating_sub(MAX_VERSIONS));
    set(&mut deck, "versions", Value::Arr(versions));
    set(&mut deck, "ver", Value::number(ver + 1.0));
    let rev = deck.get("rev").and_then(Value::as_f64).unwrap_or(f64::NAN);
    set(&mut deck, "rev", Value::number(rev + 1.0));
    set(&mut deck, "updatedAt", Value::text(iso(now_ms)));
    let text = deck.write();
    if text.len() > MAX_BYTES {
        return Err(refuse(413, "This deck is too big (20 MB): use smaller pictures."));
    }
    Ok((text, deck))
}

/// `n.toString(36)` for a time in milliseconds.
fn base36(ms: f64) -> String {
    let mut n = ms.max(0.0) as u64;
    let mut digits = Vec::new();
    loop {
        digits.push(char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
        n /= 36;
        if n == 0 {
            return digits.iter().rev().collect();
        }
    }
}

fn set_title_and_theme(deck: &mut Value, title: Option<&Value>, theme: Option<&Value>) {
    if let Some(title) = title.and_then(Value::as_str).map(js::trim).filter(|t| !t.is_empty()) {
        set(deck, "title", Value::text(js::head(title, 120)));
    }
    if let Some(theme) = theme.and_then(Value::as_str).filter(|t| known_theme(t)) {
        set(deck, "theme", Value::text(theme));
    }
}

/// `save`: what the open page saves, `{title?, theme?, slides, rev}`; an older revision is refused.
pub fn save_deck(old: Option<&str>, save: &Value, now_ms: f64) -> Result<(String, Value), Refusal> {
    let Some(Value::Arr(slides)) = save.get("slides") else { return Err(refuse(400, "slides must be a list.")) };
    let edit = |deck: &mut Value| {
        if save.get("rev").and_then(Value::as_f64) != deck.get("rev").and_then(Value::as_f64) {
            return Err(refuse(409, "The deck changed; load it and save again."));
        }
        set(deck, "slides", Value::Arr(clean_slides(slides, &format!("s{}", base36(now_ms)))));
        set_title_and_theme(deck, save.get("title"), save.get("theme"));
        Ok(Slides::Replaced)
    };
    update_deck(old, edit, now_ms)
}

/// `restore`: back to an earlier version (itself kept as a version).
pub fn restore_deck(old: Option<&str>, rev: f64, now_ms: f64) -> Result<(String, Value), Refusal> {
    let edit = |deck: &mut Value| {
        let found = items(deck.get("versions")).iter().find(|v| v.get("rev").and_then(Value::as_f64) == Some(rev)).cloned();
        let Some(version) = found else { return Err(refuse(404, "No such version.")) };
        for key in ["slides", "theme", "title"] {
            if let Some(value) = version.get(key) {
                set(deck, key, value.clone());
            }
        }
        Ok(Slides::Replaced)
    };
    update_deck(old, edit, now_ms)
}

/// An edit of the "slides" tool (`write`, `change`, `add`, `delete`).
fn tool_edit(deck: &mut Value, action: &str, input: &Value, now_ms: f64) -> Result<Slides, Refusal> {
    let stamp = format!("s{}", base36(now_ms));
    let given = || clean_slides(items(input.get("slides")), &stamp);
    let mut slides = items(deck.get("slides")).to_vec();
    let id_of = |s: &Value| s.get("id").and_then(Value::as_str).map(str::to_string);
    let done = match action {
        "write" => {
            slides = given();
            if slides.is_empty() {
                return Err(refuse(500, "Give the slides."));
            }
            set_title_and_theme(deck, input.get("title"), input.get("theme"));
            Slides::Replaced
        }
        "change" => {
            let slide = clean_slide(input.get("slide"), "");
            let id = id_of(&slide);
            let Some(at) = slides.iter().position(|s| id_of(s) == id) else {
                return Err(refuse(500, format!("No slide \"{}\": read the deck for the ids.", id.unwrap_or_default())));
            };
            slides[at] = slide;
            Slides::ChangedInPlace
        }
        "add" => {
            let new: Vec<Value> = items(input.get("slides")).iter().enumerate().map(|(i, s)| clean_slide(Some(s), &format!("{stamp}{i}"))).collect();
            if new.is_empty() {
                return Err(refuse(500, "Give the slides to add."));
            }
            let after = input.get("after").and_then(Value::as_str);
            let at = after.and_then(|after| slides.iter().position(|s| id_of(s).as_deref() == Some(after))).map_or(slides.len(), |i| i + 1);
            slides.splice(at..at, new);
            Slides::ChangedInPlace
        }
        "delete" => {
            let ids: Vec<String> = items(input.get("ids")).iter().map(|v| js_string(Some(v))).collect();
            slides.retain(|s| !id_of(s).is_some_and(|id| ids.contains(&id)));
            Slides::Replaced
        }
        other => return Err(refuse(500, format!("Unknown action \"{other}\"."))),
    };
    set(deck, "slides", Value::Arr(slides));
    Ok(done)
}

/// The deck store, as the chat's tool uses it.
pub trait Decks {
    fn get(&self, id: &str) -> Result<Option<Value>, Refusal>;
    /// A new deck for the chat (or the one it has).
    fn create(&self, title: &str, conv_id: &str) -> Result<Value, Refusal>;
    /// [`update_deck`] on the deck's file.
    fn update(&self, id: &str, edit: &mut dyn FnMut(&mut Value) -> Result<Slides, Refusal>) -> Result<Value, Refusal>;
}

/// The "slides" tool as the model is told of it.
pub fn slides_tool_spec() -> Value {
    let kind = |k: &str| obj(vec![("type", Value::text(k))]);
    let texts = |list: &[&str]| Value::Arr(list.iter().map(|s| Value::text(*s)).collect());
    let described = |mut v: Value, text: &str| {
        set(&mut v, "description", Value::text(text));
        v
    };
    let properties = obj(vec![
        ("action", obj(vec![("type", Value::text("string")), ("enum", texts(&["read", "write", "change", "add", "delete"]))])),
        ("id", kind("string")),
        ("title", kind("string")),
        ("theme", obj(vec![("type", Value::text("string")), ("enum", texts(&DECK_THEMES))])),
        ("slides", described(obj(vec![("type", Value::text("array")), ("items", kind("object"))]), "For 'write' and 'add'.")),
        ("slide", described(kind("object"), "For 'change': the slide, with its id.")),
        ("after", described(kind("string"), "For 'add': the slide id to add after.")),
        ("ids", described(obj(vec![("type", Value::text("array")), ("items", kind("string"))]), "For 'delete'.")),
    ]);
    let description = "This chat's slide deck, which the user sees, edits and presents in KesherAI (no PowerPoint needed). Use it whenever the user wants a presentation or slides. action 'read' shows the slides (ids, layouts, text). 'write' replaces the whole deck: title, theme (night, paper, ocean, sunset, forest) and slides. 'change' replaces one slide by id. 'add' adds slides (after the slide id in 'after', or at the end). 'delete' removes slides by id. A slide: {id (short, yours), layout: title | bullets | two | quote | picture, title, bullets: [short points, a few words each, at most 6], more: [the second column for 'two', the source for 'quote', the caption for 'picture'], image: an https picture URL for 'picture', notes: what the presenter says}. Write in the user's language. Read first when the user may have edited it. id: another deck's id (when the user names one, as in #/slides/<id>); leave it out for this chat's own.";
    obj(vec![
        ("name", Value::text("slides")),
        ("description", Value::text(description)),
        ("inputSchema", obj(vec![("type", Value::text("object")), ("properties", properties), ("required", texts(&["action"]))])),
    ])
}

/// The "slides" tool of one chat: what it answers the model. `chat_title` names a new deck when none is given.
pub fn run_slides_tool(decks: &impl Decks, conv_id: &str, chat_title: &str, input: &Value, now_ms: f64) -> Result<String, Refusal> {
    let own_id = chat_deck_id(conv_id);
    let action = input.get("action").filter(|a| **a != Value::Null).map_or_else(|| "read".to_string(), |a| js_string(Some(a)));
    let title = [input.get("title").and_then(Value::as_str), Some(chat_title)].into_iter().flatten().find(|t| !t.is_empty()).unwrap_or("Slides");
    // A deck opened in KesherAI (its "ask" sends its id), or else this chat's own.
    let deck = match input.get("id").and_then(Value::as_str).filter(|other| !other.is_empty() && *other != own_id) {
        Some(other) => decks.get(other).ok().flatten().ok_or_else(|| refuse(500, format!("No deck \"{other}\".")))?,
        None => match decks.get(&own_id)? {
            Some(deck) => deck,
            None => decks.create(title, conv_id)?,
        },
    };
    if action == "read" {
        return Ok(describe_deck(&deck));
    }
    let id = text_of(&deck, "id").unwrap_or_default();
    let saved = decks.update(id, &mut |deck| tool_edit(deck, &action, input, now_ms))?;
    Ok(format!(
        "Saved v{}: {} slides. The user sees it at #/slides/{}.\n{}",
        Value::number(version_number(&saved)).write(),
        items(saved.get("slides")).len(),
        js_string(saved.get("id")),
        describe_deck(&saved)
    ))
}
