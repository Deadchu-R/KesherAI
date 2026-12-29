//! The disk manager's actions: `core/disk-auto-clean.ts`, `disk-vhdx.ts` and `disk-win-tasks.ts`. Library only: nothing
//! calls it. It runs and deletes nothing itself: the fix, the elevated script, the sizes and the ledger are the host's,
//! behind [`AutoCleanHost`], [`VhdxHost`] and [`WinTaskHost`].
//!
//! Where it differs: it is stricter about the characters and steps of a virtual disk's path.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use crate::helper_model::to_fixed1;
use crate::json::Value;
use kesher_base::js;

const GB: f64 = 1024.0 * 1024.0 * 1024.0;
/// The shortest time between two automatic runs.
pub const AUTO_CLEAN_GAP_MS: f64 = 6.0 * 3_600_000.0;
const BAD_DISK_PATH: &str = "Not a virtual disk path KesherAI can use.";

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// The person's settings with defaults and limits applied.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AutoCleanSettings {
    pub on: bool,
    pub min_pct: f64,
    pub min_gb: f64,
    /// Not worth cleaning (or telling) under this many MB, unless the drive is nearly full.
    pub min_mb: f64,
}

/// `autoCleanSettings`: on only for `true`, percent 1-50 (15), GB 1-2000 (30), MB 0-100000 (500).
pub fn auto_clean_settings(s: Option<&Value>) -> AutoCleanSettings {
    let number = |key: &str, default: f64, low: f64, high: f64| match s.and_then(|s| s.get(key)) {
        Some(v @ Value::Num(_)) => v.as_f64().filter(|x| x.is_finite()).map_or(default, |x| round(x).max(low).min(high)),
        _ => default,
    };
    AutoCleanSettings { on: s.and_then(|s| s.get("on")) == Some(&Value::Bool(true)), min_pct: number("minPct", 15.0, 1.0, 50.0), min_gb: number("minGB", 30.0, 1.0, 2000.0), min_mb: number("minMB", 500.0, 0.0, 100_000.0) }
}

/// Whether the drive is low enough to clean.
pub fn is_low(free: f64, total: f64, s: &AutoCleanSettings) -> bool {
    total > 0.0 && (free / total < s.min_pct / 100.0 || free < s.min_gb * GB)
}

/// Whether the drive really is nearly full: under 20 GB free, and on a small drive also under a tenth of it.
pub fn is_critical(free: f64, total: f64) -> bool {
    total > 0.0 && free < (20.0 * GB).min(total / 10.0)
}

/// The recommendations that may be acted on alone: `safe`, cleaned or deleted, without administrator rights. One that
/// does not say it needs none is left out.
pub fn tier1(recs: &[Value]) -> Vec<Value> {
    let alone = |r: &&Value| text(r, "risk") == "safe" && matches!(text(r, "action"), "clean" | "delete") && r.get("admin") == Some(&Value::Bool(false));
    recs.iter().filter(alone).cloned().collect()
}

/// What an automatic run did.
#[derive(Debug, Clone, PartialEq)]
pub struct AutoCleanRun {
    pub at: f64,
    pub free_before: f64,
    pub freed: f64,
    /// The places cleaned, with what each freed.
    pub done: Vec<(String, f64)>,
    pub failed: usize,
}

impl AutoCleanRun {
    /// The run as the app writes it.
    pub fn value(&self) -> Value {
        let done = self.done.iter().map(|(path, bytes)| object(vec![("path", Value::text(path.as_str())), ("bytes", Value::number(*bytes))])).collect();
        object(vec![("at", Value::number(self.at)), ("freeBefore", Value::number(self.free_before)), ("freed", Value::number(self.freed)), ("done", Value::Arr(done)), ("failed", Value::number(self.failed as f64))])
    }
}

/// The phone note's title and body: "nearly full" only when the drive is, else a routine check. `space` is the drive's
/// free and total bytes now.
pub fn auto_clean_note(run: &AutoCleanRun, hebrew: bool, drive: &str, space: (f64, f64)) -> (String, String) {
    let gb = |b: f64| if b >= GB { format!("{} GB", to_fixed1(b / GB)) } else { format!("{} MB", round(b / (1024.0 * 1024.0)).max(1.0)) };
    // Only the last folder name: the one above can be the Windows user name.
    let base = |p: &str| p.split(['\\', '/']).rfind(|s| !s.is_empty()).unwrap_or(p).to_string();
    let mut sorted = run.done.clone();
    sorted.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let top = sorted.iter().take(4).map(|(path, bytes)| format!("{} {}", base(path), gb(*bytes))).collect::<Vec<_>>().join(", ");
    let (freed, free) = (gb(run.freed), gb(space.0));
    match (is_critical(space.0, space.1), hebrew) {
        (true, true) => (format!("🧹 פונו {freed} ב-{drive}"), format!("הכונן {drive} כמעט מלא: נשארו {free} פנויים. KesherAI ניקה רק מטמון וקבצים זמניים שנוצרים מחדש: {top}.")),
        (false, true) => (format!("🧹 בדיקה שגרתית: פונו {freed} ב-{drive}"), format!("KesherAI ניקה רק מטמון וקבצים זמניים שנוצרים מחדש: {top}. פנויים כעת בכונן {drive} {free}.")),
        (true, false) => (format!("🧹 Freed {freed} on {drive}"), format!("Drive {drive} is nearly full: {free} free. KesherAI cleaned only caches and temp files that come back by themselves: {top}.")),
        (false, false) => (format!("🧹 Routine check: freed {freed} on {drive}"), format!("KesherAI cleaned only caches and temp files that come back by themselves: {top}. Now {free} free on {drive}.")),
    }
}

/// What the fix runner did.
#[derive(Debug, Clone, Default)]
pub struct FixResult {
    /// The recommendation's id and the bytes it freed.
    pub done: Vec<(String, f64)>,
    pub failed: usize,
    pub freed: f64,
}

/// What the automatic cleaner needs.
pub trait AutoCleanHost {
    /// Config `diskAutoClean`.
    fn settings(&mut self) -> Option<Value>;
    /// The managed drive's free and total bytes; `None` when they cannot be read.
    fn space(&mut self) -> Option<(f64, f64)>;
    /// The current recommendations, each as the app writes it.
    fn recs(&mut self) -> Result<Vec<Value>, String>;
    /// Runs the fixes as `auto`, without the person's confirmation; the never-delete guard is the runner's.
    fn fix(&mut self, recs: &[Value]) -> Result<FixResult, String>;
    fn notify(&mut self, title: &str, body: &str);
    fn hebrew(&mut self) -> bool;
    fn now(&mut self) -> f64;
    /// Whether a game runs now; an `Err` (the signal cannot say) counts as one.
    fn game_running(&mut self) -> Result<bool, String>;
}

/// What a check did.
#[derive(Debug, Clone, PartialEq)]
pub enum Checked {
    Ran(AutoCleanRun),
    /// `off`, `no-space-info`, `not-low`, `too-soon`, `nothing-safe`, `too-little`, `busy` or `game`.
    Skipped(&'static str),
}

/// The flag is lowered however the check ends.
struct Running<'a>(&'a AtomicBool);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Automatic cleaning of one drive; [`DiskAutoClean::check`] is called on a timer and after each scan.
pub struct DiskAutoClean {
    /// The managed drive's root, for the note.
    drive: String,
    last: Mutex<Option<AutoCleanRun>>,
    running: AtomicBool,
}

impl DiskAutoClean {
    pub fn new(drive: &str) -> DiskAutoClean {
        DiskAutoClean { drive: drive.to_string(), last: Mutex::new(None), running: AtomicBool::new(false) }
    }

    /// The last run, if any.
    pub fn last_run(&self) -> Option<AutoCleanRun> {
        self.last.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    /// Cleans when it is on, the drive is low, no game runs and the last run is 6 hours back.
    pub fn check(&self, host: &mut dyn AutoCleanHost) -> Result<Checked, String> {
        let s = auto_clean_settings(host.settings().as_ref());
        if !s.on {
            return Ok(Checked::Skipped("off"));
        }
        if self.running.load(Ordering::Acquire) {
            return Ok(Checked::Skipped("busy"));
        }
        let now = host.now();
        if self.last_run().is_some_and(|last| now - last.at < AUTO_CLEAN_GAP_MS) {
            return Ok(Checked::Skipped("too-soon"));
        }
        if self.running.swap(true, Ordering::AcqRel) {
            return Ok(Checked::Skipped("busy"));
        }
        let _running = Running(&self.running);
        let Some((free, total)) = host.space() else { return Ok(Checked::Skipped("no-space-info")) };
        if !is_low(free, total, &s) {
            return Ok(Checked::Skipped("not-low"));
        }
        let game = |host: &mut dyn AutoCleanHost| host.game_running().unwrap_or(true);
        // A game skip is not a run: the 6 hours do not start.
        if game(host) {
            return Ok(Checked::Skipped("game"));
        }
        let chosen = tier1(&host.recs()?);
        if chosen.is_empty() {
            return Ok(Checked::Skipped("nothing-safe"));
        }
        // By the scan's sizes, without reading the drive again. Like a game, this does not start the 6 hour gap.
        let min_bytes = s.min_mb * 1024.0 * 1024.0;
        let known: f64 = chosen.iter().filter_map(|r| r.get("bytes").and_then(Value::as_f64)).sum();
        if !is_critical(free, total) && known < min_bytes {
            return Ok(Checked::Skipped("too-little"));
        }
        if game(host) {
            return Ok(Checked::Skipped("game"));
        }
        let fixed = host.fix(&chosen)?;
        let path = |id: &str| chosen.iter().rev().find(|c| text(c, "id") == id).map_or(id, |c| text(c, "path")).to_string();
        let run = AutoCleanRun { at: now, free_before: free, freed: fixed.freed, done: fixed.done.iter().map(|(id, bytes)| (path(id), *bytes)).collect(), failed: fixed.failed };
        *self.last.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(run.clone());
        if run.freed > 0.0 {
            let after = host.space().unwrap_or((free + run.freed, total));
            // A small result is not worth a note, unless the drive is nearly full.
            if run.freed >= min_bytes || is_critical(after.0, after.1) {
                let (title, body) = auto_clean_note(&run, host.hebrew(), self.drive.trim_end_matches(['\\', '/']), after);
                host.notify(&title, &body);
            }
        }
        Ok(Checked::Ran(run))
    }
}

/// Whether a path may stand in the compact script as constant text: an absolute Windows path of a `.vhdx` file with only
/// plain characters and no `..` step.
pub fn valid_vhdx_path(path: &str) -> bool {
    let b = path.as_bytes();
    let drive = b.len() > 3 && b[0].is_ascii_alphabetic() && &b[1..3] == b":\\";
    let ending = b.len() > 8 && b[b.len() - 5..].eq_ignore_ascii_case(b".vhdx");
    let plain = |c: char| !c.is_control() && !"\"'`$;&|<>*?%".contains(c) && !('\u{2000}'..='\u{206f}').contains(&c);
    drive && ending && js::len(path) < 260 && path[3..].chars().all(plain) && !path.split(['\\', '/']).any(|step| step == "..")
}

struct Step {
    id: &'static str,
    he: &'static str,
    en: &'static str,
    command: Option<&'static str>,
    runs: bool,
    approval: bool,
}

const fn step(id: &'static str, he: &'static str, en: &'static str, command: Option<&'static str>, runs: bool, approval: bool) -> Step {
    Step { id, he, en, command, runs, approval }
}

const COMPACT: [Step; 4] = [
    step("quit-docker", "סגור את Docker Desktop ואת חלונות WSL הפתוחים (עבודה שלא נשמרה בהם תאבד)", "Quit Docker Desktop and the open WSL windows (unsaved work in them is lost)", None, false, false),
    step("wsl-shutdown", "עצירת WSL", "Stop WSL", Some("wsl --shutdown"), true, true),
    step("compact", "כיווץ הדיסק הווירטואלי (דורש הרשאת מנהל, אישור אחד של Windows). הקבצים בתוכו לא משתנים", "Compact the virtual disk (needs administrator rights, one Windows prompt). The files inside do not change", Some("diskpart: select vdisk … / attach vdisk readonly / compact vdisk / detach vdisk"), true, true),
    step("restart", "WSL מתעורר מעצמו בפעם הבאה שתפתח אותו", "WSL starts again by itself the next time you open it", None, false, false),
];

const MOVE: [Step; 5] = [
    step("free-target", "ודא שבכונן היעד יש מקום לפחות כגודל הדיסק הווירטואלי", "Make sure the target drive has room for at least the virtual disk's size", None, false, false),
    step("wsl-shutdown", "עצור את WSL", "Stop WSL", Some("wsl --shutdown"), false, false),
    step("wsl-move", "העבר את ההפצה לכונן אחר. WSL מעתיק ואז מחליף, והדיסק הישן לא נמחק על ידי שלב כלשהו", "Move the distribution to another drive. WSL copies, then switches; no step deletes the old disk", Some(r"wsl --manage <distro> --move <D:\WSL\distro>"), false, false),
    step("older-wsl", "ב-WSL ישן שאין בו --move: ייצא (wsl --export), ייבא בשם חדש לכונן אחר (wsl --import), בדוק שהכול עובד, ורק אתה מחליט אם למחוק את הישן", "On an older WSL without --move: export (wsl --export), import under a new name on another drive (wsl --import), check it all works, and only you decide whether to remove the old one", Some(r"wsl --export <distro> <D:\backup\distro.tar>"), false, false),
    step("docker", "Docker Desktop: הגדרות > Resources > Advanced > Disk image location", "Docker Desktop: Settings > Resources > Advanced > Disk image location", None, false, false),
];

/// The plan for one virtual disk, as the app writes its steps: compacting (run after approval) or moving (the person's).
pub fn vhdx_plan(compact: bool, path: &str, windows: bool) -> Result<Value, &'static str> {
    if !windows {
        return Err("Virtual disks of WSL and Docker are on Windows.");
    }
    if !valid_vhdx_path(path) {
        return Err(BAD_DISK_PATH);
    }
    let value = |s: &Step| {
        let mut out = vec![("id", Value::text(s.id)), ("he", Value::text(s.he)), ("en", Value::text(s.en))];
        out.extend(s.command.map(|c| ("command", Value::text(c))));
        out.push(("runs", Value::Bool(s.runs)));
        out.extend(s.approval.then_some(("approval", Value::Bool(true))));
        object(out)
    };
    let steps: &[Step] = if compact { &COMPACT } else { &MOVE };
    Ok(Value::Arr(steps.iter().map(value).collect()))
}

/// The elevated script that compacts one virtual disk; refused for a path that is not valid.
pub fn compact_script(path: &str) -> Result<String, &'static str> {
    if !valid_vhdx_path(path) {
        return Err(BAD_DISK_PATH);
    }
    let disk = format!(r#"Set-Content -LiteralPath $f -Encoding ASCII -Value @('select vdisk file="{path}"','attach vdisk readonly','compact vdisk','detach vdisk')"#);
    Ok([
        "$ErrorActionPreference='Stop'",
        r#"& "$env:SystemRoot\System32\wsl.exe" --shutdown"#,
        "$f = Join-Path $env:TEMP ('kesher-compact-' + [guid]::NewGuid().ToString('N') + '.txt')",
        &disk,
        r#"try { & "$env:SystemRoot\System32\diskpart.exe" /s $f; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } } finally { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }"#,
    ]
    .join("\n"))
}

/// Runs a PowerShell script elevated and waits (one Windows prompt).
pub trait Elevated {
    fn elevated_script(&mut self, script: &str) -> Result<(), String>;
}

/// What compacting a virtual disk needs.
pub trait VhdxHost: Elevated {
    fn size_of(&mut self, path: &str) -> Result<f64, String>;
    /// Writes the ledger line.
    fn note(&mut self, path: &str, bytes: f64) -> Result<(), String>;
}

/// Compacts one virtual disk after the guards (Windows, a valid path, the person's approval to stop WSL); gives the size
/// before, after and what was freed.
pub fn run_vhdx_compact(path: &str, approved_stop_wsl: bool, windows: bool, host: &mut dyn VhdxHost) -> Result<(f64, f64, f64), String> {
    vhdx_plan(true, path, windows)?;
    if !approved_stop_wsl {
        return Err("Needs the person's approval to stop WSL.".to_string());
    }
    let before = host.size_of(path)?;
    host.elevated_script(&compact_script(path)?)?;
    let after = host.size_of(path)?;
    let freed = (before - after).max(0.0);
    host.note(path, freed)?;
    Ok((before, after, freed))
}

/// One fixed Windows task. Its script is a constant, never built from a request.
pub struct WinTask {
    pub id: &'static str,
    he: &'static str,
    en: &'static str,
    risk_he: &'static str,
    risk_en: &'static str,
    /// How to go back, in Hebrew and English, where one can.
    undo: Option<(&'static str, &'static str)>,
}

/// The Disk Cleanup places that are safe to empty; the Recycle Bin and `Previous Installations` are not among them.
pub const CLEANMGR_SAFE_KEYS: [&str; 7] = ["Temporary Files", "Thumbnail Cache", "Windows Error Reporting Files", "Delivery Optimization Files", "Downloaded Program Files", "Internet Cache Files", "Update Cleanup"];

/// The `cleanmgr /sagerun` profile.
const SAGE: u32 = 4217;

/// The fixed list, in the order the person sees.
pub const WIN_TASKS: [WinTask; 4] = [
    WinTask {
        id: "disk-cleanup",
        he: "ניקוי הדיסק של Windows (cleanmgr): קבצים זמניים, תמונות ממוזערות, דוחות שגיאה, קבצי אופטימיזציית מסירה, ניקוי עדכונים",
        en: "Windows Disk Cleanup (cleanmgr): temporary files, thumbnails, error reports, delivery optimization files, update cleanup",
        risk_he: "בטוח יחסית: Windows יוצר את הקבצים האלה מחדש. עלול להימשך כמה דקות. לא נוגע בסל המיחזור וב-Windows.old",
        risk_en: "Fairly safe: Windows makes these files again. It can take a few minutes. It does not touch the Recycle Bin or Windows.old",
        undo: None,
    },
    WinTask {
        id: "component-cleanup",
        he: "ניקוי מאגר הרכיבים של Windows (DISM /StartComponentCleanup): מסיר גרסאות ישנות של רכיבי מערכת שעודכנו",
        en: "Windows component store cleanup (DISM /StartComponentCleanup): removes old versions of updated system components",
        risk_he: "הכלי הרשמי של Microsoft ולכן בטוח, אבל ארוך (דקות עד עשרות דקות) ואחריו אי אפשר להסיר עדכונים ישנים. בלי ResetBase",
        risk_en: "Microsoft's own tool, so safe, but long (minutes to tens of minutes), and afterwards old updates cannot be uninstalled. No ResetBase",
        undo: None,
    },
    WinTask {
        id: "windows-old",
        he: "הסרת Windows.old (Windows הקודם) דרך ניקוי הדיסק של Windows",
        en: "Remove Windows.old (the previous Windows) through Windows Disk Cleanup",
        risk_he: "אין דרך חזרה: אחרי ההסרה אי אפשר לחזור לגרסת Windows הקודמת, וקבצים שנשארו שם יימחקו. בדוק שהכול במקומו לפני כן",
        risk_en: "No way back: afterwards you cannot return to the previous Windows, and files left in it are deleted. Check everything is in place first",
        undo: None,
    },
    WinTask {
        id: "hibernate-off",
        he: "כיבוי שינה עמוקה (powercfg /h off): משחרר את hiberfil.sys (בערך 40% מהזיכרון)",
        en: "Turn hibernation off (powercfg /h off): frees hiberfil.sys (about 40% of the memory)",
        risk_he: "ללא שינה עמוקה וללא 'הפעלה מהירה' של Windows (עלול להאט מעט את האתחול). אפשר להחזיר בכל עת",
        risk_en: "No hibernation and no Windows 'Fast Startup' (boot may be slightly slower). Can be turned back on at any time",
        undo: Some(("להחזרה: powercfg /h on כמנהל", "To undo: powercfg /h on as administrator")),
    },
];

/// Marks the given Disk Cleanup places for the profile, then runs it and waits.
fn sage(keys: &[&str]) -> String {
    let mut lines = vec!["$ErrorActionPreference='Stop'".to_string(), r"$base='HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\VolumeCaches'".to_string()];
    lines.extend(keys.iter().map(|k| format!("Set-ItemProperty -LiteralPath (Join-Path $base '{k}') -Name 'StateFlags{SAGE}' -Value 2 -Type DWord -Force")));
    lines.push(format!(r#"Start-Process -FilePath "$env:SystemRoot\System32\cleanmgr.exe" -ArgumentList '/sagerun:{SAGE}' -Wait"#));
    lines.join("\n")
}

/// A tool run whose exit code is passed on.
fn tool(command: &str) -> String {
    format!("$ErrorActionPreference='Stop'\n& \"$env:SystemRoot\\System32\\{command}\nif ($LASTEXITCODE -ne 0) {{ exit $LASTEXITCODE }}")
}

impl WinTask {
    /// The task's constant PowerShell text.
    pub fn script(&self) -> String {
        match self.id {
            "disk-cleanup" => sage(&CLEANMGR_SAFE_KEYS),
            "windows-old" => sage(&["Previous Installations"]),
            "component-cleanup" => tool("Dism.exe\" /Online /Cleanup-Image /StartComponentCleanup"),
            _ => tool("powercfg.exe\" /h off"),
        }
    }

    /// The task as the screen needs it: reason, risk and undo hint, never the script.
    pub fn card(&self) -> Value {
        let mut out = vec![("id", Value::text(self.id)), ("risk", Value::text("check")), ("he", Value::text(self.he)), ("en", Value::text(self.en)), ("riskHe", Value::text(self.risk_he)), ("riskEn", Value::text(self.risk_en))];
        out.extend(self.undo.map(|(he, en)| ("undo", object(vec![("he", Value::text(he)), ("en", Value::text(en))]))));
        object(out)
    }
}

/// A task by id; `None` for anything not on the fixed list.
pub fn win_task(id: &str) -> Option<&'static WinTask> {
    WIN_TASKS.iter().find(|t| t.id == id)
}

/// The one script for these task ids: the tasks' texts in list order, once each. An id not on the list is dropped.
pub fn win_task_script(ids: &[&str]) -> String {
    WIN_TASKS.iter().filter(|t| ids.contains(&t.id)).map(WinTask::script).collect::<Vec<_>>().join("\n")
}

/// The list as the screen needs it.
pub fn win_task_cards() -> Value {
    Value::Arr(WIN_TASKS.iter().map(WinTask::card).collect())
}

/// What a Windows task needs.
pub trait WinTaskHost: Elevated {
    /// Free bytes on the system drive now.
    fn free_bytes(&mut self) -> Result<f64, String>;
    /// Writes the ledger line.
    fn note(&mut self, task: &str, bytes: f64) -> Result<(), String>;
}

/// Runs one fixed task after the guards (the id on the list, Windows, the person's confirmation); gives the task's id and
/// what the drive gained.
pub fn run_win_task(id: &str, confirm: bool, windows: bool, host: &mut dyn WinTaskHost) -> Result<(&'static str, f64), String> {
    let task = win_task(id).ok_or("Not a known Windows task.")?;
    if !windows {
        return Err("Windows tasks run on Windows only.".to_string());
    }
    if !confirm {
        return Err("Needs the person's confirmation.".to_string());
    }
    let before = host.free_bytes().unwrap_or(0.0);
    host.elevated_script(&task.script())?;
    let after = host.free_bytes().unwrap_or(0.0);
    let freed = (after - before).max(0.0);
    host.note(task.id, freed)?;
    Ok((task.id, freed))
}
