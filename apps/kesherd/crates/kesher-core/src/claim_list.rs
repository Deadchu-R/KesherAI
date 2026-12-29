//! The shared claim list (docs/INBOX.md) as a library: the same rules as `packages/core/src/claim-list.ts`, which stays
//! the one in use. Change both together. Nothing calls it yet. One file per item on a git branch; a push that is not a
//! fast-forward is refused by git, which makes a claim atomic. Git and the push are the caller's ([`Deps`]).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use kesher_base::js;

use crate::json::Value;

pub const CLAIM_LEASE_MS: f64 = 6.0 * 3_600_000.0;
pub const CLAIM_DONE_MS: f64 = 14.0 * 86_400_000.0;

const DIR: &str = "claims";
const TRIES: usize = 6;

/// What the list needs: git, where the branch is, how to push it and who is asking.
pub trait Deps: Sync {
    /// Runs git in `cwd`: its exit code and output.
    fn git(&self, cwd: &Path, args: &[&str]) -> (i32, String);
    fn repo(&self) -> PathBuf;
    fn branch(&self) -> String;
    /// Pushes the work folder's HEAD to the branch, without force; an error when refused.
    fn push(&self, worktree: &Path, branch: &str) -> Result<(), String>;
    /// `-c user.name=… -c user.email=…` of the commits.
    fn author(&self) -> Vec<String>;
    fn holder(&self) -> String;
    fn now_ms(&self) -> f64;
    /// A new, empty folder for one write; the list removes it afterwards.
    fn temp_root(&self) -> io::Result<PathBuf> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |d| d.subsec_nanos());
        let name = format!("kesher-claim-{}-{}-{nanos}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let root = std::env::temp_dir().join(name);
        // `create_dir`, not `create_dir_all`: a folder somebody else made is never used.
        fs::create_dir(&root)?;
        Ok(root)
    }
}

/// Taken (or ended), or refused with the holder's name.
#[derive(Debug, PartialEq, Eq)]
pub enum Answer {
    Ok,
    HeldBy(String),
}

/// The item a task stands for: the board id that starts its title ("A2: …", "t26: …"), else its own id.
pub fn claim_item(id: &str, title: &str) -> String {
    board_id(title).unwrap_or(id).to_lowercase()
}

/// `^\s*([A-Za-z]{1,3}-?\d{1,4}):\s`.
fn board_id(title: &str) -> Option<&str> {
    let rest = title.trim_start_matches(js::js_space);
    let b = rest.as_bytes();
    let letters = b.iter().take_while(|c| c.is_ascii_alphabetic()).count();
    if !(1..=3).contains(&letters) {
        return None;
    }
    let mut at = letters + usize::from(b.get(letters) == Some(&b'-'));
    let digits = b[at..].iter().take_while(|c| c.is_ascii_digit()).count();
    at += digits;
    if !(1..=4).contains(&digits) || b.get(at) != Some(&b':') {
        return None;
    }
    rest[at + 1..].chars().next().is_some_and(js::js_space).then(|| &rest[..at])
}

fn file_of(item: &str) -> Result<String, String> {
    let name = item.to_lowercase();
    let plain = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    let fits = name.len() <= 61 && name.bytes().next().is_some_and(plain) && name.bytes().all(|c| plain(c) || c == b'-');
    if !fits {
        return Err(format!("Bad claim item: {}", js::head(item, 80)));
    }
    Ok(format!("{DIR}/{name}.json"))
}

/// An entry is an object with a text `holder` and a number `until`; anything else is no entry.
fn parse(text: &str) -> Option<Value> {
    let entry = Value::parse(js::trim(text))?;
    let holder = entry.get("holder").and_then(Value::as_str).is_some();
    let until = matches!(entry.get("until"), Some(Value::Num(_)));
    (holder && until).then_some(entry)
}

/// The claim list as one holder sees it; its own writes go one at a time.
pub struct ClaimList<D: Deps> {
    deps: D,
    turn: Mutex<()>,
}

impl<D: Deps> ClaimList<D> {
    pub fn new(deps: D) -> Self {
        ClaimList { deps, turn: Mutex::new(()) }
    }

    pub fn holder(&self) -> String {
        self.deps.holder()
    }

    fn branch_ref(&self) -> String {
        format!("refs/remotes/origin/{}", self.deps.branch())
    }

    /// Whether the list is in use, by the branch as last fetched (no network).
    pub fn enabled(&self) -> bool {
        let (code, out) = self.deps.git(&self.deps.repo(), &["ls-tree", "--name-only", &self.branch_ref(), &format!("{DIR}/")]);
        code == 0 && !js::trim(&out).is_empty()
    }

    /// This holder's running claims, by the branch as last fetched (one git call).
    pub fn held(&self) -> Vec<Value> {
        let mark = format!("\"holder\":{},\"state\":\"held\"", Value::text(self.deps.holder()).write());
        let (code, out) = self.deps.git(&self.deps.repo(), &["grep", "-h", "-F", &mark, &self.branch_ref(), "--", DIR]);
        if code != 0 {
            return Vec::new();
        }
        out.lines().filter_map(parse).collect()
    }

    /// The entries of the branch as last fetched (no network).
    pub fn entries(&self) -> Vec<Value> {
        let repo = self.deps.repo();
        let (code, out) = self.deps.git(&repo, &["ls-tree", "--name-only", &self.branch_ref(), &format!("{DIR}/")]);
        if code != 0 {
            return Vec::new();
        }
        out.lines()
            .filter(|l| l.ends_with(".json"))
            .filter_map(|path| parse(&self.deps.git(&repo, &["show", &format!("{}:{path}", self.branch_ref())]).1))
            .collect()
    }

    /// Reads the branch from origin.
    pub fn fetch(&self) -> Result<(), String> {
        let spec = format!("+refs/heads/{}:{}", self.deps.branch(), self.branch_ref());
        let (code, out) = self.deps.git(&self.deps.repo(), &["fetch", "--quiet", "--no-tags", "origin", &spec]);
        if code != 0 {
            return Err(format!("git fetch failed: {}", js::head(&out, 200)));
        }
        Ok(())
    }

    /// Takes (or renews) an item. An error means the claim could not be written; then it is not held.
    pub fn claim(&self, item: &str) -> Result<Answer, String> {
        self.write(item, "held", CLAIM_LEASE_MS)
    }

    /// Ends this holder's claim: `done` keeps others off for a while, else (`released`) frees the item.
    pub fn finish(&self, item: &str, done: bool) -> Result<Answer, String> {
        let (state, for_ms) = if done { ("done", CLAIM_DONE_MS) } else { ("released", 0.0) };
        self.write(item, state, for_ms)
    }

    fn write(&self, item: &str, state: &str, for_ms: f64) -> Result<Answer, String> {
        let path = file_of(item)?;
        let _one = self.turn.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        self.commit(&path, &item.to_lowercase(), state, for_ms)
    }

    fn commit(&self, path: &str, item: &str, state: &str, for_ms: f64) -> Result<Answer, String> {
        let repo = self.deps.repo();
        let mut refused = String::new();
        for _ in 0..TRIES {
            self.fetch()?;
            let root = self.deps.temp_root().map_err(|e| e.to_string())?;
            let wt = root.join("wt");
            let tried = self.attempt(&repo, &wt, path, item, state, for_ms);
            // Always, whatever happened: the work folder and the folder made for it.
            self.deps.git(&repo, &["worktree", "remove", "--force", &wt.to_string_lossy()]);
            let _ = fs::remove_dir_all(&root);
            match tried? {
                Attempt::Answer(answer) => return Ok(answer),
                // Another push may have come first: read again.
                Attempt::Refused(why) => refused = why,
            }
        }
        Err(refused)
    }

    fn attempt(&self, repo: &Path, wt: &Path, path: &str, item: &str, state: &str, for_ms: f64) -> Result<Attempt, String> {
        let wt_text = wt.to_string_lossy();
        let (code, out) = self.deps.git(repo, &["worktree", "add", "--quiet", "--detach", &wt_text, &self.branch_ref()]);
        if code != 0 {
            return Err(js::head(&out, 300).to_string());
        }
        let dir = wt.join(DIR);
        let file = wt.join(path);
        // Stricter than the TypeScript: a link on the branch is not followed out of the work folder.
        let link = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink());
        if link(&dir) || link(&file) {
            return Err(format!("Bad claim item: {item} is a link"));
        }
        let old = if file.exists() { parse(&String::from_utf8_lossy(&fs::read(&file).map_err(|e| e.to_string())?)) } else { None };
        let me = self.deps.holder();
        if let Some(old) = &old {
            let holder = old.get("holder").and_then(Value::as_str).unwrap_or_default();
            let released = old.get("state").and_then(Value::as_str) == Some("released");
            if holder != me && !released && old.get("until").and_then(Value::as_f64).is_some_and(|u| u > self.deps.now_ms()) {
                return Ok(Attempt::Answer(Answer::HeldBy(holder.to_string())));
            }
        }
        // Nothing of ours to end.
        let ours = old.as_ref().and_then(|o| o.get("holder")).and_then(Value::as_str) == Some(me.as_str());
        if state != "held" && !ours {
            return Ok(Attempt::Answer(Answer::Ok));
        }
        let at = self.deps.now_ms();
        let entry = Value::Obj(vec![
            ("item".into(), Value::text(item)),
            ("holder".into(), Value::text(&me)),
            ("state".into(), Value::text(state)),
            ("at".into(), Value::number(at)),
            ("until".into(), Value::number(at + for_ms)),
        ]);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(&file, format!("{}\n", entry.write())).map_err(|e| e.to_string())?;
        let author = self.deps.author();
        let message = format!("claim: {item} {state} ({me})");
        let mut commit: Vec<&str> = author.iter().map(String::as_str).collect();
        commit.extend(["commit", "--quiet", "--no-verify", "--allow-empty", "-m", &message]);
        for args in [&["add", "--", path][..], &commit] {
            let (code, out) = self.deps.git(wt, args);
            if code != 0 {
                return Err(js::head(&out, 300).to_string());
            }
        }
        match self.deps.push(wt, &self.deps.branch()) {
            Ok(()) => Ok(Attempt::Answer(Answer::Ok)),
            Err(why) => Ok(Attempt::Refused(why)),
        }
    }
}

enum Attempt {
    Answer(Answer),
    Refused(String),
}
