//! The design doc's canvas and its boards (SD5.2), as a library: the same rules as packages/core/src/design-canvas.ts,
//! which stays the one in use: change both together. Nothing calls it yet. The canvas stays a JSON value, so every key
//! this code does not know is kept. `tests/design_canvas.rs` replays a fixture that the TypeScript writes
//! (tools/identity/fixtures/design-canvas.ts).

use kesher_base::js;

use crate::js_coerce;
use crate::json::Value;
use crate::local_time;

/// The width a computer board takes on the canvas.
pub const BOARD_WIDTH_DESKTOP: f64 = 1200.0;
/// The width a phone board takes.
pub const BOARD_WIDTH_PHONE: f64 = 390.0;
/// The room kept beside each board for its notes.
pub const SIDE_ROOM: f64 = 40.0 + 260.0 + 80.0;
const NOTE_PAD: f64 = 28.0;
const NOTE_ABOVE: f64 = 340.0;
/// The height a newest note is taken to have.
pub const NOTE_H: f64 = 300.0;
const ROW_GAP: f64 = 900.0;

fn text(s: &str) -> Value {
    Value::text(s)
}

fn num(x: f64) -> Value {
    Value::number(x)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `o[key] = value`: a key that is there keeps its place.
fn set(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(had) => had.1 = value,
        None => members.push((key.into(), value)),
    }
}

fn members(v: Option<&Value>) -> Vec<(String, Value)> {
    match v {
        Some(Value::Obj(m)) => m.clone(),
        _ => Vec::new(),
    }
}

fn items(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn has(m: &[(String, Value)], key: &str) -> bool {
    m.iter().any(|(k, v)| k == key && *v != Value::Null)
}

/// A member as arithmetic reads it: anything but a number gives `NaN`.
fn side(board: &Value, key: &str) -> f64 {
    board.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

/// The canvas's four parts, taken out to be changed and put back where they were.
struct Parts {
    whole: Vec<(String, Value)>,
    boards: Vec<(String, Value)>,
    order: Vec<Value>,
    notes: Vec<(String, Value)>,
    note_order: Vec<Value>,
}

impl Parts {
    fn of(canvas: &Value) -> Parts {
        Parts {
            whole: members(Some(canvas)),
            boards: members(canvas.get("boards")),
            order: items(canvas.get("order")),
            notes: members(canvas.get("notes")),
            note_order: items(canvas.get("noteOrder")),
        }
    }

    fn back(mut self) -> Value {
        set(&mut self.whole, "boards", Value::Obj(self.boards));
        set(&mut self.whole, "order", Value::Arr(self.order));
        set(&mut self.whole, "notes", Value::Obj(self.notes));
        set(&mut self.whole, "noteOrder", Value::Arr(self.note_order));
        Value::Obj(self.whole)
    }

    fn board(&self, name: &str) -> Option<&Value> {
        self.boards.iter().find(|(k, _)| k == name).map(|(_, v)| v)
    }

    fn list_note(&mut self, id: &str) {
        if !self.note_order.iter().any(|k| k.as_str() == Some(id)) {
            self.note_order.push(text(id));
        }
    }
}

/// An empty canvas (`emptyCanvas`).
pub fn empty_canvas() -> Value {
    let none = || Value::Obj(Vec::new());
    let list = || Value::Arr(Vec::new());
    object(vec![
        ("v", num(3.0)),
        ("title", text("KesherAI — design")),
        ("attachments", list()),
        ("boards", none()),
        ("createdOnFiles", object(vec![("at", text(&local_time::iso(0.0))), ("v", num(1.0))])),
        ("designSystems", list()),
        ("launch", object(vec![("view", text("canvas"))])),
        ("noteOrder", list()),
        ("notes", none()),
        ("order", list()),
        ("pages", list()),
    ])
}

/// Reads canvas.json text (`readCanvas`). Text that is not JSON is an error with this library's own words.
pub fn read_canvas(body: &str) -> Result<Value, String> {
    if js::trim(body).is_empty() {
        return Ok(empty_canvas());
    }
    let read = js_coerce::as_parsed(Value::parse(body).ok_or("canvas.json is not JSON")?);
    let Value::Obj(mut whole) = read else { return Err("canvas.json is not an object".into()) };
    for (key, fallback) in [("boards", Value::Obj(Vec::new())), ("order", Value::Arr(Vec::new())), ("notes", Value::Obj(Vec::new())), ("noteOrder", Value::Arr(Vec::new()))] {
        if !has(&whole, key) {
            set(&mut whole, key, fallback);
        }
    }
    Ok(Value::Obj(whole))
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

/// The `.dc.html` board for one shot (`boardHtml`; the TypeScript's locale is "he" by default).
pub fn board_html(title: &str, w: f64, h: f64, png_base64: &str, locale: &str) -> String {
    let t = escape(title);
    let dir = if locale == "he" { "rtl" } else { "ltr" };
    let (w, h) = (num(w).write(), num(h).write());
    format!(
        "<!doctype html>\n<html lang=\"{locale}\" dir=\"{dir}\"><head><meta charset=\"utf-8\"><title>{t}</title><script src=\"./support.js\"></script></head>\n\
         <body><x-dc><helmet><style>body{{margin:0;background:#121213}}</style></helmet>\
         <div class=\"b\" style=\"width:{w}px;height:{h}px;position:relative;overflow:hidden\"><img src=\"data:image/png;base64,{png_base64}\" style=\"width:{w}px;height:{h}px;display:block\" alt=\"{t}\"></div></x-dc>\
         <script type=\"text/x-dc\" data-dc-script data-props='{{\"$preview\":{{\"width\":{w},\"height\":{h}}}}}'>class Component extends DCLogic {{ renderVals() {{ return {{}}; }} }}</script></body></html>"
    )
}

/// What changed between two renders.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RenderDiff {
    pub added: Vec<String>,
    pub changed: Vec<String>,
    pub same: Vec<String>,
    pub removed: Vec<String>,
}

/// A rendered board as far as the comparison goes.
#[derive(Debug, Clone, PartialEq)]
pub struct Shot {
    pub name: String,
    pub hash: String,
    pub title: String,
}

/// Compares this render with the last one (`diffRenders`).
pub fn diff_renders(before: &[Shot], now: &[Shot]) -> RenderDiff {
    let mut d = RenderDiff::default();
    for b in now {
        match before.iter().find(|o| o.name == b.name) {
            None => d.added.push(b.name.clone()),
            Some(old) if old.hash != b.hash || old.title != b.title => d.changed.push(b.name.clone()),
            Some(_) => d.same.push(b.name.clone()),
        }
    }
    d.removed = before.iter().filter(|o| !now.iter().any(|b| b.name == o.name)).map(|o| o.name.clone()).collect();
    d
}

#[derive(Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn overlaps(a: Rect, b: Rect) -> bool {
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

fn rect(b: &Value) -> Rect {
    Rect { x: side(b, "x"), y: side(b, "y"), w: side(b, "w"), h: side(b, "h") }
}

/// `Math.max` of two, where `NaN` wins.
fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// Where a note for a board goes so it covers no design (`notePlace`): x, y and width. `None` when the canvas has no
/// such board.
pub fn note_place(canvas: &Value, name: &str, h: f64) -> Option<(f64, f64, f64)> {
    place(&members(canvas.get("boards")), name, h)
}

fn place(boards: &[(String, Value)], name: &str, h: f64) -> Option<(f64, f64, f64)> {
    let b = rect(&boards.iter().find(|(k, _)| k == name)?.1);
    let free = |r: Rect| !boards.iter().filter(|(k, _)| k != name).any(|(_, o)| overlaps(r, rect(o)));
    let above = Rect { x: b.x - NOTE_PAD, y: b.y - NOTE_PAD - NOTE_ABOVE, w: b.w + 2.0 * NOTE_PAD, h };
    if free(above) {
        return Some((above.x, above.y, above.w));
    }
    let beside = Rect { x: b.x + b.w + 40.0, y: b.y, w: 260.0, h };
    if free(beside) {
        return Some((beside.x, beside.y, beside.w));
    }
    Some((b.x, b.y + b.h + 40.0, max(260.0, b.w)))
}

/// One board to put on the canvas after a render.
#[derive(Debug, Clone, PartialEq)]
pub struct MergeBoard {
    pub name: String,
    pub title: String,
    pub group: String,
    pub w: f64,
    pub h: f64,
}

/// The canvas after a render (`mergeCanvas`). `notes` is the owner's note per board, in order.
pub fn merge_canvas(canvas: &Value, boards: &[MergeBoard], added: &[String], changed: &[String], notes: &[(String, String)]) -> Value {
    let mut c = Parts::of(canvas);
    let fresh: Vec<&MergeBoard> = boards.iter().filter(|b| c.board(&b.name).is_none()).collect();
    for b in boards {
        if let Some(old) = c.board(&b.name) {
            let mut new = members(Some(old));
            set(&mut new, "w", num(b.w));
            set(&mut new, "h", num(b.h));
            set(&mut new, "title", text(&b.title));
            set(&mut c.boards, &b.name, Value::Obj(new));
        }
    }
    let mut groups: Vec<&str> = Vec::new();
    for b in &fresh {
        if !groups.contains(&b.group.as_str()) {
            groups.push(&b.group);
        }
    }
    for g in groups {
        // New rows, below everything already on the canvas.
        let y = c.boards.iter().fold(0.0, |low, (_, b)| max(low, side(b, "y") + side(b, "h"))) + ROW_GAP;
        let mut x = 0.0;
        let row: Vec<&&MergeBoard> = fresh.iter().filter(|b| b.group == g).collect();
        let wide = row.iter().filter(|r| r.w > BOARD_WIDTH_PHONE);
        for b in wide.chain(row.iter().filter(|r| r.w <= BOARD_WIDTH_PHONE)) {
            set(&mut c.boards, &b.name, object(vec![("x", num(x)), ("y", num(y)), ("w", num(b.w)), ("h", num(b.h)), ("title", text(&b.title))]));
            if !c.order.iter().any(|n| n.as_str() == Some(&b.name)) {
                c.order.push(text(&b.name));
            }
            x += b.w + SIDE_ROOM;
        }
        let id = format!("dg-{g}");
        if !has(&c.notes, &id) {
            let title = object(vec![("x", num(0.0)), ("y", num(y - NOTE_ABOVE - NOTE_PAD - 260.0)), ("w", num(240.0)), ("maxW", num(max(1820.0, x))), ("text", text(g)), ("kind", text("title1"))]);
            set(&mut c.notes, &id, title);
            c.note_order.push(text(&id));
        }
    }
    // The newest notes: only on this render's new and changed boards.
    let marked: Vec<&String> = added.iter().chain(changed).filter(|n| c.board(n).is_some()).collect();
    if !marked.is_empty() {
        c.notes.retain(|(k, _)| !k.starts_with("mk-"));
        c.note_order.retain(|k| !k.as_str().is_some_and(|k| k.starts_with("mk-")));
        for (i, n) in marked.iter().enumerate() {
            let title = c.board(n).and_then(|b| b.get("title")).and_then(Value::as_str).unwrap_or("undefined");
            let label = format!("{}: {title}", if added.contains(n) { "חדש" } else { "עודכן" });
            let (x, y, w) = place(&c.boards, n, NOTE_H).expect("a marked board");
            let note = object(vec![("x", num(x)), ("y", num(y)), ("w", num(w)), ("text", text(&format!("🆕 הכי חדש · {label}"))), ("fill", text("orange")), ("size", text("xl")), ("bold", Value::Bool(true))]);
            let id = format!("mk-newest{i}");
            set(&mut c.notes, &id, note);
            c.note_order.push(text(&id));
        }
    }
    apply_board_notes(&c.back(), notes)
}

/// Puts the owner's per-board notes on the canvas and removes cleared ones (`applyBoardNotes`).
pub fn apply_board_notes(canvas: &Value, notes: &[(String, String)]) -> Value {
    let mut c = Parts::of(canvas);
    for (name, body) in notes {
        let id = format!("dn-{}", name.strip_suffix(".dc.html").unwrap_or(name));
        let trimmed = js::trim(body);
        let Some(b) = c.board(name).filter(|_| !trimmed.is_empty()) else {
            c.notes.retain(|(k, _)| *k != id);
            c.note_order.retain(|k| k.as_str() != Some(&id));
            continue;
        };
        // In the side room every row keeps, below the place a newest note beside the board would take.
        let note = object(vec![("x", num(side(b, "x") + side(b, "w") + 40.0)), ("y", num(side(b, "y") + NOTE_H + 20.0)), ("w", num(260.0)), ("text", text(&format!("💬 {trimmed}")))]);
        set(&mut c.notes, &id, note);
        c.list_note(&id);
    }
    // `applyBoardNotes` copies the notes and their order only.
    set(&mut c.whole, "notes", Value::Obj(c.notes));
    set(&mut c.whole, "noteOrder", Value::Arr(c.note_order));
    Value::Obj(c.whole)
}
