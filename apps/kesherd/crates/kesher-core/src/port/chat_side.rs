//! K46, what a chat keeps beside itself (coach.ts, routes/coach.ts, helper-store.ts). One route: `GET /api/coach/profile`,
//! `coach.json` with the two settings the app names in `x-kesher-learn` and `x-kesher-model`. The rest is a library that
//! nothing asks for yet: helpers, checks and background commands run in the app, and the app is the profile's one writer
//! (it learns after a coach's model turn). The usage totals, the reports and a command's output are answered in
//! `usage.rs`, `chat_reports.rs` and `background_output.rs`.
#![allow(dead_code)] // most of it the app does not call yet

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::agent_rules::js_space;
use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::store_files::{as_javascript, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/coach/profile", handle: |req, host| profile(req, host).unwrap_or_else(Response::declined) }];

/// The most of `coach.json` that is read here (60 notes of 300 characters are far less).
const MAX_PROFILE: u64 = 1024 * 1024;

fn profile(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let learn = match super::header_text(req.head, "x-kesher-learn")?.as_str() {
        "true" => true,
        "false" => false,
        _ => return None,
    };
    let model = super::header_text(req.head, "x-kesher-model").map_or(Value::Null, Value::Str);
    let file = host.data_dir()?.join("coach.json");
    let saved = if fs::metadata(&file).is_err_and(|e| e.kind() == io::ErrorKind::NotFound) {
        Profile::default()
    } else {
        Profile::saved(&read_text(&file, MAX_PROFILE)?)?
    };
    let Value::Obj(mut members) = saved.value() else { return None };
    members.push(("learn".into(), Value::Bool(learn)));
    members.push(("modelId".into(), model));
    let out = Value::Obj(members);
    as_javascript(&out).then(|| Response::ok(&out))
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

fn head(text: &str, n: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(n).collect::<Vec<_>>())
}

fn trim(text: &str) -> &str {
    text.trim_matches(js_space)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

const KINDS: [&str; 7] = ["prompt", "tool", "mcp", "skill", "model", "setting", "plugin"];

/// The coach's JSON out of a model's answer: its suggestions (6 at most) and learned notes.
pub(super) fn parse_coach_json(text: &str) -> (Vec<Value>, Vec<String>) {
    let mut clean = String::new();
    let mut rest = text;
    while let Some(open) = rest.find("<think>") {
        let Some(close) = rest[open + 7..].find("</think>") else { break };
        clean.push_str(&rest[..open]);
        rest = &rest[open + 7 + close + 8..];
    }
    clean.push_str(rest);
    let none = (Vec::new(), Vec::new());
    let (Some(start), Some(end)) = (clean.find('{'), clean.rfind('}')) else { return none };
    let Some(json) = clean.get(start..=end).and_then(Value::parse) else { return none };
    let list = |k: &str| match json.get(k) {
        Some(Value::Arr(a)) => Some(a.as_slice()),
        None | Some(Value::Null) => Some(&[] as &[Value]),
        _ => None,
    };
    // A list that is not one fails as a whole, as `.flatMap` of it would.
    let (Some(suggestions), Some(learned)) = (list("suggestions"), list("learned")) else { return none };
    let suggestions = suggestions
        .iter()
        .filter_map(|x| {
            let get = |k: &str| x.get(k).and_then(Value::as_str);
            let (title, why) = (get("title")?, get("why")?);
            let kind = get("kind").filter(|k| KINDS.contains(k)).unwrap_or("prompt");
            let mut members = vec![("kind", Value::Str(kind.into())), ("title", Value::Str(title.into())), ("why", Value::Str(why.into()))];
            if let Some(example) = get("example").filter(|e| !trim(e).is_empty()) {
                members.push(("example", Value::Str(example.into())));
            }
            Some(obj(members))
        })
        .take(6)
        .collect();
    let learned = learned.iter().filter_map(Value::as_str).filter(|n| !trim(n).is_empty()).map(|n| head(trim(n), 200)).collect();
    (suggestions, learned)
}

/// What the coach learned (`coach.json`).
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct Profile {
    pub notes: Vec<String>,
    pub analysed: f64,
    pub updated_at: Option<String>,
}

impl Profile {
    /// The profile of the file's text; an unreadable one is empty.
    pub(super) fn parse(text: &str) -> Self {
        let Some(v) = Value::parse(text).filter(|v| *v != Value::Null) else { return Self::default() };
        let notes = match v.get("notes") {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => Vec::new(),
        };
        let analysed = v.get("analysed").and_then(Value::as_f64).unwrap_or(0.0);
        let updated_at = v.get("updatedAt").and_then(Value::as_str).filter(|t| !t.is_empty()).map(str::to_string);
        Self { notes, analysed, updated_at }
    }

    /// [`Profile::parse`], only for a file whose members the app's `Number` and `?:` read as they are.
    fn saved(text: &str) -> Option<Self> {
        let v = Value::parse(text).filter(|v| matches!(v, Value::Obj(_)))?;
        let analysed = matches!(v.get("analysed"), None | Some(Value::Null | Value::Num(_)));
        let updated = matches!(v.get("updatedAt"), None | Some(Value::Null | Value::Str(_)));
        (analysed && updated).then(|| Self::parse(text))
    }

    pub(super) fn value(&self) -> Value {
        let mut members = vec![("notes", Value::Arr(self.notes.iter().cloned().map(Value::Str).collect())), ("analysed", Value::number(self.analysed))];
        if let Some(at) = &self.updated_at {
            members.push(("updatedAt", Value::Str(at.clone())));
        }
        obj(members)
    }

    fn keep(&mut self, most: usize) {
        self.notes.drain(..self.notes.len().saturating_sub(most));
    }

    fn knows(&self, note: &str) -> bool {
        let low = note.to_lowercase();
        self.notes.iter().any(|n| n.to_lowercase() == low)
    }

    /// The user's own note (`POST /api/coach/profile`); `false` for an empty one.
    pub(super) fn add(&mut self, text: &str, now: &str) -> bool {
        let text = head(trim(text), 300);
        if text.is_empty() {
            return false;
        }
        if !self.knows(&text) {
            self.notes.push(text);
        }
        self.keep(60);
        self.updated_at = Some(now.to_string());
        true
    }

    /// Changes one note; `false` when there is none there or the text is empty.
    pub(super) fn change(&mut self, index: usize, text: &str, now: &str) -> bool {
        let text = head(trim(text), 300);
        match self.notes.get_mut(index).filter(|n| !n.is_empty() && !text.is_empty()) {
            Some(note) => {
                *note = text;
                self.updated_at = Some(now.to_string());
                true
            }
            None => false,
        }
    }

    /// What one analysis of `requests` requests learned (5 notes at most are taken).
    pub(super) fn learn(&mut self, learned: &[String], requests: usize, now: &str) {
        let new: Vec<String> = learned.iter().take(5).filter(|n| !self.knows(n)).cloned().collect();
        if learned.is_empty() {
            return;
        }
        self.notes.extend(new);
        self.keep(20);
        self.analysed += requests as f64;
        self.updated_at = Some(now.to_string());
    }
}

const MAX_FILE_UNITS: usize = 4 * 1024 * 1024;
const MAX_DIFF_UNITS: usize = 5 * 1024 * 1024;

fn safe_id(id: &str, max: usize) -> bool {
    (1..=max).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn saved_run(run: &Value, chat: &str) -> bool {
    let Some(info) = run.get("info").filter(|i| matches!(i, Value::Obj(_))) else { return false };
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).is_some();
    let list = |v: Option<&Value>| matches!(v, None | Some(Value::Arr(_)));
    let notes = match run.get("notes") {
        None => true,
        Some(Value::Arr(a)) => a.iter().all(|n| n.as_str().is_some()),
        _ => false,
    };
    run.get("chatId").and_then(Value::as_str) == Some(chat)
        && ["id", "state", "title", "kind"].iter().all(|k| text(info, k))
        && matches!(info.get("steps"), Some(Value::Arr(_)))
        && run.get("timeMs").and_then(Value::as_f64).is_some()
        && list(run.get("transcript"))
        && notes
}

/// The helper runs on disk: one file per chat, whole diffs in their own. Its writer must be the only one.
pub(super) struct HelperStore {
    dir: PathBuf,
}

impl HelperStore {
    pub(super) fn new(dir: &Path) -> Self {
        Self { dir: dir.to_path_buf() }
    }

    fn diff_file(&self, chat: &str, run: &str) -> PathBuf {
        self.dir.join("diffs").join(format!("{chat}.{run}.diff"))
    }

    /// Every chat's saved runs; unreadable files and runs are left out.
    pub(super) fn load(&self) -> Vec<Value> {
        let Ok(entries) = fs::read_dir(&self.dir) else { return Vec::new() };
        let mut names: Vec<String> = entries.filter_map(Result::ok).filter_map(|e| e.file_name().into_string().ok()).collect();
        names.sort();
        let mut out = Vec::new();
        for chat in names.iter().filter_map(|n| n.strip_suffix(".json")).filter(|c| safe_id(c, 100)) {
            let text = fs::read_to_string(self.dir.join(format!("{chat}.json"))).ok();
            let Some(Value::Arr(list)) = text.as_deref().and_then(Value::parse) else { continue };
            for mut run in list.into_iter().filter(|r| saved_run(r, chat)) {
                let info = run.get("info");
                let cut = info.and_then(|i| i.get("diff")).and_then(Value::as_str).is_some_and(|d| units(d) >= 30_000);
                let id = info.and_then(|i| i.get("id")).and_then(Value::as_str).filter(|id| cut && safe_id(id, 40));
                let full = id.and_then(|id| fs::read_to_string(self.diff_file(chat, id)).ok()).filter(|f| !f.is_empty());
                if let (Some(full), Value::Obj(members)) = (full, &mut run) {
                    members.retain(|(k, _)| k != "fullDiff");
                    members.push(("fullDiff".into(), Value::Str(full)));
                }
                out.push(run);
            }
        }
        out
    }

    fn replace(&self, file: &Path, text: &str) -> io::Result<()> {
        let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
        fs::write(&tmp, text)?;
        fs::rename(tmp, file)
    }

    /// Writes the whole diffs that are not on disk yet and removes those of runs that are gone.
    fn sync_diffs(&self, chat: &str, diffs: &[(String, String)]) -> io::Result<()> {
        let folder = self.dir.join("diffs");
        for entry in fs::read_dir(&folder).into_iter().flatten().filter_map(Result::ok) {
            let name = entry.file_name().into_string().unwrap_or_default();
            let parts = name.strip_suffix(".diff").and_then(|n| n.split_once('.'));
            if parts.is_some_and(|(c, run)| c == chat && safe_id(run, 40) && !diffs.iter().any(|(id, _)| id == run)) {
                fs::remove_file(entry.path())?;
            }
        }
        for (id, diff) in diffs.iter().filter(|(id, _)| safe_id(id, 40)) {
            let file = self.diff_file(chat, id);
            if !file.exists() {
                fs::create_dir_all(&folder)?;
                self.replace(&file, &head(diff, MAX_DIFF_UNITS))?;
            }
        }
        Ok(())
    }

    /// Writes one chat's runs; with none its file goes. A file over 4 MB keeps the runs without their conversations.
    pub(super) fn write(&self, chat: &str, runs: &[Value], diffs: &[(String, String)]) -> io::Result<()> {
        if !safe_id(chat, 100) {
            return Ok(());
        }
        self.sync_diffs(chat, diffs)?;
        let file = self.dir.join(format!("{chat}.json"));
        if runs.is_empty() {
            return match fs::remove_file(file) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            };
        }
        let mut text = Value::Arr(runs.to_vec()).write();
        if units(&text) > MAX_FILE_UNITS {
            let without = |run: &Value| match run {
                Value::Obj(members) => Value::Obj(members.iter().filter(|(k, _)| k != "transcript").cloned().collect()),
                other => other.clone(),
            };
            text = Value::Arr(runs.iter().map(without).collect()).write();
        }
        fs::create_dir_all(&self.dir)?;
        self.replace(&file, &text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(v: Option<&Value>) -> &[Value] {
        match v {
            Some(Value::Arr(a)) => a,
            _ => &[],
        }
    }

    /// The folder's files, by name, with their texts.
    fn files(dir: &Path, under: &str, out: &mut Vec<(String, Value)>) {
        for e in fs::read_dir(dir).into_iter().flatten().filter_map(Result::ok) {
            let name = format!("{under}{}", e.file_name().to_string_lossy());
            if e.path().is_dir() {
                files(&e.path(), &format!("{name}/"), out);
            } else {
                out.push((name, Value::Str(fs::read_to_string(e.path()).expect("a file"))));
            }
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
    }

    #[test]
    fn the_answers_and_files_are_those_of_the_typescript() {
        let dir = std::env::temp_dir().join(format!("kesherd-helpers-{}", std::process::id()));
        let mut count = 0;
        for (function, input, out, line) in super::super::golden(include_str!("../../tests/fixtures/chat-side.jsonl")) {
            count += 1;
            let t = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
            let got = match function.as_str() {
                "coach" => {
                    let (suggestions, learned) = parse_coach_json(t("text"));
                    obj(vec![("suggestions", Value::Arr(suggestions)), ("learned", Value::Arr(learned.into_iter().map(Value::Str).collect()))])
                }
                "profile" => Profile::parse(t("text")).value(),
                "helpers" => {
                    let _ = fs::remove_dir_all(&dir);
                    let store = HelperStore::new(&dir);
                    for step in list(input.get("steps")) {
                        let chat = step.get("chat").and_then(Value::as_str).expect("chat");
                        let diffs: Vec<(String, String)> = list(step.get("diffs"))
                            .iter()
                            .map(|d| {
                                let at = |i: usize| list(Some(d))[i].as_str().expect("text").to_string();
                                (at(0), at(1))
                            })
                            .collect();
                        store.write(chat, list(step.get("runs")), &diffs).expect("written");
                    }
                    let mut on_disk = Vec::new();
                    files(&dir, "", &mut on_disk);
                    Value::Arr(vec![Value::Obj(on_disk), Value::Arr(store.load())])
                }
                other => panic!("unknown function {other}"),
            };
            assert_eq!(got.write(), out.write(), "{line}");
        }
        let _ = fs::remove_dir_all(&dir);
        assert!(count > 20, "{count}");
    }

    #[test]
    fn a_file_over_4_mb_drops_the_conversations() {
        let dir = std::env::temp_dir().join(format!("kesherd-helpers-big-{}", std::process::id()));
        let store = HelperStore::new(&dir);
        let run = Value::Obj(vec![("chatId".into(), Value::Str("c".into())), ("transcript".into(), Value::Arr(vec![Value::Str("t".repeat(MAX_FILE_UNITS))]))]);
        store.write("c", &[run], &[]).expect("written");
        assert_eq!(fs::read_to_string(dir.join("c.json")).expect("a file"), r#"[{"chatId":"c"}]"#);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_profile_keeps_the_newest_notes() {
        let mut p = Profile::default();
        assert!(!p.add("  ", "t") && p.add(" Writes in Hebrew ", "t") && p.add("writes in hebrew", "u"));
        assert_eq!((p.notes.as_slice(), p.updated_at.as_deref()), (&["Writes in Hebrew".to_string()][..], Some("u")));
        assert!(p.change(0, "x", "v") && !p.change(1, "x", "v") && !p.change(0, " ", "v"));
        let many: Vec<String> = (0..9).map(|i| format!("n{i}")).collect();
        for i in 0..70 {
            p.add(&i.to_string(), "w");
        }
        assert_eq!(p.notes.len(), 60);
        p.learn(&many, 8, "x");
        assert_eq!((p.notes.len(), p.notes.last().map(String::as_str), p.analysed), (20, Some("n4"), 8.0));
    }
}
