//! The tray's side of the Companion's line protocol, with no screen or OS code, so it is tested on any machine.
//!
//! It is the same protocol the PowerShell tray speaks (`packages/companion/src/tray.ts`), so either tray can run:
//! - In (stdin), one JSON object per line: `{"type":"menu","state":"ok","tooltip":"…","items":[…]}`,
//!   `{"type":"balloon","title":"…","text":"…"}` or `{"type":"exit"}`. Unknown types and bad lines are ignored.
//! - Out (stdout), one line per action: `click:<id>` (a menu item, `status` for a left click on the icon,
//!   `quick-chat` for the hotkey) and `info:<what>` notes the Companion may ignore.
//!
//! The menu itself is built by the Companion (`trayMenu` in tray.ts); this side only draws it.

use serde::Deserialize;

/// The id sent for a left click on the icon (the PowerShell tray sends the same).
pub const STATUS_ID: &str = "status";
/// The id sent when the quick-chat hotkey is pressed.
pub const QUICK_CHAT_ID: &str = "quick-chat";
/// Most menu lines the tray draws (the Companion sends about 13).
pub const MAX_ITEMS: usize = 40;
/// Windows cuts a tray tooltip at 127 characters; the Companion sends at most 60.
pub const MAX_TOOLTIP: usize = 120;
/// Longest label drawn (a menu line has no room for more).
pub const MAX_LABEL: usize = 120;
/// Longest balloon title and text.
const MAX_TITLE: usize = 64;
const MAX_TEXT: usize = 400;

/// The icon's colour: green (running and answering), amber (running, not answering or low space), grey (closed).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrayState {
    Ok,
    Warn,
    Off,
}

/// One menu line as the Companion sends it. `id` is what comes back on a click; no id means a label only.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Item {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub separator: bool,
}

/// One message from the Companion.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Incoming {
    Menu {
        state: TrayState,
        #[serde(default)]
        tooltip: String,
        #[serde(default)]
        items: Vec<Item>,
    },
    Balloon {
        #[serde(default)]
        title: String,
        #[serde(default)]
        text: String,
    },
    Exit,
}

/// A menu line ready to draw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    Separator,
    /// `id` is set only for a valid id; a line without one is a label and is never clickable.
    Item { id: Option<String>, label: String, enabled: bool },
}

/// Reads one line from the Companion.
///
/// Returns `None` for an empty line, bad JSON or a message type this tray does not know (so a newer Companion can
/// send more without breaking an older tray).
pub fn parse_line(line: &str) -> Option<Incoming> {
    let line = line.trim();
    if line.is_empty() || line.len() > 64 * 1024 {
        return None;
    }
    let mut m: Incoming = serde_json::from_str(line).ok()?;
    if let Incoming::Balloon { title, text } = &mut m {
        *title = clip(title, MAX_TITLE);
        *text = clip(text, MAX_TEXT);
    }
    Some(m)
}

/// Whether an id may be sent back: 1 to 40 characters of `a-z`, `0-9` and `-` (the Companion's ids look so). This
/// keeps a label or a broken message from ever writing a second line into the Companion's input.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The line written to the Companion for a click, or `None` for an id that is not valid.
pub fn click_line(id: &str) -> Option<String> {
    valid_id(id).then(|| format!("click:{id}"))
}

/// Turns the Companion's items into lines to draw: at most [`MAX_ITEMS`], labels cut to [`MAX_LABEL`], two separators
/// in a row (or one at the start or end) dropped, and an item with an invalid id drawn as a disabled label.
pub fn entries(items: &[Item]) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::new();
    for i in items.iter().take(MAX_ITEMS) {
        if i.separator {
            if matches!(out.last(), Some(Entry::Item { .. })) {
                out.push(Entry::Separator);
            }
            continue;
        }
        let id = i.id.as_deref().filter(|id| valid_id(id)).map(str::to_owned);
        let enabled = id.is_some() && !i.disabled;
        out.push(Entry::Item { id, label: one_line(&i.label, MAX_LABEL), enabled });
    }
    if out.last() == Some(&Entry::Separator) {
        out.pop();
    }
    out
}

/// The ids a click may send: the enabled items of the menu.
pub fn clickable_ids(entries: &[Entry]) -> Vec<String> {
    entries
        .iter()
        .filter_map(|e| match e {
            Entry::Item { id: Some(id), enabled: true, .. } => Some(id.clone()),
            _ => None,
        })
        .collect()
}

/// The tooltip to show (cut so Windows does not refuse it).
pub fn tooltip(text: &str) -> String {
    let t = one_line(text, MAX_TOOLTIP);
    if t.is_empty() { "Kesher Companion".to_owned() } else { t }
}

/// The colour of each state, the same as the PowerShell tray's.
pub fn state_color(s: TrayState) -> [u8; 3] {
    match s {
        TrayState::Ok => [0x2e, 0x9e, 0x5b],
        TrayState::Warn => [0xe0, 0xa0, 0x30],
        TrayState::Off => [0x8a, 0x8f, 0x98],
    }
}

/// A filled round icon of `size` x `size` pixels in RGBA, with soft edges.
pub fn circle_rgba(size: u32, rgb: [u8; 3]) -> Vec<u8> {
    let mut out = Vec::with_capacity((size * size * 4) as usize);
    let c = size as f32 / 2.0;
    let r = c - 1.0;
    for y in 0..size {
        for x in 0..size {
            let dx = x as f32 + 0.5 - c;
            let dy = y as f32 + 0.5 - c;
            let d = (dx * dx + dy * dy).sqrt();
            // 1 inside, 0 outside, a one-pixel ramp on the edge.
            let a = (r - d + 0.5).clamp(0.0, 1.0);
            out.extend_from_slice(&[rgb[0], rgb[1], rgb[2], (a * 255.0).round() as u8]);
        }
    }
    out
}

/// [`clip`] for a menu line or tooltip: a line break becomes a space.
fn one_line(text: &str, max: usize) -> String {
    clip(&text.replace('\n', " "), max)
}

/// Cuts text to at most `max` characters (not bytes, so Hebrew is never split in the middle of a letter) and drops
/// control characters except the line breaks a
/// balloon's text may have.
fn clip(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control() || *c == '\n').take(max).collect::<String>().trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The menu the Companion's `trayMenu` sends for a healthy KesherAI (ids in the same order as tray.test.ts).
    const MENU: &str = r#"{"type":"menu","state":"ok","tooltip":"KesherAI רץ · running 0.6.569","items":[
        {"label":"KesherAI רץ · running 0.6.569","disabled":true},
        {"label":"C: 120 GB פנויים · free","disabled":true},
        {"separator":true,"label":""},
        {"id":"open","label":"פתח את KesherAI · Open KesherAI"},
        {"id":"restart","label":"הפעל מחדש · Restart","disabled":false},
        {"id":"stop","label":"סגור · Stop","disabled":true},
        {"id":"repair","label":"תקן · Repair"},
        {"id":"update","label":"התקן עדכון · Install update","disabled":false},
        {"separator":true,"label":""},
        {"id":"quick-chat","label":"צ'אט מהיר · Quick chat (Ctrl+Alt+K)"},
        {"id":"status","label":"מצב מלא · Full status"},
        {"id":"autostart-on","label":"התחל עם Windows · Start with Windows"},
        {"id":"quit","label":"סגור את ה-Companion · Quit Companion"}]}"#;

    #[test]
    fn reads_the_companion_menu_and_maps_every_command() {
        let Some(Incoming::Menu { state, tooltip: tip, items }) = parse_line(&MENU.replace('\n', "")) else { panic!("not a menu") };
        assert_eq!(state, TrayState::Ok);
        assert!(tip.contains("0.6.569"));
        let e = entries(&items);
        assert_eq!(e.iter().filter(|x| **x == Entry::Separator).count(), 2);
        assert_eq!(clickable_ids(&e), ["open", "restart", "repair", "update", QUICK_CHAT_ID, STATUS_ID, "autostart-on", "quit"]);
        // Labels without an id are shown but never clickable; a disabled item is not clickable either.
        assert!(matches!(&e[0], Entry::Item { id: None, enabled: false, label } if label.contains("KesherAI")));
        assert!(e.contains(&Entry::Item { id: Some("stop".into()), label: "סגור · Stop".into(), enabled: false }));
    }

    #[test]
    fn balloon_exit_and_bad_lines() {
        assert_eq!(parse_line(r#"{"type":"exit"}"#), Some(Incoming::Exit));
        assert_eq!(
            parse_line(r#"{"type":"balloon","title":"Kesher Companion","text":"שלום\nhello"}"#),
            Some(Incoming::Balloon { title: "Kesher Companion".into(), text: "שלום\nhello".into() })
        );
        for bad in ["", "   ", "not json", r#"{"type":"hello","port":1}"#, r#"{"type":"menu","state":"blue"}"#, "[]"] {
            assert_eq!(parse_line(bad), None, "{bad}");
        }
    }

    #[test]
    fn clicks_only_send_safe_ids() {
        assert_eq!(click_line("open").as_deref(), Some("click:open"));
        assert_eq!(click_line(QUICK_CHAT_ID).as_deref(), Some("click:quick-chat"));
        for bad in ["", "Open", "a\nclick:quit", "a b", "x".repeat(41).as_str(), "שלום"] {
            assert_eq!(click_line(bad), None, "{bad}");
        }
        // A bad id from the Companion is drawn as a label that cannot be clicked.
        let e = entries(&[Item { id: Some("bad id".into()), label: "x".into(), disabled: false, separator: false }]);
        assert_eq!(clickable_ids(&e), Vec::<String>::new());
    }

    #[test]
    fn separators_and_limits() {
        let sep = Item { id: None, label: String::new(), disabled: false, separator: true };
        let one = Item { id: Some("open".into()), label: "a".repeat(500), disabled: false, separator: false };
        let e = entries(&[sep.clone(), one.clone(), sep.clone(), sep.clone(), one.clone(), sep.clone()]);
        assert_eq!(e.len(), 3);
        assert!(matches!(&e[0], Entry::Item { label, .. } if label.chars().count() == MAX_LABEL));
        assert_eq!(entries(&vec![one; 100]).len(), MAX_ITEMS);
        assert_eq!(tooltip(""), "Kesher Companion");
        assert_eq!(tooltip(&"א".repeat(300)).chars().count(), MAX_TOOLTIP);
        assert_eq!(clip("a\u{7}b\r", 10), "ab");
    }

    #[test]
    fn icons_are_round_and_coloured_per_state() {
        let px = circle_rgba(16, state_color(TrayState::Ok));
        assert_eq!(px.len(), 16 * 16 * 4);
        let alpha = |x: usize, y: usize| px[(y * 16 + x) * 4 + 3];
        assert_eq!(alpha(8, 8), 255);
        assert_eq!(alpha(0, 0), 0);
        assert_eq!(&px[(8 * 16 + 8) * 4..(8 * 16 + 8) * 4 + 3], &[0x2e, 0x9e, 0x5b]);
        assert_ne!(state_color(TrayState::Warn), state_color(TrayState::Off));
    }

    #[test]
    fn a_menu_label_and_tooltip_stay_on_one_line() {
        let e = entries(&[Item { id: Some("open".into()), label: "one\ntwo".into(), disabled: false, separator: false }]);
        assert!(matches!(&e[0], Entry::Item { label, .. } if label == "one two"));
        assert_eq!(tooltip("a\nb"), "a b");
    }
}
