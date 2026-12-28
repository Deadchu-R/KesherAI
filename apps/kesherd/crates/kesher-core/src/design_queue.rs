//! The design queue the PC shares with the hub, and the designs' summary list (SD5.3), as a library: the same rules as
//! packages/core/src/design-queue.ts and design-proposals-light.ts, with the small parts of shared design-agents.ts and
//! task-category.ts they use; those stay the ones in use: change them together. Nothing calls it yet. Two things of
//! `shared` come in from the caller: the design rules text and the submission check (`parseDesignSubmission`).
//! `tests/design_queue.rs` replays a fixture that the TypeScript writes (tools/identity/fixtures/design-queue.ts).

use std::collections::HashMap;

use kesher_base::js;

use crate::chat_search::is_letter;
use crate::js_exp::{exp, Exp};
use crate::json::Value;
use crate::tasks::task_file;
use crate::websocket::{base64, sha1};

const TITLE_PREFIX: &str = "KesherAI-D#";
const BOARDS_BASE: &str = "https://deadchu-r.github.io/KesherAI/design/";
const ITEM_TITLE_CHARS: usize = 200;
/// Prompts one outbox may hold.
pub const OUTBOX_ITEMS: usize = 10;
const SCREEN_CHARS: usize = 120;
const DESIGN_TITLE_CHARS: usize = 160;
const VARIANTS: usize = 2;
/// The prefix of a revision item's id.
pub const REVISION_PREFIX: &str = "rev-";
/// The most characters of a design's notes the summary carries.
pub const SUMMARY_NOTES_CHARS: usize = 600;
/// The most characters of a note, or of a render error.
pub const SUMMARY_NOTE_CHARS: usize = 300;
const CATEGORIES: [&str; 20] = ["0a", "0b", "redesign", "0c", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "engines", "models", "editors", "study", "platform", "future"];

/// The inbox task fields the queue reads.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub goal: Option<String>,
    pub kind: Option<String>,
    pub status: String,
    pub category: Option<String>,
    pub category_manual: bool,
    pub source: Option<String>,
}

/// The proposal fields the queue reads.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Proposal {
    pub id: String,
    pub title: String,
    pub screen: String,
    /// `new` or `change`.
    pub kind: String,
    pub state: String,
    pub note: Option<String>,
    pub notes: Option<String>,
    pub task_id: Option<String>,
}

/// One public board.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Board {
    pub title: String,
    pub title_en: Option<String>,
    pub route: Option<String>,
    /// `{viewport, url}` objects.
    pub images: Vec<Value>,
}

/// One item of the outbox.
#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub id: String,
    pub title: String,
    pub prompt: String,
}

/// What the queue is built from.
pub struct Input<'a> {
    pub tasks: &'a [Task],
    pub proposals: &'a [Proposal],
    /// The public boards, when the PC could read them.
    pub boards: Option<&'a [Board]>,
    /// True when a text holds something private: that item is held back.
    pub leaks: &'a dyn Fn(&str) -> bool,
    /// Design ids already saved from an agent's chat.
    pub done: &'a [String],
    /// The most items ([`OUTBOX_ITEMS`] as the TypeScript's default).
    pub limit: usize,
    /// shared `designRules()`.
    pub rules: &'a dyn Fn() -> String,
}

fn words(s: &str) -> String {
    s.to_lowercase().split(|c| !is_letter(c)).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// The current board's picture for a screen (shared `boardImageFor`).
pub fn board_image_for(boards: &[Board], screen: &str, viewport: &str) -> Option<String> {
    let q = words(screen);
    if js::len(&q) < 2 {
        return None;
    }
    let names = |t: &str| {
        let x = words(t);
        js::len(&x) > 1 && (x.contains(&q) || q.contains(&x))
    };
    let hit = boards.iter().find(|b| [b.title.as_str(), b.title_en.as_deref().unwrap_or(""), b.route.as_deref().unwrap_or("")].iter().any(|t| names(t)))?;
    let of = |i: &Value| i.get("viewport").and_then(Value::as_str) == Some(viewport);
    let image = hit.images.iter().find(|i| of(i)).or_else(|| hit.images.first())?;
    image.get("url").and_then(Value::as_str).filter(|u| u.starts_with(BOARDS_BASE)).map(str::to_string)
}

fn title_of(id: &str, screen: &str) -> String {
    let flat = js::one_space(screen);
    js::head(&format!("{TITLE_PREFIX}{id} {}", js::trim(&flat)), ITEM_TITLE_CHARS).into()
}

struct Job<'a> {
    id: &'a str,
    screen: &'a str,
    change_kind: &'a str,
    change: &'a str,
    why: &'a str,
    note: &'a str,
    board: Option<&'a str>,
    phone: Option<&'a str>,
}

fn clip(s: &str, n: usize) -> String {
    js::head(js::trim(&s.replace('\r', "")), n).into()
}

/// shared `designTaskPrompt`.
fn task_prompt(j: &Job<'_>) -> String {
    let new = j.change_kind == "new";
    let mut parts = vec![
        format!("Design task {TITLE_PREFIX}{}: {}: \"{}\".", j.id, if new { "a new KesherAI screen" } else { "a new look for an existing KesherAI screen" }, clip(j.screen, SCREEN_CHARS)),
        format!("What to {}:\n{}", if new { "design" } else { "change" }, clip(j.change, 2500)),
    ];
    if !js::trim(j.why).is_empty() {
        parts.push(format!("Why (the goal or the research finding behind it):\n{}", clip(j.why, 2000)));
    }
    if !js::trim(j.note).is_empty() {
        parts.push(format!("The owner sent the last design back with this note. Fix exactly this:\n{}", clip(j.note, 1200)));
    }
    parts.push(match j.board {
        Some(url) => {
            let phone = j.phone.map_or(String::new(), |p| format!("\nPhone: {p}"));
            format!("The current board (a picture; open it to see the screen as it is now): {url}{phone}\nAll boards: {BOARDS_BASE} (index.md and boards.json list every screen's pictures).")
        }
        None => format!("No board exists for this screen yet. All boards, to match their look: {BOARDS_BASE} (index.md and boards.json list every screen's pictures)."),
    });
    parts.join("\n\n")
}

fn screen_of(t: &Task) -> String {
    const ASK: &str = "Design the screen \"";
    let goal = t.goal.as_deref().unwrap_or("");
    let quoted = goal.match_indices(ASK).find_map(|(at, _)| {
        let rest = &goal[at + ASK.len()..];
        rest.find('"').map(|end| &rest[..end]).filter(|name| (2..=SCREEN_CHARS).contains(&js::len(name)))
    });
    if let Some(name) = quoted {
        return name.into();
    }
    let cut = exp!(i r"^(?:עיצוב|design)\s*[:\-–]?\s*").replace(&t.title, "");
    let cut = js::trim(&cut);
    if cut.is_empty() { t.title.clone() } else { cut.into() }
}

/// The task's place in the category order (`categoryRank(categoryOf(t))`).
fn rank(t: &Task) -> usize {
    let own = t.category.as_deref().filter(|c| task_file::is_category(c));
    let category = match own.filter(|_| t.category_manual) {
        Some(c) => c,
        None => task_file::category_from_title(&t.title)
            .or(own)
            .unwrap_or_else(|| task_file::classify_category(&t.title, t.source.as_deref().unwrap_or(""), t.goal.as_deref().unwrap_or(""))),
    };
    CATEGORIES.iter().position(|c| *c == category).unwrap_or(CATEGORIES.len())
}

/// The design items for the outbox and the shared rules (`buildDesignQueue`).
pub fn build_design_queue(input: &Input<'_>) -> (Vec<Item>, String) {
    let by_id: HashMap<&str, &Proposal> = input.proposals.iter().map(|p| (p.id.as_str(), p)).collect();
    let task_of = |p: &'_ Proposal| p.task_id.clone().filter(|t| !t.is_empty());
    // A redo (`rev-<proposal>`) blocks the task of the proposal it redoes.
    let root = |mut task: String| {
        for _ in 0..20 {
            let original = task.strip_prefix(REVISION_PREFIX).and_then(|id| by_id.get(id)).and_then(|p| task_of(p));
            let Some(next) = original else { break };
            task = next;
        }
        task
    };
    let blocked: Vec<String> = input.proposals.iter().filter(|p| ["new", "accepted", "published", "folder", "changes"].contains(&p.state.as_str())).filter_map(task_of).map(root).collect();
    let image = |screen: &str, viewport| input.boards.and_then(|b| board_image_for(b, screen, viewport)).filter(|u| !u.is_empty());
    let mut items = Vec::new();
    let mut make = |job: Job<'_>| {
        if input.done.iter().any(|d| d == job.id) {
            return;
        }
        let (board, phone) = (image(job.screen, "desktop"), image(job.screen, "phone"));
        let prompt = task_prompt(&Job { board: board.as_deref(), phone: phone.as_deref(), ..job });
        if !(input.leaks)(&prompt) {
            items.push(Item { id: job.id.into(), title: title_of(job.id, job.screen), prompt });
        }
    };
    for p in input.proposals {
        let Some(note) = p.note.as_deref().filter(|n| p.state == "changes" && !js::trim(n).is_empty()) else { continue };
        let said = p.notes.as_deref().filter(|n| !n.is_empty()).map_or(String::new(), |n| format!("\nWhat the last design said it does:\n{n}"));
        let change = format!("Redo the design \"{}\" for the screen \"{}\" with the note below.{said}", p.title, p.screen);
        let id = format!("{REVISION_PREFIX}{}", p.id);
        make(Job { id: &id, screen: &p.screen, change_kind: &p.kind, change: &change, why: "", note, board: None, phone: None });
    }
    let mut tasks: Vec<(&Task, usize)> = input
        .tasks
        .iter()
        .filter(|t| t.kind.as_deref() == Some("design") && ["waiting", "queued", "deferred-quota"].contains(&t.status.as_str()) && !blocked.contains(&t.id))
        .map(|t| (t, rank(t)))
        .collect();
    tasks.sort_by_key(|t| t.1);
    for (t, _) in tasks {
        let screen = screen_of(t);
        let kind = if image(&screen, "desktop").is_some() { "change" } else { "new" };
        make(Job { id: &t.id, screen: &screen, change_kind: kind, change: &t.title, why: t.goal.as_deref().unwrap_or(""), note: "", board: None, phone: None });
    }
    items.truncate(input.limit);
    let ending = if items.is_empty() { String::new() } else { (input.rules)() };
    (items, ending)
}

/// The arguments `chatDesignSubmission` hands to `parseDesignSubmission` for a design found in an agent's chat, or
/// `None` when it has no page. The caller checks and sanitizes them.
pub fn chat_design_arguments(id: &str, title: &str, notes: &str, pages: &[String]) -> Option<Value> {
    // The id is matched as text: design ids hold letters, digits, `_` and `-` only.
    let literal: String = id.to_ascii_lowercase().chars().flat_map(|c| [r".^$*+?()[]{}|\".contains(c).then_some('\\'), Some(c)]).flatten().collect();
    let lead = Exp::any_case(&format!(r"^\W*kesherai-d\#{literal}\s*[:\-–—]?\s*")).replace(title, "");
    let mut screen = js::head(js::trim(&lead), SCREEN_CHARS);
    if screen.is_empty() {
        screen = id;
    }
    let (main, rest) = pages.split_first().filter(|(main, _)| !main.is_empty())?;
    let member = |k: &str, v: Value| (k.to_string(), v);
    let mut all = vec![
        member("title", Value::text(js::head(title, DESIGN_TITLE_CHARS))),
        member("screen", Value::text(screen)),
        member("kind", Value::text(if id.starts_with(REVISION_PREFIX) { "change" } else { "new" })),
        member("html", Value::text(main.as_str())),
        member("notes", Value::text(notes)),
        member("task_id", Value::text(id)),
    ];
    if !rest.is_empty() {
        let variants = rest.iter().take(VARIANTS).zip('B'..).map(|(html, label)| Value::Obj(vec![member("label", Value::text(label.to_string())), member("html", Value::text(html.as_str()))]));
        all.push(member("variants", Value::Arr(variants.collect())));
    }
    Some(Value::Obj(all))
}

/// The public boards, flat, from `boards.json` (`boardsOf`). `None` where the TypeScript throws (a board that is
/// `null`).
pub fn boards_of(json: &Value) -> Option<Vec<Board>> {
    let mut out = Vec::new();
    let Some(Value::Arr(groups)) = json.get("groups") else { return Some(out) };
    for group in groups {
        let Some(Value::Arr(boards)) = group.get("boards") else { continue };
        for b in boards {
            if *b == Value::Null {
                return None;
            }
            let word = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
            let (Some(title), Some(Value::Arr(images))) = (word(b, "title"), b.get("images")) else { continue };
            let images = images.iter().filter(|i| word(i, "viewport").is_some() && word(i, "url").is_some()).cloned().collect();
            out.push(Board { title, title_en: word(b, "titleEn"), route: word(b, "route"), images });
        }
    }
    Some(out)
}

/// The cached reader of the public `boards.json` (`boardsReader`): a copy is good for an hour, a failed read keeps the
/// last good one, and with none the next read waits ten minutes. The fetch and the clock come from the caller.
#[derive(Debug, Default)]
pub struct BoardsReader {
    last: Option<(f64, Vec<Board>)>,
    retry_at: f64,
}

impl BoardsReader {
    /// Whether a new read is due.
    pub fn stale(&self, now: f64) -> bool {
        match &self.last {
            Some((at, _)) => now - at >= 3_600_000.0,
            None => now >= self.retry_at,
        }
    }

    /// The boards known now, without reading.
    pub fn known(&self) -> Option<&[Board]> {
        self.last.as_ref().map(|(_, b)| b.as_slice())
    }

    /// The boards, read again first when the copy is old. `get` gives the address as parsed JSON.
    pub fn read(&mut self, now: f64, get: &mut dyn FnMut(&str) -> Result<Value, String>) -> Option<&[Board]> {
        if self.stale(now) {
            match get(&format!("{BOARDS_BASE}boards.json")).ok().and_then(|json| boards_of(&json)) {
                Some(boards) if !boards.is_empty() => self.last = Some((now, boards)),
                Some(_) => self.retry_at = now + 600_000.0,
                None => match &mut self.last {
                    Some(last) => last.0 = now - 3_000_000.0,
                    None => self.retry_at = now + 600_000.0,
                },
            }
        }
        self.known()
    }
}

// ---- design-proposals-light.ts ----

/// `o[key] = value`: a key that is there keeps its place.
fn set(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(had) => had.1 = value,
        None => members.push((key.into(), value)),
    }
}

fn cut(v: &Value, n: usize) -> Value {
    match v {
        Value::Str(s) => Value::text(js::head(s, n)),
        other => other.clone(),
    }
}

/// A design as the summary list carries it (`summaryProposal`): every field, the long texts cut.
pub fn summary_proposal(p: &Value) -> Value {
    let mut out = match p {
        Value::Obj(m) => m.clone(),
        _ => Vec::new(),
    };
    set(&mut out, "lite", Value::text("summary"));
    for (key, most) in [("notes", SUMMARY_NOTES_CHARS), ("note", SUMMARY_NOTE_CHARS), ("renderError", SUMMARY_NOTE_CHARS)] {
        if let Some(v) = p.get(key) {
            set(&mut out, key, cut(v, most));
        }
    }
    Value::Obj(out)
}

/// A design as the canvas index carries it (`canvasIndexItem`).
pub fn canvas_index_item(p: &Value, ahead: Option<f64>, game: bool) -> Value {
    let mut out: Vec<(String, Value)> = Vec::new();
    let mut put = |key: &str, v: Option<&Value>| {
        if let Some(v) = v {
            out.push((key.into(), v.clone()));
        }
    };
    for key in ["id", "title", "screen", "state", "receivedAt", "render"] {
        put(key, p.get(key));
    }
    put("v", p.get("renderedAt").filter(|v| **v != Value::Null).or_else(|| p.get("receivedAt")));
    let waiting = p.get("render").and_then(Value::as_str) == Some("waiting");
    put("ahead", ahead.filter(|_| waiting).map(Value::number).as_ref());
    put("game", (waiting && game).then_some(Value::Bool(true)).as_ref());
    for key in ["updateOf", "supersededBy"] {
        put(key, p.get(key).filter(|v| v.as_str().is_some_and(|s| !s.is_empty())));
    }
    Value::Obj(out)
}

/// A short tag of a serialized list (`listRev`): 22 characters of its SHA-1 as base64url.
pub fn list_rev(body: &str) -> String {
    let all = base64(&sha1(body.as_bytes())).replace('+', "-").replace('/', "_");
    all[..22].into()
}
