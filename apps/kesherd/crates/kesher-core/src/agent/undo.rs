//! A run's changes (session.ts `receipt`, `runDiff`, `undoRun`, `undoRunHunk`, `undo`, `rememberChange`): what a run
//! changed, its diff, and putting files back. A file changed since the run is left alone unless the user forces it.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;

use super::api::{RunFile, RunFiles, UndoStore};
use super::diff::{make_diff, undo_hunk};
use super::js::{head, len};
use super::text::line_delta;
use crate::json::{Nullable, Value, Wire};

/// SHA-1 of a text, in hex.
fn sha1(text: &str) -> String {
    let mut h: [u32; 5] = [0x6745_2301, 0xEFCD_AB89, 0x98BA_DCFE, 0x1032_5476, 0xC3D2_E1F0];
    let mut data = text.as_bytes().to_vec();
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&(text.len() as u64 * 8).to_be_bytes());
    for block in data.chunks(64) {
        let mut w = [0u32; 80];
        for (i, four) in block.chunks(4).enumerate() {
            w[i] = u32::from_be_bytes([four[0], four[1], four[2], four[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A82_7999),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let next = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*word);
            (e, d, c, b, a) = (d, c, b.rotate_left(30), a, next);
        }
        for (total, part) in h.iter_mut().zip([a, b, c, d, e]) {
            *total = total.wrapping_add(part);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

/// A content fingerprint ("none" for no file).
pub fn fingerprint(text: Option<&str>) -> String {
    text.map_or_else(|| "none".to_string(), sha1)
}

fn read(path: &str) -> Option<String> {
    fs::read(path).ok().map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

fn put_back(path: &str, before: Option<&str>) -> Result<(), String> {
    match before {
        Some(text) => fs::write(path, text).map_err(|e| e.to_string()),
        None => match fs::remove_file(path) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        },
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// What an action tells the chat: an event's type and members, and a note for the model's next turn.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Told {
    /// The event, as `type` and its members (the session adds `seq` and `at`).
    pub event: Option<(&'static str, Vec<(String, Value)>)>,
    /// A user-role message added to the conversation.
    pub message: Option<String>,
}

fn told(kind: &'static str, members: Vec<(&str, Value)>, message: Option<String>) -> Told {
    Told { event: Some((kind, members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())), message }
}

fn strings(list: &[String]) -> Value {
    Value::Arr(list.iter().map(Value::text).collect())
}

/// What `undo_run` did.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Undone {
    /// The files put back, as shown.
    pub files: Vec<String>,
    /// The files changed since the run, so nothing was touched.
    pub conflicts: Vec<String>,
    /// What to tell the chat.
    pub told: Told,
}

/// The changes of a session: what its tools wrote, and what each run changed.
pub struct Changes<'a> {
    /// Each write, with the file's text before it (`None`: there was none), oldest first.
    pub made: Vec<(PathBuf, Option<String>)>,
    runs: BTreeMap<String, RunFiles>,
    store: &'a mut dyn UndoStore,
    show: &'a dyn Fn(&str) -> String,
}

impl<'a> Changes<'a> {
    /// `show` writes a full path as the chat shows it.
    pub fn new(store: &'a mut dyn UndoStore, show: &'a dyn Fn(&str) -> String) -> Changes<'a> {
        Changes { made: Vec::new(), runs: BTreeMap::new(), store, show }
    }

    /// Remembers a file change, so it can be put back.
    pub fn remember(&mut self, path: impl Into<PathBuf>, before: Option<String>) {
        self.made.push((path.into(), before));
    }

    fn kept(&self, run: &str) -> Result<RunFiles, String> {
        self.runs.get(run).cloned().or_else(|| self.store.load(run).ok().flatten()).ok_or_else(|| "This run's earlier files are no longer kept.".to_string())
    }

    fn keep(&mut self, run: &str, files: RunFiles) {
        // A store that fails leaves the run in memory only, as the TypeScript does.
        if files.files.is_empty() {
            self.runs.remove(run);
            let _ = self.store.remove(run);
        } else {
            let _ = self.store.save(run, &files);
            self.runs.insert(run.to_string(), files);
        }
    }

    /// The receipt of the writes made since number `from`, kept under the new id `run`.
    pub fn receipt(&mut self, from: usize, run: &str) -> Told {
        let mut seen = HashSet::new();
        let mut shown = Vec::new();
        let mut kept = RunFiles { files: Vec::new() };
        for (path, before) in self.made.get(from..).unwrap_or_default() {
            let path = path.to_string_lossy().into_owned();
            if !seen.insert(path.clone()) {
                continue;
            }
            let now = read(&path);
            if now == *before {
                continue;
            }
            let (added, removed) = line_delta(before.as_deref().unwrap_or_default(), now.as_deref().unwrap_or_default());
            let kind = if before.is_none() { "new" } else if now.is_none() { "deleted" } else { "changed" };
            shown.push(object(vec![("path", Value::text((self.show)(&path))), ("kind", Value::text(kind)), ("added", Value::number(added as f64)), ("removed", Value::number(removed as f64))]));
            kept.files.push(RunFile { path, before: Nullable(before.clone()), after: fingerprint(now.as_deref()) });
        }
        if shown.is_empty() {
            return Told::default();
        }
        self.keep(run, kept);
        told("receipt", vec![("run", Value::text(run)), ("files", Value::Arr(shown))], None)
    }

    /// Each file's diff from before the run to now, in the run's order; long ones are cut.
    pub fn run_diff(&self, run: &str) -> Result<Vec<Value>, String> {
        let kept = self.kept(run)?;
        let mut room = 400_000usize;
        let mut out = Vec::new();
        for f in &kept.files {
            let shown = (self.show)(&f.path);
            let mut diff = make_diff(&shown, f.before.0.as_deref(), &read(&f.path).unwrap_or_default());
            if len(&diff) > room {
                diff = format!("{}\n… (cut: the diff is too long to show here)", head(&diff, room));
            }
            room = room.saturating_sub(len(&diff));
            out.push(object(vec![("path", Value::text(shown)), ("diff", Value::text(diff))]));
        }
        Ok(out)
    }

    /// Puts back every file of a run, or the one shown as `only`.
    pub fn undo_run(&mut self, run: &str, force: bool, only: Option<&str>) -> Result<Undone, String> {
        let kept = self.kept(run)?;
        let chosen: Vec<&RunFile> = kept.files.iter().filter(|f| only.is_none_or(|o| (self.show)(&f.path) == o)).collect();
        if only.is_some() && chosen.is_empty() {
            return Err("That file is not part of this run.".to_string());
        }
        let conflicts: Vec<String> = chosen.iter().filter(|f| fingerprint(read(&f.path).as_deref()) != f.after).map(|f| (self.show)(&f.path)).collect();
        if !conflicts.is_empty() && !force {
            return Ok(Undone { conflicts, ..Undone::default() });
        }
        for f in &chosen {
            put_back(&f.path, f.before.0.as_deref())?;
        }
        let paths: HashSet<&str> = chosen.iter().map(|f| f.path.as_str()).collect();
        self.made.retain(|(p, _)| !paths.contains(p.to_string_lossy().as_ref()));
        let left = RunFiles { files: kept.files.iter().filter(|f| !paths.contains(f.path.as_str())).cloned().collect() };
        let files: Vec<String> = chosen.iter().map(|f| (self.show)(&f.path)).collect();
        let joined = files.join(", ");
        let message = if only.is_none() && left.files.is_empty() {
            format!("(The user undid all your changes from one run: {joined}. Those files are as they were before it.)")
        } else {
            format!("(The user undid your changes to {joined} from one run; that file is as it was before it. Your other changes stay.)")
        };
        self.keep(run, left);
        let told = told("undo_run", vec![("run", Value::text(run)), ("files", strings(&files))], Some(message));
        Ok(Undone { files, conflicts, told })
    }

    /// Puts back one change of one file of a run.
    pub fn undo_run_hunk(&mut self, run: &str, only: &str, hunk: usize) -> Result<Undone, String> {
        let mut kept = self.kept(run)?;
        let at = kept.files.iter().position(|f| (self.show)(&f.path) == only).ok_or("That file is not part of this run.")?;
        let path = kept.files[at].path.clone();
        let before = kept.files[at].before.0.clone().ok_or("This file is new in this run; put back the whole file instead.")?;
        let next = undo_hunk(&before, &read(&path).unwrap_or_default(), hunk).ok_or("That change no longer fits the file. Open the review again.")?;
        fs::write(&path, &next).map_err(|e| e.to_string())?;
        let back = next == before;
        if back {
            kept.files.remove(at);
        } else {
            kept.files[at].after = fingerprint(Some(&next));
        }
        self.keep(run, kept);
        let message = format!("(The user undid one of your changes to {only} from one run. Read the file again before changing it.)");
        if !back {
            return Ok(Undone { told: Told { event: None, message: Some(message) }, ..Undone::default() });
        }
        self.made.retain(|(p, _)| p.to_string_lossy() != path);
        let files = vec![only.to_string()];
        let told = told("undo_run", vec![("run", Value::text(run)), ("files", strings(&files))], Some(message));
        Ok(Undone { files, conflicts: Vec::new(), told })
    }

    /// Puts back the last write; `None` when there is none.
    pub fn undo(&mut self) -> Result<Option<(String, Told)>, String> {
        let Some((path, before)) = self.made.pop() else { return Ok(None) };
        let path = path.to_string_lossy().into_owned();
        put_back(&path, before.as_deref())?;
        let shown = (self.show)(&path);
        let restored = if before.is_none() { "deleted" } else { "previous" };
        let message = format!("(The user undid your last change to {shown}.)");
        let told = told("undo", vec![("path", Value::text(&shown)), ("restored", restored.to_string().to_value())], Some(message));
        Ok(Some((shown, told)))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn fingerprints_are_sha1() {
        assert_eq!(super::fingerprint(Some("abc")), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(super::fingerprint(None), "none");
    }
}
