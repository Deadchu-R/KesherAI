//! Cleanup and shared hourly limits for small-model jobs.

use std::borrow::Cow;
use std::collections::VecDeque;
use std::future::Future;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{len, pattern, trim};

pub const INPUT_CHARS: usize = 1500;
pub const LIGHT_PER_HOUR: f64 = 30.0;
pub const REWRITE_MIN_WORDS: usize = 6;
const HOUR_MS: f64 = 3_600_000.0;

// ECMAScript's \s includes the BOM and excludes Unicode's NEXT LINE (U+0085).
fn regex(source: &str, any_case: bool) -> RegexMatcher {
    pattern(&source.replace(r"\s", r"[\t-\r \x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]"), any_case)
}

// Use a nested character class so \s works both alone and inside another class.
macro_rules! fixed {
    ($name:ident, $source:literal, $any_case:literal) => {
        static $name: LazyLock<RegexMatcher> = LazyLock::new(|| regex($source, $any_case));
    };
}

fixed!(LINES, r"\r?\n", false);
fixed!(LABEL, r"^(?-u:title|query|tags)\s*[:：]\s*", true);
fixed!(MARKS, r#"^[\s"'“”‘’`*#>-]+|[\s"'“”‘’`*]+$"#, false);
fixed!(SPACES, r"\s+", false);
fixed!(FULL_STOP, r"[.。]$", false);
fixed!(TAG_SEPARATORS, r"[,،;\n]", false);
fixed!(TAG_MARKS, r"^[#\s]+|\s+$", false);

fn pieces<'a>(matcher: &RegexMatcher, text: &'a str) -> impl Iterator<Item = &'a str> {
    let mut pieces = Vec::new();
    let mut start = 0;
    matcher.find_iter(text.as_bytes(), |m| {
        pieces.push(&text[start..m.start()]);
        start = m.end();
        true
    }).expect("matching a fixed pattern");
    pieces.push(&text[start..]);
    pieces.into_iter()
}

fn first_line(text: &str) -> String {
    let line = pieces(&LINES, trim(text)).find(|line| !trim(line).is_empty()).unwrap_or_default();
    let unlabelled = LABEL.find(line.as_bytes()).expect("matching a fixed pattern")
        .map_or(line, |m| &line[m.end()..]);
    let unmarked = pieces(&MARKS, unlabelled).collect::<String>();
    pieces(&SPACES, &unmarked).collect::<Vec<_>>().join(" ")
}

/// Slices in UTF-16 units. A half surrogate becomes U+FFFD, as in `kesher_base::json`.
fn head(text: &str, limit: usize) -> Cow<'_, str> {
    let prefix = kesher_base::js::head(text, limit);
    if prefix.len() < text.len() && len(prefix) < limit {
        return Cow::Owned(format!("{prefix}\u{fffd}"));
    }
    Cow::Borrowed(prefix)
}

/// Extracts a title from the first usable line of a model answer.
pub fn clean_title(text: &str) -> Option<String> {
    let line = first_line(text);
    let title = pieces(&FULL_STOP, &line).collect::<String>();
    match len(&title) {
        0..=1 => None,
        2..=60 => Some(title),
        _ => Some(format!("{}…", head(&title, 57))),
    }
}

/// Extracts up to five distinct lowercase tags in their original order.
pub fn clean_tags(text: &str) -> Vec<String> {
    let mut tags = Vec::new();
    for raw in pieces(&TAG_SEPARATORS, &first_line(text)) {
        let tag = pieces(&TAG_MARKS, raw).collect::<String>().to_lowercase();
        if (2..=24).contains(&len(&tag)) && !tags.contains(&tag) {
            tags.push(tag);
            if tags.len() == 5 {
                break;
            }
        }
    }
    tags
}

/// Extracts a one-line search query from a model answer.
pub fn clean_query(text: &str) -> Option<String> {
    let query = first_line(text);
    (len(&query) >= 2).then(|| head(&query, 160).into_owned())
}

/// Reports whether a query has enough whitespace-separated words to rewrite.
pub fn worth_rewriting(query: &str) -> bool {
    pieces(&SPACES, trim(query)).filter(|word| !word.is_empty()).count() >= REWRITE_MIN_WORDS
}

/// A sliding one-hour ceiling on calls, driven by timestamps in milliseconds.
pub struct LightCeiling {
    per_hour: f64,
    stamps: VecDeque<f64>,
}

impl Default for LightCeiling {
    fn default() -> Self {
        Self::new(LIGHT_PER_HOUR)
    }
}

impl LightCeiling {
    pub fn new(per_hour: f64) -> Self {
        Self { per_hour, stamps: VecDeque::new() }
    }

    /// Counts an allowed call at the given time.
    pub fn take(&mut self, now: f64) -> bool {
        while self.stamps.front().is_some_and(|&stamp| now - stamp >= HOUR_MS) {
            self.stamps.pop_front();
        }
        if self.stamps.len() as f64 >= self.per_hour {
            return false;
        }
        self.stamps.push_back(now);
        true
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LightKind {
    Title,
    Tags,
    Query,
}

impl LightKind {
    fn system(self) -> &'static str {
        match self {
            Self::Title => "Write a title of at most 6 words for the user's message, in the same language as the message. Answer with the title only: no quotes, no full stop, no explanation.",
            Self::Tags => "Give 3 to 5 short topic tags for the user's text, in the same language as the text, separated by commas. Answer with the tags only.",
            Self::Query => "Rewrite the user's message as one short web or document search query (at most 12 words), keeping names, numbers and the language of the message. Answer with the query only.",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum LightAnswer {
    Text(String),
    Tags(Vec<String>),
}

/// Cancellation supplied by the caller, or the deadline the model should enforce.
pub enum LightSignal<'a, S> {
    Provided(&'a S),
    Deadline(Instant),
}

pub struct LightRequest<'a, S> {
    pub system: &'static str,
    pub user: &'a str,
    pub signal: LightSignal<'a, S>,
}

pub trait LightAsk<S> {
    type Error;

    fn ask(&self, request: LightRequest<'_, S>) -> impl Future<Output = Result<Option<String>, Self::Error>>;
}

/// Runs one allowed model call with trimmed, bounded input and cleans its answer.
pub async fn light_job<S>(
    ask: &impl LightAsk<S>,
    ceiling: &mut LightCeiling,
    kind: LightKind,
    text: &str,
    signal: LightSignal<'_, S>,
    now: impl FnOnce() -> f64,
) -> Option<LightAnswer> {
    let user = head(trim(text), INPUT_CHARS);
    if user.is_empty() || !ceiling.take(now()) {
        return None;
    }
    let answer = ask.ask(LightRequest { system: kind.system(), user: &user, signal }).await.ok()??;
    match kind {
        LightKind::Title => clean_title(&answer).map(LightAnswer::Text),
        LightKind::Query => clean_query(&answer).map(LightAnswer::Text),
        LightKind::Tags => {
            let tags = clean_tags(&answer);
            (!tags.is_empty()).then_some(LightAnswer::Tags(tags))
        }
    }
}

#[derive(Default)]
pub struct LightSettings {
    pub on: bool,
    pub tags: bool,
    pub query: bool,
    pub per_hour: Option<f64>,
}

/// Each job has its own switch, off by default.
pub fn light_switch_on(settings: Option<&LightSettings>, kind: LightKind) -> bool {
    settings.is_some_and(|settings| match kind {
        LightKind::Title => settings.on,
        LightKind::Tags => settings.tags,
        LightKind::Query => settings.query,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LightSkip {
    Off,
    NoModel,
    Game,
    Ceiling,
}

pub trait LightDependencies {
    type Signal;
    type Model: LightAsk<Self::Signal>;
    type GameError;

    fn settings(&self) -> Option<LightSettings>;
    fn ask(&self) -> Option<&Self::Model>;
    fn game_running(&self) -> impl Future<Output = Result<bool, Self::GameError>>;

    fn now(&self) -> f64 {
        match SystemTime::now().duration_since(UNIX_EPOCH) {
            Ok(elapsed) => elapsed.as_millis() as f64,
            Err(error) => -(error.duration().as_millis() as f64),
        }
    }
}

/// The switches, game check, and shared ceiling for all light jobs.
#[derive(Default)]
pub struct LightJobs {
    state: Mutex<JobState>,
}

#[derive(Default)]
struct JobState {
    ceiling: Option<LightCeiling>,
    stamps: Vec<f64>,
    last_skip: Option<LightSkip>,
}

impl LightJobs {
    /// Runs a job after reading the live settings and checking model and game availability.
    pub async fn run<D: LightDependencies>(
        &self,
        dependencies: &D,
        kind: LightKind,
        text: &str,
        signal: Option<&D::Signal>,
    ) -> Option<LightAnswer> {
        let signal = signal.map_or_else(
            || LightSignal::Deadline(Instant::now() + Duration::from_secs(60)),
            LightSignal::Provided,
        );
        let settings = dependencies.settings();
        let ask = dependencies.ask();
        if !light_switch_on(settings.as_ref(), kind) {
            return self.skip(LightSkip::Off);
        }
        let Some(ask) = ask else {
            return self.skip(LightSkip::NoModel);
        };
        if dependencies.game_running().await.unwrap_or(true) {
            return self.skip(LightSkip::Game);
        }

        let now = || dependencies.now();
        let size = settings.and_then(|settings| settings.per_hour).unwrap_or(LIGHT_PER_HOUR);
        if !self.state.lock().expect("light job state").reserve(size, now) {
            return None;
        }
        light_job(ask, &mut LightCeiling::new(1.0), kind, text, signal, now).await
    }

    /// Reports the last skip reason, cleared once a job reserves its call.
    pub fn last_skip(&self) -> Option<LightSkip> {
        self.state.lock().expect("light job state").last_skip
    }

    /// Counts the calls recorded strictly within the past hour.
    pub fn used_this_hour(&self, now: f64) -> usize {
        self.state.lock().expect("light job state").used_this_hour(now)
    }

    fn skip(&self, why: LightSkip) -> Option<LightAnswer> {
        self.state.lock().expect("light job state").last_skip = Some(why);
        None
    }
}

impl JobState {
    fn reserve(&mut self, size: f64, now: impl Fn() -> f64) -> bool {
        if self.ceiling.as_ref().is_none_or(|ceiling| ceiling.per_hour != size) {
            let mut ceiling = LightCeiling::new(size);
            // Resizing counts recent calls in the new ceiling at the current time.
            let mut seeded = 0;
            while seeded < self.used_this_hour(now()) {
                ceiling.take(now());
                seeded += 1;
            }
            self.ceiling = Some(ceiling);
        }
        if !self.ceiling.as_mut().expect("the ceiling is initialized").take(now()) {
            self.last_skip = Some(LightSkip::Ceiling);
            return false;
        }
        self.stamps.push(now());
        self.last_skip = None;
        true
    }

    fn used_this_hour(&mut self, now: f64) -> usize {
        self.stamps.retain(|&stamp| now - stamp < HOUR_MS);
        self.stamps.len()
    }
}
