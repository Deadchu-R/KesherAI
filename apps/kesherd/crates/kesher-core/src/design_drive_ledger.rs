//! What the Google Drive copy of a design batch has put in Drive: `core/design-drive-ledger.ts`. Library only: nothing
//! calls it. Pure: reading and writing the file is the caller's.

use std::collections::HashSet;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_files::name_order;
use crate::json::Value;
use kesher_base::js;

/// Most batches kept.
pub const LEDGER_KEEP: usize = 10;
/// The relative path of the batch index.
pub const INDEX_FILE: &str = "index.json";
const MAX_FILES: usize = 2000;

/// A file that is in Drive.
#[derive(Debug, Clone, PartialEq)]
pub struct LedgerFile {
    pub id: String,
    pub link: String,
    pub size: f64,
}

/// One design: its folder name and files.
#[derive(Debug, Clone, PartialEq)]
pub struct Design {
    pub folder: String,
    pub files: Vec<String>,
}

/// One batch's Drive record. The maps keep the TypeScript's order of members.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Ledger {
    pub batch_id: String,
    pub at: String,
    pub plan: Vec<Design>,
    pub batch_folder: Option<String>,
    pub folders: Vec<(String, String)>,
    pub files: Vec<(String, LedgerFile)>,
    pub errors: Vec<(String, String)>,
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts(list: &[String]) -> Value {
    Value::Arr(list.iter().map(|s| Value::text(s.as_str())).collect())
}

fn design(d: &Design) -> Value {
    obj(vec![("folder", Value::text(d.folder.as_str())), ("files", texts(&d.files))])
}

fn map<T>(members: &[(String, T)], value: impl Fn(&T) -> Value) -> Value {
    Value::Obj(members.iter().map(|(k, v)| (k.clone(), value(v))).collect())
}

fn look<'a, T>(members: &'a [(String, T)], key: &str) -> Option<&'a T> {
    members.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

impl Ledger {
    /// The object the TypeScript writes.
    pub fn to_value(&self) -> Value {
        let text = |s: &String| Value::text(s.as_str());
        let mut members = vec![
            ("batchId", Value::text(self.batch_id.as_str())),
            ("at", Value::text(self.at.as_str())),
            ("plan", Value::Arr(self.plan.iter().map(design).collect())),
            ("folders", map(&self.folders, text)),
            ("files", map(&self.files, |f| obj(vec![("id", text(&f.id)), ("link", text(&f.link)), ("size", Value::number(f.size))]))),
            ("errors", map(&self.errors, text)),
        ];
        members.extend(self.batch_folder.as_ref().map(|f| ("batchFolder", text(f))));
        obj(members)
    }
}

/// `newLedger`.
pub fn new_ledger(batch_id: &str, at: &str, plan: &[Design]) -> Ledger {
    Ledger { batch_id: batch_id.to_string(), at: at.to_string(), plan: plan.to_vec(), ..Ledger::default() }
}

/// The relative path of one design file.
pub fn rel_path(folder: &str, file: &str) -> String {
    format!("{folder}/{file}")
}

/// Every relative path of the batch: the index first, then each design's files.
pub fn all_paths(ledger: &Ledger) -> Vec<String> {
    let designs = ledger.plan.iter().flat_map(|p| p.files.iter().map(|f| rel_path(&p.folder, f)));
    std::iter::once(INDEX_FILE.to_string()).chain(designs).collect()
}

/// The files not in Drive yet, in upload order.
pub fn pending_paths(ledger: &Ledger) -> Vec<String> {
    let mut paths = all_paths(ledger);
    paths.retain(|p| look(&ledger.files, p).is_none());
    paths
}

/// `ledgerView`: what the card and the chat show.
pub fn ledger_view(ledger: &Ledger) -> Value {
    let all = all_paths(ledger).len();
    let pending: Vec<Value> = pending_paths(ledger)
        .into_iter()
        .map(|file| {
            let error = look(&ledger.errors, &file).filter(|e| !e.is_empty()).map(|e| ("error", Value::text(e.as_str())));
            obj(std::iter::once(("file", Value::Str(file))).chain(error).collect())
        })
        .collect();
    let drive_folder = |id: &str| Value::Str(format!("https://drive.google.com/drive/folders/{id}"));
    let designs = ledger
        .plan
        .iter()
        .filter_map(|p| {
            let id = look(&ledger.folders, &p.folder).filter(|id| !id.is_empty())?;
            let mut members = vec![("folder", Value::text(p.folder.as_str())), ("link", drive_folder(id))];
            let board = look(&ledger.files, &rel_path(&p.folder, "board.html")).filter(|f| !f.link.is_empty());
            members.extend(board.map(|f| ("board", Value::text(f.link.as_str()))));
            Some(obj(members))
        })
        .collect();
    let mut view = vec![("uploaded", Value::number((all - pending.len()) as f64)), ("total", Value::number(all as f64)), ("pending", Value::Arr(pending))];
    view.extend(ledger.batch_folder.as_deref().filter(|f| !f.is_empty()).map(|f| ("link", drive_folder(f))));
    view.push(("designs", Value::Arr(designs)));
    obj(view)
}

/// The array index a member name is, which JavaScript puts before the other members.
fn index(key: &str) -> Option<u32> {
    key.parse::<u32>().ok().filter(|n| *n < u32::MAX && n.to_string() == key)
}

/// An object's members in the order `Object.entries` gives them after `JSON.parse`.
fn entries(value: Option<&Value>) -> Vec<(&str, &Value)> {
    let mut out: Vec<(&str, &Value)> = Vec::new();
    if let Some(Value::Obj(members)) = value {
        for (key, v) in members {
            match out.iter_mut().find(|(k, _)| k == key) {
                Some((_, old)) => *old = v,
                None => out.push((key, v)),
            }
        }
    }
    out.sort_by_key(|(k, _)| index(k).map_or((true, 0), |n| (false, n)));
    out
}

fn is_id(s: &str) -> bool {
    (1..=200).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

fn is_rel(s: &str) -> bool {
    (1..=300).contains(&js::len(s)) && !s.contains('\0')
}

fn is_drive_link(s: &str) -> bool {
    static LINK: OnceLock<RegexMatcher> = OnceLock::new();
    let link = LINK.get_or_init(|| js::pattern(r"^https://drive\.google\.com/(?-u:[\w\-./?=&%]){1,300}$", false));
    js::found(link, s)
}

/// `cleanLedger`: a record read from disk with every field checked; `None` when it is not one.
pub fn clean_ledger(raw: &Value) -> Option<Ledger> {
    let id = |v: Option<&Value>| v.and_then(Value::as_str).filter(|s| is_id(s)).map(str::to_string);
    let batch_id = id(raw.get("batchId"))?;
    let at = raw.get("at").and_then(Value::as_str)?;
    let Some(Value::Arr(given)) = raw.get("plan") else { return None };
    let mut plan = Vec::new();
    let mut count = 0;
    for p in given.iter().take(500) {
        if *p == Value::Null {
            return None;
        }
        let Some(folder) = p.get("folder").and_then(Value::as_str).filter(|f| is_rel(f)) else { continue };
        let Some(Value::Arr(files)) = p.get("files") else { continue };
        let files: Vec<String> = files.iter().filter_map(Value::as_str).filter(|f| is_rel(f)).take(50).map(str::to_string).collect();
        count += files.len();
        if count > MAX_FILES {
            break;
        }
        plan.push(Design { folder: folder.to_string(), files });
    }
    let mut out = Ledger { batch_id, at: js::head(at, 40).to_string(), plan, batch_folder: id(raw.get("batchFolder")), ..Ledger::default() };
    let planned: HashSet<&str> = out.plan.iter().map(|p| p.folder.as_str()).collect();
    let folders: Vec<(String, String)> = entries(raw.get("folders")).into_iter().filter(|(k, _)| planned.contains(k)).filter_map(|(k, v)| Some((k.to_string(), id(Some(v))?))).collect();
    out.folders = folders;
    let known: HashSet<String> = all_paths(&out).into_iter().collect();
    for (key, f) in entries(raw.get("files")) {
        let link = f.get("link").and_then(Value::as_str).filter(|l| is_drive_link(l));
        let (true, Some(id), Some(link)) = (known.contains(key), id(f.get("id")), link) else { continue };
        let size = f.get("size").and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0).unwrap_or(0.0);
        out.files.push((key.to_string(), LedgerFile { id, link: link.to_string(), size }));
    }
    for (key, v) in entries(raw.get("errors")) {
        let Some(error) = v.as_str() else { continue };
        if known.contains(key) && look(&out.files, key).is_none() {
            out.errors.push((key.to_string(), js::head(error, 200).to_string()));
        }
    }
    Some(out)
}

/// `pruneLedgers`: the newest [`LEDGER_KEEP`] records by `at`, keyed by batch id.
pub fn prune_ledgers(all: &[Ledger]) -> Vec<Ledger> {
    let mut keep = all.to_vec();
    keep.sort_by(|a, b| name_order(&b.at, &a.at));
    keep.truncate(LEDGER_KEEP);
    keep.sort_by_key(|l| index(&l.batch_id).map_or((true, 0), |n| (false, n)));
    keep
}
