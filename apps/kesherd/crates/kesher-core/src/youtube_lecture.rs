//! SD3.4: a YouTube (or other site's) lecture through yt-dlp as study text (`youtube-lecture.ts`). Library only: the
//! host runs programs and fetches. A downloaded yt-dlp gets its name, and is first started, only after it matches the
//! SHA-256 its publisher lists.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::hash::sha256;
use crate::js_coerce;
use crate::js_exp::exp;
use crate::json::Value;
use crate::page_address::Address;
use kesher_base::js;

const RELEASES: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
const HOSTS: [&str; 8] = ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be", "m.youtu.be", "music.youtu.be"];
const PREFERRED: [&str; 3] = ["he", "iw", "en"];

/// What the module asks of its host.
pub trait YtHost {
    /// Runs a program to its end: what it wrote to standard output, or why it failed.
    fn run(&mut self, program: &str, args: &[&str], timeout_ms: u64) -> Result<String, String>;
    /// Downloads an address into a file and waits for it.
    fn download(&mut self, url: &str, dest: &Path, label: &str) -> Result<(), String>;
    /// The text at an address; `None` when it cannot be had.
    fn fetch_text(&mut self, url: &str) -> Option<String>;
    /// `process.platform`.
    fn platform(&self) -> &'static str {
        match std::env::consts::OS {
            "windows" => "win32",
            "macos" => "darwin",
            other => other,
        }
    }
}

fn id_shaped(s: &str) -> bool {
    s.len() == 11 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A value of an `x-www-form-urlencoded` query.
fn form_decoded(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |at: usize| b.get(at).and_then(|x| char::from(*x).to_digit(16));
        match (b[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(x), Some(y)) => {
                out.push((x * 16 + y) as u8);
                i += 3;
                continue;
            }
            (b'+', ..) => out.push(b' '),
            (byte, ..) => out.push(byte),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `youtubeId`: the video's id from a link (watch, youtu.be, shorts, live, embed).
pub fn youtube_id(link: &str) -> Option<String> {
    let link: String = js::trim(link).trim_matches(|c: char| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let (scheme, rest) = link.split_once(':')?;
    // Outside the web's own schemes `URL` keeps a host as written: take only a plain one, already in lower case.
    if !["http", "https", "ws", "wss", "ftp"].iter().any(|s| scheme.eq_ignore_ascii_case(s)) {
        let authority = rest.strip_prefix("//")?.split(['/', '?', '#']).next()?;
        if !HOSTS.contains(&authority) {
            return None;
        }
    }
    let address = Address::read(&link)?;
    if !HOSTS.contains(&address.host.as_str()) {
        return None;
    }
    let id = if address.host == "youtu.be" {
        address.path.get(1..).unwrap_or("").to_string()
    } else {
        let before_fragment = link.split('#').next().unwrap_or("");
        let query = before_fragment.split_once('?').map_or("", |(_, q)| q);
        let v = query.split('&').filter(|p| !p.is_empty()).map(|p| p.split_once('=').unwrap_or((p, ""))).find(|(k, _)| form_decoded(k) == "v");
        match v {
            Some((_, value)) => form_decoded(value),
            None => exp!(r"^/(shorts|live|embed)/([\w-]{11})").exec(&address.path).map_or_else(String::new, |m| m.text(2).to_string()),
        }
    };
    id_shaped(&id).then_some(id)
}

/// `vttText`: WebVTT captions as lecture text, repeats dropped, with a `[m:ss]` mark about every 30 seconds.
pub fn vtt_text(vtt: &str) -> String {
    let vtt = vtt.replace('\r', "");
    let mut blocks: Vec<Vec<&str>> = vec![Vec::new()];
    for line in vtt.split('\n') {
        if line.is_empty() {
            blocks.push(Vec::new());
        } else if let Some(block) = blocks.last_mut() {
            block.push(line);
        }
    }
    let number = |s: &str| s.parse::<f64>().unwrap_or(0.0);
    let written = |x: f64| Value::number(x).write();
    let mut out: Vec<String> = Vec::new();
    let (mut last_mark, mut line, mut seen) = (-1.0, String::new(), String::new());
    for lines in blocks {
        let block = lines.join("\n");
        let long = exp!(r"(\d+):(\d\d):(\d\d)\.\d+\s+-->").exec(&block);
        let sec = match long {
            Some(m) => number(m.text(1)) * 3600.0 + number(m.text(2)) * 60.0 + number(m.text(3)),
            None => match exp!(r"(?:^|\n)(\d\d):(\d\d)\.\d+\s+-->").exec(&block) {
                Some(m) => number(m.text(1)) * 60.0 + number(m.text(2)),
                None => continue,
            },
        };
        let spoken: Vec<&str> = lines
            .iter()
            .copied()
            .filter(|l| {
                let index = js::trim(l);
                !l.contains("-->") && !["WEBVTT", "Kind:", "Language:", "NOTE"].iter().any(|w| l.starts_with(w)) && !(!index.is_empty() && index.bytes().all(|b| b.is_ascii_digit()))
            })
            .collect();
        let words = exp!(r"<[^>]+>").replace_all(&spoken.join(" "), "").replace("&nbsp;", " ").replace("&amp;", "&");
        let words = js::trim(&js::one_space(&words)).to_string();
        if words.is_empty() {
            continue;
        }
        let fresh = match words.strip_prefix(seen.as_str()) {
            Some(rest) => js::trim(rest).to_string(),
            None if seen.ends_with(&words) => String::new(),
            None => words.clone(),
        };
        seen = words;
        if fresh.is_empty() {
            continue;
        }
        if last_mark < 0.0 || sec - last_mark >= 30.0 {
            if !line.is_empty() {
                out.push(line);
            }
            let mm = (sec / 60.0).floor();
            let minutes = if mm >= 60.0 { format!("{}:{:0>2}", written((mm / 60.0).floor()), written(mm % 60.0)) } else { written(mm) };
            line = format!("[{minutes}:{:0>2}] {fresh}", written(sec % 60.0));
            last_mark = sec;
        } else {
            line.push(' ');
            line.push_str(&fresh);
        }
    }
    if !line.is_empty() {
        out.push(line);
    }
    out.join("\n")
}

/// One install at a time.
static INSTALLING: Mutex<()> = Mutex::new(());

/// `ensureYtDlp`: yt-dlp on the PATH, or downloaded once into the engines folder `dir`.
pub fn ensure_yt_dlp(dir: &Path, host: &mut dyn YtHost) -> Result<String, String> {
    let works = |host: &mut dyn YtHost, program: &str| host.run(program, &["--version"], 30_000).is_ok();
    if works(host, "yt-dlp") {
        return Ok("yt-dlp".to_string());
    }
    let platform = host.platform();
    let file = match platform {
        "win32" => "yt-dlp.exe",
        "linux" => "yt-dlp_linux",
        "darwin" => "yt-dlp_macos",
        other => return Err(format!("There is no yt-dlp build for {other}.")),
    };
    let home = dir.join("yt-dlp");
    let (name, side) = if platform == "win32" { ("yt-dlp.exe", "new-yt-dlp.exe") } else { ("yt-dlp", "new-yt-dlp") };
    let exe = home.join(name);
    let exe_text = exe.to_string_lossy().into_owned();
    let _one = INSTALLING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if exe.exists() && works(host, &exe_text) {
        return Ok(exe_text);
    }
    fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    let side = home.join(side);
    let checked = install(host, file, &side, platform);
    if let Err(why) = checked {
        let _ = fs::remove_file(&side);
        return Err(why);
    }
    fs::rename(&side, &exe).map_err(|e| e.to_string())?;
    Ok(exe_text)
}

fn install(host: &mut dyn YtHost, file: &str, side: &Path, platform: &str) -> Result<(), String> {
    let _ = fs::remove_file(side);
    host.download(&format!("{RELEASES}{file}"), side, "yt-dlp (reads YouTube lectures)")?;
    let sums = host.fetch_text(&format!("{RELEASES}SHA2-256SUMS")).unwrap_or_default();
    let want = sums.split('\n').find_map(|l| {
        let mut words = l.split(js::js_space).filter(|w| !w.is_empty());
        let sum = words.next()?;
        (words.next()? == file).then(|| sum.to_lowercase())
    });
    let got = sha256(&fs::read(side).map_err(|e| e.to_string())?);
    if want != Some(got) {
        return Err("The yt-dlp download did not match its published fingerprint, so it was removed. Try again later.".to_string());
    }
    #[cfg(unix)]
    if platform != "win32" {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(side, fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = platform;
    host.run(&side.to_string_lossy(), &["--version"], 30_000).map_err(|_| "yt-dlp did not start after downloading.".to_string())?;
    Ok(())
}

/// What a fetch gives. The caller removes `tmp` with [`clean_youtube`].
#[derive(Debug, PartialEq)]
pub struct Lecture {
    pub title: String,
    pub text: Option<String>,
    /// The sound (or, from [`web_lecture_video`], the video).
    pub media: Option<PathBuf>,
    pub tmp: PathBuf,
}

/// A new folder of this run's own under the temporary folder.
fn temporary(prefix: &str) -> Result<PathBuf, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    // Only Unix sets the folder's mode.
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    let time = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let path = std::env::temp_dir().join(format!("{prefix}{}-{time}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    builder.create(&path).map_err(|e| e.to_string())?;
    Ok(path)
}

/// The names in a folder, in the order of their bytes.
fn names(dir: &Path) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = fs::read_dir(dir).map_err(|e| e.to_string())?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    out.sort();
    Ok(out)
}

fn text_of(file: &Path) -> Result<String, String> {
    fs::read(file).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|e| e.to_string())
}

/// The last line with something on it, at most 160 long.
fn printed_title(out: &str, otherwise: &str) -> String {
    let last = out.split('\n').map(js::trim).rfind(|l| !l.is_empty()).map(|l| js::head(l, 160));
    last.filter(|l| !l.is_empty()).unwrap_or(otherwise).to_string()
}

/// Runs `work` in a new folder, which is removed when the work fails.
fn in_folder(prefix: &str, work: impl FnOnce(&Path) -> Result<Lecture, String>) -> Result<Lecture, String> {
    let tmp = temporary(prefix)?;
    work(&tmp).inspect_err(|_| {
        let _ = fs::remove_dir_all(&tmp);
    })
}

/// `youtubeLecture`: the title and the captions as text; with none, the sound for whisper. `prefer`: caption languages
/// in order (empty: Hebrew, then English).
pub fn youtube_lecture(ytdlp: &str, id: &str, prefer: &[&str], host: &mut dyn YtHost) -> Result<Lecture, String> {
    let prefer = if prefer.is_empty() { &PREFERRED[..] } else { prefer };
    in_folder("kesher-yt-", |tmp| {
        let url = format!("https://www.youtube.com/watch?v={id}");
        let mut langs: Vec<String> = prefer.iter().map(|l| (*l).to_string()).collect();
        langs.extend(prefer.iter().map(|l| format!("{l}-orig")));
        langs.push(format!("{}.*", prefer[0]));
        langs.push("en.*".to_string());
        let langs = langs.join(",");
        let out = tmp.join("%(id)s.%(ext)s").to_string_lossy().into_owned();
        let args = ["--no-playlist", "--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", &langs, "--sub-format", "vtt", "--print", "title", "--no-simulate", "-o", &out, &url];
        let title = printed_title(&host.run(ytdlp, &args, 180_000)?, "YouTube");
        // The lecturer's own captions in the first language, then automatic ones, then any.
        let rank = |f: &String| {
            let lang = exp!(r"\.([\w-]+)\.vtt$").exec(f).map_or("", |m| m.text(1));
            let at = prefer.iter().position(|p| lang == *p || lang.strip_prefix(p).is_some_and(|r| r.starts_with('-')));
            at.map_or(50, |i| i * 2) + usize::from(lang.contains("orig") || lang.contains("auto"))
        };
        let pick = names(tmp)?.into_iter().filter(|f| f.ends_with(".vtt")).min_by_key(rank);
        if let Some(pick) = pick {
            let text = vtt_text(&text_of(&tmp.join(pick))?);
            if !js::trim(&text).is_empty() {
                return Ok(Lecture { title, text: Some(text), media: None, tmp: tmp.to_path_buf() });
            }
        }
        let out = tmp.join("audio.%(ext)s").to_string_lossy().into_owned();
        host.run(ytdlp, &["--no-playlist", "-f", "bestaudio[ext=m4a]/bestaudio", "-o", &out, &url], 1_800_000)?;
        let audio = names(tmp)?.into_iter().find(|f| f.starts_with("audio."));
        Ok(Lecture { title, text: None, media: audio.map(|a| tmp.join(a)), tmp: tmp.to_path_buf() })
    })
}

/// `webLectureVideo`: a lecture video from a site yt-dlp knows, with a cookies file of a sign-in there, and its captions.
pub fn web_lecture_video(ytdlp: &str, url: &str, cookies: Option<&str>, host: &mut dyn YtHost) -> Result<Lecture, String> {
    // A link that starts like an option is not an address.
    if url.starts_with('-') {
        return Err("Not an address.".to_string());
    }
    in_folder("kesher-vid-", |tmp| {
        let out = tmp.join("video.%(ext)s").to_string_lossy().into_owned();
        let mut args = vec!["--no-playlist"];
        if let Some(cookies) = cookies.filter(|c| !c.is_empty()) {
            args.extend(["--cookies", cookies]);
        }
        args.extend(["-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b", "--merge-output-format", "mp4", "--write-subs", "--write-auto-subs"]);
        args.extend(["--sub-langs", "he,iw,en.*", "--sub-format", "vtt", "--print", "after_move:title", "-o", &out, url]);
        let title = printed_title(&host.run(ytdlp, &args, 3_600_000)?, "Video");
        let files = names(tmp)?;
        let video = files.iter().find(|f| f.strip_prefix("video.").is_some_and(|e| ["mp4", "webm", "mkv", "mov"].contains(&e)));
        let vtt = files.iter().filter(|f| f.ends_with(".vtt")).min_by_key(|f| !(f.contains(".he") || f.contains(".iw")));
        let text = match vtt {
            Some(vtt) => Some(vtt_text(&text_of(&tmp.join(vtt))?)),
            None => None,
        };
        Ok(Lecture { title, text: text.filter(|t| !js::trim(t).is_empty()), media: video.map(|v| tmp.join(v)), tmp: tmp.to_path_buf() })
    })
}

/// `parseVideoSearch`: yt-dlp's flat search answer (one JSON per line) as `{id, title, channel?, duration?}`.
pub fn parse_video_search(out: &str) -> Vec<Value> {
    let mut seen: Vec<String> = Vec::new();
    let mut found = Vec::new();
    for line in out.split('\n') {
        let Some(j) = Value::parse(line).map(crate::engines::js::as_parsed) else { continue };
        let member = |k: &str| j.get(k).filter(|v| **v != Value::Null);
        let Some(id) = j.get("id").and_then(Value::as_str).filter(|i| id_shaped(i)) else { continue };
        let duration = j.get("duration").map_or(f64::NAN, js_coerce::number);
        let long = duration.is_finite() && duration > 0.0;
        if seen.iter().any(|s| s == id) || j.get("live_status").and_then(Value::as_str) == Some("is_live") || (long && duration < 90.0) {
            continue;
        }
        seen.push(id.to_string());
        let line_of = |v: Option<&Value>, max| js::head(js::trim(&js::one_space(&v.map_or_else(String::new, js_coerce::string))), max).to_string();
        let title = line_of(member("title"), 200);
        let channel = line_of(member("channel").or_else(|| member("uploader")), 100);
        if title.is_empty() {
            continue;
        }
        let mut entry = vec![("id".to_string(), Value::text(id)), ("title".to_string(), Value::Str(title))];
        if !channel.is_empty() {
            entry.push(("channel".to_string(), Value::Str(channel)));
        }
        if long {
            entry.push(("duration".to_string(), Value::number((duration + 0.5).floor())));
        }
        found.push(Value::Obj(entry));
    }
    found
}

/// `youtubeSearch`: at most `n` videos for a topic; names only, nothing is downloaded.
pub fn youtube_search(ytdlp: &str, query: &str, n: usize, host: &mut dyn YtHost) -> Result<Vec<Value>, String> {
    let query = exp!(r"[\r\n]+").replace_all(query, " ");
    let query = exp!(r"^[-\s]+").replace(&query, "");
    let query = js::head(js::trim(&query), 150);
    if js::len(query) < 2 {
        return Ok(Vec::new());
    }
    let asked = format!("ytsearch{}:{query}", n.saturating_add(2).clamp(1, 10));
    let out = host.run(ytdlp, &["--flat-playlist", "--dump-json", "--no-warnings", "--ignore-config", &asked], 60_000)?;
    let mut found = parse_video_search(&out);
    found.truncate(n);
    Ok(found)
}

/// `cleanYoutube`: removes a fetch's folder; only a folder this module made under the temporary folder.
pub fn clean_youtube(tmp: &Path) {
    let ours = tmp.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("kesher-yt-") || n.starts_with("kesher-vid-"));
    if ours && tmp.parent() == Some(std::env::temp_dir().components().as_path()) {
        let _ = fs::remove_dir_all(tmp);
    }
}
