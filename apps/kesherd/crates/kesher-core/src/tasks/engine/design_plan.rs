//! The pure rules of design tasks (packages/shared/src/design-auto.ts, and `designTaskGoal` of design-tab.ts): which
//! screens a change touched, the tasks it opens, and one open design task per screen. Change them together.
//!
//! Not as TypeScript: a screen's name has no NFKC normalizing (only the full-width forms are folded), and lengths are
//! counted in characters, not UTF-16 units.

#![allow(dead_code)] // Used by `engine/design.rs`, which comes next.

use std::collections::HashSet;

use crate::json::Value;
use crate::tasks::task_file::DESIGN_TASK_PATH;

/// `AUTO_DESIGN_LIMITS`.
const SCREENS_PER_CHANGE: usize = 6;
const FILES_PER_TASK: usize = 12;
const WHAT_CHARS: usize = 300;
const KEEP_DAYS: f64 = 7.0;
/// The most characters a merged goal keeps.
const GOAL_MAX: usize = 6000;
const SEVERAL_SCREENS: &str = "several-screens";
/// Files that are no screen of their own, after the key's folding.
const APP_WIDE: [&str; 14] = ["main", "app", "index", "styles", "style", "a11y", "container", "theme", "tokens", "base", "reset", "global", "globals", "vars"];

fn head(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// The text with every run of white space as one space, trimmed.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The one key a screen has however it is written (`designScreenKey`); empty for an app-wide file or an empty name.
pub fn screen_key(screen: &str) -> String {
    // The full-width forms of ASCII, which NFKC would fold.
    let folded: String = screen.trim().chars().map(|c| if ('\u{ff01}'..='\u{ff5e}').contains(&c) { char::from_u32(u32::from(c) - 0xfee0).unwrap_or(c) } else { c }).collect();
    let folded = folded.replace('\\', "/");
    let mut name = folded.rsplit('/').next().unwrap_or_default().to_string();
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).filter(|e| ["css", "scss", "tsx", "ts", "jsx", "js"].contains(&e.as_str()));
    if let Some(ext) = &ext {
        name.truncate(name.len() - ext.len() - 1);
        if name.to_ascii_lowercase().ends_with(".module") {
            name.truncate(name.len() - ".module".len());
        }
        // A style sheet named apart from the screen it styles (`SHEET_SCREEN`).
        if matches!(ext.as_str(), "css" | "scss") && name.eq_ignore_ascii_case("gemini-batch") {
            name = "CopyNextForGemini".into();
        }
    }
    let mut key: String = name.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    if APP_WIDE.contains(&key.as_str()) || key == "variables" {
        return String::new();
    }
    if key.chars().count() > 4 && key.ends_with("page") {
        key.truncate(key.len() - 4);
    }
    key
}

/// An interface file a changed path is (`uiFileOf`).
#[derive(Debug, PartialEq)]
pub struct UiFile {
    pub path: String,
    /// The screen's name as the design doc knows it.
    pub screen: String,
    pub styles: bool,
}

/// The interface file of a repository path, or none for a behind-the-scenes change.
pub fn ui_file(path: &str) -> Option<UiFile> {
    let path = path.trim();
    let path = path.strip_prefix("./").unwrap_or(path);
    let rest = path.strip_prefix("apps/web/src/").filter(|_| !path.contains(".."))?;
    let mut parts: Vec<&str> = rest.split('/').collect();
    let name = parts.pop().unwrap_or_default();
    if parts.iter().any(|p| ["hooks", "__tests__", "test", "tests", "fixtures", "mocks", "__mocks__"].contains(p)) {
        return None;
    }
    let tested = [".test.", ".spec.", ".stories."].iter().any(|t| ["ts", "tsx", "js", "jsx"].iter().any(|e| name.ends_with(&format!("{t}{e}"))));
    if tested || screen_key(name).is_empty() {
        return None;
    }
    if name.ends_with(".css") {
        return Some(UiFile { path: path.into(), screen: name.into(), styles: true });
    }
    let base = name.strip_suffix(".tsx")?;
    let hook = base.strip_prefix("use").is_some_and(|r| r.starts_with(|c: char| c.is_ascii_uppercase()));
    (!base.is_empty() && !hook).then(|| UiFile { path: path.into(), screen: base.into(), styles: false })
}

/// One changed file: its path, and its added and removed lines when the counts are known.
#[derive(Debug, Clone)]
pub struct Changed {
    pub path: String,
    pub lines: Option<f64>,
}

impl Changed {
    /// A row of a task's `files`, or a path alone.
    pub fn from_value(v: &Value) -> Changed {
        if let Some(path) = v.as_str() {
            return Changed { path: path.into(), lines: None };
        }
        let count = |key| v.get(key).and_then(Value::as_f64);
        let (added, removed) = (count("added"), count("removed"));
        Changed {
            path: v.get("path").and_then(Value::as_str).unwrap_or_default().into(),
            lines: (added.is_some() || removed.is_some()).then(|| added.unwrap_or(0.0) + removed.unwrap_or(0.0)),
        }
    }
}

/// One screen a change touched.
#[derive(Debug)]
pub struct Screen {
    pub key: String,
    pub screen: String,
    pub files: Vec<String>,
    pub lines: f64,
}

/// The screens a change touched, the busiest first; past six the rest are one entry (`changedScreens`).
pub fn changed_screens(files: &[Changed]) -> Vec<Screen> {
    let mut all: Vec<Screen> = Vec::new();
    for file in files {
        if file.lines == Some(0.0) {
            continue;
        }
        let Some(ui) = ui_file(&file.path) else { continue };
        let key = screen_key(&ui.screen);
        let at = all.iter().position(|s| s.key == key).unwrap_or_else(|| {
            all.push(Screen { key, screen: ui.screen.clone(), files: Vec::new(), lines: 0.0 });
            all.len() - 1
        });
        let s = &mut all[at];
        // The component's name reads better than its style sheet's.
        if !ui.styles && s.screen.ends_with(".css") {
            s.screen = ui.screen;
        }
        if !s.files.contains(&ui.path) {
            s.files.push(ui.path);
        }
        s.lines += file.lines.unwrap_or(0.0);
    }
    all.sort_by(|a, b| b.lines.total_cmp(&a.lines).then_with(|| (a.screen.to_lowercase(), &a.screen).cmp(&(b.screen.to_lowercase(), &b.screen))));
    if all.len() > SCREENS_PER_CHANGE {
        let rest = all.split_off(SCREENS_PER_CHANGE - 1);
        all.push(Screen {
            key: SEVERAL_SCREENS.into(),
            screen: head(&rest.iter().map(|s| s.screen.as_str()).collect::<Vec<_>>().join(", "), 120),
            lines: rest.iter().map(|s| s.lines).sum(),
            files: rest.into_iter().flat_map(|s| s.files).collect(),
        });
    }
    all
}

/// The goal of a design task (`designTaskGoal`, with no reference boards).
pub fn task_goal(screen: &str, change: &str) -> String {
    let screen = head(&one_line(&screen.replace('"', "'")), 120);
    [
        format!("Design the screen \"{screen}\" as a design-doc board (a scenario under {DESIGN_TASK_PATH}), in the style of the other boards."),
        format!("What to change: {}", change.trim()),
        "Hebrew and English, 390 px phone and the in-chat view; every board title is at most 160 characters. Style: like Gemini's approved boards (read docs/DESIGN_RULES.md and copy docs/design-prompts/ boards; use tokens only). Claude only reviews and publishes.".to_string(),
    ]
    .join("\n")
}

/// `pruneAutoDesignKeys`: whether a key (`YYYY-MM-DD|screen`) is still kept. `cut` is the oldest day kept.
fn kept(key: &str, cut: &str) -> bool {
    let day = key.as_bytes().get(..10);
    day.is_some_and(|d| d.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() }) && d >= cut.as_bytes())
}

/// Drops dedupe keys older than seven days. `local_now` is the time on this computer's clock, ms.
pub fn prune_keys(keys: &mut Vec<(String, Value)>, local_now: f64) {
    let cut = crate::tasks::state::day(local_now - KEEP_DAYS * 86_400_000.0);
    keys.retain(|(k, _)| kept(k, &cut));
}

/// Where a change came from.
pub struct Source<'a> {
    /// The inbox task that made it.
    pub task_id: Option<&'a str>,
    pub branch: Option<&'a str>,
    pub sha: Option<&'a str>,
    /// What changed in a line.
    pub what: &'a str,
}

/// A design task to open.
#[derive(Debug)]
pub struct Plan {
    pub key: String,
    pub title: String,
    pub goal: String,
}

/// The design tasks a change opens: one per changed screen that has no key yet on `day` (`planAutoDesign`).
pub fn plan(files: &[Changed], source: &Source<'_>, day: &str, seen: &HashSet<String>) -> Vec<Plan> {
    let what = head(&one_line(source.what), WHAT_CHARS);
    let mut from = vec![source.task_id.map_or_else(|| "a commit on main".to_string(), |id| format!("inbox task {id}"))];
    from.extend(source.branch.filter(|b| !b.is_empty()).map(|b| format!("branch {b}")));
    from.extend(source.sha.filter(|s| !s.is_empty()).map(|s| format!("commit {}", head(s, 7))));
    let from = from.join(", ");
    let what = if what.is_empty() { "no description" } else { &what };
    changed_screens(files)
        .into_iter()
        .filter_map(|s| {
            let key = format!("{day}|{}", s.key);
            if seen.contains(&key) {
                return None;
            }
            let list = &s.files[..s.files.len().min(FILES_PER_TASK)];
            let more = s.files.len() - list.len();
            let more = if more > 0 { format!(" and {more} more") } else { String::new() };
            let change = [
                format!("The screen's code changed ({from}): {what}."),
                format!("Changed files: {}{more}.", list.join(", ")),
                "Update its board (or add one if the screen has none) to match the code now; show the old board next to the new one when the look changed.".to_string(),
            ]
            .join("\n");
            Some(Plan { key, title: head(&format!("עיצוב: {}", s.screen), 160), goal: task_goal(&s.screen, &change) })
        })
        .collect()
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The screen key of a design task: from its goal's `Design the screen "X"` line, else from its title (`designTaskKey`).
pub fn task_key(title: &str, goal: &str) -> String {
    let named = goal.split('\n').find_map(|l| {
        let (name, _) = l.strip_prefix("Design the screen \"")?.split_once('"')?;
        (1..=160).contains(&name.chars().count()).then_some(name)
    });
    let screen = named.unwrap_or_else(|| {
        let t = title.trim_start();
        let after = ["עיצוב", "design"].iter().find_map(|p| {
            let start = t.get(..p.len()).filter(|s| s.eq_ignore_ascii_case(p))?;
            t[start.len()..].trim_start().strip_prefix([':', '-', '–', '—'])
        });
        after.map_or(title, str::trim_start)
    });
    screen_key(screen)
}

fn key_of(task: &Value) -> String {
    task_key(word(task, "title"), word(task, "goal"))
}

/// A design task that has not started: a new change for its screen joins it.
fn open_design(task: &Value) -> bool {
    word(task, "kind") == "design" && matches!(word(task, "status"), "waiting" | "queued" | "deferred-quota")
}

/// The open design task a new one for the same screen joins: the oldest (`findOpenDesignTask`).
pub fn find_open_task<'a>(tasks: &'a [Value], key: &str) -> Option<&'a Value> {
    tasks.iter().find(|t| !key.is_empty() && open_design(t) && key_of(t) == key)
}

/// The id of the screen's proposal that waits for review (`findOpenDesignProposal`).
pub fn find_open_proposal<'a>(proposals: &'a [Value], key: &str) -> Option<&'a str> {
    let open = |p: &&Value| !key.is_empty() && matches!(word(p, "state"), "new" | "changes") && screen_key(word(p, "screen")) == key;
    proposals.iter().find(open).map(|p| word(p, "id"))
}

/// What a design task's goal asks to change: its `What to change:` part, or the whole of a goal written by hand.
fn change_of(goal: &str) -> &str {
    let part = goal.split_once("What to change: ").map(|(_, rest)| {
        let end = ["\nReference boards:", "\nHebrew and English,"].iter().filter_map(|m| rest.find(m)).min();
        &rest[..end.unwrap_or(rest.len())]
    });
    part.unwrap_or(goal).trim()
}

/// An open task's goal with one more change for its screen, once (`mergeDesignGoal`). The same text when nothing is
/// added.
pub fn merge_goal(goal: &str, new_goal: &str, sha: Option<&str>) -> String {
    let mut lines: Vec<&str> = change_of(new_goal).split('\n').collect();
    let last = lines.pop().unwrap_or_default();
    let mut change: Vec<&str> = lines.iter().map(|l| l.trim_end()).filter(|l| !l.is_empty()).collect();
    change.push(last);
    let change = change.join("\n");
    let short = sha.map(|s| head(s, 7)).filter(|s| !s.is_empty());
    let commit = short.as_ref().map(|s| format!(" (commit {s})"));
    if change.is_empty() || goal.contains(&change) || commit.as_ref().is_some_and(|c| goal.contains(c.trim_start())) {
        return goal.to_string();
    }
    let more = format!("\n\nAlso changed since{}: ", commit.unwrap_or_default());
    let room = GOAL_MAX.saturating_sub(goal.chars().count() + more.chars().count());
    if room < 40 {
        return goal.to_string();
    }
    format!("{goal}{more}{}", head(&change, room))
}

/// The duplicates to fold (`planDesignDedupe`): `(folded, into)`, and the goal of each task that stays.
#[derive(Default, Debug)]
pub struct Dedupe {
    pub folds: Vec<(String, String)>,
    pub goals: Vec<(String, String)>,
}

/// Per screen the oldest open task stays, and each later one that never ran and no chat holds is folded into it.
pub fn dedupe(tasks: &[Value]) -> Dedupe {
    let mut out = Dedupe::default();
    let mut stay: Vec<(String, &Value)> = Vec::new();
    for t in tasks.iter().filter(|t| open_design(t)) {
        let key = key_of(t);
        if key.is_empty() {
            continue;
        }
        let Some(first) = stay.iter().find(|(k, _)| *k == key).map(|(_, t)| *t) else {
            stay.push((key, t));
            continue;
        };
        if t.get("startedAt").is_some() || t.get("chat").is_some_and(|c| *c != Value::Null) {
            continue;
        }
        let id = word(first, "id");
        let had = out.goals.iter().position(|(i, _)| i == id);
        let goal = merge_goal(had.map_or_else(|| word(first, "goal"), |n| &out.goals[n].1), word(t, "goal"), None);
        match had {
            Some(n) => out.goals[n].1 = goal,
            None => out.goals.push((id.into(), goal)),
        }
        out.folds.push((word(t, "id").into(), id.into()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(paths: &[&str]) -> Vec<Changed> {
        paths.iter().map(|p| Changed { path: (*p).into(), lines: None }).collect()
    }

    fn task(id: &str, screen: &str, status: &str, extra: &[(&str, Value)]) -> Value {
        let mut m = vec![("id".to_string(), Value::text(id)), ("title".into(), Value::Str(format!("עיצוב: {screen}"))), ("goal".into(), Value::Str(task_goal(screen, &format!("change {id}")))), ("kind".into(), Value::text("design")), ("status".into(), Value::text(status))];
        m.extend(extra.iter().map(|(k, v)| ((*k).to_string(), v.clone())));
        Value::Obj(m)
    }

    #[test]
    fn a_screen_has_one_key_however_it_is_written() {
        for name in ["HealthPage", "health page", "Health", "health-page.css", "apps/web/src/pages/HealthPage.tsx", "Ｈｅａｌｔｈ"] {
            assert_eq!(screen_key(name), "health", "{name}");
        }
        for name in ["main", "App.tsx", "styles.css", "a11y.css", ""] {
            assert_eq!(screen_key(name), "", "{name}");
        }
        assert_eq!(screen_key("gemini-batch.css"), screen_key("CopyNextForGemini"));
        assert_eq!(screen_key("Page"), "page");
    }

    #[test]
    fn only_screen_files_count() {
        assert_eq!(ui_file("./apps/web/src/pages/RunsPage.tsx").map(|f| f.screen), Some("RunsPage".into()));
        assert!(ui_file("apps/web/src/runs-page.css").is_some_and(|f| f.styles));
        for path in ["apps/web/src/api.ts", "apps/web/src/hooks/A.tsx", "apps/web/src/useThing.tsx", "apps/web/src/A.test.tsx", "apps/web/src/../x.tsx", "apps/web/src/styles.css", "packages/core/src/x.tsx"] {
            assert_eq!(ui_file(path), None, "{path}");
        }
    }

    #[test]
    fn a_wide_change_folds_into_six_screens_the_busiest_first() {
        let many: Vec<Changed> = (0..9).map(|n| Changed { path: format!("apps/web/src/S{n}.tsx"), lines: Some(f64::from(n)) }).collect();
        let screens = changed_screens(&many);
        // S0 changed no line.
        assert_eq!(screens.iter().map(|s| s.screen.as_str()).collect::<Vec<_>>(), ["S8", "S7", "S6", "S5", "S4", "S3, S2, S1"]);
        assert_eq!((screens[5].key.as_str(), screens[5].lines, screens[5].files.len()), (SEVERAL_SCREENS, 6.0, 3));
        let both = changed_screens(&files(&["apps/web/src/runs-page.css", "apps/web/src/pages/RunsPage.tsx"]));
        assert_eq!((both.len(), both[0].screen.as_str(), both[0].files.len()), (1, "RunsPage", 2));
    }

    #[test]
    fn a_change_plans_one_task_per_screen_a_day() {
        let source = Source { task_id: Some("c-1"), branch: Some("agy/c-1"), sha: Some("abcdef0123"), what: " Runs:\n a filter " };
        let changed = files(&["apps/web/src/pages/RunsPage.tsx"]);
        let made = plan(&changed, &source, "2026-12-26", &HashSet::new());
        assert_eq!((made[0].key.as_str(), made[0].title.as_str()), ("2026-12-26|runs", "עיצוב: RunsPage"));
        assert!(made[0].goal.contains("What to change: The screen's code changed (inbox task c-1, branch agy/c-1, commit abcdef0): Runs: a filter."), "{}", made[0].goal);
        assert!(plan(&changed, &source, "2026-12-26", &HashSet::from([made[0].key.clone()])).is_empty());
        let mut keys = vec![("2026-11-20|day".to_string(), Value::Null), ("2026-12-20|x".into(), Value::Null), ("junk".into(), Value::Null)];
        // 2026-12-26 10:00 UTC.
        prune_keys(&mut keys, 1_798_279_200_000.0);
        assert_eq!(keys.len(), 1);
    }

    #[test]
    fn a_change_joins_the_goal_once() {
        let first = task_goal("Health", "A row.");
        let merged = merge_goal(&first, &task_goal("Health", "Bigger.\n\n\nNumbers."), Some("abcdef0123"));
        assert_eq!(merged, format!("{first}\n\nAlso changed since (commit abcdef0): Bigger.\nNumbers."));
        assert_eq!(merge_goal(&merged, &task_goal("Health", "Other."), Some("abcdef0999")), merged);
        assert_eq!(merge_goal(&merged, &task_goal("Health", "A row."), None), merged);
        let long = "x".repeat(GOAL_MAX - 20);
        assert_eq!(merge_goal(&long, "y", None), long);
        assert_eq!(task_key("Design - Health page", "by hand"), "health");
        assert_eq!(task_key("x", &first), "health");
    }

    #[test]
    fn duplicates_fold_into_the_oldest_and_started_ones_stay() {
        let tasks = [
            task("1", "HealthPage", "waiting", &[]),
            task("2", "main", "waiting", &[]),
            task("3", "Health", "waiting", &[]),
            task("4", "Health", "waiting", &[("startedAt", Value::number(5.0))]),
            task("5", "Health", "done", &[]),
            task("6", "health page", "queued", &[]),
        ];
        let plan = dedupe(&tasks);
        assert_eq!(plan.folds, [("3".to_string(), "1".to_string()), ("6".into(), "1".into())]);
        assert!(plan.goals[0].1.contains("Also changed since: change 3") && plan.goals[0].1.ends_with("Also changed since: change 6"), "{}", plan.goals[0].1);
        assert_eq!(find_open_task(&tasks, "health").map(|t| word(t, "id")), Some("1"));
        let proposal = Value::Obj(vec![("id".into(), Value::text("p-7")), ("screen".into(), Value::text("RunsPage")), ("state".into(), Value::text("new"))]);
        assert_eq!(find_open_proposal(std::slice::from_ref(&proposal), "runs"), Some("p-7"));
        assert_eq!(find_open_proposal(&[proposal], "health"), None);
    }
}
