//! Caption styles and animated text for the video export: cleaning the saved values and building the FFmpeg filter text.
//! A port of `packages/core/src/video-capstyle.ts` and `video-textanim.ts`; nothing calls it yet. Every number that
//! reaches the filter text is written here, so nothing typed gets into the graph.

use crate::json::Value;

/// Libass font sizes (on its 288-line grid) for the sizes the user may pick: small, medium, large.
pub const CAPTION_SIZES: [(&str, u32); 3] = [("s", 16), ("m", 20), ("l", 28)];
/// Libass BGR colours: white, yellow, cyan, green.
pub const CAPTION_COLORS: [(&str, &str); 4] = [("white", "FFFFFF"), ("yellow", "00E6FF"), ("cyan", "FFE500"), ("green", "7CFC00")];
/// The colour the word being said takes, for each base colour.
pub const CAPTION_HIGHLIGHT: [(&str, &str); 4] = [("white", "00E6FF"), ("yellow", "FFFFFF"), ("cyan", "00E6FF"), ("green", "00E6FF")];
/// Libass `Alignment` and `MarginV` for each place: bottom, middle, top.
pub const CAPTION_PLACES: [(&str, u32, u32); 3] = [("bottom", 2, 28), ("middle", 5, 0), ("top", 8, 28)];

/// A caption look: only fields that differ from the first look are kept (`None`, `false`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CaptionStyle {
    /// A key of [`CAPTION_SIZES`] other than `m`.
    pub size: Option<&'static str>,
    /// A key of [`CAPTION_COLORS`] other than `white`.
    pub color: Option<&'static str>,
    /// A key of [`CAPTION_PLACES`] other than `bottom`.
    pub pos: Option<&'static str>,
    /// A dark box behind the text.
    pub box_: bool,
    /// Highlight each word as it is said.
    pub karaoke: bool,
}

fn pick<T: Copy>(given: Option<&Value>, key: &str, list: &[(&'static str, T)], default: &str) -> Option<&'static str> {
    let name = given?.get(key)?.as_str()?;
    list.iter().map(|e| e.0).find(|k| *k == name && *k != default)
}

fn flag(given: &Value, key: &str) -> bool {
    matches!(given.get(key), Some(Value::Bool(true)))
}

/// A safe caption look from anything sent: known fields only; the first look's values are dropped.
/// `None` when the captions keep the first look.
pub fn clean_caption_style(given: &Value) -> Option<CaptionStyle> {
    if !matches!(given, Value::Obj(_)) {
        return None;
    }
    let g = Some(given);
    let out = CaptionStyle {
        size: pick(g, "size", &CAPTION_SIZES, "m"),
        color: pick(g, "color", &CAPTION_COLORS, "white"),
        pos: pick(g, "pos", &CAPTION_PLACES.map(|p| (p.0, p.1)), "bottom"),
        box_: flag(given, "box"),
        karaoke: flag(given, "karaoke"),
    };
    (out != CaptionStyle::default()).then_some(out)
}

fn lookup<T: Copy>(list: &[(&str, T)], key: &str) -> T {
    list.iter().find(|e| e.0 == key).map(|e| e.1).unwrap_or(list[0].1)
}

/// The text of libass `force_style` for the burned captions. With no look it is exactly the first look's text.
/// `words` is true when the file burned is the word-by-word .ass (the highlight's two colours go in only then).
pub fn caption_force_style(style: Option<&CaptionStyle>, words: bool) -> String {
    let none = CaptionStyle::default();
    let s = style.unwrap_or(&none);
    let place = CAPTION_PLACES.iter().find(|p| p.0 == s.pos.unwrap_or("bottom")).copied().unwrap_or(CAPTION_PLACES[0]);
    let base = format!("FontName=Arial,FontSize={},Outline=2,Shadow=0,MarginV={}", lookup(&CAPTION_SIZES, s.size.unwrap_or("m")), place.2);
    let base_color = lookup(&CAPTION_COLORS, s.color.unwrap_or("white"));
    let color = if words && s.karaoke {
        format!(",PrimaryColour=&H00{},SecondaryColour=&H00{}", lookup(&CAPTION_HIGHLIGHT, s.color.unwrap_or("white")), base_color)
    } else if s.color.is_some() {
        format!(",PrimaryColour=&H00{base_color}")
    } else {
        String::new()
    };
    let box_ = if s.box_ { ",BorderStyle=3,OutlineColour=&H99000000,BackColour=&H99000000" } else { "" };
    let align = if s.pos.is_some() { format!(",Alignment={}", place.1) } else { String::new() };
    format!("{base}{align}{color}{box_}")
}

/// The animation kinds other than the default fade.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAnimKind {
    /// No animation.
    None,
    /// In from below, out upward.
    Rise,
    /// The other way round.
    Drop,
    /// Typewriter.
    Type,
    /// Each letter fades in, one after the other.
    Letters,
}

/// The speeds other than normal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAnimSpeed {
    /// 0.12 s each way.
    Fast,
    /// 0.5 s each way.
    Slow,
}

/// The animation of one text: a missing field is the default (fade, normal).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TextAnim {
    /// The kind, when not fade.
    pub anim: Option<TextAnimKind>,
    /// The speed, when not normal.
    pub speed: Option<TextAnimSpeed>,
}

/// Seconds one way for fast, normal and slow.
pub const TEXT_ANIM_SECONDS: [f64; 3] = [0.12, 0.25, 0.5];
/// Letters per second for the typed kinds, fast, normal and slow.
pub const TYPE_CPS: [f64; 3] = [28.0, 16.0, 8.0];
/// The most of the text's time the typing may take.
pub const TYPE_SHARE: f64 = 0.7;
/// Seconds one letter takes to fade in for "letters".
pub const LETTER_FADE: f64 = 0.18;
/// The most pieces one typed text is cut into.
pub const MAX_PIECES: usize = 48;
/// How far a sliding text travels, as a share of the frame's height.
pub const TEXT_ANIM_TRAVEL: f64 = 0.05;

fn speed_index(a: &TextAnim) -> usize {
    match a.speed {
        Some(TextAnimSpeed::Fast) => 0,
        None => 1,
        Some(TextAnimSpeed::Slow) => 2,
    }
}

/// A safe animation from anything sent: only a known kind and speed; the defaults are dropped.
pub fn clean_text_anim(given: &Value) -> TextAnim {
    let text = |k: &str| given.get(k).and_then(Value::as_str);
    let anim = match text("anim") {
        Some("none") => Some(TextAnimKind::None),
        Some("rise") => Some(TextAnimKind::Rise),
        Some("drop") => Some(TextAnimKind::Drop),
        Some("type") => Some(TextAnimKind::Type),
        Some("letters") => Some(TextAnimKind::Letters),
        _ => None,
    };
    let speed = match text("animSpeed") {
        Some("fast") => Some(TextAnimSpeed::Fast),
        Some("slow") => Some(TextAnimSpeed::Slow),
        _ => None,
    };
    TextAnim { anim, speed }
}

/// JavaScript's `Number.prototype.toFixed` for finite numbers (a tie rounds up, as there).
fn to_fixed(x: f64, digits: i32) -> String {
    if !x.is_finite() {
        return if x.is_nan() { "NaN".into() } else if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    // Rust prints the exact binary value; a tie is a "5" and then only zeros after the wanted digits.
    let exact = format!("{:.60}", x.abs());
    let rest = &exact[exact.find('.').map_or(0, |p| p + 1) + digits as usize..];
    let tie = rest.starts_with('5') && rest[1..].bytes().all(|b| b == b'0');
    let body = if tie {
        let up = x.abs() + 0.5 * 10f64.powi(-digits);
        format!("{:.*}", digits as usize, up)
    } else {
        format!("{:.*}", digits as usize, x.abs())
    };
    let negative = x < 0.0;
    if negative { format!("-{body}") } else { body }
}

fn f3(x: f64) -> String {
    to_fixed(x, 3)
}

/// Seconds each of the in and out takes: the speed's, at most a third of the text's time; 0 for "none".
pub fn text_anim_seconds(a: &TextAnim, duration: f64) -> f64 {
    if a.anim == Some(TextAnimKind::None) {
        return 0.0;
    }
    let d = if duration.is_finite() { duration } else { 0.0 };
    TEXT_ANIM_SECONDS[speed_index(a)].min(d / 3.0).max(0.0)
}

/// The FFmpeg pieces for one text laid over the frame: `(fades, y)`. `fades` goes after `format=rgba` (leading comma,
/// empty for "none"); `y` is the overlay's y expression (`0` when the text does not slide).
pub fn text_anim_filter(a: &TextAnim, start: f64, end: f64) -> (String, String) {
    let d = text_anim_seconds(a, end - start);
    if d.is_nan() || d <= 0.0 {
        return (String::new(), "0".into());
    }
    let fades = format!(",fade=t=in:st={}:d={}:alpha=1,fade=t=out:st={}:d={}:alpha=1", f3(start), f3(d), f3(end - d), f3(d));
    let dir = match a.anim {
        Some(TextAnimKind::Rise) => 1.0,
        Some(TextAnimKind::Drop) => -1.0,
        _ => 0.0,
    };
    if dir == 0.0 {
        return (fades, "0".into());
    }
    let px = f3(dir * TEXT_ANIM_TRAVEL);
    let (s, e, dd) = (f3(start), f3(end - d), f3(d));
    let y = format!("if(lt(t,{s}+{dd}),H*{px}*(1-(t-{s})/{dd}),if(gt(t,{e}),-H*{px}*(t-{e})/{dd},0))");
    (fades, y)
}

/// Whether the animation is one of the typed kinds (typewriter or letter by letter).
pub fn is_typed(a: &TextAnim) -> bool {
    matches!(a.anim, Some(TextAnimKind::Type) | Some(TextAnimKind::Letters))
}

/// One piece of a typed text: a rectangle `[x, y, w, h]` of the text's picture, in the order they appear.
pub type Piece = [i64; 4];

/// Safe pieces from anything sent: at most [`MAX_PIECES`] rectangles of whole numbers inside a 16384 px frame.
pub fn clean_pieces(given: &Value) -> Vec<Piece> {
    let Value::Arr(items) = given else { return Vec::new() };
    let mut out = Vec::new();
    for g in items.iter().take(MAX_PIECES) {
        let Value::Arr(n) = g else { continue };
        if n.len() != 4 {
            continue;
        }
        let nums: Vec<f64> = n.iter().filter_map(|v| if let Value::Num(_) = v { v.as_f64() } else { None }).filter(|x| x.is_finite()).collect();
        if nums.len() != 4 {
            continue;
        }
        let r: Vec<f64> = nums.iter().map(|x| (x + 0.5).floor()).collect();
        let (x, y, w, h) = (r[0], r[1], r[2], r[3]);
        if x < 0.0 || y < 0.0 || w < 1.0 || h < 1.0 || x + w > 16384.0 || y + h > 16384.0 {
            continue;
        }
        out.push([x as i64, y as i64, w as i64, h as i64]);
    }
    out
}

/// The second each of `n` pieces starts to show: one after the other, the typing taking at most [`TYPE_SHARE`] of the text's time.
pub fn piece_times(n: usize, a: &TextAnim, start: f64, end: f64) -> Vec<f64> {
    let span = (n as f64 / TYPE_CPS[speed_index(a)]).min(TYPE_SHARE * (end - start).max(0.0));
    (0..n).map(|i| start + (i as f64 * span) / n.max(1) as f64).collect()
}

/// Time expressions (`t` in seconds of the edit) for opacity, scale and place; `None` (or empty) = unchanged.
#[derive(Debug, Clone, Default)]
pub struct KeysExpr {
    /// Opacity.
    pub o: Option<String>,
    /// Scale.
    pub s: Option<String>,
    /// Place across, as a share of the frame's width.
    pub x: Option<String>,
    /// Place down, as a share of the frame's height.
    pub y: Option<String>,
}

/// What [`piece_graph`] needs.
#[derive(Debug, Clone)]
pub struct PieceGraphArgs<'a> {
    /// Label of the video so far.
    pub from: &'a str,
    /// Label to write.
    pub to: &'a str,
    /// The text picture's input label, e.g. `3:v`.
    pub src: &'a str,
    /// Makes the labels unique.
    pub id: &'a str,
    /// The pieces (one whole-frame piece when the text is not typed).
    pub pieces: &'a [Piece],
    /// The text's animation.
    pub anim: TextAnim,
    /// Second the text comes in.
    pub start: f64,
    /// Second the text is gone.
    pub end: f64,
    /// The keys' expressions.
    pub keys_expr: KeysExpr,
    /// The anchor's height as a share of the frame.
    pub cy: f64,
    /// The slide's y expression from [`text_anim_filter`].
    pub slide_y: &'a str,
}

fn some(v: &Option<String>) -> Option<&str> {
    v.as_deref().filter(|s| !s.is_empty())
}

/// The FFmpeg graph part for a text built of pieces and/or moved by keys: every piece is cropped out of the text's
/// picture, faded as asked, moved and scaled about the text's anchor, and laid over the video.
pub fn piece_graph(o: &PieceGraphArgs) -> String {
    let (ps, a, start, end) = (o.pieces, &o.anim, o.start, o.end);
    let typed = is_typed(a);
    let times = if typed { piece_times(ps.len(), a, start, end) } else { vec![start; ps.len()] };
    let d = text_anim_seconds(a, end - start);
    let n = ps.len();
    let id = o.id;
    let heads = if n > 1 {
        let outs: String = (0..n).map(|i| format!("[{id}s{i}]")).collect();
        format!("[{}]format=rgba,split={n}{outs}", o.src)
    } else {
        format!("[{}]format=rgba[{id}s0]", o.src)
    };
    let cy = o.cy.clamp(0.0, 1.0);
    let mut parts = vec![heads];
    let mut prev = o.from.to_string();
    for (i, [x, y, w, h]) in ps.iter().copied().enumerate() {
        let mut chain = format!("[{id}s{i}]{}format=rgba", if n > 1 { format!("crop={w}:{h}:{x}:{y},") } else { String::new() });
        if a.anim == Some(TextAnimKind::Letters) {
            chain += &format!(",fade=t=in:st={}:d={}:alpha=1", f3(times[i]), f3(LETTER_FADE));
        } else if !typed && d > 0.0 {
            chain += &format!(",fade=t=in:st={}:d={}:alpha=1", f3(start), f3(d));
        }
        if d > 0.0 {
            chain += &format!(",fade=t=out:st={}:d={}:alpha=1", f3(end - d), f3(d));
        }
        if let Some(ox) = some(&o.keys_expr.o) {
            chain += &format!(",format=gbrap,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*({ox})'");
        }
        let sc = some(&o.keys_expr.s);
        if let Some(sc) = sc {
            let (pw, ph) = if n > 1 { (w.to_string(), h.to_string()) } else { ("iw".into(), "ih".into()) };
            chain += &format!(",scale=w='max(2,trunc({pw}*({sc})/2)*2)':h='max(2,trunc({ph}*({sc})/2)*2)':eval=frame");
        }
        parts.push(format!("{chain}[{id}p{i}]"));
        let s = sc.map(|v| format!("({v})")).unwrap_or_else(|| "1".into());
        let (ax, ay) = ("(main_w/2)".to_string(), format!("(main_h*{})", to_fixed(cy, 4)));
        let kx = some(&o.keys_expr.x).map(|v| format!("+({v})*main_w")).unwrap_or_default();
        let ky = some(&o.keys_expr.y).map(|v| format!("+({v})*main_h")).unwrap_or_default();
        let slide = if o.slide_y != "0" { format!("+({})", o.slide_y) } else { String::new() };
        let xe = format!("{ax}+({x}-{ax})*{s}{kx}");
        let ye = format!("{ay}+({y}-{ay})*{s}{ky}{slide}");
        let target = if i == n - 1 { o.to.to_string() } else { format!("{id}o{i}") };
        parts.push(format!("[{prev}][{id}p{i}]overlay=x='{xe}':y='{ye}':eval=frame:enable='between(t,{},{})'[{target}]", f3(times[i]), f3(end)));
        prev = format!("{id}o{i}");
    }
    parts.join(";")
}
