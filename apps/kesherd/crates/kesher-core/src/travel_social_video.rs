//! SD6.7 (SD-35): a short social video (TikTok, Instagram Reel, YouTube Short) as text for `trip_from_link`
//! (`travel/social-video.ts`). Library only: the host runs yt-dlp and hears the sound. yt-dlp writes into a temporary
//! folder made here, and that folder alone is deleted after.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::engines::speech_tools::{read_media, SpeechHost, SpeechSettings};
use crate::js_exp::exp;
use crate::json::Value;
use crate::page_address::Address;
use crate::youtube_lecture::{ensure_yt_dlp, vtt_text, YtHost};
use kesher_base::js;

/// Longer videos are not short posts: they are refused.
const MAX_SECONDS: u32 = 600;
/// The generic extractor is off: it follows any redirect, also into the home network.
const YT_ARGS: [&str; 10] = ["--ignore-config", "--no-playlist", "--no-cache-dir", "--no-progress", "--use-extractors", "default,-generic", "--socket-timeout", "15", "--retries", "1"];
/// The most output a run may give before it counts as failed. The host applies it, and shows no window.
pub const MAX_BUFFER: usize = 1024 * 1024;

/// What was read from one video.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SocialVideo {
    /// Title, caption and the words of the video, ready for the model.
    pub text: String,
    /// False when neither subtitles nor speech could be read.
    pub heard: bool,
}

/// The child-process runner and the cancellation.
pub trait VideoRunner {
    /// Runs a program to its end: its standard output, or (when it failed) its error output, "" when it has none.
    fn run(&mut self, program: &str, args: &[String], timeout_ms: u64) -> Result<String, String>;
    /// Why the work was cancelled, once it was.
    fn aborted(&self) -> Option<String> {
        None
    }
}

/// The parts [`read_social_video`] needs.
pub trait SocialVideoHost: VideoRunner {
    /// yt-dlp's path.
    fn yt_dlp(&mut self) -> Result<String, String>;
    /// The words spoken in a downloaded sound or video file.
    fn hear(&mut self, file: &Path) -> Result<String, String>;
}

/// `socialVideoUrl`: the link without its tracking query when it is a public TikTok, Reel or Short over https.
pub fn social_video_url(input: &str) -> Option<String> {
    let link: String = input.trim_matches(|c: char| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let (scheme, rest) = link.split_once(':')?;
    if !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let authority = rest.trim_start_matches(['/', '\\']).split(['/', '\\', '?', '#']).next().unwrap_or_default();
    let (user, host_port) = authority.rsplit_once('@').unwrap_or(("", authority));
    // No user name, no password, and no port but https's own.
    if !matches!(user, "" | ":") || host_port.split_once(':').is_some_and(|(_, port)| !port.is_empty() && !(port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>() == Ok(443))) {
        return None;
    }
    let address = Address::read(&link)?;
    let (h, p) = (address.host.as_str(), address.path.as_str());
    let ok = (exp!(r"^((www|m)\.)?youtube\.com$").is_match(h) && exp!(r"^\/shorts\/[\w-]{11}\/?$").is_match(p))
        || (exp!(r"^(www\.)?instagram\.com$").is_match(h) && exp!(r"^\/reels?\/[\w-]+\/?$").is_match(p))
        || (exp!(r"^((www|m)\.)?tiktok\.com$").is_match(h) && exp!(r"^\/(@[\w.-]+\/video\/\d+|t\/[\w-]+)\/?$").is_match(p))
        || (exp!(r"^(vm|vt)\.tiktok\.com$").is_match(h) && exp!(r"^\/[\w-]+\/?$").is_match(p));
    ok.then(|| format!("https://{h}{p}"))
}

/// yt-dlp's error as one the user can act on: these sites often want a sign-in.
fn explain(said: &str) -> String {
    if exp!(i r"(log|sign)[ -]?in (is )?(required|to (confirm|view|watch|access))|login required|use --cookies|private (video|account)").is_match(said) {
        return "This video can only be watched signed in, so it was not read. Ask the user to paste its caption or the places as text.".to_string();
    }
    if said.is_empty() {
        return "Could not read the video.".to_string();
    }
    let last = js::trim(said).split('\n').next_back().unwrap_or_default();
    format!("Could not read the video: {}", js::head(last, 200))
}

/// A new folder of this run's own under the temporary folder.
fn temporary() -> Result<PathBuf, String> {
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
    let path = std::env::temp_dir().join(format!("kesher-social-{}-{time}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    builder.create(&path).map_err(|e| e.to_string())?;
    Ok(path)
}

/// The names in a folder, in the order of their bytes.
fn names(dir: &Path) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = fs::read_dir(dir).map_err(|e| e.to_string())?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    out.sort();
    Ok(out)
}

fn still_wanted(host: &dyn SocialVideoHost) -> Result<(), String> {
    host.aborted().map_or(Ok(()), Err)
}

fn call(host: &mut dyn SocialVideoHost, yt_dlp: &str, dir: &Path, url: &str, args: &[&str], timeout_ms: u64) -> Result<String, String> {
    let out = dir.join("source.%(ext)s").to_string_lossy().into_owned();
    let all: Vec<String> = YT_ARGS.iter().chain(args).copied().chain(["-o", &out, "--", url]).map(str::to_string).collect();
    host.run(yt_dlp, &all, timeout_ms)
}

/// `readSocialVideo`: the post's details first, then its subtitles, and only without them the sound (downloaded and
/// transcribed). `url` is a link [`social_video_url`] accepted.
pub fn read_social_video(url: &str, host: &mut dyn SocialVideoHost) -> Result<SocialVideo, String> {
    let yt_dlp = host.yt_dlp()?;
    let dir = temporary()?;
    let read = read_in(url, &yt_dlp, &dir, host);
    let _ = fs::remove_dir_all(&dir);
    read
}

fn read_in(url: &str, yt_dlp: &str, dir: &Path, host: &mut dyn SocialVideoHost) -> Result<SocialVideo, String> {
    let filter = format!("!is_live & duration <=? {MAX_SECONDS}");
    let stdout = match call(host, yt_dlp, dir, url, &["--skip-download", "--match-filters", &filter, "--print", "%(.{title,description})j"], 60_000) {
        Ok(out) => out,
        Err(said) => {
            still_wanted(host)?;
            return Err(explain(&said));
        }
    };
    if js::trim(&stdout).is_empty() {
        return Err("The video is live or longer than ten minutes.".to_string());
    }
    let post = Value::parse(&stdout).ok_or("yt-dlp did not answer with JSON.")?;
    let field = |key: &str| match post.get(key) {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::Str(s)) => Ok(js::trim(s).to_string()),
        Some(_) => Err(format!("post?.{key}?.trim is not a function")),
    };
    let title = field("title")?;
    let caption = field("description")?;

    // Subtitles can be throttled on their own: without them the sound is read instead.
    let subs = ["--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", "he.*,iw.*,heb.*,en.*,eng.*,.*-orig", "--sub-format", "vtt"];
    if call(host, yt_dlp, dir, url, &subs, 30_000).is_err() {
        still_wanted(host)?;
    }
    let track = names(dir)?.into_iter().filter(|f| f.ends_with(".vtt")).min_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let mut words = match track {
        Some(track) => vtt_text(&String::from_utf8_lossy(&fs::read(dir.join(track)).map_err(|e| e.to_string())?)),
        None => String::new(),
    };
    if words.is_empty() {
        let sound = call(host, yt_dlp, dir, url, &["-f", "bestaudio/best", "--max-filesize", "100M"], 180_000).and_then(|_| {
            let media = names(dir)?.into_iter().find(|f| exp!(r"^source\.(m4a|mp3|ogg|opus|wav|aac|mp4|webm|mkv|mov)$").is_match(f));
            media.map(|m| host.hear(&dir.join(m))).transpose()
        });
        match sound {
            Ok(Some(said)) => words = js::trim(&said).to_string(),
            Ok(None) => {}
            // No speech engine or no sound: the post's own text still names places.
            Err(_) => still_wanted(host)?,
        }
    }
    let spoken = if words.is_empty() { String::new() } else { format!("Spoken in the video: {words}") };
    let other = if caption == title { "" } else { caption.as_str() };
    let text = [title.as_str(), other, spoken.as_str()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
    Ok(SocialVideo { text, heard: !words.is_empty() })
}

/// The app's own parts: KesherAI's yt-dlp and FFmpeg (downloaded on first use, as in Study) and her speech engine.
pub struct AppReader<'a> {
    /// The engines folder.
    pub engines: &'a Path,
    /// Finds or downloads yt-dlp.
    pub yt: &'a mut dyn YtHost,
    /// Runs it.
    pub runner: &'a mut dyn VideoRunner,
    /// The speech engine; its `ffmpeg` is the app's.
    pub speech: &'a mut dyn SpeechHost,
    /// The user's speech settings and connections.
    pub settings: &'a SpeechSettings,
}

impl VideoRunner for AppReader<'_> {
    fn run(&mut self, program: &str, args: &[String], timeout_ms: u64) -> Result<String, String> {
        self.runner.run(program, args, timeout_ms)
    }
    fn aborted(&self) -> Option<String> {
        self.runner.aborted()
    }
}

impl SocialVideoHost for AppReader<'_> {
    fn yt_dlp(&mut self) -> Result<String, String> {
        ensure_yt_dlp(self.engines, self.yt)
    }
    fn hear(&mut self, file: &Path) -> Result<String, String> {
        read_media(self.speech, self.settings, file, 0).map(|m| m.transcript)
    }
}

/// `socialVideoReader`: reads one link with the app's own parts.
pub fn social_video_reader(url: &str, mut app: AppReader<'_>) -> Result<SocialVideo, String> {
    read_social_video(url, &mut app)
}
