//! Spreadsheet persistence and the chat's sheet tool.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex, mpsc};

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{date, js, json::Value};

const MAX_CELLS: usize = 50_000;
const MAX_COLS: usize = 52;
const MAX_ROWS: usize = 2000;
const MAX_VERSIONS: usize = 20;
const MERGE_MS: i64 = 60_000;
static ID: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^(?-u:[\w-]){1,80}$", false));
static REFERENCE: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"^\$?([A-Za-z]{1,2})\$?((?-u:\d){1,5})$", false));
static CARRIAGE_RETURN: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\r", false));

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SheetError {
    pub message: String,
    pub status: Option<u16>,
}

impl SheetError {
    pub fn new(message: impl Into<String>, status: Option<u16>) -> Self {
        Self { message: message.into(), status }
    }
}

impl fmt::Display for SheetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for SheetError {}

type Result<T> = std::result::Result<T, SheetError>;

/// A sheet's owned-file transaction. No replacement text means leave the file alone.
pub type SheetEdit<'a> = dyn FnMut(Option<&str>) -> Result<(Option<String>, Value)> + 'a;

/// Storage for direct children of a sheet directory. File arguments are validated basenames.
pub trait SheetDisk {
    fn list(&self, dir: &Path) -> Result<Vec<String>>;
    fn read(&self, dir: &Path, name: &str) -> Result<Option<String>>;
    /// Read and conditionally replace under the file lock, with durable private (0600) writes.
    /// Supply invalid JSON as-is so the store refuses to overwrite it.
    fn edit(&self, dir: &Path, name: &str, change: &mut SheetEdit<'_>) -> Result<Value>;
    /// Remove only this directory entry under its file lock. Absence is success.
    fn remove(&self, dir: &Path, name: &str) -> Result<()>;
}

/// Clock and UUID inputs from the caller.
pub trait SheetRuntime {
    fn now_ms(&self) -> f64;
    fn random_uuid(&self) -> String;
}

pub struct SheetStore {
    dir: String,
    writes: Mutex<()>,
    listeners: Mutex<HashMap<String, Vec<mpsc::Sender<i64>>>>,
}

impl SheetStore {
    pub fn new(dir: impl Into<String>) -> Self {
        Self { dir: dir.into(), writes: Mutex::new(()), listeners: Mutex::new(HashMap::new()) }
    }

    /// Revisions published after a successful update, or -1 after a successful removal.
    pub fn subscribe(&self, id: &str) -> mpsc::Receiver<i64> {
        let (tx, rx) = mpsc::channel();
        self.listeners.lock().unwrap().entry(id.to_owned()).or_default().push(tx);
        rx
    }

    fn emit(&self, id: &str, revision: i64) {
        if let Some(listeners) = self.listeners.lock().unwrap().get_mut(id) {
            listeners.retain(|listener| listener.send(revision).is_ok());
        }
    }

    fn dir(&self) -> &Path {
        Path::new(&self.dir)
    }

    pub fn list(&self, disk: &impl SheetDisk) -> Result<Value> {
        let mut sheets = Vec::new();
        for name in disk.list(self.dir()).unwrap_or_default() {
            let Some(id) = name.strip_suffix(".json") else { continue };
            let Ok(Some(sheet)) = self.get(disk, id) else { continue };
            if !truthy(&sheet) {
                continue;
            }
            let cells = field(&sheet, "cells");
            if matches!(cells, Value::Null) {
                return Err(SheetError::new("Cannot convert undefined or null to object", None));
            }
            let mut summary = object([]);
            for key in ["id", "title"] {
                if let Some(value) = sheet.get(key) {
                    put(&mut summary, key, value.clone());
                }
            }
            let count = match cells {
                Value::Str(text) => js::len(text),
                Value::Arr(items) => items.len(),
                _ => entries(cells).len(),
            };
            put(&mut summary, "cells", Value::number(count as f64));
            if truthy(field(&sheet, "convId")) {
                put(&mut summary, "convId", field(&sheet, "convId").clone());
            }
            if let Some(updated) = sheet.get("updatedAt") {
                put(&mut summary, "updatedAt", updated.clone());
            }
            sheets.push(summary);
        }
        // The persisted timestamps are ISO UTC strings of fixed width.
        sheets.sort_by(|a, b| field(b, "updatedAt").as_str().cmp(&field(a, "updatedAt").as_str()));
        Ok(Value::Arr(sheets))
    }

    pub fn get(&self, disk: &impl SheetDisk, id: &str) -> Result<Option<Value>> {
        let name = file(id)?;
        disk.read(self.dir(), &name)
            .ok().flatten().filter(|text| !text.is_empty())
            .map(|text| parse_sheet(&text)).transpose()
    }

    pub fn create(
        &self, disk: &impl SheetDisk, runtime: &impl SheetRuntime,
        title: &str, cells: &Value, conv_id: Option<&str>,
    ) -> Result<Value> {
        let conv_id = conv_id.filter(|id| !id.is_empty());
        let id = match conv_id {
            Some(chat) => {
                let id = format!("chat-{chat}");
                if let Some(had) = self.get(disk, &id)?.filter(truthy) {
                    return Ok(had);
                }
                id
            }
            None => runtime.random_uuid(),
        };
        let title = js::head(js::trim(title), 160);
        let mut sheet = object([
            ("id", Value::text(&id)),
            ("title", Value::text(if title.is_empty() { "Sheet" } else { title })),
            ("cells", set_cells(&Value::Null, cells, false)),
            ("cols", Value::number(8.0)),
            ("rows", Value::number(30.0)),
        ]);
        if let Some(chat) = conv_id {
            put(&mut sheet, "convId", Value::text(chat));
        }
        put(&mut sheet, "rev", Value::number(0.0));
        put(&mut sheet, "updatedAt", Value::text(date::iso(runtime.now_ms())));
        grow(&mut sheet)?;
        disk.edit(self.dir(), &file(&id)?, &mut |text| match text.filter(|s| !s.is_empty()) {
            Some(text) => Ok((None, parse_sheet(text)?)),
            None => Ok((Some(sheet.write()), sheet.clone())),
        })
    }

    pub fn update(
        &self, disk: &impl SheetDisk, runtime: &impl SheetRuntime, id: &str,
        mut change: impl FnMut(&mut Value) -> Result<()>, force: bool,
    ) -> Result<Value> {
        let _write = self.writes.lock().unwrap();
        let sheet = disk.edit(self.dir(), &file(id)?, &mut |text| {
            let text = text.filter(|s| !s.is_empty()).ok_or_else(|| SheetError::new("No such sheet.", Some(404)))?;
            let mut sheet = parse_sheet(text)?;
            let mut before = object([]);
            for (key, source) in [("rev", "rev"), ("at", "updatedAt"), ("title", "title"), ("cells", "cells"), ("cols", "cols"), ("rows", "rows")] {
                if let Some(value) = sheet.get(source) {
                    put(&mut before, key, value.clone());
                }
            }
            change(&mut sheet)?;
            if entries(field(&sheet, "cells")).len() > MAX_CELLS {
                return Err(SheetError::new(format!("A sheet holds at most {MAX_CELLS} cells."), Some(413)));
            }
            grow(&mut sheet)?;
            for (key, max) in [("cols", MAX_COLS), ("rows", MAX_ROWS)] {
                let n = js_number(field(&sheet, key));
                put(&mut sheet, key, Value::number(n.min(max as f64)));
            }
            keep_version(&mut sheet, before, force);
            let rev = js_number(field(&sheet, "rev")) + 1.0;
            put(&mut sheet, "rev", Value::number(rev));
            put(&mut sheet, "updatedAt", Value::text(date::iso(runtime.now_ms())));
            Ok((Some(sheet.write()), sheet))
        })?;
        self.emit(id, js_number(field(&sheet, "rev")) as i64);
        Ok(sheet)
    }

    pub fn save(&self, disk: &impl SheetDisk, runtime: &impl SheetRuntime, id: &str, input: &Value) -> Result<Value> {
        self.update(disk, runtime, id, |sheet| {
            if !same_value(input.get("rev"), sheet.get("rev")) {
                return Err(SheetError::new("The sheet changed; load it and save again.", Some(409)));
            }
            let cells = set_cells(field(sheet, "cells"), field(input, "changes"), true);
            put(sheet, "cells", cells);
            change_title(sheet, field(input, "title"));
            for (key, max) in [("cols", MAX_COLS), ("rows", MAX_ROWS)] {
                if let Some(value) = input.get(key) {
                    let n = round(js_number(value));
                    let n = if n == 0.0 || n.is_nan() { js_number(field(sheet, key)) } else { n };
                    put(sheet, key, Value::number(n.clamp(1.0, max as f64)));
                }
            }
            Ok(())
        }, false)
    }

    pub fn restore(&self, disk: &impl SheetDisk, runtime: &impl SheetRuntime, id: &str, rev: &Value) -> Result<Value> {
        self.update(disk, runtime, id, |sheet| {
            let version = versions(sheet).iter().find(|v| same_value(v.get("rev"), Some(rev)))
                .ok_or_else(|| SheetError::new("No such version.", Some(404)))?.clone();
            for key in ["title", "cells", "cols", "rows"] {
                put(sheet, key, field(&version, key).clone());
            }
            Ok(())
        }, true)
    }

    pub fn remove(&self, disk: &impl SheetDisk, id: &str) -> Result<()> {
        disk.remove(self.dir(), &file(id)?)?;
        self.emit(id, -1);
        Ok(())
    }
}

/// The same data-directory string shares one store between all callers.
pub fn sheet_store_for(dir: &str) -> Arc<SheetStore> {
    static STORES: LazyLock<Mutex<HashMap<String, Arc<SheetStore>>>> = LazyLock::new(Default::default);
    STORES.lock().unwrap().entry(dir.to_owned()).or_insert_with(|| Arc::new(SheetStore::new(dir))).clone()
}

pub struct SheetTool<'a, Title> {
    store: &'a SheetStore,
    conv_id: &'a str,
    title: Title,
}

pub fn sheet_tools<'a, Title: Fn() -> String>(store: &'a SheetStore, conv_id: &'a str, title: Title) -> [SheetTool<'a, Title>; 1] {
    [SheetTool { store, conv_id, title }]
}

impl<Title: Fn() -> String> SheetTool<'_, Title> {
    pub fn definition(&self) -> Value {
        object([
            ("risk", Value::text("read")),
            ("spec", object([
                ("name", Value::text("sheet")),
                ("description", Value::text(concat!(
                    "This chat's spreadsheet, which the user sees and edits in KesherAI (no Excel needed): use it for tables to calculate, track or sort (budgets, grades, schedules, lists). ",
                    "Cells by address (A1, B2…); a value starting with = is a formula: + - * / ^, A1:B9 ranges, SUM AVERAGE MIN MAX COUNT COUNTA ROUND ABS SQRT IF AND OR NOT LEN UPPER LOWER CONCAT, comparisons, & joins text. ",
                    "action 'read' shows every cell (formulas with their values). 'set' writes cells: cells = {\"A1\": \"Course\", \"B2\": \"=SUM(B3:B9)\"}; an empty string clears one. ",
                    "'write' replaces all cells (and title). Put headers in row 1. Write in the user's language. Read first when the user may have edited it. ",
                    "id: another sheet's id (when the user names one, as in #/sheets/<id>); leave it out for this chat's own."
                ))),
                ("inputSchema", object([
                    ("type", Value::text("object")),
                    ("properties", object([
                        ("action", object([
                            ("type", Value::text("string")),
                            ("enum", Value::Arr(["read", "set", "write"].map(Value::text).to_vec())),
                        ])),
                        ("id", object([("type", Value::text("string"))])),
                        ("title", object([("type", Value::text("string"))])),
                        ("cells", object([("type", Value::text("object")), ("description", Value::text("Address → text or formula."))])),
                    ])),
                    ("required", Value::Arr(vec![Value::text("action")])),
                ])),
            ])),
        ])
    }

    pub fn run(&self, disk: &impl SheetDisk, runtime: &impl SheetRuntime, input: &Value) -> Result<Value> {
        let action = match field(input, "action") {
            Value::Null => "read".to_owned(),
            value => js_string(value),
        };
        let own_id = format!("chat-{}", self.conv_id);
        let title = field(input, "title").as_str().filter(|s| !s.is_empty());
        let sheet = if let Some(other) = field(input, "id").as_str().filter(|s| !s.is_empty() && *s != own_id) {
            self.store.get(disk, other).ok().flatten().filter(truthy)
                .ok_or_else(|| SheetError::new(format!("No sheet \"{other}\"."), None))?
        } else if let Some(sheet) = self.store.get(disk, &own_id)?.filter(|v| *v != Value::Null) {
            sheet
        } else {
            let title = title.map(str::to_owned).unwrap_or_else(&self.title);
            self.store.create(disk, runtime, &title, &Value::Null, Some(self.conv_id))?
        };
        let output = if action == "read" {
            describe(&sheet)
        } else {
            let cells = field(input, "cells");
            if !has_entries(cells) {
                return Err(SheetError::new("Give the cells.", None));
            }
            let id = js_string(field(&sheet, "id"));
            let saved = self.store.update(disk, runtime, &id, |sheet| {
                match action.as_str() {
                    "write" => {
                        put(sheet, "cells", set_cells(&Value::Null, cells, false));
                        change_title(sheet, field(input, "title"));
                    }
                    "set" => {
                        let updated = set_cells(field(sheet, "cells"), cells, true);
                        put(sheet, "cells", updated);
                    }
                    _ => return Err(SheetError::new(format!("Unknown action \"{action}\"."), None)),
                }
                Ok(())
            }, true)?;
            format!("Saved v{}. The user sees it at #/sheets/{}.\n{}", js_string(&version_number(&saved)),
                js_string(field(&saved, "id")), js::head(&describe(&saved), 6000))
        };
        Ok(object([("output", Value::text(output))]))
    }
}

fn file(id: &str) -> Result<String> {
    if matches(&ID, id) {
        Ok(format!("{id}.json"))
    } else {
        Err(SheetError::new("Bad sheet id.", Some(400)))
    }
}

fn parse_sheet(text: &str) -> Result<Value> {
    Value::parse(text).ok_or_else(|| SheetError::new("Invalid sheet JSON.", None))
}

fn matches(regex: &RegexMatcher, text: &str) -> bool {
    regex.is_match(text.as_bytes()).expect("fixed pattern")
}

fn replace_all(regex: &RegexMatcher, text: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut end = 0;
    regex.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[end..m.start()]);
        out.push_str(replacement);
        end = m.end();
        true
    }).expect("fixed pattern");
    out.push_str(&text[end..]);
    out
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.to_owned(), value)).collect())
}

fn put(value: &mut Value, key: &str, new: Value) {
    if let Value::Obj(members) = value {
        if let Some((_, value)) = members.iter_mut().find(|(name, _)| name == key) {
            *value = new;
        } else {
            members.push((key.to_owned(), new));
        }
    }
}

fn entries(value: &Value) -> Vec<(&str, &Value)> {
    if let Value::Obj(members) = value {
        let mut entries: Vec<_> = members.iter().map(|(key, value)| (key.as_str(), value)).collect();
        entries.sort_by_key(|(key, _)| {
            key.parse::<u32>().ok().filter(|index| index.to_string() == *key).unwrap_or(u32::MAX)
        });
        entries
    } else {
        Vec::new()
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(x) => *x,
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Value::Str(s) => !s.is_empty(),
        _ => true,
    }
}

fn same_value(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (Some(a @ Value::Num(_)), Some(b @ Value::Num(_))) => a.as_f64() == b.as_f64(),
        (Some(Value::Arr(_) | Value::Obj(_)), _) => false,
        _ => a == b,
    }
}

fn number_text(n: f64) -> String {
    if n.is_nan() {
        "NaN".to_owned()
    } else if n.is_infinite() {
        if n.is_sign_negative() { "-Infinity" } else { "Infinity" }.to_owned()
    } else {
        Value::number(n).write()
    }
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Num(_) => number_text(value.as_f64().unwrap_or(f64::NAN)),
        Value::Arr(items) => items.iter().map(|value| {
            if *value == Value::Null { String::new() } else { js_string(value) }
        }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".to_owned(),
        _ => value.write(),
    }
}

fn parse_number(text: &str) -> f64 {
    let text = js::trim(text);
    match text {
        "" => return 0.0,
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if let Some(prefix) = text.get(..2) {
        let base = match prefix {
            "0x" | "0X" => Some(16),
            "0o" | "0O" => Some(8),
            "0b" | "0B" => Some(2),
            _ => None,
        };
        if let Some(base) = base {
            let digits = &text[2..];
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits.chars().fold(0.0, |n, c| {
                n * f64::from(base) + c.to_digit(base).map_or(f64::NAN, f64::from)
            });
        }
    }
    if text.bytes().any(|b| !matches!(b, b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-')) {
        return f64::NAN;
    }
    text.parse().unwrap_or(f64::NAN)
}

/// `Number(value)` of JavaScript.
pub fn js_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Num(_) => value.as_f64().unwrap_or(f64::NAN),
        _ => parse_number(&js_string(value)),
    }
}

fn round(n: f64) -> f64 {
    let floor = n.floor();
    if n - floor >= 0.5 { floor + 1.0 } else { floor }
}

fn parse_ref(text: &str) -> Option<(usize, usize)> {
    let text = js::trim(text);
    if !matches(&REFERENCE, text) {
        return None;
    }
    let text = text.trim_start_matches('$');
    let split = text.find(|c: char| !c.is_ascii_alphabetic())?;
    let col = text[..split].bytes().fold(0, |n, b| n * 26 + usize::from(b.to_ascii_uppercase() - b'A' + 1));
    let row = text[split..].trim_start_matches('$').parse::<usize>().ok()?;
    (col <= MAX_COLS && row > 0 && row <= MAX_ROWS).then(|| (col - 1, row - 1))
}

fn addr(col: usize, row: usize) -> String {
    let letter = char::from(b'A' + (col % 26) as u8);
    if col < 26 { format!("{letter}{}", row + 1) } else { format!("A{letter}{}", row + 1) }
}

fn grow(sheet: &mut Value) -> Result<()> {
    let mut cols = js_number(field(sheet, "cols"));
    let mut rows = js_number(field(sheet, "rows"));
    for (key, _) in entries(field(sheet, "cells")) {
        let (c, r) = parse_ref(key).ok_or_else(|| SheetError::new("Cannot read properties of undefined (reading 'c')", None))?;
        cols = cols.max((c + 1) as f64);
        rows = rows.max((r + 1) as f64);
    }
    put(sheet, "cols", Value::number(cols));
    put(sheet, "rows", Value::number(rows));
    Ok(())
}

fn set_cells(existing: &Value, raw: &Value, clear: bool) -> Value {
    let mut cells: Vec<_> = entries(existing).into_iter().map(|(key, value)| Some((key.to_owned(), value.clone()))).collect();
    let mut indices: HashMap<_, _> = entries(existing).into_iter().enumerate().map(|(i, (key, _))| (key.to_owned(), i)).collect();
    for (key, value) in entries(raw).into_iter().take(MAX_CELLS) {
        let Some((c, r)) = parse_ref(key) else { continue };
        let key = addr(c, r);
        if *value == Value::Null || value.as_str() == Some("") {
            if let Some(index) = clear.then(|| indices.remove(&key)).flatten() {
                cells[index] = None;
            }
        } else if matches!(value, Value::Str(_) | Value::Num(_)) {
            let value = Value::text(js::head(&replace_all(&CARRIAGE_RETURN, &js_string(value), ""), 2000));
            if let Some(&index) = indices.get(&key) {
                cells[index] = Some((key, value));
            } else {
                indices.insert(key.clone(), cells.len());
                cells.push(Some((key, value)));
            }
        }
    }
    Value::Obj(cells.into_iter().flatten().collect())
}

fn has_entries(value: &Value) -> bool {
    match value {
        Value::Arr(items) => !items.is_empty(),
        Value::Obj(members) => !members.is_empty(),
        _ => false,
    }
}

fn change_title(sheet: &mut Value, value: &Value) {
    if let Some(title) = value.as_str().map(js::trim).filter(|s| !s.is_empty()) {
        put(sheet, "title", Value::text(js::head(title, 160)));
    }
}

fn versions(sheet: &Value) -> &[Value] {
    match field(sheet, "versions") {
        Value::Arr(history) => history,
        _ => &[],
    }
}

fn version_number(sheet: &Value) -> Value {
    match field(sheet, "ver") {
        Value::Null => Value::number((versions(sheet).len() + 1) as f64),
        ver => ver.clone(),
    }
}

fn keep_version(sheet: &mut Value, mut before: Value, force: bool) {
    let merge = !force && !truthy(field(sheet, "sealed")) && versions(sheet).last().is_some_and(|last| {
        match (timestamp(field(&before, "at")), timestamp(field(last, "at"))) {
            (Some(before), Some(last)) => before - last <= MERGE_MS,
            _ => false,
        }
    });
    if force {
        put(sheet, "sealed", Value::Bool(true));
    } else if let Value::Obj(members) = sheet {
        members.retain(|(key, _)| key != "sealed");
    }
    if !merge {
        let ver = version_number(sheet);
        put(&mut before, "ver", ver.clone());
        let mut history: Vec<_> = versions(sheet).iter().skip(versions(sheet).len().saturating_sub(MAX_VERSIONS - 1)).cloned().collect();
        history.push(before);
        put(sheet, "versions", Value::Arr(history));
        let next = match ver {
            Value::Str(s) => Value::text(format!("{s}1")),
            _ => Value::number(js_number(&ver) + 1.0),
        };
        put(sheet, "ver", next);
    }
}

fn timestamp(value: &Value) -> Option<i64> {
    let s = value.as_str()?;
    // All sheet writes use Date.toISOString().
    let n = |start, end| s.get(start..end)?.parse::<i64>().ok();
    let (year, month, day) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    if s.len() != 24 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = if month > 2 { month - 3 } else { month + 9 };
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + (153 * m + 2) / 5 + day - 1;
    Some(days * 86_400_000 + n(11, 13)? * 3_600_000 + n(14, 16)? * 60_000 + n(17, 19)? * 1000 + n(20, 23)?)
}

// The shared TypeScript sheet formatter evaluates formulas before rendering the cell lines.
static TOKEN: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(
    r#"^("(?:[^"]|"")*"|(?-u:\d)+(?:\.(?-u:\d)+)?(?:[eE][+-]?(?-u:\d)+)?|\$?[A-Za-z]{1,2}\$?(?-u:\d){1,5}(?::\$?[A-Za-z]{1,2}\$?(?-u:\d){1,5})?|[A-Za-z][A-Za-z0-9.]*|<=|>=|<>|[-+*/^(),:<>=&%])"#,
    false,
));
static START_NUMBER: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^(?-u:\d)", false));
static START_REF: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"^\$?[A-Za-z]{1,2}\$?(?-u:\d)", false));
static START_CALL: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[A-Za-z]+\(", false));
static START_LETTER: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[A-Za-z]", false));
static DOUBLE_QUOTE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r#""""#, false));
static DOLLAR: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\$", false));
static CELL_ERROR: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"^#(CYCLE|ERR|DIV/0|VALUE|REF|NUM)$", false));
static CRITERION: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"(?s)^(>=|<=|<>|>|<|=)?(.*)$", false));

#[derive(Clone, PartialEq)]
enum CellValue {
    Number(f64),
    Text(String),
    Bool(bool),
}

impl CellValue {
    fn number(&self) -> Eval<f64> {
        match self {
            Self::Number(n) => Ok(*n),
            Self::Bool(v) => Ok(f64::from(u8::from(*v))),
            Self::Text(s) => {
                let n = parse_number(s);
                if n.is_finite() { Ok(n) } else { Err("#VALUE".to_owned()) }
            }
        }
    }

    fn string(&self) -> String {
        match self {
            Self::Number(n) => number_text(*n),
            Self::Bool(v) => v.to_string(),
            Self::Text(s) => s.clone(),
        }
    }

    fn show(&self) -> String {
        match self {
            Self::Number(n) => number_text(round(n * 1e10) / 1e10),
            Self::Bool(v) => if *v { "TRUE" } else { "FALSE" }.to_owned(),
            Self::Text(s) => s.clone(),
        }
    }

    fn truthy(&self) -> bool {
        match self {
            Self::Number(n) => *n != 0.0,
            Self::Bool(v) => *v,
            Self::Text(s) => !s.is_empty(),
        }
    }

    fn empty(&self) -> bool {
        matches!(self, Self::Text(s) if s.is_empty())
    }
}

type Eval<T> = std::result::Result<T, String>;

enum Node<'a> {
    Literal(CellValue),
    Ref(String),
    Range(String, String),
    Neg(Box<Node<'a>>),
    Binary(&'a str, Box<Node<'a>>, Box<Node<'a>>),
    Call(&'a str, Vec<Node<'a>>),
}

const FUNCTIONS: &[&str] = &[
    "SUM", "AVERAGE", "MIN", "MAX", "COUNT", "COUNTA", "ROUND", "ABS", "SQRT", "IF", "AND", "OR",
    "NOT", "LEN", "UPPER", "LOWER", "CONCAT", "MEDIAN", "COUNTIF", "SUMIF",
];

fn formula(mut source: &str) -> Option<Node<'_>> {
    let mut tokens = Vec::new();
    // Consume JavaScript's \s* first, then match at the cursor for /gy.
    loop {
        source = source.trim_start_matches(js::js_space);
        if source.is_empty() {
            break;
        }
        let token = TOKEN.find(source.as_bytes()).ok()??;
        if token.start() != 0 || token.end() == 0 {
            return None;
        }
        tokens.push(&source[..token.end()]);
        source = &source[token.end()..];
    }
    let mut parser = Formula { tokens: &tokens, at: 0 };
    let node = parser.expression(1)?;
    (parser.at == tokens.len()).then_some(node)
}

struct Formula<'a, 't> {
    tokens: &'t [&'a str],
    at: usize,
}

impl<'a> Formula<'a, '_> {
    fn peek(&self) -> &'a str {
        self.tokens.get(self.at).copied().unwrap_or("")
    }

    fn take(&mut self, token: &str) -> bool {
        if self.peek() != token {
            return false;
        }
        self.at += 1;
        true
    }

    fn expression(&mut self, min: u8) -> Option<Node<'a>> {
        let mut lhs = self.unary()?;
        loop {
            let op = self.peek();
            let precedence = match op {
                "=" | "<>" | "<" | ">" | "<=" | ">=" => 1,
                "&" => 2,
                "+" | "-" => 3,
                "*" | "/" => 4,
                "^" => 5,
                _ => break,
            };
            if precedence < min {
                break;
            }
            self.at += 1;
            let rhs = self.expression(precedence + u8::from(op != "^"))?;
            lhs = Node::Binary(op, Box::new(lhs), Box::new(rhs));
        }
        Some(lhs)
    }

    fn unary(&mut self) -> Option<Node<'a>> {
        if self.take("-") {
            return Some(Node::Neg(Box::new(self.unary()?)));
        }
        if self.take("+") {
            return self.unary();
        }
        let node = self.atom()?;
        if self.take("%") {
            Some(Node::Binary("/", Box::new(node), Box::new(Node::Literal(CellValue::Number(100.0)))))
        } else {
            Some(node)
        }
    }

    fn atom(&mut self) -> Option<Node<'a>> {
        let token = *self.tokens.get(self.at)?;
        self.at += 1;
        if token == "(" {
            let expr = self.expression(1)?;
            return self.take(")").then_some(expr);
        }
        if matches(&START_NUMBER, token) {
            return Some(Node::Literal(CellValue::Number(parse_number(token))));
        }
        if let Some(text) = token.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
            return Some(Node::Literal(CellValue::Text(replace_all(&DOUBLE_QUOTE, text, "\""))));
        }
        if matches(&START_REF, token) && !matches(&START_CALL, token) {
            let reference = replace_all(&DOLLAR, token, "").to_ascii_uppercase();
            if let Some((from, to)) = reference.split_once(':') {
                parse_ref(from)?;
                parse_ref(to)?;
                return Some(Node::Range(from.to_owned(), to.to_owned()));
            }
            parse_ref(&reference)?;
            return Some(Node::Ref(reference));
        }
        if matches(&START_LETTER, token) {
            let name = token.to_ascii_uppercase();
            if name == "TRUE" || name == "FALSE" {
                return Some(Node::Literal(CellValue::Number(f64::from(u8::from(name == "TRUE")))));
            }
            let name = FUNCTIONS.iter().copied().find(|candidate| *candidate == name)?;
            if !self.take("(") {
                return None;
            }
            let mut args = Vec::new();
            if self.peek() != ")" {
                args.push(self.expression(1)?);
                while self.take(",") {
                    args.push(self.expression(1)?);
                }
            }
            return self.take(")").then_some(Node::Call(name, args));
        }
        None
    }
}

struct Compute<'a> {
    cells: HashMap<&'a str, &'a str>,
    values: HashMap<String, CellValue>,
    busy: HashSet<String>,
}

impl Compute<'_> {
    fn get(&mut self, address: &str) -> Eval<CellValue> {
        if let Some(value) = self.values.get(address) {
            return Ok(value.clone());
        }
        let raw = self.cells.get(address).copied().unwrap_or("");
        let value = if let Some(source) = raw.strip_prefix('=') {
            if !self.busy.insert(address.to_owned()) {
                return Err("#CYCLE".to_owned());
            }
            let result = formula(source).ok_or_else(|| "#ERR".to_owned()).and_then(|node| self.eval(&node));
            self.busy.remove(address);
            match result {
                Ok(CellValue::Number(n)) if !n.is_finite() => CellValue::Text("#DIV/0".to_owned()),
                Ok(value) => value,
                Err(error) if error == "#CYCLE" => return Err(error),
                Err(error) => CellValue::Text(error),
            }
        } else {
            let number = parse_number(raw);
            if !js::trim(raw).is_empty() && number.is_finite() {
                CellValue::Number(number)
            } else {
                CellValue::Text(raw.to_owned())
            }
        };
        self.values.insert(address.to_owned(), value.clone());
        Ok(value)
    }

    fn reference(&mut self, address: &str) -> Eval<CellValue> {
        let value = self.get(address)?;
        match value {
            CellValue::Text(error) if matches(&CELL_ERROR, &error) => Err(error),
            value => Ok(value),
        }
    }

    fn range(&mut self, from: &str, to: &str) -> Eval<Vec<CellValue>> {
        let (c1, r1) = parse_ref(from).expect("parsed reference");
        let (c2, r2) = parse_ref(to).expect("parsed reference");
        let mut values = Vec::new();
        for row in r1.min(r2)..=r1.max(r2) {
            for col in c1.min(c2)..=c1.max(c2) {
                values.push(self.reference(&addr(col, row))?);
            }
        }
        Ok(values)
    }

    fn eval(&mut self, node: &Node<'_>) -> Eval<CellValue> {
        match node {
            Node::Literal(value) => Ok(value.clone()),
            Node::Ref(address) => self.reference(address),
            Node::Range(..) => Err("#VALUE".to_owned()),
            Node::Neg(expr) => Ok(CellValue::Number(-self.eval(expr)?.number()?)),
            Node::Binary(op, lhs, rhs) => binary(op, self.eval(lhs)?, self.eval(rhs)?),
            Node::Call(name, args) => {
                let lists = args.iter().map(|arg| match arg {
                    Node::Range(from, to) => self.range(from, to),
                    _ => Ok(vec![self.eval(arg)?]),
                }).collect::<Eval<Vec<_>>>()?;
                call(name, &lists)
            }
        }
    }
}

fn binary(op: &str, a: CellValue, b: CellValue) -> Eval<CellValue> {
    use CellValue::{Bool, Number, Text};
    Ok(match op {
        "+" => Number(a.number()? + b.number()?),
        "-" => Number(a.number()? - b.number()?),
        "*" => Number(a.number()? * b.number()?),
        "/" => {
            let divisor = b.number()?;
            if divisor == 0.0 {
                return Err("#DIV/0".to_owned());
            }
            Number(a.number()? / divisor)
        }
        "^" => {
            let (base, exponent) = (a.number()?, b.number()?);
            Number(if base.abs() == 1.0 && exponent.is_infinite() { f64::NAN } else { base.powf(exponent) })
        }
        "&" => Text(a.string() + &b.string()),
        "=" => Bool(a == b || (!matches!(a, Text(_)) && !matches!(b, Text(_)) && a.number()? == b.number()?)),
        "<>" => Bool(a != b),
        "<" => Bool(a.number()? < b.number()?),
        ">" => Bool(a.number()? > b.number()?),
        "<=" => Bool(a.number()? <= b.number()?),
        ">=" => Bool(a.number()? >= b.number()?),
        _ => unreachable!("parsed operator"),
    })
}

fn numeric(value: &CellValue) -> Option<f64> {
    match value {
        CellValue::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

fn call(name: &str, lists: &[Vec<CellValue>]) -> Eval<CellValue> {
    use CellValue::{Bool, Number, Text};
    let flat = lists.iter().flatten();
    let nums = flat.clone().filter_map(numeric);
    let list = |i: usize| lists.get(i).map_or(&[][..], Vec::as_slice);
    let raw = |i: usize| list(i).first();
    let num = |i| raw(i).map_or(Ok(0.0), CellValue::number);
    let text = || raw(0).map_or_else(String::new, CellValue::string);
    let truth = |i| raw(i).is_some_and(CellValue::truthy);
    let sum = |values: std::iter::FilterMap<_, _>| values.fold(0.0, |sum, n| sum + n);
    Ok(match name {
        "SUM" => Number(sum(nums)),
        "AVERAGE" => {
            let count = nums.clone().count();
            if count == 0 {
                return Err("#DIV/0".to_owned());
            }
            Number(sum(nums) / count as f64)
        }
        "MIN" => Number(nums.reduce(f64::min).unwrap_or(0.0)),
        "MAX" => Number(nums.reduce(f64::max).unwrap_or(0.0)),
        "COUNT" => Number(nums.count() as f64),
        "COUNTA" => Number(flat.filter(|v| !v.empty()).count() as f64),
        "ROUND" => {
            let factor = 10f64.powf(round(num(1)?));
            Number(round(num(0)? * factor) / factor)
        }
        "ABS" => Number(num(0)?.abs()),
        "SQRT" => {
            let n = num(0)?;
            if n < 0.0 {
                return Err("#NUM".to_owned());
            }
            Number(n.sqrt())
        }
        "IF" => {
            let condition = truth(0);
            raw(if condition { 1 } else { 2 }).cloned().unwrap_or(Bool(condition))
        }
        "AND" => Bool(flat.clone().all(CellValue::truthy)),
        "OR" => Bool(flat.clone().any(CellValue::truthy)),
        "NOT" => Bool(!truth(0)),
        "LEN" => Number(js::len(&text()) as f64),
        "UPPER" => Text(text().to_uppercase()),
        "LOWER" => Text(text().to_lowercase()),
        "CONCAT" => Text(flat.map(CellValue::string).collect()),
        "MEDIAN" => {
            let mut nums = flat.filter(|v| !v.empty()).map(CellValue::number).collect::<Eval<Vec<_>>>()?;
            nums.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let mid = nums.len() / 2;
            Number(match nums.len() {
                0 => 0.0,
                n if n % 2 == 1 => nums[mid],
                _ => (nums[mid - 1] + nums[mid]) / 2.0,
            })
        }
        "COUNTIF" => Number(list(0).iter().filter(|value| meets(value, raw(1))).count() as f64),
        "SUMIF" => {
            let sums = if lists.len() > 2 { list(2) } else { list(0) };
            Number(list(0).iter().zip(sums).fold(0.0, |total, (value, sum)| {
                match sum {
                    Number(n) if meets(value, raw(1)) => total + n,
                    _ => total,
                }
            }))
        }
        _ => unreachable!("parsed function"),
    })
}

fn meets(value: &CellValue, criterion: Option<&CellValue>) -> bool {
    if let Some(criterion @ (CellValue::Number(_) | CellValue::Bool(_))) = criterion {
        return value == criterion || matches!(value, CellValue::Text(s) if !s.is_empty()
            && Some(parse_number(s)) == criterion.number().ok());
    }
    let want = criterion.map_or_else(String::new, CellValue::string);
    debug_assert!(matches(&CRITERION, &want));
    let (op, want) = [">=", "<=", "<>", ">", "<", "="].into_iter()
        .find_map(|op| want.strip_prefix(op).map(|rest| (op, rest))).unwrap_or(("=", &want));
    let wn = parse_number(want);
    let vn = match value {
        CellValue::Number(n) => *n,
        CellValue::Text(s) if !js::trim(s).is_empty() => parse_number(s),
        _ => f64::NAN,
    };
    if !js::trim(want).is_empty() && wn.is_finite() && vn.is_finite() {
        return match op {
            ">" => vn > wn, ">=" => vn >= wn, "<" => vn < wn, "<=" => vn <= wn, "<>" => vn != wn, _ => vn == wn,
        };
    }
    let equal = value.string().to_lowercase() == want.to_lowercase();
    match op {
        "<>" => !equal,
        "=" => equal,
        _ => false,
    }
}

fn describe(sheet: &Value) -> String {
    use std::fmt::Write;
    let mut cells: Vec<_> = entries(field(sheet, "cells")).into_iter().filter_map(|(address, raw)| {
        let (col, row) = parse_ref(address)?;
        Some((row, col, address, raw.as_str()?))
    }).collect();
    let mut compute = Compute {
        cells: cells.iter().map(|(_, _, address, raw)| (*address, *raw)).collect(),
        values: HashMap::new(),
        busy: HashSet::new(),
    };
    for (_, _, address, _) in &cells {
        if let Err(error) = compute.get(address) {
            compute.values.insert((*address).to_owned(), CellValue::Text(error));
        }
    }
    cells.sort_by_key(|&(row, col, _, _)| (row, col));
    let [title, cols, rows] = ["title", "cols", "rows"].map(|key| sheet.get(key).map_or_else(|| "undefined".to_owned(), js_string));
    let mut out = format!("Sheet \"{title}\" ({cols} columns × {rows} rows), {} cells:", cells.len());
    for (_, _, address, raw) in cells.into_iter().take(3000) {
        let _ = write!(out, "\n{address}: {raw}");
        if let Some(value) = compute.values.get(address).filter(|_| raw.starts_with('=')) {
            let _ = write!(out, " → {}", value.show());
        }
    }
    out
}
