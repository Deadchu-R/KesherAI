//! The computer's monitors and the overlay of a computer task (MC3.3): the TypeScript's `displays.ts` and
//! `overlay-state.ts`. The monitor list and the pictures come from the desktop app; this maps points and keeps the
//! overlay's state. Library only: nothing calls it yet.

use kesher_base::js;

use crate::websocket::sha1;

/// A rectangle on the desktop; left of or above the main monitor is negative.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Rect {
    /// The left edge.
    pub x: f64,
    /// The top edge.
    pub y: f64,
    /// The width.
    pub width: f64,
    /// The height.
    pub height: f64,
}

/// One monitor.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DisplayInfo {
    /// The system's id for it.
    pub id: String,
    /// Where it is, in logical units.
    pub bounds: Rect,
    /// Where it is in the units the input code uses.
    pub input: Rect,
    /// Its DPI scale.
    pub scale_factor: f64,
    /// The main monitor.
    pub primary: bool,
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

/// `Math.min`: not a number when either is.
fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// `Math.max`, with the same rule.
fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// A number as JavaScript puts it into a text.
fn shown(x: f64) -> String {
    match x {
        x if x.is_nan() => "NaN".into(),
        f64::INFINITY => "Infinity".into(),
        f64::NEG_INFINITY => "-Infinity".into(),
        x => kesher_base::json::Value::number(x).write(),
    }
}

/// A short key that changes whenever a monitor is added, removed, moved, resized or rescaled.
pub fn topology_key(list: &[DisplayInfo]) -> String {
    let one = |d: &DisplayInfo| {
        let numbers = [d.bounds.x, d.bounds.y, d.bounds.width, d.bounds.height, d.input.x, d.input.y, d.input.width, d.input.height, d.scale_factor];
        format!("{}:{},{}", d.id, numbers.map(shown).join(","), u8::from(d.primary))
    };
    let text = list.iter().map(one).collect::<Vec<_>>().join("|");
    sha1(text.as_bytes()).iter().take(6).map(|b| format!("{b:02x}")).collect()
}

/// A point on a monitor's picture to the desktop point for the input code, kept inside the monitor.
pub fn picture_to_desktop(rect: Rect, pic_w: f64, pic_h: f64, x: f64, y: f64) -> (f64, f64) {
    let share = |at: f64, of: f64| min(1.0, max(0.0, if of > 0.0 { at / of } else { 0.0 }));
    let (u, v) = (share(x, pic_w), share(y, pic_h));
    let right = rect.x + max(0.0, rect.width - 1.0);
    let bottom = rect.y + max(0.0, rect.height - 1.0);
    (min(right, round(rect.x + u * rect.width)), min(bottom, round(rect.y + v * rect.height)))
}

fn inside(r: Rect, x: f64, y: f64) -> bool {
    x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height
}

/// The monitor a desktop point is on (input units); none between monitors.
pub fn display_at(list: &[DisplayInfo], x: f64, y: f64) -> Option<&DisplayInfo> {
    list.iter().find(|d| inside(d.input, x, y))
}

/// The monitor a window is on: the one under its middle, else the one it overlaps most.
pub fn monitor_of_window(list: &[DisplayInfo], win: Rect) -> Option<&DisplayInfo> {
    if let Some(mid) = display_at(list, round(win.x + win.width / 2.0), round(win.y + win.height / 2.0)) {
        return Some(mid);
    }
    let mut best = None;
    let mut area = 0.0;
    for d in list {
        let w = min(win.x + win.width, d.input.x + d.input.width) - max(win.x, d.input.x);
        let h = min(win.y + win.height, d.input.y + d.input.height) - max(win.y, d.input.y);
        if w > 0.0 && h > 0.0 && w * h > area {
            area = w * h;
            best = Some(d);
        }
    }
    best
}

/// Where a window goes when pulled to a monitor: the same size (never bigger than it) in its middle, or the whole
/// monitor when maximized. `None` when the window's middle is already there.
pub fn place_window(win: Rect, target: Rect, maximized: bool) -> Option<Rect> {
    if inside(target, win.x + win.width / 2.0, win.y + win.height / 2.0) {
        return None;
    }
    if maximized {
        return Some(target);
    }
    let width = min(win.width, target.width);
    let height = min(win.height, target.height);
    Some(Rect { x: round(target.x + (target.width - width) / 2.0), y: round(target.y + (target.height - height) / 2.0), width, height })
}

/// Whether a text can be a monitor's id (`[\w.-]{1,40}`).
pub fn is_monitor_id(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

/// The monitor the phone shows first: the saved one if it is still there, else the main one. `"all"` stays, and `""`
/// means there is no monitor.
pub fn resolve_default_monitor<'a>(list: &'a [DisplayInfo], setting: Option<&str>) -> &'a str {
    if setting == Some("all") {
        return "all";
    }
    let saved = setting.filter(|s| !s.is_empty() && *s != "primary").and_then(|s| list.iter().find(|d| d.id == s));
    saved.or_else(|| list.iter().find(|d| d.primary)).or_else(|| list.first()).map_or("", |d| &d.id)
}

/// A point in OS pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    /// Across.
    pub x: f64,
    /// Down.
    pub y: f64,
}

/// One yes/no bubble the overlay shows while waiting for the user.
#[derive(Debug, Clone, PartialEq)]
pub struct Bubble {
    /// The question.
    pub text: String,
    /// Its top left corner.
    pub at: Point,
}

/// The complete overlay state; the default is the empty one.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct OverlayState {
    /// The overlay frame shows.
    pub visible: bool,
    /// The model's cursor target.
    pub cursor: Option<Point>,
    /// The current step's short text.
    pub caption: String,
    /// The user took over the keyboard or mouse.
    pub takeover: bool,
    /// A pending yes/no bubble.
    pub bubble: Option<Bubble>,
    /// Where the animated cursor is going.
    pub target_cursor: Option<Point>,
    /// Where the animated cursor is.
    pub display_cursor: Option<Point>,
    /// The delay left before it moves (ms).
    pub pace_delay: f64,
}

/// What the control task tells the overlay.
#[derive(Debug, Clone, PartialEq)]
pub enum OverlayEvent {
    /// A step begins.
    StepStart(String),
    /// A step ends.
    StepEnd,
    /// The model picked a target for the next action.
    CursorMove(Point),
    /// The user took the keyboard or mouse.
    TakeoverOn,
    /// The user let go.
    TakeoverOff,
    /// Ask yes or no.
    BubbleShow(Bubble),
    /// Clear the question.
    BubbleHide,
    /// Turn the overlay off.
    Hide,
}

/// How long the overlay waits before a move (ms).
const PACE_DELAY_MS: f64 = 400.0;
/// The share of the way the cursor goes in one tick.
const CURSOR_LERP: f64 = 0.15;

/// The state after one event.
pub fn overlay_reducer(mut state: OverlayState, event: OverlayEvent) -> OverlayState {
    match event {
        OverlayEvent::StepStart(caption) => {
            state.visible = true;
            state.caption = caption;
            state.bubble = None;
        }
        OverlayEvent::StepEnd => {
            state = OverlayState { visible: state.visible, takeover: state.takeover, ..Default::default() };
        }
        OverlayEvent::CursorMove(to) => {
            state.visible = true;
            return overlay_cursor_move(state, to);
        }
        OverlayEvent::TakeoverOn => state.takeover = true,
        OverlayEvent::TakeoverOff => state.takeover = false,
        OverlayEvent::BubbleShow(bubble) => {
            state.visible = true;
            state.bubble = Some(bubble);
        }
        OverlayEvent::BubbleHide => state.bubble = None,
        OverlayEvent::Hide => state = OverlayState::default(),
    }
    state
}

/// The state shown for one control-task step, without the reducer.
pub fn overlay_from_step(caption: &str, x: Option<f64>, y: Option<f64>) -> OverlayState {
    let at = x.zip(y).map(|(x, y)| Point { x, y });
    OverlayState { visible: true, cursor: at, caption: caption.to_string(), target_cursor: at, display_cursor: at, ..Default::default() }
}

/// The phone's live banner: the step's text, cut to 60.
pub fn overlay_caption(state: &OverlayState) -> String {
    if js::len(&state.caption) > 60 {
        format!("{}…", js::head(&state.caption, 59))
    } else {
        state.caption.clone()
    }
}

/// The state `dt` milliseconds later: the pacing delay runs out, then the cursor nears its target.
pub fn overlay_tick(mut state: OverlayState, dt: f64) -> OverlayState {
    let (Some(to), Some(from)) = (state.target_cursor, state.display_cursor) else { return state };
    if state.pace_delay > 0.0 {
        state.pace_delay = max(0.0, state.pace_delay - dt);
        return state;
    }
    let (dx, dy) = (to.x - from.x, to.y - from.y);
    let near = dx.abs() < 1.0 && dy.abs() < 1.0;
    state.display_cursor = Some(if near { to } else { Point { x: from.x + dx * CURSOR_LERP, y: from.y + dy * CURSOR_LERP } });
    state
}

/// A new target for the animated cursor, after the pacing delay.
pub fn overlay_cursor_move(mut state: OverlayState, to: Point) -> OverlayState {
    state.display_cursor = state.display_cursor.or(state.cursor).or(Some(to));
    state.cursor = Some(to);
    state.target_cursor = Some(to);
    state.pace_delay = PACE_DELAY_MS;
    state
}
