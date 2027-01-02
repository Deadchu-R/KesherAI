//! The shared claim list (docs/INBOX.md) as a library: the same rules as `packages/core/src/claim-list.ts`, which stays
//! the one in use. Change both together. Nothing calls it yet. One file per item on a git branch; a push that is not a
//! fast-forward is refused by git, which makes a claim atomic. Git and the push are the caller's ([`Deps`]).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js;

use crate::json::Value;

pub const CLAIM_LEASE_MS: f64 = 6.0 * 3_600_000.0;

/// The `until` of a built or merged record: far off, so a release that only reads `until` (0.6.701) keeps off too.
const KEPT_MS: f64 = 36_500.0 * 86_400_000.0;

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

/// Taken (or ended), or refused with the record that stands in the way.
#[derive(Debug, PartialEq, Eq)]
pub enum Answer {
    Ok,
    Taken { by: String, item: String, state: String, branch: Option<String> },
}

/// What is recorded with a claim; empty means "keep what there is".
#[derive(Default, Clone, Copy)]
pub struct Info<'a> {
    pub branch: &'a str,
    /// The holder's own task, so its second task for the same part is refused too.
    pub task: &'a str,
}

const CATEGORY: &str = "(0a2|0a|0b|0c|1[0-7]|[1-9])";
const PART: &str = r"([A-Z]{1,3}[0-9]{1,2}(?:\.[0-9]{1,2})?|NS-[A-D]|LS-[A-D]|RN[a-d])";
const SLUG: &str = "(?:-([A-Za-z0-9]+(?:-[A-Za-z0-9]+){0,5}))?";
const SPACE: &str = r"[\s\x{FEFF}]";

/// The two title forms of claim-list.ts (`ID_FORM`, `TITLE_FORM`), their lookaheads written as consumed ends.
fn title_forms() -> &'static [RegexMatcher; 2] {
    static FORMS: OnceLock<[RegexMatcher; 2]> = OnceLock::new();
    FORMS.get_or_init(|| {
        let s = SPACE;
        let before = format!(r"^{s}*(?:(?:\[Inbox [^\]]{{1,40}}\]|Inbox [A-Za-z0-9_-]{{1,40}}:|partial:){s}*){{0,3}}\[?(?:[Cc]at\.?{s}*)?");
        let id = format!("{before}{CATEGORY}-{PART}{SLUG}(?:$|[^A-Za-z0-9])");
        let title = format!(r"{before}{CATEGORY}(?:{s}*[–—:-]{s}*|{s}+)(?:[^:–—0-9]{{1,40}}:{s}*)?{PART}{SLUG}(?:{s}*(?:[:)\]–—]|$)|{s}-{s})");
        [id, title].map(|p| RegexMatcher::new(&p).expect("a fixed pattern"))
    })
}

/// The part id a title names, in its one written form (`13-F4`, `13-F4-quads`).
pub fn part_id_of(title: &str) -> Option<String> {
    title_forms().iter().find_map(|form| {
        let mut caps = form.new_captures().ok()?;
        if !form.captures(title.as_bytes(), &mut caps).ok()? {
            return None;
        }
        let group = |i| caps.get(i).map(|m| &title[m]);
        let slug = group(3).map(|s| format!("-{}", s.to_lowercase())).unwrap_or_default();
        Some(format!("{}-{}{slug}", group(1)?, group(2)?))
    })
}

/// The item a task stands for: its part id, else the board id that starts its title ("A2: …"), else its own id.
pub fn claim_item(id: &str, title: &str) -> String {
    part_id_of(title).unwrap_or_else(|| board_id(title).unwrap_or(id).to_lowercase())
}

/// A whole part's id (no slug), in any case.
fn whole_part(id: &str) -> bool {
    static WHOLE: OnceLock<RegexMatcher> = OnceLock::new();
    let re = WHOLE.get_or_init(|| RegexMatcher::new(&format!("(?i)^{CATEGORY}-{PART}$")).expect("a fixed pattern"));
    re.is_match(id.as_bytes()).unwrap_or(false)
}

/// Whether two items are the same work: the same id, or one is a whole part and the other a piece of it.
pub fn same_work(a: &str, b: &str) -> bool {
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    short == long || (whole_part(&short) && long.starts_with(&format!("{short}-")))
}

fn text<'a>(e: &'a Value, key: &str) -> &'a str {
    e.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// Whether a record keeps `holder`'s `task` from building it.
pub fn claim_blocks(e: &Value, holder: &str, task: &str, now: f64) -> bool {
    let state = text(e, "state");
    if state == "open" || state == "merged" {
        return state == "merged";
    }
    let own = text(e, "task");
    if text(e, "holder") == holder && (own.is_empty() || task.is_empty() || own == task) {
        return false;
    }
    state == "built" || e.get("until").and_then(Value::as_f64).is_some_and(|u| u > now)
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
    let fits = name.len() <= 61 && name.bytes().next().is_some_and(plain) && name.bytes().all(|c| plain(c) || c == b'-' || c == b'.');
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

    /// Whether the inbox branch is there at all (as last fetched): then a part's claim makes `claims/`.
    pub fn branch_there(&self) -> bool {
        self.deps.git(&self.deps.repo(), &["ls-tree", "--name-only", &self.branch_ref()]).0 == 0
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

    /// Takes (or renews) an item; refused while it (or an overlapping part) is held, built or merged by other work.
    /// An error means the claim could not be written; then it is not held.
    pub fn claim(&self, item: &str, info: Info) -> Result<Answer, String> {
        self.write(item, "held", info)
    }

    /// Records where a claim ended: `built` and `merged` keep others off, `open` frees the item.
    pub fn finish(&self, item: &str, state: &str, info: Info) -> Result<Answer, String> {
        self.write(item, state, info)
    }

    fn write(&self, item: &str, state: &str, info: Info) -> Result<Answer, String> {
        let path = file_of(item)?;
        let id = part_id_of(item).unwrap_or_else(|| item.to_lowercase());
        let _one = self.turn.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        self.commit(&path, &id, state, info)
    }

    /// The record in a work folder that refuses `held` on `item`, if any.
    fn in_the_way(&self, wt: &Path, item: &str, task: &str) -> Option<Answer> {
        let dir = wt.join(DIR);
        let mut names: Vec<String> = fs::read_dir(&dir).ok()?.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect();
        names.sort();
        names.iter().find_map(|name| {
            let stem = name.strip_suffix(".json").filter(|s| same_work(s, item))?;
            let path = dir.join(name);
            if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
                return None;
            }
            let e = parse(&String::from_utf8_lossy(&fs::read(&path).ok()?))?;
            if !claim_blocks(&e, &self.deps.holder(), task, self.deps.now_ms()) {
                return None;
            }
            let item = e.get("item").and_then(Value::as_str).unwrap_or(stem).to_string();
            let branch = Some(text(&e, "branch").to_string()).filter(|b| !b.is_empty());
            Some(Answer::Taken { by: text(&e, "holder").to_string(), item, state: e.get("state").and_then(Value::as_str).unwrap_or("held").to_string(), branch })
        })
    }

    fn commit(&self, path: &str, item: &str, state: &str, info: Info) -> Result<Answer, String> {
        let repo = self.deps.repo();
        let mut refused = String::new();
        for _ in 0..TRIES {
            self.fetch()?;
            let root = self.deps.temp_root().map_err(|e| e.to_string())?;
            let wt = root.join("wt");
            let tried = self.attempt(&repo, &wt, path, item, state, info);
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

    fn attempt(&self, repo: &Path, wt: &Path, path: &str, item: &str, state: &str, info: Info) -> Result<Attempt, String> {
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
        let ours = old.as_ref().is_some_and(|o| text(o, "holder") == me);
        if state == "held" {
            if let Some(taken) = self.in_the_way(wt, item, info.task) {
                return Ok(Attempt::Answer(taken));
            }
        } else if state != "merged" && old.as_ref().map_or(state == "open", |o| !ours || text(o, "state") == "merged") {
            // Nothing of ours to end. A merge is recorded by whoever did it.
            return Ok(Attempt::Answer(Answer::Ok));
        }
        let at = self.deps.now_ms();
        let kept = |new: &str, key: &str, keep: bool| if new.is_empty() && keep { old.as_ref().map_or("", |o| text(o, key)).to_string() } else { new.to_string() };
        let mut fields = vec![
            ("item".into(), Value::text(item)),
            ("holder".into(), Value::text(&me)),
            ("state".into(), Value::text(state)),
            ("at".into(), Value::number(at)),
            ("until".into(), Value::number(at + match state {
                "held" => CLAIM_LEASE_MS,
                "open" => 0.0,
                _ => KEPT_MS,
            })),
        ];
        for (key, value) in [("branch", kept(info.branch, "branch", true)), ("task", kept(info.task, "task", ours))] {
            if !value.is_empty() {
                fields.push((key.into(), Value::text(value)));
            }
        }
        let entry = Value::Obj(fields);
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
