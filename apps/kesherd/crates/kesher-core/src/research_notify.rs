//! The Gemini research loop's notifications (UA5.5), as a library: the same pure rules as
//! packages/core/src/research-notify.ts, which stays the one in use: change both together. Nothing calls it yet. The
//! chosen interface language (ui-lang.ts) and Israel's time zone come in from the caller.
//! `tests/research_notify.rs` replays a fixture that the TypeScript writes (tools/identity/fixtures/research-notify.ts).

use kesher_base::js;

use crate::js_exp::exp;
use crate::local_time::{self, Zone};

/// The title prefix that marks research notifications.
pub const RESEARCH_PREFIX: &str = "🔬 מחקר:";
/// The task inbox's Research view.
pub const RESEARCH_PATH: &str = "#/task-inbox?research";
/// How long past its time a scheduled research may stay silent, ms.
pub const OVERDUE_MS: f64 = 2.0 * 3_600_000.0;
const DEFAULT_DUE_MS: f64 = 24.0 * 3_600_000.0;

/// The language the person chose; `None` while the page has not said.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    He,
    En,
}

fn both(lang: Option<Lang>, he: String, en: String) -> String {
    match lang {
        Some(Lang::He) => he,
        Some(Lang::En) => en,
        None => format!("{he} / {en}"),
    }
}

fn from_he(lang: Option<Lang>, he: String, en: String) -> String {
    if lang == Some(Lang::En) { en } else { he }
}

fn from_en(lang: Option<Lang>, he: String, en: String) -> String {
    if lang == Some(Lang::He) { he } else { en }
}

/// One research notification.
#[derive(Debug, Clone, PartialEq)]
pub struct Note {
    pub title: String,
    pub body: String,
    pub path: &'static str,
}

/// What is remembered between checks.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NoteState {
    /// The day the waiting count was last told.
    pub waiting_day: Option<String>,
    /// The count told then.
    pub waiting_count: Option<i64>,
    /// Keys of the overdue researches already told, newest last.
    pub overdue_told: Option<Vec<String>>,
}

fn note(lang: Option<Lang>, title: &str, body: &str) -> Note {
    let title = format!("{} {title}", from_he(lang, RESEARCH_PREFIX.into(), "🔬 Research:".into()));
    Note { title: js::head(&title, 120).into(), body: js::head(body, 400).into(), path: RESEARCH_PATH }
}

/// The "prompts waiting to be sent" note (`waitingNote`), and the state to keep.
pub fn waiting_note(lang: Option<Lang>, count: i64, state: &NoteState, today: &str) -> (Option<Note>, NoteState) {
    let mut next = state.clone();
    if count <= 0 {
        next.waiting_count = Some(0);
        return (None, next);
    }
    let grew = state.waiting_count.is_some_and(|had| count > had);
    if state.waiting_day.as_deref() == Some(today) && !grew {
        if count < state.waiting_count.unwrap_or(0) {
            next.waiting_count = Some(count);
        }
        return (None, next);
    }
    let one = count == 1;
    let title = if one {
        both(lang, "מחקר אחד מחכה ל-Gemini".into(), "1 research prompt waiting".into())
    } else {
        both(lang, format!("{count} מחקרים מחכים ל-Gemini"), format!("{count} prompts waiting"))
    };
    let body = if one {
        from_en(lang, "מחקר אחד מחכה להישלח ל-Gemini. הקישו כדי להעתיק.".into(), "1 research prompt is waiting to be sent to Gemini. Tap to copy it.".into())
    } else {
        from_en(lang, format!("{count} מחקרים מחכים להישלח ל-Gemini. הקישו כדי להעתיק."), format!("{count} research prompts are waiting to be sent to Gemini. Tap to copy them."))
    };
    next.waiting_day = Some(today.into());
    next.waiting_count = Some(count);
    (Some(note(lang, &title, &body)), next)
}

/// The "Gemini finished" note for one saved report (`finishedNote`).
pub fn finished_note(lang: Option<Lang>, title: &str, tasks: i64) -> Note {
    let plural = if tasks == 1 { "" } else { "s" };
    note(
        lang,
        &format!("{}: {title}", both(lang, "Gemini סיים".into(), "Gemini finished".into())),
        &from_en(lang, format!("Gemini סיים: {title} — נוספו {tasks} משימות."), format!("Gemini finished: {title} — {tasks} task{plural} added.")),
    )
}

/// The "Gemini finished design" note (`designNote`).
pub fn design_note(lang: Option<Lang>, title: &str, saved: i64, partial: i64, skipped: i64) -> Note {
    let more = |text: String| if skipped != 0 { text } else { String::new() };
    note(
        lang,
        &format!("{}: {title}", both(lang, "Gemini סיים עיצוב".into(), "Gemini finished design".into())),
        &from_en(
            lang,
            format!("Gemini סיים עיצוב: {title} - נשמרו {saved} לוחות ({partial} חלקיים){}", more(format!(", {skipped} גדולים מדי ודולגו"))),
            format!("Gemini finished design: {title} - {saved} boards saved ({partial} partial){}", more(format!(", {skipped} too big, skipped"))),
        ),
    )
}

/// A scheduled prompt still without a report.
#[derive(Debug, Clone, PartialEq)]
pub struct Scheduled {
    pub key: String,
    pub title: String,
    pub due_at: f64,
}

/// The note for researches overdue and not told yet (`overdueNote`), and the state to keep.
pub fn overdue_note(lang: Option<Lang>, scheduled: &[Scheduled], state: &NoteState, now: f64) -> (Option<Note>, NoteState) {
    let told = state.overdue_told.as_deref().unwrap_or(&[]);
    let late: Vec<&Scheduled> = scheduled.iter().filter(|s| now - s.due_at > OVERDUE_MS && !told.contains(&s.key)).collect();
    if late.is_empty() {
        return (None, state.clone());
    }
    let names = late.iter().map(|s| s.title.as_str()).collect::<Vec<_>>().join("; ");
    let many = late.len();
    let (he, en) = if many == 1 { ("מחקר מתוזמן".into(), "A scheduled research".into()) } else { (format!("{many} מחקרים מתוזמנים"), format!("{many} scheduled researches")) };
    let title = both(lang, "מחקר מתוזמן לא ענה".into(), "Scheduled research hasn't answered".into());
    let body = from_en(lang, format!("{he} עדיין בלי תשובה: {names}"), format!("{en} hasn't answered yet: {names}"));
    let mut all = told.to_vec();
    all.extend(late.iter().map(|s| s.key.clone()));
    let over = all.len().saturating_sub(100);
    all.drain(..over);
    let mut next = state.clone();
    next.overdue_told = Some(all);
    (Some(note(lang, &title, &body)), next)
}

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

/// When a scheduled research is due (`scheduledDue`): the "run it once at HH:MM" line's first occurrence after six hours
/// before the chat was seen, else a day after it was seen. `israel` is Israel's time zone.
pub fn scheduled_due(israel: &dyn Zone, prompt: &str, seen_at: f64) -> f64 {
    let Some(m) = exp!(i r"run it once at ([01]\d|2[0-3]):([0-5]\d)").exec(prompt) else { return seen_at + DEFAULT_DUE_MS };
    let number = |n| m.text(n).parse::<i64>().expect("two digits");
    let offset = |at: f64| israel.offset_minutes(at) * 60_000.0;
    let from = seen_at - 6.0 * 3_600_000.0;
    let day = local_time::local(&Utc, from + offset(from));
    for d in 0..3 {
        let wall = local_time::from_local(&Utc, day.year, day.month, day.day + d, number(1), number(2), 0);
        let at = wall - offset(wall);
        if at >= from {
            return at;
        }
    }
    seen_at + DEFAULT_DUE_MS
}
