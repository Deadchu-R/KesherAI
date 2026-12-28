//! The parsers of PC Health's disk manager (SH2.1): the TypeScript's `disk-explain.ts` (what a big unknown folder is,
//! told without its path or contents) and `disk-system.ts` (the big system files and the free-space history).
//! Library only: nothing calls it yet. Nothing here deletes or writes.

use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use std::time::{Instant, UNIX_EPOCH};

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js;
use kesher_base::json::Value;

use crate::js_coerce;

/// JavaScript's `\s`, as a list for a character class.
const SPACES: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

fn compiled(cell: &'static OnceLock<RegexMatcher>, source: &str) -> &'static RegexMatcher {
    cell.get_or_init(|| js::pattern(&source.replace("{W}", SPACES), false))
}

/// The places of the matches, one after the other.
fn matches(pattern: &RegexMatcher, text: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    // The matcher cannot fail.
    let _ = pattern.find_iter(text.as_bytes(), |m| {
        found.push((m.start(), m.end()));
        true
    });
    found
}

/// A member of an object as `JSON.parse` keeps it: the last of a repeated key.
fn last<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// `String(v ?? other)`.
fn text_or(v: Option<&Value>, other: &str) -> String {
    v.filter(|v| **v != Value::Null).map_or_else(|| other.to_string(), js_coerce::string)
}

/// `Math.round`: halves go up.
fn round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 {
        low + 1.0
    } else {
        low
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// disk-explain.ts

/// A letter as JavaScript's `i` flag (without `u`) compares it.
fn folded(c: char) -> char {
    let mut upper = c.to_uppercase();
    match (upper.next(), upper.next()) {
        (Some(u), None) if c.is_ascii() || !u.is_ascii() => u,
        _ => c,
    }
}

/// Every occurrence of `user`, in any letter case, replaced.
fn hide_user(text: &str, user: &str) -> String {
    let user: Vec<char> = user.chars().map(folded).collect();
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars.len() - i >= user.len() && chars[i..i + user.len()].iter().zip(&user).all(|(c, u)| folded(*c) == *u) {
            out.push_str("<user>");
            i += user.len();
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

/// One path piece made safe to send: the user name, e-mail-like and id-like text replaced, at most 80 long.
pub fn anon_segment(seg: &str, user: &str) -> String {
    static ID_LIKE: OnceLock<RegexMatcher> = OnceLock::new();
    static EMAIL: OnceLock<RegexMatcher> = OnceLock::new();
    if !user.is_empty() && seg.to_lowercase() == user.to_lowercase() {
        return "<user>".into();
    }
    // Long hex runs, GUIDs and SIDs: they can identify a person or a machine.
    let id_like = compiled(
        &ID_LIKE,
        r"^(\{?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}?|[0-9a-fA-F]{16,}|[Ss]-1-[0-9-]+)$",
    );
    if js::found(id_like, seg) {
        return "<id>".into();
    }
    let email = compiled(&EMAIL, r"[^{W}@/\\]+@[^{W}@/\\]+\.[a-zA-Z]{2,}");
    let mut out = String::new();
    let mut done = 0;
    for (from, to) in matches(email, seg) {
        out.push_str(&seg[done..from]);
        out.push_str("<email>");
        done = to;
    }
    out.push_str(&seg[done..]);
    if js::len(user) >= 3 {
        out = hide_user(&out, user);
    }
    js::head(&out, 80).to_string()
}

/// The folder's name and the pattern of its parents as the model may see them. `home` is the user's home folder.
pub fn anon_path(path: &str, home: &str, windows: bool) -> (String, String) {
    let home = home.trim_end_matches(['\\', '/']);
    let user = home.rsplit(['\\', '/']).next().unwrap_or_default();
    let starts = if windows { path.to_lowercase().starts_with(&home.to_lowercase()) } else { path.starts_with(home) };
    let after = &path[js::head(path, js::len(home)).len()..];
    let in_home = !home.is_empty() && starts && (after.is_empty() || after.starts_with(['\\', '/']));
    let mut rest: Vec<&str> = if in_home { after } else { path }.split(['\\', '/']).filter(|s| !s.is_empty()).collect();
    let name = anon_segment(rest.pop().unwrap_or_default(), user);
    let drive = |s: &str| s.len() == 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.ends_with(':');
    let head = if in_home {
        "~".to_string()
    } else if rest.first().is_some_and(|s| drive(s)) {
        rest.remove(0).to_uppercase()
    } else {
        String::new()
    };
    let mut shown: Vec<String> = rest.iter().map(|s| anon_segment(s, user)).collect();
    if shown.len() > 3 {
        shown.drain(..shown.len() - 3);
        shown.insert(0, "…".into());
    }
    let parent = if head.is_empty() {
        format!("/{}", shown.join("/"))
    } else {
        shown.insert(0, head);
        shown.join("/")
    };
    (name, parent)
}

/// What is sent to the model about one folder. Nothing else leaves the walk.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FolderProfile {
    /// The folder's name.
    pub name: String,
    /// The folders above it.
    pub parent: String,
    /// Bytes counted.
    pub bytes: u64,
    /// Files counted.
    pub files: u64,
    /// Share of bytes by extension, largest first (`""` is none).
    pub exts: Vec<(String, f64)>,
    /// Share of bytes changed within 7 days, 30 days, 365 days, and before.
    pub age: [f64; 4],
    /// The walk hit its limit.
    pub sampled: bool,
}

impl FolderProfile {
    /// The object the model is sent.
    pub fn to_value(&self) -> Value {
        let object = |members: Vec<(&str, Value)>| Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
        let exts = self.exts.iter().map(|(ext, share)| object(vec![("ext", Value::text(ext)), ("share", Value::number(*share))]));
        let age = ["week", "month", "year", "older"].into_iter().zip(self.age).map(|(k, v)| (k, Value::number(v))).collect();
        object(vec![
            ("name", Value::text(&self.name)),
            ("parent", Value::text(&self.parent)),
            ("bytes", Value::number(self.bytes as f64)),
            ("files", Value::number(self.files as f64)),
            ("exts", Value::Arr(exts.collect())),
            ("age", object(age)),
            ("sampled", Value::Bool(self.sampled)),
        ])
    }
}

/// The walk's limits.
#[derive(Debug, Clone, Copy)]
pub struct WalkLimits {
    /// Stop after this many entries.
    pub max_entries: u64,
    /// Time limit (ms).
    pub max_ms: u64,
}

impl Default for WalkLimits {
    fn default() -> Self {
        Self { max_entries: 30_000, max_ms: 15_000 }
    }
}

/// A file name's extension as a short plain token; a long or odd one could say something personal, so it is "other".
fn ext_of(name: &str) -> String {
    let ext = match name.rfind('.') {
        Some(at) if at > 0 && name != ".." => name[at + 1..].to_lowercase(),
        _ => String::new(),
    };
    let plain = ext.len() <= 10 && ext.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-');
    if plain {
        ext
    } else {
        "other".into()
    }
}

/// Walks one folder for its profile: names, sizes and times only. Links are not followed. `now` is in ms.
pub fn folder_profile(path: &str, home: &str, windows: bool, limits: WalkLimits, now: f64) -> FolderProfile {
    let started = Instant::now();
    let mut exts: Vec<(String, u64)> = Vec::new();
    let mut age = [0u64; 4];
    let (mut bytes, mut files, mut seen, mut sampled) = (0u64, 0u64, 0u64, false);
    let mut stack = vec![Path::new(path).to_path_buf()];
    while let Some(dir) = stack.pop() {
        if seen >= limits.max_entries || started.elapsed().as_millis() > u128::from(limits.max_ms) {
            sampled = true;
            break;
        }
        let Ok(entries) = fs::read_dir(&dir).and_then(|read| read.collect::<Result<Vec<_>, _>>()) else { continue };
        // Node lists a folder in name order.
        let mut entries: Vec<_> = entries.into_iter().map(|e| (e.file_name(), e)).collect();
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        for (name, entry) in entries {
            seen += 1;
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                stack.push(entry.path());
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
            let size = meta.len();
            files += 1;
            bytes += size;
            let ext = ext_of(&name.to_string_lossy());
            match exts.iter_mut().find(|e| e.0 == ext) {
                Some(e) => e.1 += size,
                None => exts.push((ext, size)),
            }
            let changed = meta.modified().map_or(0.0, |t| match t.duration_since(UNIX_EPOCH) {
                Ok(after) => after.as_secs_f64() * 1000.0,
                Err(before) => -before.duration().as_secs_f64() * 1000.0,
            });
            let days = (now - changed) / 86_400_000.0;
            age[if days <= 7.0 { 0 } else if days <= 30.0 { 1 } else if days <= 365.0 { 2 } else { 3 }] += size;
        }
    }
    let share = |b: u64| if bytes > 0 { round(b as f64 / bytes as f64 * 100.0) / 100.0 } else { 0.0 };
    let (name, parent) = anon_path(path, home, windows);
    exts.sort_by_key(|e| std::cmp::Reverse(e.1));
    exts.truncate(8);
    let exts = exts.into_iter().map(|(ext, b)| (ext, share(b))).collect();
    FolderProfile { name, parent, bytes, files, exts, age: age.map(share), sampled }
}

/// The answer's JSON schema (for models that take one).
pub const EXPLAIN_SCHEMA: &str = r#"{"type":"object","properties":{"owner":{"type":"string"},"category":{"type":"string","enum":["safe_cache","rebuildable_dev","user_data","unknown"]},"reason":{"type":"string"},"confidence":{"type":"number"}},"required":["owner","category","reason","confidence"]}"#;

/// The model's instructions; `hebrew` asks for the reason in Hebrew. The user message is the profile's JSON.
pub fn explain_system(hebrew: bool) -> String {
    format!(
        "You identify which program or tool made a folder on a computer's disk, from its name, a pattern of its parent folders, the share of bytes per file extension and how old the files are. You never see the files. \
         Answer JSON only: owner (the program, or \"Unknown\"), category: safe_cache (a cache or temp the program makes again by itself), rebuildable_dev (build output or downloaded dependencies a tool can make again), user_data (the person's own files or settings, or anything you are not sure is safe), or unknown; reason (one short sentence{}); confidence 0 to 1. When unsure, say user_data or unknown, never safe_cache.",
        if hebrew { ", in Hebrew" } else { "" }
    )
}

/// The model's answer about a folder. Advice only.
#[derive(Debug, Clone, PartialEq)]
pub struct FolderExplanation {
    /// The program that probably made it.
    pub owner: String,
    /// `safe_cache`, `rebuildable_dev`, `user_data` or `unknown`.
    pub category: &'static str,
    /// One short sentence.
    pub reason: String,
    /// 0 to 1.
    pub confidence: f64,
}

/// Reads the model's reply, strictly: anything off becomes `unknown`.
pub fn parse_explanation(text: &str) -> FolderExplanation {
    let fallback = FolderExplanation { owner: "Unknown".into(), category: "unknown", reason: String::new(), confidence: 0.0 };
    let object = text.find('{').zip(text.rfind('}')).and_then(|(from, to)| text.get(from..=to)).and_then(Value::parse);
    let Some(j) = object else { return fallback };
    let said = last(&j, "category").map(js_coerce::string);
    let category = ["safe_cache", "rebuildable_dev", "user_data"].into_iter().find(|c| said.as_deref() == Some(c)).unwrap_or("unknown");
    let number = last(&j, "confidence").filter(|v| matches!(v, Value::Num(_))).and_then(Value::as_f64).filter(|x| x.is_finite());
    let owner = text_or(last(&j, "owner"), "Unknown");
    let owner = js::head(&owner, 80);
    FolderExplanation {
        owner: if owner.is_empty() { "Unknown" } else { owner }.to_string(),
        category,
        reason: js::head(&text_or(last(&j, "reason"), ""), 300).to_string(),
        confidence: number.map_or(0.0, |c| c.clamp(0.0, 1.0)),
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// disk-system.ts

/// How long the free-space history is kept (ms).
pub const FREE_HISTORY_MS: f64 = 48.0 * 3_600_000.0;
/// The least gap between two points (ms).
pub const FREE_POINT_GAP_MS: f64 = 9.0 * 60_000.0;

/// A number such as "1,234.5", "1.234,5" or "12,5".
fn number_of(s: &str) -> f64 {
    let plain = match (s.rfind(','), s.rfind('.')) {
        (Some(c), Some(d)) if c > d => s.replace('.', "").replacen(',', ".", 1),
        (Some(_), Some(_)) => s.replace(',', ""),
        (Some(_), None) => s.replacen(',', ".", 1),
        _ => s.to_string(),
    };
    js_coerce::number(&Value::Str(plain))
}

/// The shadow-copy storage in use, in bytes, from `vssadmin list shadowstorage`: the first size of every block, summed.
/// Not tied to English wording. `None` when the output has no sizes.
pub fn parse_shadow_storage(text: &str) -> Option<f64> {
    static BLANK: OnceLock<RegexMatcher> = OnceLock::new();
    static SIZE: OnceLock<RegexMatcher> = OnceLock::new();
    let blank = compiled(&BLANK, r"\r?\n[ \t]*\r?\n");
    let size = compiled(&SIZE, r"[0-9][0-9.,]*[{W}]*(?:[Bb][Yy][Tt][Ee][Ss]?|[KkMmGgTt][Bb]){B}");
    let mut from = 0;
    let mut blocks = Vec::new();
    for (start, end) in matches(blank, text) {
        blocks.push(&text[from..start]);
        from = end;
    }
    blocks.push(&text[from..]);
    let mut total = None;
    for block in blocks {
        let Some(&(start, end)) = matches(size, block).first() else { continue };
        let found = &block[start..end];
        let digits = found.find(|c: char| !(c.is_ascii_digit() || c == '.' || c == ',')).unwrap_or(found.len());
        let unit = found.trim_start_matches(|c: char| !c.is_ascii_alphabetic()).to_ascii_lowercase();
        let power = match unit.as_str() {
            "kb" => 1,
            "mb" => 2,
            "gb" => 3,
            "tb" => 4,
            _ => 0,
        };
        let bytes = number_of(&found[..digits]) * 1024f64.powi(power);
        if bytes.is_finite() {
            total = Some(total.unwrap_or(0.0) + round(bytes));
        }
    }
    total
}

/// The PowerShell program that gathers the system items as one JSON object. Reads only.
pub const SYSTEM_DISK_SCRIPT: &str = r#"$ErrorActionPreference='SilentlyContinue'
$sd=$env:SystemDrive; if(-not $sd){$sd='C:'}
function F($p){ $i=Get-Item -LiteralPath $p -Force; if($i){[long]$i.Length}else{$null} }
function D($p){ if(Test-Path -LiteralPath $p){ [long](Get-ChildItem -LiteralPath $p -Recurse -Force -File | Measure-Object Length -Sum).Sum }else{$null} }
function Add($a,$b){ if($a -eq $null -and $b -eq $null){$null}else{[long]$a+[long]$b} }
$v=@(); foreach($r in @($env:LOCALAPPDATA,$env:APPDATA)){ if($r){ $v+=Get-ChildItem -LiteralPath $r -Recurse -Depth 7 -Force -Filter *.vhdx | ForEach-Object { @{path=$_.FullName;bytes=[long]$_.Length;lastWrite=$_.LastWriteTimeUtc.ToString('o')} } } }
$vss=(vssadmin list shadowstorage 2>&1 | Out-String)
@{ pagefile=(F "$sd\pagefile.sys"); hiberfil=(F "$sd\hiberfil.sys"); swapfile=(F "$sd\swapfile.sys");
 memoryDmp=(Add (F "$sd\Windows\MEMORY.DMP") (D "$sd\Windows\Minidump"));
 swDistribution=(D "$sd\Windows\SoftwareDistribution\Download"); windowsTemp=(D "$sd\Windows\Temp");
 vhdx=@($v); vss=$vss } | ConvertTo-Json -Depth 4 -Compress"#;

/// A virtual disk file (WSL or Docker).
#[derive(Debug, Clone, PartialEq)]
pub struct VhdxFile {
    /// Where it is.
    pub path: String,
    /// Its size.
    pub bytes: f64,
    /// Last write time, ISO.
    pub last_write: String,
}

/// The system items, each in bytes (`None`: not there, or not readable without admin rights).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SystemDisk {
    /// When it was read (ISO).
    pub at: String,
    /// `pagefile.sys`.
    pub pagefile: Option<f64>,
    /// `hiberfil.sys`.
    pub hiberfil: Option<f64>,
    /// `swapfile.sys`.
    pub swapfile: Option<f64>,
    /// `MEMORY.DMP` and the Minidump folder.
    pub memory_dmp: Option<f64>,
    /// What the shadow copies use.
    pub shadow_storage: Option<f64>,
    /// `SoftwareDistribution\\Download`.
    pub sw_distribution: Option<f64>,
    /// `Windows\\Temp`.
    pub windows_temp: Option<f64>,
    /// The virtual disks, largest first.
    pub vhdx: Vec<VhdxFile>,
}

/// A size from the JSON.
fn size(v: Option<&Value>) -> Option<f64> {
    v.filter(|v| matches!(v, Value::Num(_))).and_then(Value::as_f64).filter(|x| x.is_finite() && *x >= 0.0)
}

/// The script's answer; a single virtual disk may come as an object instead of a list. `None` when it is not JSON.
pub fn parse_system_disk(json: &str, at: &str) -> Option<SystemDisk> {
    let raw = Value::parse(js::trim(json)).filter(|v| *v != Value::Null)?;
    let list: &[Value] = match last(&raw, "vhdx") {
        Some(Value::Arr(items)) => items,
        Some(one @ Value::Obj(_)) => std::slice::from_ref(one),
        _ => &[],
    };
    let file = |f: &Value| {
        let path = last(f, "path")?.as_str()?.to_string();
        Some(VhdxFile { path, bytes: size(last(f, "bytes"))?, last_write: text_or(last(f, "lastWrite"), "") })
    };
    let mut vhdx: Vec<VhdxFile> = list.iter().filter_map(file).collect();
    vhdx.sort_by(|a, b| b.bytes.total_cmp(&a.bytes));
    let item = |key| size(last(&raw, key));
    Some(SystemDisk {
        at: at.to_string(),
        pagefile: item("pagefile"),
        hiberfil: item("hiberfil"),
        swapfile: item("swapfile"),
        memory_dmp: item("memoryDmp"),
        shadow_storage: parse_shadow_storage(&text_or(last(&raw, "vss"), "")),
        sw_distribution: item("swDistribution"),
        windows_temp: item("windowsTemp"),
        vhdx,
    })
}

/// Reads the system items with one PowerShell call, made by `run` (program and arguments to output). `None` off
/// Windows or when the call failed.
pub fn read_system_disk(windows: bool, at: &str, run: &mut dyn FnMut(&str, &[&str]) -> Option<String>) -> Option<SystemDisk> {
    if !windows {
        return None;
    }
    let out = run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", SYSTEM_DISK_SCRIPT])?;
    parse_system_disk(&out, at)
}

/// One point of the free-space history.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FreePoint {
    /// Milliseconds since the epoch.
    pub at: f64,
    /// Free bytes on the system drive.
    pub free: f64,
}

/// Adds a point, unless the last one is less than 9 minutes old, and drops what is older than 48 hours.
pub fn push_free(history: &mut Vec<FreePoint>, point: FreePoint) {
    let recent = history.last().is_some_and(|last| point.at - last.at < FREE_POINT_GAP_MS);
    history.retain(|p| point.at - p.at <= FREE_HISTORY_MS);
    if !recent {
        history.push(point);
    }
}

/// The drop from the highest free reading to the latest one, as (when it was highest, bytes), when it is at least
/// `min_bytes` (usually 1 GB).
pub fn free_drop(history: &[FreePoint], min_bytes: f64) -> Option<(f64, f64)> {
    let now = history.last()?;
    let peak = history.iter().fold(now, |peak, p| if p.free > peak.free { p } else { peak });
    let bytes = peak.free - now.free;
    (bytes >= min_bytes).then_some((peak.at, bytes))
}
