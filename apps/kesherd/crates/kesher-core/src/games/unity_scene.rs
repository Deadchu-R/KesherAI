//! The Unity scene reader (`packages/core/src/unity-scene.ts`): a `.unity` file saved as text (Unity's "Force Text")
//! read into the scene's objects ([`read_unity_scene`]), the first view of them ([`scene_view`]) and where each really
//! is ([`world_places`]). Library only, plain std: a scene is line-based, so no YAML or JSON crate.
//!
//! The reader rejects cyclic transform parents. UI layout is iterative, and view calculations cap parent walks.
//! A placed prefab is expanded into its own objects when its file's text is given ([`read_unity_scene_with`], with
//! [`super::unity_prefabs`]); without it, it stays one object whose place is in the instance's overrides.

use crate::v8_math;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fmt;

use super::unity_prefabs::{expand_prefabs, MAX_EXPANDED_DOCS, PREFAB_DEPTH};

/// The most cells read from one Tilemap (a huge one shows its first ones).
pub const MAX_TILES: usize = 50_000;
/// A TextMeshPro's font size is in points: outside a canvas (3D text) one point is a tenth of a unit.
pub const TMP_WORLD_UNIT: f64 = 0.1;
/// The error text of a file that is not a text scene.
pub const NOT_TEXT: &str = "This is not a Unity scene saved as text (Edit → Project Settings → Editor → Asset Serialization: Force Text).";
/// Hops up a parent chain before it is taken for a loop.
const MAX_DEPTH: usize = 256;

/// The file is not a Unity scene saved as text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SceneError;

impl fmt::Display for SceneError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(NOT_TEXT)
    }
}

impl std::error::Error for SceneError {}

/// One of Unity's built-in meshes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Builtin {
    Cube,
    Sphere,
    Cylinder,
    Capsule,
    Plane,
    Quad,
}

/// What an object looks like: a built-in mesh, or a model file of the project (by GUID).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UnityLook {
    Builtin(Builtin),
    Guid(String),
}

/// Why an object is not moved from the stand-in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadOnly {
    Ui,
    Prefab,
    Tilemap,
}

/// How a canvas is shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CanvasMode {
    Screen,
    World,
}

/// Horizontal text alignment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HAlign {
    Left,
    Center,
    Right,
}

/// Vertical text alignment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VAlign {
    Top,
    Middle,
    Bottom,
}

/// A label (rich-text tags removed).
#[derive(Debug, Clone, PartialEq)]
pub struct UnityText {
    pub value: String,
    pub size: f64,
    pub color: [f64; 4],
    pub align: HAlign,
    pub valign: VAlign,
    /// Auto size, with its `min` and `max`.
    pub auto: bool,
    pub min: Option<f64>,
    pub max: Option<f64>,
    /// Word wrap switched off.
    pub no_wrap: bool,
}

/// A laid-out uGUI object: its rect and what it draws.
#[derive(Debug, Clone, PartialEq)]
pub struct UnityUi {
    pub size: [f64; 2],
    pub pivot: [f64; 2],
    pub order: usize,
    pub canvas: Option<CanvasMode>,
    pub color: Option<[f64; 4]>,
    pub image: Option<String>,
    pub text: Option<UnityText>,
}

/// One sprite of a picture, as a route finds it in the picture's .meta.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SpriteRect {
    pub rect: Option<[f64; 4]>,
    pub pivot: Option<[f64; 2]>,
    pub ppu: Option<f64>,
}

/// A SpriteRenderer's settings.
#[derive(Debug, Clone, PartialEq)]
pub struct UnitySprite {
    pub file_id: String,
    pub color: [f64; 4],
    pub flip: [bool; 2],
    pub sort: [f64; 2],
    pub size: Option<[f64; 2]>,
    pub rect: SpriteRect,
}

/// A sprite a Tilemap uses.
#[derive(Debug, Clone, PartialEq)]
pub struct TileSprite {
    pub guid: Option<String>,
    pub file_id: String,
    pub path: Option<String>,
    pub rect: SpriteRect,
}

/// A Tilemap: its cells, and the sprites and colours they use.
#[derive(Debug, Clone, PartialEq)]
pub struct UnityTilemap {
    pub cell: [f64; 2],
    pub anchor: [f64; 2],
    /// x, y, sprite index, colour index for each cell, flat.
    pub tiles: Vec<f64>,
    pub sprites: Vec<TileSprite>,
    pub colors: Vec<[f64; 4]>,
    pub sort: [f64; 2],
}

/// A SpriteShape's spline, drawn as its outline.
#[derive(Debug, Clone, PartialEq)]
pub struct UnityShape {
    pub points: Vec<[f64; 2]>,
    pub closed: bool,
}

/// A GameObject with its Transform, as the stand-in needs it.
#[derive(Debug, Clone, PartialEq)]
pub struct UnityObject {
    /// The Transform's file id; for a placed prefab "<id in its source>:<the instance's id>".
    pub id: String,
    pub name: String,
    /// The parent Transform's id ("0": at the scene's top).
    pub parent: String,
    pub position: [f64; 3],
    /// A quaternion (x, y, z, w).
    pub rotation: [f64; 4],
    pub scale: [f64; 3],
    pub prefab: bool,
    pub look: Option<UnityLook>,
    pub model: Option<String>,
    /// Inspector names ("MeshRenderer", "script:<guid>"); empty when there are none.
    pub components: Vec<String>,
    pub sprite: Option<String>,
    /// False when the GameObject is off in Unity.
    pub active: bool,
    pub read_only: Option<ReadOnly>,
    pub ui: Option<UnityUi>,
    pub sprite_info: Option<UnitySprite>,
    pub tilemap: Option<UnityTilemap>,
    pub shape: Option<UnityShape>,
}

/// The component name Unity's Inspector shows for a class id.
pub fn component_name(class: &str) -> Option<&'static str> {
    Some(match class {
        "20" => "Camera",
        "23" => "MeshRenderer",
        "33" => "MeshFilter",
        "50" => "Rigidbody2D",
        "54" => "Rigidbody",
        "58" => "CircleCollider2D",
        "60" => "PolygonCollider2D",
        "61" => "BoxCollider2D",
        "64" => "MeshCollider",
        "65" => "BoxCollider",
        "70" => "CapsuleCollider2D",
        "81" => "AudioListener",
        "82" => "AudioSource",
        "95" => "Animator",
        "108" => "Light",
        "135" => "SphereCollider",
        "136" => "CapsuleCollider",
        "137" => "SkinnedMeshRenderer",
        "143" => "CharacterController",
        "195" => "NavMeshAgent",
        "198" => "ParticleSystem",
        "212" => "SpriteRenderer",
        "222" => "CanvasRenderer",
        "223" => "Canvas",
        "156049354" => "Grid",
        "483693784" => "TilemapRenderer",
        "1839735485" => "Tilemap",
        _ => return None,
    })
}

fn builtin_mesh(file_id: &str) -> Option<Builtin> {
    Some(match file_id {
        "10202" => Builtin::Cube,
        "10207" => Builtin::Sphere,
        "10206" => Builtin::Cylinder,
        "10208" => Builtin::Capsule,
        "10209" => Builtin::Plane,
        "10210" => Builtin::Quad,
        _ => return None,
    })
}

const BUILTIN_GUID: &str = "0000000000000000e000000000000000";
const BUILTIN_UI: &str = "0000000000000000f000000000000000";
const H_LAYOUT: &str = "30649d3a9faa99c48a7b1166b86bf2a0";
const V_LAYOUT: &str = "59f8146938fff824cb5fd77236b75775";
const RGBA: [&str; 4] = ["r", "g", "b", "a"];
const XY: [&str; 2] = ["x", "y"];

// ---------------------------------------------------------------------------------------------------------------
// Reading the YAML text (the helpers of unity-prefabs.ts the reader needs).
// ---------------------------------------------------------------------------------------------------------------

#[derive(Clone)]
pub(super) struct Doc<'a> {
    pub(super) cls: Cow<'a, str>,
    pub(super) id: Cow<'a, str>,
    pub(super) stripped: bool,
    pub(super) body: Cow<'a, str>,
    /// "<guid>:<fileID>" names this object has in the prefab assets it came from.
    pub(super) keys: Vec<String>,
    /// On the root Transform of an expanded instance: the instance's id.
    pub(super) instance_root: Option<String>,
    /// With `instance_root`: the root Transform's fileID in its prefab.
    pub(super) root_source: Option<String>,
}

pub(super) fn indent_of(l: &str) -> usize {
    l.chars().count() - l.trim_start().chars().count()
}

/// Splits a Unity YAML file into its documents (`--- !u!<class> &<id>[ stripped]` and the text after).
pub(super) fn parse_docs(text: &str) -> Vec<Doc<'_>> {
    scene_docs(text).filter_map(Result::ok).collect()
}

fn scene_docs(text: &str) -> impl Iterator<Item = Result<Doc<'_>, SceneError>> {
    const MARK: &str = "--- !u!";
    let mut starts = text.match_indices(MARK)
        .filter_map(|(i, _)| (i == 0 || text.as_bytes()[i - 1] == b'\n').then_some(i))
        .peekable();
    std::iter::from_fn(move || {
        let start = starts.next()? + MARK.len();
        let end = starts.peek().copied().unwrap_or(text.len());
        Some(parse_doc(&text[start..end]))
    })
}

fn parse_doc(doc: &str) -> Result<Doc<'_>, SceneError> {
    let (header, body) = doc.split_once('\n').ok_or(SceneError)?;
    let (cls, anchor) = header.trim_end().split_once(" &").ok_or(SceneError)?;
    let (id, stripped) = anchor.strip_suffix(" stripped").map_or((anchor, false), |id| (id, true));
    let digits = id.strip_prefix('-').unwrap_or(id);
    let root = body.lines().find(|line| {
        let line = line.trim_start();
        !line.is_empty() && !line.starts_with('#')
    });
    if cls.is_empty() || !cls.bytes().all(|b| b.is_ascii_digit())
        || digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit())
        || !root.and_then(|line| line.split_once(':')).is_some_and(|(key, _)| {
            !key.is_empty() && !key.starts_with(char::is_whitespace)
        })
    {
        return Err(SceneError);
    }
    Ok(Doc { cls: cls.into(), id: id.into(), stripped, body: body.into(), keys: Vec::new(), instance_root: None, root_source: None })
}

/// A field's text on its own line (`  m_Name: Crate` → "Crate"), the first one found at any depth.
pub(super) fn field<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    for line in body.split('\n') {
        let t = line.trim_start();
        if t.len() == line.len() {
            continue;
        }
        if let Some(rest) = t.strip_prefix(key).and_then(|r| r.strip_prefix(':')) {
            return Some(rest.trim_start_matches([' ', '\t']));
        }
    }
    None
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && matches!(b[i], b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c) {
        i += 1;
    }
    i
}

/// The end of a file id (`-?\d+(~-?\d+)*`) starting at `i`.
pub(super) fn file_id_end(b: &[u8], i: usize) -> Option<usize> {
    let digits = |mut j: usize| -> Option<usize> {
        if j < b.len() && b[j] == b'-' {
            j += 1;
        }
        let from = j;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        (j > from).then_some(j)
    };
    let mut end = digits(i)?;
    while end < b.len() && b[end] == b'~' {
        match digits(end + 1) {
            Some(e) => end = e,
            None => break,
        }
    }
    Some(end)
}

/// Every `fileID: <id>` in a text.
fn all_file_ids(s: &str) -> Vec<String> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(k) = s[from..].find("fileID:") {
        let at = skip_ws(b, from + k + 7);
        match file_id_end(b, at) {
            Some(e) => {
                out.push(s[at..e].to_string());
                from = e;
            }
            None => from += k + 7,
        }
    }
    out
}

pub(super) struct Ref {
    pub(super) file_id: String,
    pub(super) guid: Option<String>,
}

/// `{fileID: 123, guid: abc, type: 3}` → its parts.
pub(super) fn parse_ref(s: Option<&str>) -> Option<Ref> {
    let s = s?;
    let b = s.as_bytes();
    let mut from = 0;
    while let Some(k) = s[from..].find("fileID:") {
        let at = skip_ws(b, from + k + 7);
        if let Some(e) = file_id_end(b, at) {
            let mut guid = None;
            if b.get(e) == Some(&b',') {
                let g = skip_ws(b, e + 1);
                if s[g..].starts_with("guid:") {
                    let h = skip_ws(b, g + 5);
                    if let Some(hex) = s.get(h..h + 32) {
                        if hex.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
                            guid = Some(hex.to_string());
                        }
                    }
                }
            }
            return Some(Ref { file_id: s[at..e].to_string(), guid });
        }
        from += k + 7;
    }
    None
}

/// JavaScript's `Number(text)`: NaN when it is not a number, 0 for an empty text.
fn js_num(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        return 0.0;
    }
    if t.bytes().any(|c| c.is_ascii_alphabetic() && c != b'e' && c != b'E') {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `Number(x) || 0`.
fn num_or_zero(s: Option<&str>) -> f64 {
    let n = s.map_or(0.0, js_num);
    if n.is_nan() {
        0.0
    } else {
        n
    }
}

/// `{x: 1, y: 2.5, z: -3}` → the numbers, by key (a missing or empty text gives the fallback).
fn vec_of<const N: usize>(s: Option<&str>, keys: [&str; N], fallback: [f64; N]) -> [f64; N] {
    let Some(s) = s.filter(|s| !s.is_empty()) else { return fallback };
    let mut out = fallback;
    for (i, k) in keys.iter().enumerate() {
        if let Some(n) = key_number(s, k) {
            out[i] = n;
        }
    }
    out
}

/// The number after `<key>:` (the key at a word boundary, any case), the first one that has a number.
fn key_number(s: &str, key: &str) -> Option<f64> {
    let b = s.as_bytes();
    let k = key.as_bytes();
    if k.is_empty() || b.len() < k.len() {
        return None;
    }
    for i in 0..=b.len() - k.len() {
        if !b[i..i + k.len()].eq_ignore_ascii_case(k) || (i > 0 && is_word(b[i - 1])) || b.get(i + k.len()) != Some(&b':') {
            continue;
        }
        let start = skip_ws(b, i + k.len() + 1);
        let mut j = start;
        if b.get(j) == Some(&b'-') {
            j += 1;
        }
        let digits = j;
        while j < b.len() && (b[j].is_ascii_digit() || b[j] == b'.') {
            j += 1;
        }
        if j == digits {
            continue;
        }
        if matches!(b.get(j), Some(b'e' | b'E')) {
            let mut e = j + 1;
            if matches!(b.get(e), Some(b'-' | b'+')) {
                e += 1;
            }
            let ed = e;
            while e < b.len() && b[e].is_ascii_digit() {
                e += 1;
            }
            if e > ed {
                j = e;
            }
        }
        return Some(s[start..j].parse::<f64>().unwrap_or(f64::NAN));
    }
    None
}

/// A list of references under a key (`m_Children:` then `- {fileID: 5}` lines), in order.
fn list_of(body: &str, key: &str) -> Vec<String> {
    let lines: Vec<&str> = body.split('\n').collect();
    for (i, line) in lines.iter().enumerate() {
        if i + 1 >= lines.len() {
            break;
        }
        let ind_len = line.len() - line.trim_start_matches([' ', '\t']).len();
        let (ind, rest) = line.split_at(ind_len);
        let Some(after) = rest.strip_prefix(key).and_then(|r| r.strip_prefix(':')) else { continue };
        if !after.chars().all(|c| c == ' ' || c == '\t') {
            continue;
        }
        let item = format!("{ind}- {{fileID:");
        let text: Vec<&str> = lines[i + 1..].iter().take_while(|l| l.starts_with(&item)).copied().collect();
        return all_file_ids(&text.join("\n"));
    }
    Vec::new()
}

/// A list block's entries (`key:` then `- …` items at its indent), each item's text.
fn items_of(body: &str, key: &str) -> Vec<String> {
    let lines: Vec<&str> = body.split('\n').collect();
    let want = format!("{key}:");
    let Some(at) = lines.iter().position(|l| l.trim() == want) else { return Vec::new() };
    let ind = indent_of(lines[at]);
    let mut out: Vec<Vec<String>> = Vec::new();
    for l in &lines[at + 1..] {
        let li = indent_of(l);
        let dash = l.trim_start().starts_with("- ");
        if !l.trim().is_empty() && (li < ind || (li == ind && !dash)) {
            break;
        }
        if li == ind && dash {
            out.push(vec![l.replacen("- ", "  ", 1)]);
        } else if let Some(last) = out.last_mut() {
            last.push((*l).to_string());
        }
    }
    out.into_iter().map(|x| x.join("\n")).collect()
}

/// YAML's double-quoted escapes (Unity writes non-Latin text as \uXXXX).
fn unescape_dq(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] != '\\' || i + 1 >= c.len() {
            out.push(c[i]);
            i += 1;
            continue;
        }
        let e = c[i + 1];
        let hex_len = match e {
            'u' => 4,
            'U' => 8,
            'x' => 2,
            _ => 0,
        };
        if hex_len > 0 && i + 2 + hex_len <= c.len() && c[i + 2..i + 2 + hex_len].iter().all(char::is_ascii_hexdigit) {
            let h: String = c[i + 2..i + 2 + hex_len].iter().collect();
            out.push(u32::from_str_radix(&h, 16).ok().and_then(char::from_u32).unwrap_or('\u{fffd}'));
            i += 2 + hex_len;
            continue;
        }
        match e {
            'n' => out.push('\n'),
            't' => out.push('\t'),
            'r' => out.push('\r'),
            '0' => out.push('\0'),
            '"' | '\\' | '/' | ' ' => out.push(e),
            '_' => out.push(' '),
            'N' => out.push('\u{85}'),
            'L' => out.push('\u{2028}'),
            'P' => out.push('\u{2029}'),
            'e' => out.push('\x1b'),
            'a' => out.push('\x07'),
            'b' => out.push('\x08'),
            _ => {
                out.push('\\');
                out.push(e);
            }
        }
        i += 2;
    }
    out
}

/// Lines of a flow scalar folded as YAML does: a line break is a space, an empty line a newline.
fn fold(first: &str, more: &[&str], escaped: bool) -> String {
    let mut out = first.to_string();
    let mut after_empty = false;
    for l0 in more {
        let l = l0.trim();
        if escaped && out.bytes().rev().take_while(|&c| c == b'\\').count() % 2 == 1 {
            out.pop();
            out.push_str(l);
            after_empty = false;
            continue;
        }
        if l.is_empty() {
            out.push('\n');
            after_empty = true;
            continue;
        }
        if !after_empty {
            out.push(' ');
        }
        out.push_str(l);
        after_empty = false;
    }
    out
}

/// A scalar's value from its first line's rest and the more-indented lines after it.
fn parse_scalar(rest: &str, more: &[&str]) -> String {
    if let Some(r) = rest.strip_prefix('"') {
        let all = fold(r, more, true);
        let b = all.as_bytes();
        let mut end = all.len();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'\\' {
                i += 1;
            } else if b[i] == b'"' {
                end = i;
                break;
            }
            i += 1;
        }
        return unescape_dq(&all[..end]);
    }
    if let Some(r) = rest.strip_prefix('\'') {
        let all = fold(r, more, false);
        let b = all.as_bytes();
        let mut end = all.len();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'\'' {
                if b.get(i + 1) == Some(&b'\'') {
                    i += 2;
                    continue;
                }
                end = i;
                break;
            }
            i += 1;
        }
        return all[..end].replace("''", "'");
    }
    if matches!(rest, "|" | ">" | "|-" | ">-" | "|+" | ">+") {
        let lines: Vec<&str> = more.iter().map(|l| l.trim_end()).collect();
        let cut = lines.iter().filter(|l| !l.is_empty()).map(|l| indent_of(l)).min().unwrap_or(0);
        let body: Vec<String> = lines.iter().map(|l| l.chars().skip(cut).collect()).collect();
        let joined = if rest.starts_with('|') { body.join("\n") } else { body.join(" ") };
        return joined.trim_end_matches('\n').to_string();
    }
    fold(rest, more, false).trim().to_string()
}

/// A scalar field's full value, as YAML reads it: plain, 'single-quoted' or "double-quoted", over several lines when
/// Unity folded it.
pub(super) fn yaml_scalar(body: &str, key: &str) -> Option<String> {
    let lines: Vec<&str> = body.split('\n').collect();
    for (i, line) in lines.iter().enumerate() {
        let t = line.trim_start();
        let Some(after) = t.strip_prefix(key).and_then(|r| r.strip_prefix(':')) else { continue };
        let first = if after.is_empty() {
            ""
        } else if after.starts_with([' ', '\t']) {
            after.trim_start_matches([' ', '\t'])
        } else {
            continue;
        };
        let indent = indent_of(line);
        let mut more: Vec<&str> = Vec::new();
        for l in &lines[i + 1..] {
            if l.trim().is_empty() || indent_of(l) > indent {
                more.push(l);
            } else {
                break;
            }
        }
        while more.last().is_some_and(|l| l.trim().is_empty()) {
            more.pop();
        }
        return Some(parse_scalar(first.trim_end(), &more));
    }
    None
}

/// One override of a prefab instance.
pub(super) struct Mod {
    pub(super) file_id: String,
    pub(super) guid: Option<String>,
    pub(super) path: String,
    pub(super) value: String,
    /// The objectReference's text, for an override that points at an asset.
    pub(super) obj_ref: Option<String>,
}

/// The overrides of a PrefabInstance document (m_Modification.m_Modifications), in file order.
pub(super) fn mods_of(body: &str) -> Vec<Mod> {
    let lines: Vec<&str> = body.split('\n').collect();
    let Some(start) = lines.iter().position(|l| l.trim() == "m_Modifications:") else { return Vec::new() };
    let key_indent = indent_of(lines[start]);
    let mut items: Vec<Vec<String>> = Vec::new();
    for l in &lines[start + 1..] {
        let dash = l.trim_start().starts_with("- ");
        if !l.trim().is_empty() && indent_of(l) <= key_indent && !dash {
            break;
        }
        if l.trim_start().starts_with("- target:") {
            items.push(vec![l.replacen("- ", "  ", 1)]);
        } else if let Some(last) = items.last_mut() {
            last.push((*l).to_string());
        }
    }
    let mut out = Vec::new();
    for item in items {
        let chunk = item.join("\n");
        let t = parse_ref(field(&chunk, "target"));
        let path = field(&chunk, "propertyPath").map(str::trim);
        let (Some(t), Some(path)) = (t, path) else { continue };
        if path.is_empty() {
            continue;
        }
        let obj_ref = field(&chunk, "objectReference").map(|r| r.trim().to_string()).filter(|r| !r.is_empty());
        out.push(Mod { file_id: t.file_id, guid: t.guid, path: path.to_string(), value: yaml_scalar(&chunk, "value").unwrap_or_default(), obj_ref });
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// Reading the objects.
// ---------------------------------------------------------------------------------------------------------------

#[derive(Clone, Default)]
struct Graphic {
    color: Option<[f64; 4]>,
    image: Option<String>,
    text: Option<UnityText>,
}

#[derive(Clone, Copy, PartialEq)]
enum GroupKind {
    H,
    V,
    Grid,
}

#[derive(Clone)]
struct LayoutGroup {
    kind: GroupKind,
    padding: [f64; 4],
    spacing: [f64; 2],
    align: f64,
    control: [bool; 2],
    expand: [bool; 2],
    cell: [f64; 2],
}

#[derive(Default)]
struct UiState {
    graphics: HashMap<String, Graphic>,
    scalers: HashMap<String, [f64; 2]>,
    groups: HashMap<String, LayoutGroup>,
}

/// A RectTransform's own layout.
#[derive(Clone, Copy)]
struct RectTf {
    a_min: [f64; 2],
    a_max: [f64; 2],
    pos: [f64; 2],
    size: [f64; 2],
    pivot: [f64; 2],
}

/// A Transform as read, before the UI layout.
struct Tf {
    id: String,
    go: String,
    parent: String,
    children: Vec<String>,
    position: [f64; 3],
    rotation: [f64; 4],
    scale: [f64; 3],
    rect: Option<RectTf>,
    /// The root of an expanded prefab instance: its move key's two halves (instance, source).
    root: Option<(String, String)>,
}

/// A laid-out RectTransform.
#[derive(Clone, Copy)]
struct Laid {
    size: [f64; 2],
    pivot: [f64; 2],
    pos: [f64; 2],
    order: usize,
    canvas: Option<CanvasMode>,
    own: bool,
    loose: bool,
}

fn i32_of(f: f64) -> i32 {
    f as i64 as i32
}

/// `<br>` tags to line breaks.
fn replace_br(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(k) = rest.find('<') {
        out.push_str(&rest[..k]);
        let t = &rest[k + 1..];
        let b = t.as_bytes();
        if b.len() >= 2 && b[..2].eq_ignore_ascii_case(b"br") {
            let j = skip_ws(b, 2);
            let j = if b.get(j) == Some(&b'/') { j + 1 } else { j };
            if b.get(j) == Some(&b'>') {
                out.push('\n');
                rest = &t[j + 1..];
                continue;
            }
        }
        out.push('<');
        rest = t;
    }
    out.push_str(rest);
    out
}

/// Rich-text tags (`<color=#fff>`, `</b>`, `<sprite=0>`) removed.
fn strip_tags(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(k) = rest.find('<') {
        out.push_str(&rest[..k]);
        let t = &rest[k + 1..];
        let body = t.strip_prefix('/').unwrap_or(t);
        if body.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '#') {
            if let Some(e) = body.find(['<', '>']) {
                if body.as_bytes()[e] == b'>' {
                    rest = &body[e + 1..];
                    continue;
                }
            }
        }
        out.push('<');
        rest = t;
    }
    out.push_str(rest);
    out
}

/// Reads a uGUI component (Image, RawImage, TextMeshPro, Text, CanvasScaler, a layout group) onto its GameObject.
fn read_ui_component(body: &str, script: Option<&str>, go: &str, out: &mut UiState) {
    let f = |k: &str| field(body, k);
    let num = |k: &str, fb: f64| match f(k) {
        Some(v) if !v.trim().is_empty() && js_num(v).is_finite() => js_num(v),
        _ => fb,
    };
    let tmp = f("m_text").is_some();
    if tmp || (f("m_Text").is_some() && f("m_FontData").is_some()) {
        let raw = yaml_scalar(body, if tmp { "m_text" } else { "m_Text" }).unwrap_or_default();
        let value: String = strip_tags(&replace_br(&raw)).replace("&nbsp;", " ").chars().take(2000).collect();
        if value.trim().is_empty() {
            // An empty label draws nothing.
            if let Some(g) = out.graphics.get(go) {
                let mut rest = g.clone();
                rest.text = None;
                if rest.color.is_some() || rest.image.is_some() {
                    out.graphics.insert(go.to_string(), rest);
                }
            }
            return;
        }
        let (align, valign);
        if tmp {
            let old = i32_of(num("m_textAlignment", 257.0));
            let h = i32_of(num("m_HorizontalAlignment", f64::from(old & 0xff)));
            let v = i32_of(num("m_VerticalAlignment", f64::from(old & 0xff00)));
            align = if h & 2 != 0 {
                HAlign::Center
            } else if h & 4 != 0 {
                HAlign::Right
            } else {
                HAlign::Left
            };
            valign = if v & 256 != 0 {
                VAlign::Top
            } else if v & 1024 != 0 {
                VAlign::Bottom
            } else {
                VAlign::Middle
            };
        } else {
            let a = num("m_Alignment", 0.0).clamp(0.0, 8.0).floor() as usize;
            align = [HAlign::Left, HAlign::Center, HAlign::Right][a % 3];
            valign = [VAlign::Top, VAlign::Middle, VAlign::Bottom][a / 3];
        }
        let color_text = if tmp { f("m_fontColor") } else { None }.or_else(|| f("m_Color"));
        let color = vec_of(color_text, RGBA, [1.0; 4]);
        let size = if tmp { num("m_fontSize", 36.0) } else { num("m_FontSize", 14.0) };
        let auto = tmp && num("m_enableAutoSizing", 0.0) == 1.0;
        let text = UnityText {
            value,
            size,
            color,
            align,
            valign,
            auto,
            min: auto.then(|| num("m_fontSizeMin", 18.0).max(1.0)),
            max: auto.then(|| num("m_fontSizeMax", 72.0).max(1.0)),
            no_wrap: tmp && num("m_enableWordWrapping", 1.0) == 0.0,
        };
        out.graphics.entry(go.to_string()).or_default().text = Some(text);
    } else if (f("m_Sprite").is_some() && f("m_Type").is_some()) || (f("m_Texture").is_some() && f("m_UVRect").is_some()) {
        let pic = parse_ref(f(if f("m_Sprite").is_some() { "m_Sprite" } else { "m_Texture" })).and_then(|r| r.guid);
        let g = out.graphics.entry(go.to_string()).or_default();
        g.color = Some(vec_of(f("m_Color"), RGBA, [1.0; 4]));
        if let Some(p) = pic.filter(|p| p != BUILTIN_UI) {
            g.image = Some(p);
        }
    } else if let Some(res) = f("m_ReferenceResolution") {
        if num("m_UiScaleMode", 0.0) == 1.0 {
            out.scalers.insert(go.to_string(), vec_of(Some(res), XY, [800.0, 600.0]));
        }
    } else if f("m_ChildAlignment").is_some() && f("m_Spacing").is_some() {
        let kind = if f("m_CellSize").is_some() {
            GroupKind::Grid
        } else if script == Some(H_LAYOUT) {
            GroupKind::H
        } else if script == Some(V_LAYOUT) {
            GroupKind::V
        } else {
            return;
        };
        let sp = num("m_Spacing", 0.0);
        out.groups.insert(
            go.to_string(),
            LayoutGroup {
                kind,
                padding: vec_of(f("m_Padding"), ["m_Left", "m_Right", "m_Top", "m_Bottom"], [0.0; 4]),
                spacing: if kind == GroupKind::Grid { vec_of(f("m_Spacing"), XY, [0.0; 2]) } else { [sp, sp] },
                align: num("m_ChildAlignment", 0.0),
                control: [num("m_ChildControlWidth", 0.0) == 1.0, num("m_ChildControlHeight", 0.0) == 1.0],
                expand: [num("m_ChildForceExpandWidth", 1.0) == 1.0, num("m_ChildForceExpandHeight", 1.0) == 1.0],
                cell: vec_of(f("m_CellSize"), XY, [100.0; 2]),
            },
        );
    }
}

struct TilemapPart {
    anchor: [f64; 2],
    tiles: Vec<f64>,
    sprites: Vec<TileSprite>,
    colors: Vec<[f64; 4]>,
}

/// A Tilemap's cells: m_Tiles, m_TileSpriteArray and m_TileColorArray.
fn read_tilemap(body: &str) -> TilemapPart {
    let mut tiles = Vec::new();
    for t in items_of(body, "m_Tiles") {
        if tiles.len() >= MAX_TILES * 4 {
            break;
        }
        let p = vec_of(field(&t, "first"), XY, [f64::NAN; 2]);
        let si = field(&t, "m_TileSpriteIndex").map_or(f64::NAN, js_num);
        let ci = field(&t, "m_TileColorIndex").map_or(0.0, js_num);
        if p.iter().all(|v| v.is_finite()) && si.is_finite() {
            tiles.extend([p[0], p[1], si, if ci.is_finite() { ci } else { 0.0 }]);
        }
    }
    let sprites = items_of(body, "m_TileSpriteArray")
        .iter()
        .map(|x| {
            let r = parse_ref(field(x, "m_Data"));
            TileSprite {
                file_id: r.as_ref().map_or_else(|| "0".to_string(), |r| r.file_id.clone()),
                guid: r.and_then(|r| r.guid),
                path: None,
                rect: SpriteRect::default(),
            }
        })
        .collect();
    let colors = items_of(body, "m_TileColorArray").iter().map(|x| vec_of(field(x, "m_Data"), RGBA, [1.0; 4])).collect();
    TilemapPart { anchor: vec_of(field(body, "m_TileAnchor"), XY, [0.5, 0.5]), tiles, sprites, colors }
}

/// What an object draws, with its text sized for where it is (outside any canvas: world units).
fn ui_graphic(g: Option<&Graphic>, loose: bool) -> Graphic {
    let Some(g) = g else { return Graphic::default() };
    let mut g = g.clone();
    if loose {
        if let Some(t) = g.text.as_mut() {
            t.size *= TMP_WORLD_UNIT;
            t.min = t.min.map(|v| v * TMP_WORLD_UNIT);
            t.max = t.max.map(|v| v * TMP_WORLD_UNIT);
        }
    }
    g
}

/// An index 0–2 from a number (anything else: 0).
fn third(f: f64) -> usize {
    if f.fract() == 0.0 && (0.0..=2.0).contains(&f) {
        f as usize
    } else {
        0
    }
}

/// Stacks a layout group's children (horizontal, vertical or a grid), roughly as uGUI does, when the file does not
/// already hold their laid-out places.
fn stack(g: &LayoutGroup, p: &Laid, kids: &[&Tf], rects: &mut [Laid]) {
    if kids.len() < 2 {
        return;
    }
    let pos_of = |k: &Tf| k.rect.map_or([0.0, 0.0], |r| r.pos);
    let first = pos_of(kids[0]);
    if !kids.iter().all(|k| (pos_of(k)[0] - first[0]).abs() < 0.01 && (pos_of(k)[1] - first[1]).abs() < 0.01) {
        return;
    }
    let [pl, pr, pt, pb] = g.padding;
    let inner = [p.size[0] - pl - pr, p.size[1] - pt - pb];
    let frac = [0.0, 0.5, 1.0];
    let col = frac[third(g.align % 3.0)];
    let row = frac[third((g.align / 3.0).floor())];
    // Each child's top-left corner in the parent's rect (y down), and its size: x, y, w, h.
    let mut boxes: Vec<[f64; 4]> = Vec::new();
    if g.kind == GroupKind::Grid {
        let c = ((inner[0] + g.spacing[0]) / (g.cell[0] + g.spacing[0])).floor();
        let cols = if c.is_nan() { c } else { c.max(1.0) };
        for i in 0..kids.len() {
            let i = i as f64;
            boxes.push([pl + (i % cols) * (g.cell[0] + g.spacing[0]), pt + (i / cols).floor() * (g.cell[1] + g.spacing[1]), g.cell[0], g.cell[1]]);
        }
    } else {
        let a = usize::from(g.kind != GroupKind::H);
        let b = 1 - a;
        let n = kids.len() as f64;
        let gap = g.spacing[0];
        let slots: Vec<f64> = rects.iter().map(|r| if g.expand[a] { (inner[a] - gap * (n - 1.0)) / n } else { r.size[a] }).collect();
        let total: f64 = slots.iter().sum::<f64>() + gap * (n - 1.0);
        let along_frac = if a == 0 { col } else { row };
        let across_frac = if b == 0 { col } else { row };
        let mut at = (if a == 0 { pl } else { pt }) + (inner[a] - total) * along_frac;
        for (i, r) in rects.iter().enumerate() {
            let along = if g.control[a] { slots[i] } else { r.size[a] };
            let across = if g.control[b] && g.expand[b] { inner[b] } else { r.size[b] };
            let pos_along = at + (slots[i] - along) * along_frac;
            let pos_across = (if b == 0 { pl } else { pt }) + (inner[b] - across) * across_frac;
            boxes.push(if a == 0 { [pos_along, pos_across, along, across] } else { [pos_across, pos_along, across, along] });
            at += slots[i] + gap;
        }
    }
    let left = -p.pivot[0] * p.size[0];
    let top = (1.0 - p.pivot[1]) * p.size[1];
    for (r, bx) in rects.iter_mut().zip(&boxes) {
        r.size = [bx[2], bx[3]];
        r.pos = [left + bx[0] + r.pivot[0] * bx[2], top - bx[1] - (1.0 - r.pivot[1]) * bx[3]];
    }
}

/// One step of the layout walk: a Transform's children still to place.
struct Frame {
    kids: Vec<usize>,
    rects: Vec<Laid>,
    next: usize,
    loose: bool,
}

/// Lays out every uGUI RectTransform: a root canvas at its reference resolution (Screen Space) or its own size (World
/// Space), each child from its anchors, anchored position, size delta and pivot, layout groups stacked roughly.
/// Iterative, so a deep or looping parent chain cannot overflow the stack.
fn layout_ui(transforms: &[Tf], canvas_of: &HashMap<String, f64>, ui: &UiState, inactive: &HashSet<String>) -> HashMap<String, Laid> {
    let mut by_id: HashMap<&str, usize> = HashMap::new();
    for (i, t) in transforms.iter().enumerate() {
        by_id.insert(t.id.as_str(), i);
    }
    let mut kids_of: HashMap<&str, Vec<&str>> = HashMap::new();
    for t in transforms {
        kids_of.entry(t.parent.as_str()).or_default().push(t.id.as_str());
    }
    let mut laid: HashMap<String, Laid> = HashMap::new();
    let mut order = 0usize;

    let enter = |id: &str, laid: &HashMap<String, Laid>| -> Option<Frame> {
        let p = *laid.get(id)?;
        let me = by_id.get(id).map(|&i| &transforms[i])?;
        let all = kids_of.get(id).cloned().unwrap_or_default();
        let all_set: HashSet<&str> = all.iter().copied().collect();
        let listed: Vec<&str> = me.children.iter().map(String::as_str).filter(|c| all_set.contains(c)).collect();
        let listed_set: HashSet<&str> = listed.iter().copied().collect();
        let ordered: Vec<&str> = listed.iter().copied().chain(all.iter().copied().filter(|c| !listed_set.contains(c))).collect();
        let kids: Vec<usize> = ordered.iter().filter_map(|c| by_id.get(c).copied()).filter(|&i| transforms[i].rect.is_some() && !laid.contains_key(&transforms[i].id)).collect();
        let mut rects: Vec<Laid> = kids
            .iter()
            .map(|&i| {
                let r = transforms[i].rect.unwrap_or(RectTf { a_min: [0.5; 2], a_max: [0.5; 2], pos: [0.0; 2], size: [100.0; 2], pivot: [0.5; 2] });
                let size = [(r.a_max[0] - r.a_min[0]) * p.size[0] + r.size[0], (r.a_max[1] - r.a_min[1]) * p.size[1] + r.size[1]];
                let anchor = |k: usize| (r.a_min[k] + (r.a_max[k] - r.a_min[k]) * r.pivot[k]) * p.size[k] - p.pivot[k] * p.size[k];
                Laid { size, pivot: r.pivot, pos: [anchor(0) + r.pos[0], anchor(1) + r.pos[1]], order: 0, canvas: None, own: false, loose: false }
            })
            .collect();
        if let Some(g) = ui.groups.get(&me.go) {
            let on: Vec<usize> = (0..kids.len()).filter(|&k| !inactive.contains(&transforms[kids[k]].go)).collect();
            let tfs: Vec<&Tf> = on.iter().map(|&k| &transforms[kids[k]]).collect();
            let mut sub: Vec<Laid> = on.iter().map(|&k| rects[k]).collect();
            stack(g, &p, &tfs, &mut sub);
            for (&k, r) in on.iter().zip(sub) {
                rects[k] = r;
            }
        }
        Some(Frame { kids, rects, next: 0, loose: p.loose })
    };

    let walk = |root: &str, laid: &mut HashMap<String, Laid>, order: &mut usize| {
        let mut stack: Vec<Frame> = Vec::new();
        stack.extend(enter(root, laid));
        while let Some(fr) = stack.last_mut() {
            if fr.next >= fr.kids.len() {
                stack.pop();
                continue;
            }
            let k = fr.next;
            fr.next += 1;
            let id = transforms[fr.kids[k]].id.as_str();
            let mut l = fr.rects[k];
            l.order = *order;
            *order += 1;
            l.loose = fr.loose;
            laid.insert(id.to_string(), l);
            stack.extend(enter(id, laid));
        }
    };

    let has_canvas_above = |t: &Tf| {
        let mut x = by_id.get(t.parent.as_str()).map(|&i| &transforms[i]);
        let mut n = 0;
        while let Some(c) = x {
            if n >= MAX_DEPTH {
                break;
            }
            if canvas_of.contains_key(&c.go) {
                return true;
            }
            x = by_id.get(c.parent.as_str()).map(|&i| &transforms[i]);
            n += 1;
        }
        false
    };
    for t in transforms {
        let Some(rect) = t.rect else { continue };
        if laid.contains_key(&t.id) || !canvas_of.contains_key(&t.go) || has_canvas_above(t) {
            continue;
        }
        let world = canvas_of.get(&t.go) == Some(&2.0);
        let size = if world {
            rect.size
        } else {
            ui.scalers.get(&t.go).copied().unwrap_or(if rect.size[0] > 0.0 && rect.size[1] > 0.0 { rect.size } else { [1920.0, 1080.0] })
        };
        laid.insert(
            t.id.clone(),
            Laid {
                size,
                pivot: if world { rect.pivot } else { [0.5, 0.5] },
                pos: [0.0, 0.0],
                order,
                canvas: Some(if world { CanvasMode::World } else { CanvasMode::Screen }),
                own: world,
                loose: false,
            },
        );
        order += 1;
        walk(&t.id, &mut laid, &mut order);
    }
    // RectTransforms outside any canvas (a 3D TextMeshPro): their own place, their size from sizeDelta.
    for t in transforms {
        let Some(rect) = t.rect else { continue };
        if laid.contains_key(&t.id) || by_id.get(t.parent.as_str()).is_some_and(|&i| transforms[i].rect.is_some()) {
            continue;
        }
        laid.insert(t.id.clone(), Laid { size: rect.size, pivot: rect.pivot, pos: [t.position[0], t.position[1]], order, canvas: None, own: true, loose: true });
        order += 1;
        walk(&t.id, &mut laid, &mut order);
    }
    laid
}

/// The ids in a GameObject's `m_Component` list.
fn component_ids(body: &str) -> Vec<String> {
    let b = body.as_bytes();
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(k) = body[from..].find("- component:") {
        let mut i = skip_ws(b, from + k + 12);
        if b.get(i) == Some(&b'{') {
            i = skip_ws(b, i + 1);
            if body[i..].starts_with("fileID:") {
                let j = skip_ws(b, i + 7);
                if let Some(e) = file_id_end(b, j) {
                    out.push(body[j..e].to_string());
                    from = e;
                    continue;
                }
            }
        }
        from += k + 12;
    }
    out
}

/// A SpriteShape's control points (at most 2000), from the lines `- position: {x: 1, y: 2`.
fn shape_points(body: &str) -> Vec<[f64; 2]> {
    let mut seg: Option<String> = None;
    for line in body.split('\n') {
        if let Some(s) = seg.as_mut() {
            if line.trim_start().starts_with("m_ControlPoints:") {
                break;
            }
            s.push_str(line);
            s.push('\n');
        } else if let Some(rest) = line.trim_start().strip_prefix("m_ControlPoints:") {
            seg = Some(format!("{rest}\n"));
        }
    }
    let num_end = |s: &str| s.bytes().take_while(|c| c.is_ascii_digit() || matches!(c, b'.' | b'e' | b'+' | b'-')).count();
    let mut out = Vec::new();
    for line in seg.unwrap_or_default().split('\n') {
        let Some(r) = line.trim_start().strip_prefix("- position: {x: ") else { continue };
        let n = num_end(r);
        let Some(r2) = r[n..].strip_prefix(", y: ") else { continue };
        let m = num_end(r2);
        if n == 0 || m == 0 {
            continue;
        }
        out.push([js_num(&r[..n]), js_num(&r2[..m])]);
        if out.len() >= 2000 {
            break;
        }
    }
    out
}

/// Reads a Unity scene saved as text into its objects (those that have a Transform, with names and looks; placed
/// prefabs and models too; uGUI objects laid out).
///
/// # Errors
/// [`SceneError`] for non-text scenes, damaged documents, or cyclic transform parents.
pub fn read_unity_scene(text: &str) -> Result<Vec<UnityObject>, SceneError> {
    read_unity_scene_with(text, &HashMap::new())
}

/// [`read_unity_scene`] with the prefabs' files (GUID → text), so that each placed prefab is expanded into its own
/// objects, overrides applied and nested prefabs too.
pub fn read_unity_scene_with(text: &str, prefabs: &HashMap<String, String>) -> Result<Vec<UnityObject>, SceneError> {
    if !text.starts_with("%YAML") {
        return Err(SceneError);
    }
    let mut docs = scene_docs(text).collect::<Result<Vec<_>, _>>()?;
    if docs.is_empty() {
        return Err(SceneError);
    }
    let mut ids = HashSet::new();
    if docs.iter().any(|d| !ids.insert(d.id.as_ref())) {
        return Err(SceneError);
    }
    if !prefabs.is_empty() {
        docs = expand_prefabs(docs, prefabs, PREFAB_DEPTH, MAX_EXPANDED_DOCS);
    }
    let mut names: HashMap<String, String> = HashMap::new();
    let mut inactive: HashSet<String> = HashSet::new();
    let mut looks: HashMap<String, UnityLook> = HashMap::new();
    let mut class_of: HashMap<String, String> = HashMap::new();
    let mut script_of: HashMap<String, String> = HashMap::new();
    let mut sprite_of: HashMap<String, String> = HashMap::new();
    let mut parts: HashMap<String, Vec<String>> = HashMap::new();
    let mut owner_of: HashMap<String, String> = HashMap::new();
    let mut owner_order: Vec<String> = Vec::new();
    let mut stripped_of: HashMap<String, String> = HashMap::new();
    let mut transforms: Vec<Tf> = Vec::new();
    let mut placed: Vec<UnityObject> = Vec::new();
    let mut canvas_of: HashMap<String, f64> = HashMap::new();
    let mut sprite_info_of: HashMap<String, UnitySprite> = HashMap::new();
    let mut tilemap_of: HashMap<String, TilemapPart> = HashMap::new();
    let mut tile_sort_of: HashMap<String, [f64; 2]> = HashMap::new();
    let mut grid_of: HashMap<String, [f64; 2]> = HashMap::new();
    let mut shape_of: HashMap<String, UnityShape> = HashMap::new();
    let mut ui = UiState::default();

    for d in &docs {
        let (cls, id, stripped, body) = (d.cls.as_ref(), d.id.as_ref(), d.stripped, d.body.as_ref());
        let f = |k: &str| field(body, k);
        class_of.insert(id.to_string(), cls.to_string());
        let go: Option<String> = if cls == "1" { None } else { parse_ref(f("m_GameObject")).map(|r| r.file_id) };
        if let Some(g) = go.as_deref().filter(|g| *g != "0") {
            if owner_of.insert(id.to_string(), g.to_string()).is_none() {
                owner_order.push(id.to_string());
            }
        }
        let enabled = f("m_Enabled").map(str::trim) != Some("0");
        if cls == "114" {
            let g = parse_ref(f("m_Script")).and_then(|r| r.guid);
            if let Some(g) = &g {
                script_of.insert(id.to_string(), g.clone());
            }
            if let (Some(go), false, true) = (&go, stripped, enabled) {
                read_ui_component(body, g.as_deref(), go, &mut ui);
            }
        }
        let sort_of = || [num_or_zero(f("m_SortingLayerID").or_else(|| f("m_SortingLayer"))), num_or_zero(f("m_SortingOrder"))];
        if cls == "212" && enabled {
            // SpriteRenderer: the sprite (a sheet's sprite by its file id), tint, flips, sorting, and a sliced / tiled size.
            if let Some(r) = parse_ref(f("m_Sprite")) {
                if let Some(guid) = r.guid {
                    sprite_of.insert(id.to_string(), guid);
                    let draw_mode = num_or_zero(f("m_DrawMode"));
                    sprite_info_of.insert(
                        id.to_string(),
                        UnitySprite {
                            file_id: r.file_id,
                            color: vec_of(f("m_Color"), RGBA, [1.0; 4]),
                            flip: [f("m_FlipX").map(str::trim) == Some("1"), f("m_FlipY").map(str::trim) == Some("1")],
                            sort: sort_of(),
                            size: (draw_mode != 0.0).then(|| vec_of(f("m_Size"), XY, [1.0; 2])),
                            rect: SpriteRect::default(),
                        },
                    );
                }
            }
        }
        if let Some(go) = go.as_deref() {
            match cls {
                "1839735485" => {
                    tilemap_of.insert(go.to_string(), read_tilemap(body));
                }
                "483693784" => {
                    tile_sort_of.insert(go.to_string(), sort_of());
                }
                "156049354" => {
                    grid_of.insert(go.to_string(), vec_of(f("m_CellSize"), XY, [1.0; 2]));
                }
                _ => {}
            }
            if cls == "114" && f("m_Spline").is_some() {
                // SpriteShapeController: its spline's control points (drawn as an outline).
                let points = shape_points(body);
                if points.len() > 1 {
                    shape_of.insert(go.to_string(), UnityShape { points, closed: f("m_IsOpenEnded").map(str::trim) != Some("1") });
                }
            }
            if cls == "223" {
                canvas_of.insert(go.to_string(), num_or_zero(f("m_RenderMode")));
            }
        }
        if cls == "1" {
            names.insert(id.to_string(), yaml_scalar(body, "m_Name").unwrap_or_default().trim().to_string());
            if f("m_IsActive").map(str::trim) == Some("0") {
                inactive.insert(id.to_string());
            }
            parts.insert(id.to_string(), component_ids(body));
        } else if (cls == "4" || cls == "224") && stripped {
            if let Some(pi) = parse_ref(f("m_PrefabInstance")).map(|r| r.file_id).filter(|p| p != "0") {
                stripped_of.insert(id.to_string(), pi);
            }
        } else if cls == "4" || cls == "224" {
            // Transform, or RectTransform (UI): both have the local position, rotation and scale.
            transforms.push(Tf {
                id: id.to_string(),
                go: go.clone().unwrap_or_else(|| "0".to_string()),
                parent: parse_ref(f("m_Father")).map_or_else(|| "0".to_string(), |r| r.file_id),
                children: list_of(body, "m_Children"),
                position: vec_of(f("m_LocalPosition"), ["x", "y", "z"], [0.0; 3]),
                rotation: vec_of(f("m_LocalRotation"), ["x", "y", "z", "w"], [0.0, 0.0, 0.0, 1.0]),
                scale: vec_of(f("m_LocalScale"), ["x", "y", "z"], [1.0; 3]),
                rect: (cls == "224").then(|| RectTf {
                    a_min: vec_of(f("m_AnchorMin"), XY, [0.5; 2]),
                    a_max: vec_of(f("m_AnchorMax"), XY, [0.5; 2]),
                    pos: vec_of(f("m_AnchoredPosition"), XY, [0.0; 2]),
                    size: vec_of(f("m_SizeDelta"), XY, [100.0; 2]),
                    pivot: vec_of(f("m_Pivot"), XY, [0.5; 2]),
                }),
                root: d.instance_root.clone().map(|i| (i, d.root_source.clone().unwrap_or_else(|| "0".to_string()))),
            });
        } else if cls == "33" {
            // MeshFilter: the object's mesh.
            if let (Some(go), Some(mesh)) = (&go, parse_ref(f("m_Mesh"))) {
                if let Some(guid) = mesh.guid {
                    let builtin = if guid == BUILTIN_GUID { builtin_mesh(&mesh.file_id) } else { None };
                    looks.insert(go.clone(), builtin.map_or(UnityLook::Guid(guid), UnityLook::Builtin));
                }
            }
        } else if cls == "1001" {
            // A placed prefab or model: its place and name are overrides of its root's properties.
            let src = parse_ref(f("m_SourcePrefab")).or_else(|| parse_ref(f("m_ParentPrefab")));
            let (mut p, mut r, mut sc) = ([0.0; 3], [0.0, 0.0, 0.0, 1.0], [1.0; 3]);
            let mut target: Option<String> = None;
            let mut name: Option<String> = None;
            for m in mods_of(body) {
                let parsed = m.path.strip_prefix("m_Local").and_then(|r| r.split_once('.'));
                let axis = parsed.and_then(|(_, a)| (a.len() == 1).then(|| "xyzw".find(a)).flatten());
                if let (Some((kind, _)), Some(i)) = (parsed, axis) {
                    if !matches!(kind, "Position" | "Rotation" | "Scale") {
                        continue;
                    }
                    target.get_or_insert_with(|| m.file_id.clone());
                    let v = js_num(&m.value);
                    match kind {
                        "Position" if i < 3 => p[i] = v,
                        "Rotation" => r[i] = v,
                        "Scale" if i < 3 => sc[i] = v,
                        _ => {}
                    }
                } else if m.path == "m_Name" {
                    name = Some(m.value.trim().to_string());
                }
            }
            let Some(target) = target else { continue };
            placed.push(UnityObject {
                id: format!("{target}:{id}"),
                name: name.filter(|n| !n.is_empty()).unwrap_or_else(|| format!("Prefab {id}")),
                parent: parse_ref(f("m_TransformParent")).map_or_else(|| "0".to_string(), |r| r.file_id),
                position: p,
                rotation: r,
                scale: sc,
                prefab: true,
                look: src.and_then(|s| s.guid).map(UnityLook::Guid),
                model: None,
                components: Vec::new(),
                sprite: None,
                active: true,
                // One inside an expanded prefab (too deep, or a cycle) is not moved from here.
                read_only: id.contains('~').then_some(ReadOnly::Prefab),
                ui: None,
                sprite_info: None,
                tilemap: None,
                shape: None,
            });
        }
    }
    // Components an override added to a prefab's GameObject.
    for c in &owner_order {
        let go = &owner_of[c];
        let class = class_of.get(c).map(String::as_str);
        if class != Some("4") && class != Some("224") {
            if let Some(list) = parts.get_mut(go) {
                if !list.contains(c) {
                    list.push(c.clone());
                }
            }
        }
    }
    let by_instance: HashMap<String, String> = placed.iter().map(|o| (o.id.split_once(':').map_or("", |(_, i)| i).to_string(), o.id.clone())).collect();
    // The id an object is moved by: an expanded prefab's root keeps its GlobalObjectId halves.
    let out_id: HashMap<&str, String> = transforms.iter().filter_map(|t| t.root.as_ref().map(|(i, s)| (t.id.as_str(), format!("{s}:{i}")))).collect();
    // A parent that is a prefab's inner Transform: the placed prefab stands for it.
    let parent_of = |id: &str| -> String {
        match stripped_of.get(id) {
            Some(inst) => by_instance.get(inst.as_str()).map_or("0", String::as_str).to_string(),
            None => out_id.get(id).cloned().unwrap_or_else(|| id.to_string()),
        }
    };
    let attached = |go: &str| -> (Vec<String>, Option<String>, Option<UnitySprite>) {
        let list: Vec<&String> = parts.get(go).map(|p| p.iter().collect()).unwrap_or_default();
        let comps: Vec<String> = list
            .iter()
            .filter_map(|c| {
                let k = class_of.get(*c)?;
                if k == "114" {
                    return Some(script_of.get(*c).map_or_else(|| "MonoBehaviour".to_string(), |g| format!("script:{g}")));
                }
                component_name(k).map(str::to_string)
            })
            .collect();
        let comp = list.iter().find(|c| sprite_of.contains_key(**c));
        let sprite = comp.and_then(|c| sprite_of.get(*c)).cloned();
        let info = comp.and_then(|c| sprite_info_of.get(*c)).cloned();
        (comps, sprite.clone(), sprite.and(info))
    };
    let laid = layout_ui(&transforms, &canvas_of, &ui, &inactive);
    let mut out: Vec<UnityObject> = Vec::with_capacity(transforms.len() + placed.len());
    for t in &transforms {
        let l = laid.get(&t.id);
        let screen = l.is_some_and(|l| l.canvas == Some(CanvasMode::Screen));
        let position = match l {
            Some(l) if !l.own => {
                if screen {
                    [0.0, 0.0, 0.0]
                } else {
                    [l.pos[0], l.pos[1], t.position[2]]
                }
            }
            _ => t.position,
        };
        let (components, sprite, sprite_info) = attached(&t.go);
        let tilemap = tilemap_of.get(&t.go).map(|tm| {
            let parent_go = transforms.iter().find(|p| p.id == t.parent).map(|p| p.go.as_str());
            UnityTilemap {
                cell: parent_go.and_then(|g| grid_of.get(g)).or_else(|| grid_of.get(&t.go)).copied().unwrap_or([1.0, 1.0]),
                anchor: tm.anchor,
                tiles: tm.tiles.clone(),
                sprites: tm.sprites.clone(),
                colors: tm.colors.clone(),
                sort: tile_sort_of.get(&t.go).copied().unwrap_or([0.0, 0.0]),
            }
        });
        out.push(UnityObject {
            id: out_id.get(t.id.as_str()).cloned().unwrap_or_else(|| t.id.clone()),
            name: names.get(&t.go).filter(|n| !n.is_empty()).cloned().unwrap_or_else(|| format!("Object {}", t.id)),
            parent: parent_of(&t.parent),
            position,
            // A Screen Space canvas: one canvas unit is a pixel, shown at 100 to a unit (Unity 2D's default).
            rotation: if screen { [0.0, 0.0, 0.0, 1.0] } else { t.rotation },
            scale: if screen { [0.01; 3] } else { t.scale },
            prefab: t.root.is_some(),
            look: looks.get(&t.go).cloned(),
            model: None,
            components,
            sprite,
            active: !inactive.contains(&t.go),
            read_only: if l.is_some() {
                Some(ReadOnly::Ui)
            } else if tilemap_of.contains_key(&t.go) {
                Some(ReadOnly::Tilemap)
            } else if t.id.contains('~') && t.root.is_none() {
                Some(ReadOnly::Prefab)
            } else {
                None
            },
            ui: l.map(|l| {
                let g = ui_graphic(ui.graphics.get(&t.go), l.loose);
                UnityUi { size: l.size, pivot: l.pivot, order: l.order, canvas: l.canvas, color: g.color, image: g.image, text: g.text }
            }),
            sprite_info,
            tilemap,
            shape: shape_of.get(&t.go).cloned(),
        });
    }
    for o in placed {
        let parent = parent_of(&o.parent);
        out.push(UnityObject { parent, ..o });
    }
    check_parents(&out)?;
    Ok(out)
}

fn check_parents(objects: &[UnityObject]) -> Result<(), SceneError> {
    let mut remaining: HashMap<&str, &str> = objects.iter().map(|o| (o.id.as_str(), o.parent.as_str())).collect();
    let mut path = HashSet::new();
    for object in objects {
        let mut id = object.id.as_str();
        // Each link is visited once. Only a return to the current path is a cycle.
        while let Some(parent) = remaining.remove(id) {
            path.insert(id);
            id = parent;
        }
        if path.contains(id) {
            return Err(SceneError);
        }
        path.clear();
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// Matrices, the first view, world places.
// ---------------------------------------------------------------------------------------------------------------

/// A 3 × 4 affine matrix (rows), Unity's local → parent space.
type M = [f64; 12];

fn compose(p: [f64; 3], q: [f64; 4], s: [f64; 3]) -> M {
    let [x, y, z, w] = q;
    let r = [
        1.0 - 2.0 * (y * y + z * z),
        2.0 * (x * y - z * w),
        2.0 * (x * z + y * w),
        2.0 * (x * y + z * w),
        1.0 - 2.0 * (x * x + z * z),
        2.0 * (y * z - x * w),
        2.0 * (x * z - y * w),
        2.0 * (y * z + x * w),
        1.0 - 2.0 * (x * x + y * y),
    ];
    [r[0] * s[0], r[1] * s[1], r[2] * s[2], p[0], r[3] * s[0], r[4] * s[1], r[5] * s[2], p[1], r[6] * s[0], r[7] * s[1], r[8] * s[2], p[2]]
}

fn mul(a: &M, b: &M) -> M {
    let mut o = [0.0; 12];
    for i in 0..3 {
        for j in 0..4 {
            o[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + if j == 3 { a[i * 4 + 3] } else { 0.0 };
        }
    }
    o
}

fn apply(m: &M, v: [f64; 3]) -> [f64; 3] {
    [0, 1, 2].map(|i| m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2] + m[i * 4 + 3])
}

const IDENTITY_Q: [f64; 4] = [0.0, 0.0, 0.0, 1.0];

/// 2D or 3D.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewKind {
    TwoD,
    ThreeD,
}

/// The box around what is visible.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

/// Where a Screen Space canvas is shown beside world content: the centre and the world units per canvas pixel.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CanvasFit {
    pub center: [f64; 2],
    pub scale: f64,
}

/// Where the stand-in looks first.
#[derive(Debug, Clone, PartialEq)]
pub struct UnityView {
    pub view: ViewKind,
    pub bounds: Option<Bounds>,
    pub canvas: Option<CanvasFit>,
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// The first view of a scene in the stand-in: 2D when it has more sprites and UI than 3D meshes or models, and the
/// box around everything visible that draws. Inactive objects and anything under a scale of 0 are left out.
pub fn scene_view(objects: &[UnityObject]) -> UnityView {
    let by_id: HashMap<&str, &UnityObject> = objects.iter().map(|o| (o.id.as_str(), o)).collect();
    let draws = |o: &UnityObject| match &o.ui {
        Some(u) => u.color.is_some() || u.image.is_some() || u.text.is_some(),
        None => o.sprite.is_some() || o.look.is_some() || o.model.is_some() || o.prefab || o.tilemap.as_ref().is_some_and(|t| !t.tiles.is_empty()) || o.shape.is_some(),
    };
    // Under a Screen Space canvas: its rects are pixels on their own panel, not part of the world's extent.
    let on_screen = |o: &UnityObject| {
        let mut x = Some(o);
        let mut n = 0;
        while let Some(c) = x {
            if n >= MAX_DEPTH {
                break;
            }
            if c.ui.as_ref().and_then(|u| u.canvas) == Some(CanvasMode::Screen) {
                return true;
            }
            x = by_id.get(c.parent.as_str()).copied();
            n += 1;
        }
        false
    };
    let world_draws = objects.iter().any(|o| !on_screen(o) && draws(o));
    let root = objects.iter().find(|o| o.ui.as_ref().and_then(|u| u.canvas) == Some(CanvasMode::Screen));
    let mut world: HashMap<&str, Option<M>> = HashMap::new();
    fn world_of<'a>(o: &'a UnityObject, depth: usize, by_id: &HashMap<&str, &'a UnityObject>, world: &mut HashMap<&'a str, Option<M>>) -> Option<M> {
        if let Some(m) = world.get(o.id.as_str()) {
            return *m;
        }
        let mut m = None;
        if o.active && !o.scale.iter().any(|s| s.abs() < 1e-9) && depth < MAX_DEPTH {
            let pm = match by_id.get(o.parent.as_str()) {
                Some(p) => world_of(p, depth + 1, by_id, world),
                None => Some(compose([0.0; 3], IDENTITY_Q, [1.0; 3])),
            };
            m = pm.map(|pm| mul(&pm, &compose(o.position, o.rotation, o.scale)));
        }
        world.insert(o.id.as_str(), m);
        m
    }
    let three_d = objects.iter().filter(|o| o.model.is_some() || o.look.is_some() || o.components.iter().any(|c| c == "MeshFilter")).count();
    let two_d = objects.iter().filter(|o| o.ui.is_some() || o.sprite.is_some() || o.tilemap.is_some() || o.shape.is_some() || o.components.iter().any(|c| c == "SpriteRenderer")).count();
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut add = |p: [f64; 3]| {
        for i in 0..3 {
            min[i] = js_min(min[i], p[i]);
            max[i] = js_max(max[i], p[i]);
        }
    };
    let corners = |m: &M, w: f64, h: f64, px: f64, py: f64| [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0], [1.0, 1.0]].map(|[cx, cy]| apply(m, [(cx - px) * w, (cy - py) * h, 0.0]));
    for o in objects {
        if !draws(o) || (world_draws && on_screen(o)) {
            continue;
        }
        let Some(m) = world_of(o, 0, &by_id, &mut world) else { continue };
        if let Some(u) = &o.ui {
            corners(&m, u.size[0], u.size[1], u.pivot[0], u.pivot[1]).into_iter().for_each(&mut add);
        } else if let Some(t) = o.tilemap.as_ref().filter(|t| !t.tiles.is_empty()) {
            let (mut x0, mut x1, mut y0, mut y1) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
            for c in t.tiles.as_chunks::<4>().0.iter() {
                x0 = js_min(x0, c[0]);
                x1 = js_max(x1, c[0]);
                y0 = js_min(y0, c[1]);
                y1 = js_max(y1, c[1]);
            }
            let (x0, x1, y0, y1) = (x0 * t.cell[0], (x1 + 1.0) * t.cell[0], y0 * t.cell[1], (y1 + 1.0) * t.cell[1]);
            for p in [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] {
                add(apply(&m, [p[0], p[1], 0.0]));
            }
        } else if let Some(s) = &o.shape {
            for p in &s.points {
                add(apply(&m, [p[0], p[1], 0.0]));
            }
        } else if let Some((si, rect, ppu)) = o.sprite_info.as_ref().and_then(|si| Some((si, si.rect.rect?, si.rect.ppu.filter(|p| *p != 0.0 && !p.is_nan())?))) {
            // A sprite whose rect is known: its drawn size around its pivot.
            let w = si.size.map_or(rect[2] / ppu, |s| s[0]);
            let h = si.size.map_or(rect[3] / ppu, |s| s[1]);
            let [px, py] = si.rect.pivot.unwrap_or([0.5, 0.5]);
            corners(&m, w, h, px, py).into_iter().for_each(&mut add);
        } else {
            // A sprite or a mesh: its size is known only once drawn; a unit around its place.
            let c = apply(&m, [0.0; 3]);
            add(c.map(|v| v - 0.5));
            add(c.map(|v| v + 0.5));
        }
    }
    let bounds = min[0].is_finite().then_some(Bounds { min, max });
    // A Screen Space canvas beside world content: fitted (aspect kept) into the world's box, at its own pixel scale.
    let canvas = match (root, bounds) {
        (Some(r), Some(b)) if world_draws => r.ui.as_ref().filter(|u| u.size[0] > 0.0 && u.size[1] > 0.0).map(|u| CanvasFit {
            center: [(b.min[0] + b.max[0]) / 2.0, (b.min[1] + b.max[1]) / 2.0],
            scale: js_max(1e-6, js_min((b.max[0] - b.min[0]) / u.size[0], (b.max[1] - b.min[1]) / u.size[1])),
        }),
        _ => None,
    };
    UnityView { view: if two_d > three_d { ViewKind::TwoD } else { ViewKind::ThreeD }, bounds, canvas }
}

/// Where an object really is in the scene (its parents applied).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UnityWorld {
    pub position: [f64; 3],
    /// Turn about the up (y) axis, degrees.
    pub yaw: f64,
    /// The size factors along its own axes.
    pub scale: [f64; 3],
}

/// The world place, yaw and scale of every object (parents applied), by object id. An object under a parent that is
/// off, or whose own scale is 0, is still given a place.
pub fn world_places(objects: &[UnityObject]) -> HashMap<String, UnityWorld> {
    let by_id: HashMap<&str, &UnityObject> = objects.iter().map(|o| (o.id.as_str(), o)).collect();
    let mut mats: HashMap<&str, M> = HashMap::new();
    fn matrix<'a>(o: &'a UnityObject, depth: usize, by_id: &HashMap<&str, &'a UnityObject>, mats: &mut HashMap<&'a str, M>) -> M {
        if let Some(m) = mats.get(o.id.as_str()) {
            return *m;
        }
        let local = compose(o.position, o.rotation, o.scale);
        let parent = if depth < MAX_DEPTH { by_id.get(o.parent.as_str()).copied().filter(|p| !std::ptr::eq(*p, o)) } else { None };
        let m = match parent {
            Some(p) => mul(&matrix(p, depth + 1, by_id, mats), &local),
            None => local,
        };
        mats.insert(o.id.as_str(), m);
        m
    }
    let mut out = HashMap::new();
    for o in objects {
        let m = matrix(o, 0, &by_id, &mut mats);
        let col = |c: usize| (m[c] * m[c] + m[4 + c] * m[4 + c] + m[8 + c] * m[8 + c]).sqrt();
        let sz = match col(2) {
            s if s == 0.0 || s.is_nan() => 1.0,
            s => s,
        };
        out.insert(o.id.clone(), UnityWorld { position: [m[3], m[7], m[11]], yaw: v8_math::atan2(m[2] / sz, m[10] / sz) * 180.0 / std::f64::consts::PI, scale: [col(0), col(1), sz] });
    }
    out
}
