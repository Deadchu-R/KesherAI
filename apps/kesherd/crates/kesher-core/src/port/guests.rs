//! K45, project invites and guests (guests.ts, guest-scenes.ts), as a library. Guest sessions, quotas and the alerts are
//! live state of the app, and the guest routes get a security review of their own before they move, so nothing here is
//! asked for yet. The clock and the random bytes are the caller's.
#![allow(dead_code)] // the app does not call it yet

use std::fs;
use std::path::{Path, PathBuf};

use crate::agent::tools_write::sha256;
use crate::agent_rules::js_space;
use crate::games::unreal_bridge::iso;
use crate::json::Value;
use crate::sessions_usage::iso_ms;
use crate::websocket::base64;

use super::collab::label_char;
use super::Route;

pub(super) static ROUTES: &[Route] = &[];

const HOUR: f64 = 3_600_000.0;
const DAY: f64 = 24.0 * HOUR;

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

fn head(text: &str, n: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(n).collect::<Vec<_>>())
}

fn word_id(text: &str, max: usize) -> bool {
    (1..=max).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A guest's name: letters, digits, spaces and a few marks, at most 40.
pub(super) fn guest_name(name: &str) -> String {
    let kept: String = name.chars().filter(|&c| label_char(c) || c == '\'').collect();
    let one: Vec<&str> = kept.split(' ').filter(|w| !w.is_empty()).collect();
    head(&one.join(" "), 40)
}

/// A name that would pass for the owner or for KesherAI.
pub(super) fn reserved_guest_name(name: &str) -> bool {
    const ENGLISH: [&str; 9] = ["owner", "kesher ai", "kesherai", "kesher", "ai", "you", "me", "admin", "system"];
    const HEBREW: [&str; 7] = ["בעלים", "הבעלים", "אתה", "את", "קשר", "קשר ai", "קשרai"];
    let low = name.trim_matches(js_space).to_lowercase().replace('ſ', "s");
    ENGLISH.contains(&low.strip_prefix("the ").unwrap_or(&low)) || HEBREW.contains(&low.as_str())
}

/// The project and role of a guest key's scope (`project:<id>:<read|edit>`).
pub(super) fn guest_of(scope: &str) -> Option<(&str, &str)> {
    let (project, role) = scope.strip_prefix("project:")?.split_once(':')?;
    (word_id(project, 80) && matches!(role, "read" | "edit")).then_some((project, role))
}

/// A token of an invite link: 32 to 64 base64url characters.
fn token_shaped(token: &str) -> bool {
    (32..=64).contains(&token.len()) && word_id(token, 64)
}

fn email_shaped(mail: &str) -> bool {
    let plain = |t: &str| !t.chars().any(|c| c == '@' || js_space(c));
    let Some((local, domain)) = mail.split_once('@') else { return false };
    let dotted = domain.match_indices('.').any(|(i, _)| (1..=190).contains(&units(&domain[..i])) && units(&domain[i + 1..]) >= 2);
    plain(local) && plain(domain) && (1..=64).contains(&units(local)) && dotted
}

fn member<'a>(invite: &'a Value, key: &str) -> Option<&'a str> {
    invite.get(key).and_then(Value::as_str)
}

fn ends_after(invite: &Value, now: f64) -> bool {
    member(invite, "expiresAt").and_then(|t| iso_ms(t.as_bytes())).is_some_and(|ms| ms > now)
}

fn used(invite: &Value) -> bool {
    member(invite, "usedAt").is_some_and(|t| !t.is_empty())
}

/// `JSON.stringify(value, null, 1)`.
fn pretty(value: &Value, depth: usize, out: &mut String) {
    let (open, close, members): (char, char, Vec<(Option<&str>, &Value)>) = match value {
        Value::Arr(a) if !a.is_empty() => ('[', ']', a.iter().map(|v| (None, v)).collect()),
        Value::Obj(m) if !m.is_empty() => ('{', '}', m.iter().map(|(k, v)| (Some(k.as_str()), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, v)) in members.into_iter().enumerate() {
        out.push_str(if i > 0 { ",\n" } else { "\n" });
        out.push_str(&" ".repeat(depth + 1));
        if let Some(k) = key {
            out.push_str(&Value::Str(k.to_string()).write());
            out.push_str(": ");
        }
        pretty(v, depth + 1, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(depth));
    out.push(close);
}

/// `guest-invites.json`. Its writer must be the only one.
pub(super) struct Invites {
    file: PathBuf,
}

/// The random bytes of a new invite: 32 of the token and 16 of the id, from the system's generator.
pub(super) struct Random {
    pub token: [u8; 32],
    pub id: [u8; 16],
}

fn uuid(mut b: [u8; 16]) -> String {
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

impl Invites {
    pub(super) fn new(file: &Path) -> Self {
        Self { file: file.to_path_buf() }
    }

    fn read(&self) -> Vec<Value> {
        match fs::read_to_string(&self.file).ok().and_then(|t| Value::parse(&t)) {
            Some(Value::Arr(list)) => list,
            _ => Vec::new(),
        }
    }

    /// The file's new text; invites that ended over a week ago and were never used are dropped.
    pub(super) fn text(list: Vec<Value>, now: f64) -> String {
        let keep = Value::Arr(list.into_iter().filter(|i| used(i) || ends_after(i, now - 7.0 * DAY)).collect());
        let mut out = String::new();
        pretty(&keep, 0, &mut out);
        out
    }

    fn write(&self, list: Vec<Value>, now: f64) -> Result<(), String> {
        let store = || -> std::io::Result<()> {
            if let Some(dir) = self.file.parent() {
                fs::create_dir_all(dir)?;
            }
            let tmp = self.file.with_extension(format!("{}.tmp", std::process::id()));
            let mut options = fs::OpenOptions::new();
            options.write(true).create(true).truncate(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            std::io::Write::write_all(&mut options.open(&tmp)?, Self::text(list, now).as_bytes())?;
            fs::rename(&tmp, &self.file)
        };
        store().map_err(|e| e.to_string())
    }

    /// Makes an invite: the token for the link (only its hash is kept) and the invite.
    pub(super) fn create(&self, project: &str, role: &str, hours: f64, email: Option<&str>, random: &Random, now: f64) -> Result<(String, Value), String> {
        if !word_id(project, 80) {
            return Err("No such project.".into());
        }
        if !matches!(role, "read" | "edit") {
            return Err("Role: read or edit.".into());
        }
        let mail = email.map(|e| e.trim_matches(js_space).to_lowercase());
        if mail.as_deref().is_some_and(|m| !email_shaped(m)) {
            return Err("That is not an email address.".into());
        }
        let h = (hours + 0.5).floor();
        if !(h >= 1.0 && h <= if mail.is_some() { 8760.0 } else { 168.0 }) {
            let wrong = if mail.is_some() { "An email invite can work 1 hour to a year." } else { "The link can work 1 hour to 7 days." };
            return Err(wrong.into());
        }
        let token = base64(&random.token).trim_end_matches('=').replace('+', "-").replace('/', "_");
        let s = |t: &str| Value::Str(t.to_string());
        let mut members = vec![
            ("id", s(&uuid(random.id))),
            ("hash", s(&sha256(token.as_bytes()))),
            ("projectId", s(project)),
            ("role", s(role)),
            ("createdAt", s(&iso(now))),
            ("expiresAt", s(&iso(now + h * HOUR))),
        ];
        if let Some(m) = mail.filter(|m| !m.is_empty()) {
            members.push(("email", s(&m)));
        }
        let invite = Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
        let mut list = self.read();
        list.push(invite.clone());
        self.write(list, now)?;
        Ok((token, invite))
    }

    fn usable(list: &[Value], token: &str, now: f64) -> Option<usize> {
        let hash = token_shaped(token).then(|| sha256(token.as_bytes()))?;
        let at = list.iter().position(|i| member(i, "hash") == Some(&hash))?;
        (!used(&list[at]) && ends_after(&list[at], now)).then_some(at)
    }

    /// An invite that can still be used.
    pub(super) fn open(&self, token: &str, now: f64) -> Option<Value> {
        let mut list = self.read();
        Self::usable(&list, token, now).map(|i| list.swap_remove(i))
    }

    /// Uses an invite, once.
    pub(super) fn take(&self, token: &str, name: &str, now: f64) -> Option<Value> {
        let mut list = self.read();
        let at = Self::usable(&list, token, now)?;
        let Value::Obj(members) = &mut list[at] else { return None };
        let by = Some(guest_name(name)).filter(|n| !n.is_empty()).unwrap_or_else(|| "Guest".to_string());
        for (key, value) in [("usedAt", iso(now)), ("usedBy", by)] {
            members.retain(|(k, _)| k != key);
            members.push((key.to_string(), Value::Str(value)));
        }
        let invite = list[at].clone();
        self.write(list, now).ok()?;
        Some(invite)
    }

    /// The project's invites, newest first, without their hashes.
    pub(super) fn list(&self, project: &str) -> Vec<Value> {
        let without_hash = |i: Value| match i {
            Value::Obj(members) => Value::Obj(members.into_iter().filter(|(k, _)| k != "hash").collect()),
            other => other,
        };
        self.read().into_iter().filter(|i| member(i, "projectId") == Some(project)).rev().map(without_hash).collect()
    }

    /// Cancels an invite nobody used.
    pub(super) fn cancel(&self, id: &str, now: f64) -> bool {
        let list = self.read();
        let count = list.len();
        let left: Vec<Value> = list.into_iter().filter(|i| member(i, "id") != Some(id) || used(i)).collect();
        left.len() != count && self.write(left, now).is_ok()
    }
}

/// Each guest's answers of one day.
#[derive(Default)]
pub(super) struct Quota {
    used: Vec<(String, String, u32)>,
}

impl Quota {
    fn today(&self, id: &str, day: &str) -> u32 {
        self.used.iter().find(|(i, d, _)| i == id && d == day).map_or(0, |u| u.2)
    }

    /// Takes one answer: what is left after it, or -1.
    pub(super) fn take(&mut self, id: &str, limit: u32, now: f64) -> i64 {
        let day = head(&iso(now), 10);
        let n = self.today(id, &day);
        if n >= limit {
            return -1;
        }
        self.used.retain(|(i, _, _)| i != id);
        self.used.push((id.to_string(), day, n + 1));
        i64::from(limit - n - 1)
    }

    pub(super) fn left(&self, id: &str, limit: u32, now: f64) -> u32 {
        limit.saturating_sub(self.today(id, &head(&iso(now), 10)))
    }
}

/// What the owner is told about guests' requests.
#[derive(Default)]
pub(super) struct Watch {
    addresses: Vec<(String, Vec<String>)>,
    recent: Vec<(String, Vec<f64>)>,
    said: Vec<(String, f64)>,
}

/// One request by a guest.
pub(super) struct Seen<'a> {
    pub guest: &'a str,
    pub address: &'a str,
    pub status: u16,
    pub now: f64,
    /// The hour of this computer's clock when the owner wants to hear of the night, else `None`.
    pub night_hour: Option<u32>,
    pub counted: bool,
}

fn entry<'a, T: Default>(list: &'a mut Vec<(String, T)>, key: &str) -> (&'a mut T, bool) {
    let found = list.iter().position(|(k, _)| k == key);
    let at = found.unwrap_or_else(|| {
        list.push((key.to_string(), T::default()));
        list.len() - 1
    });
    (&mut list[at].1, found.is_none())
}

impl Watch {
    pub(super) fn see(&mut self, r: &Seen<'_>) -> Vec<&'static str> {
        let mut out = Vec::new();
        let said = &mut self.said;
        let mut once = |kind: &'static str| {
            let key = format!("{}|{kind}", r.guest);
            let (at, new) = entry(said, &key);
            if new || r.now - *at >= 600_000.0 {
                *at = r.now;
                out.push(kind);
            }
        };
        if r.status == 403 {
            once("outside");
        }
        let (known, first) = entry(&mut self.addresses, r.guest);
        if first {
            known.push(r.address.to_string());
        } else if !known.iter().any(|a| a == r.address) {
            if known.len() < 20 {
                known.push(r.address.to_string());
            }
            once("new-address");
        }
        let (times, _) = entry(&mut self.recent, r.guest);
        times.retain(|t| r.now - t < 60_000.0);
        if r.counted {
            times.push(r.now);
        }
        if times.len() > 120 {
            once("busy");
        }
        if r.night_hour.is_some_and(|h| !(7..23).contains(&h)) {
            once("night");
        }
        out
    }
}

/// A file a guest never sees: environment files, keys, credentials and anything under `.git` or `.ssh`.
pub(super) fn guest_secret(path: &str) -> bool {
    let low = path.to_ascii_lowercase();
    let parts: Vec<&str> = low.split(['/', '\\']).collect();
    if parts.iter().any(|p| matches!(*p, ".git" | ".ssh")) {
        return true;
    }
    let name = parts.last().copied().unwrap_or("");
    let word = |t: &str| t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let env = name.strip_prefix(".env").is_some_and(|r| r.is_empty() || r.strip_prefix('.').is_some_and(|r| word(&r.replace('.', ""))));
    let ext = name.rsplit_once('.').is_some_and(|(_, e)| matches!(e, "pem" | "key" | "p12" | "pfx" | "keystore" | "jks" | "kdbx"));
    let id = name.strip_prefix("id_").is_some_and(|r| matches!(r.strip_suffix(".pub").unwrap_or(r), "rsa" | "ed25519" | "ecdsa" | "dsa"));
    let named = matches!(name, ".npmrc" | ".pypirc" | ".netrc" | "credentials" | "credentials.json");
    let secrets = name.strip_prefix("secret").map(|r| r.strip_prefix('s').unwrap_or(r)).and_then(|r| r.rsplit_once('.')).is_some_and(|(mid, e)| {
        matches!(e, "json" | "yaml" | "yml" | "toml" | "env") && (mid.is_empty() || mid.strip_prefix('.').is_some_and(|m| !m.is_empty() && word(m)))
    });
    env || ext || id || named || secrets
}

/// A tool's output without the lines that name a private file.
pub(super) fn guest_clean_output(output: &str) -> String {
    let path_of = |line: &str| {
        let cut = line.match_indices(':').find(|(i, _)| {
            let rest = &line[i + 1..];
            let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
            after.len() < rest.len() && after.starts_with([':', '-'])
        });
        line[..cut.map_or(line.len(), |(i, _)| i)].trim_matches(js_space).to_string()
    };
    output.split('\n').filter(|l| !guest_secret(&path_of(l))).collect::<Vec<_>>().join("\n")
}

/// Whether a file a guest asks for by its path in an engine project is private.
pub(super) fn guest_path_private(path: &str) -> bool {
    let rel = path.strip_prefix("res://").unwrap_or(path).replace('\\', "/");
    guest_secret(&rel) || rel.split('/').any(|p| p == "..")
}

const SKIP: [&str; 10] = ["node_modules", "Library", "Temp", "Logs", "obj", "bin", "build", "dist", "addons", "Packages"];

/// The Godot and Unity projects in the shared folder, four levels down, at most 20: (engine, relative path).
pub(super) fn guest_engine_projects(workspace: &Path) -> Vec<(&'static str, String)> {
    fn walk(dir: &Path, rel: &str, depth: u8, out: &mut Vec<(&'static str, String)>) {
        if out.len() >= 20 {
            return;
        }
        let engine = if dir.join("project.godot").exists() {
            Some("godot")
        } else {
            (dir.join("Assets").exists() && dir.join("ProjectSettings").exists()).then_some("unity")
        };
        if let Some(engine) = engine {
            out.push((engine, if rel.is_empty() { ".".to_string() } else { rel.to_string() }));
            return;
        }
        if depth >= 4 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else { return };
        let mut names: Vec<String> =
            entries.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).filter_map(|e| e.file_name().into_string().ok()).collect();
        names.sort();
        for name in names {
            if !name.starts_with('.') && !SKIP.contains(&name.as_str()) && !guest_secret(&name) {
                let rel = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
                walk(&dir.join(&name), &rel, depth + 1, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(workspace, "", 0, &mut out);
    out
}

/// The real folder of an engine project a guest named, only when it is inside the shared folder; else the status and
/// message to answer.
pub(super) fn guest_project_folder(workspace: &Path, project: &str) -> Result<PathBuf, (u16, &'static str)> {
    let outside = (403, "That is not inside the shared project.");
    let rel = project.replace('\\', "/");
    let drive = rel.len() >= 2 && rel.as_bytes()[0].is_ascii_alphabetic() && rel.as_bytes()[1] == b':';
    if rel.is_empty() || units(&rel) > 400 || rel.contains('\0') || rel.starts_with('/') || drive {
        return Err(outside);
    }
    let parts: Vec<&str> = rel.split('/').filter(|p| !p.is_empty() && *p != ".").collect();
    if parts.iter().any(|p| p.starts_with('.') || guest_secret(p)) {
        return Err(outside);
    }
    let root = fs::canonicalize(workspace).map_err(|_| (404, "The shared project's folder is not there."))?;
    let dir = fs::canonicalize(parts.iter().fold(root.clone(), |d, p| d.join(p))).map_err(|_| (404, "No such project in the shared folder."))?;
    if dir.starts_with(&root) {
        Ok(dir)
    } else {
        Err(outside)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn replay(function: &str, input: &Value) -> Value {
        let t = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
        let s = |t: &str| Value::Str(t.to_string());
        let Some(Value::Arr(list)) = input.get("list").or(Some(&Value::Arr(Vec::new()))).cloned() else { panic!("list") };
        match function {
            "name" => Value::Arr(vec![s(&guest_name(t("name"))), Value::Bool(reserved_guest_name(t("name")))]),
            "scope" => guest_of(t("scope")).map_or(Value::Null, |(p, r)| Value::Obj(vec![("projectId".into(), s(p)), ("role".into(), s(r))])),
            "secret" => Value::Arr(vec![Value::Bool(guest_secret(t("path"))), Value::Bool(guest_path_private(t("path")))]),
            "clean" => s(&guest_clean_output(t("output"))),
            "file" => s(&Invites::text(list, input.get("now").and_then(Value::as_f64).expect("now"))),
            "watch" => {
                let mut watch = Watch::default();
                let Some(Value::Arr(requests)) = input.get("requests") else { panic!("requests") };
                let told = requests.iter().map(|r| {
                    let t = |k: &str| r.get(k).and_then(Value::as_str).expect(k);
                    let n = |k: &str| r.get(k).and_then(Value::as_f64).expect(k);
                    let flag = |k: &str| r.get(k) == Some(&Value::Bool(true));
                    let night_hour = flag("night").then(|| n("hour") as u32);
                    let seen = Seen { guest: t("guest"), address: t("address"), status: n("status") as u16, now: n("now"), night_hour, counted: flag("counted") };
                    Value::Arr(watch.see(&seen).into_iter().map(s).collect())
                });
                Value::Arr(told.collect())
            }
            other => panic!("unknown function {other}"),
        }
    }

    #[test]
    fn the_rules_are_those_of_the_typescript() {
        let mut count = 0;
        for (function, input, out, line) in super::super::golden(include_str!("../../tests/fixtures/guests.jsonl")) {
            count += 1;
            assert_eq!(replay(&function, &input).write(), out.write(), "{line}");
        }
        assert!(count > 60, "{count}");
    }

    #[test]
    fn an_invite_works_once() {
        let dir = std::env::temp_dir().join(format!("kesherd-invites-{}", std::process::id()));
        let invites = Invites::new(&dir.join("guest-invites.json"));
        let random = Random { token: [251; 32], id: [255; 16] };
        let now = 1_800_000_000_000.0;
        let (token, invite) = invites.create("p1", "edit", 24.4, Some(" A@b.co "), &random, now).expect("an invite");
        assert_eq!((token.len(), member(&invite, "id")), (43, Some("ffffffff-ffff-4fff-bfff-ffffffffffff")));
        assert!(invites.open(&token, now).is_some() && invites.open(&token, now + 25.0 * HOUR).is_none());
        let used = invites.take(&token, "  Dana <x> ", now).expect("used");
        assert_eq!(member(&used, "usedBy"), Some("Dana x"));
        assert!(invites.take(&token, "Noa", now).is_none() && !invites.cancel(member(&invite, "id").expect("id"), now));
        assert!(invites.list("p1")[0].get("hash").is_none());
        for (role, hours, mail) in [("write", 1.0, None), ("read", 169.0, None), ("read", 0.4, None), ("read", 1.0, Some("a@b"))] {
            assert!(invites.create("p1", role, hours, mail, &random, now).is_err(), "{role} {hours}");
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_guest_stays_in_the_shared_folder() {
        let dir = std::env::temp_dir().join(format!("kesherd-guest-folder-{}", std::process::id()));
        let shared = dir.join("shared");
        for p in ["games/one/Assets", "games/one/ProjectSettings", "a", "node_modules/x", ".hidden"] {
            fs::create_dir_all(shared.join(p)).expect("folders");
        }
        for p in ["a/project.godot", "node_modules/x/project.godot", ".hidden/project.godot"] {
            fs::write(shared.join(p), "").expect("a file");
        }
        assert_eq!(guest_engine_projects(&shared), [("godot", "a".to_string()), ("unity", "games/one".to_string())]);
        assert!(guest_project_folder(&shared, "games\\one").is_ok() && guest_project_folder(&shared, ".").is_ok());
        for bad in ["", "/etc", "c:x", "../shared", ".hidden", "a/.git"] {
            assert_eq!(guest_project_folder(&shared, bad).map_err(|e| e.0), Err(403), "{bad}");
        }
        assert_eq!(guest_project_folder(&shared, "nothing").map_err(|e| e.0), Err(404));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&dir, shared.join("out")).expect("a link");
            assert_eq!(guest_project_folder(&shared, "out").map_err(|e| e.0), Err(403));
        }
        let _ = fs::remove_dir_all(dir);
    }
}
