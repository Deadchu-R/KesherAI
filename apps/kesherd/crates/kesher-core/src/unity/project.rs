//! The reading half of packages/core/src/routes/unity-scene.ts: the `.meta` index (GUID → file), the pictures' sprites,
//! the models behind the objects and the placed prefabs, with its limits. Nothing outside the project is read: a link
//! that leads out, which the app would follow, declines the answer.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use grep_matcher::{Captures, Matcher};
use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use crate::api::Json;
use crate::port::inside_file;
use crate::store_files::{list_folder, mtime_ms};

use super::scene::{self, get, remove, set, slice_units, Obj};
use super::yaml::{self, trim};

/// Why a step stopped: out of time (the app then shows less), or something only the app should answer.
#[derive(Debug, PartialEq)]
enum Stop {
    Late,
    Declined,
}

const MAX_SCENE_BYTES: u64 = 512 * 1024 * 1024;
const READ: Duration = Duration::from_secs(20);
const LOOKS: Duration = Duration::from_secs(8);
const MAX_KEPT_CHARS: usize = 64 * 1024 * 1024;
const MAX_LINE_CHARS: usize = 16 * 1024;
const KEEP: [&str; 11] = ["1", "4", "224", "33", "114", "212", "223", "1001", "156049354", "483693784", "1839735485"];
const PREFABS: Duration = Duration::from_secs(6);
const MAX_PREFABS: usize = 600;
const MAX_PREFAB_BYTES: u64 = 20 * 1024 * 1024;
const MAX_PREFAB_CHARS: usize = 96 * 1024 * 1024;
const INDEX_TIME: Duration = Duration::from_secs(15);
const INDEX_KEPT: Duration = Duration::from_secs(60);

/// A pattern of the app's, `^` and `$` at each line, compiled once.
macro_rules! pattern {
    ($p:literal) => {{
        static RE: OnceLock<Option<RegexMatcher>> = OnceLock::new();
        RE.get_or_init(|| RegexMatcherBuilder::new().multi_line(true).build($p).ok()).as_ref()
    }};
}

/// Every match: where it is, and its groups.
fn matches<'a>(re: Option<&RegexMatcher>, text: &'a str) -> Vec<(usize, usize, Vec<&'a str>)> {
    let mut out = Vec::new();
    let Some(re) = re else { return out };
    let Ok(mut caps) = re.new_captures() else { return out };
    let _ = re.captures_iter(text.as_bytes(), &mut caps, |c| {
        if let Some(all) = c.get(0) {
            let groups = (1..c.len()).map(|i| c.get(i).map_or("", |m| &text[m.start()..m.end()])).collect();
            out.push((all.start(), all.end(), groups));
        }
        true
    });
    out
}

/// The groups of the first match.
fn first<'a>(re: Option<&RegexMatcher>, text: &'a str) -> Option<Vec<&'a str>> {
    let re = re?;
    let mut caps = re.new_captures().ok()?;
    re.captures(text.as_bytes(), &mut caps).ok()?.then_some(())?;
    Some((1..caps.len()).map(|i| caps.get(i).map_or("", |m| &text[m.start()..m.end()])).collect())
}

/// One kind of line end, as the app's patterns read any of them.
fn lines_of(bytes: &[u8]) -> Result<String, Stop> {
    let text = String::from_utf8_lossy(bytes);
    if text.contains(['\u{2028}', '\u{2029}']) {
        return Err(Stop::Declined);
    }
    Ok(text.replace("\r\n", "\n").replace('\r', "\n"))
}

/// A file of the project: `None` when it is not there, declined when it is reached another way than straight.
fn project_file(dir: &Path, rel: &str) -> Result<Option<(PathBuf, fs::Metadata)>, Stop> {
    if let Some(found) = inside_file(dir, rel) {
        return Ok(Some(found));
    }
    match fs::symlink_metadata(dir.join(rel)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(Stop::Declined),
    }
}

/// The first bytes of a file (empty when it cannot be read).
fn head(file: &Path, bytes: u64) -> Vec<u8> {
    let mut out = Vec::new();
    if let Ok(f) = fs::File::open(file) {
        if f.take(bytes).read_to_end(&mut out).is_err() {
            out.clear();
        }
    }
    out
}

/// GUID → "Assets/…" of the `.meta` files under some folders.
#[derive(Default)]
struct Index {
    map: HashMap<String, String>,
    /// Something here the app reads another way (a link, a name that is not UTF-8).
    odd: bool,
}

/// An index being read on its own thread, so a scene can stop waiting for it.
#[derive(Default)]
struct Job {
    slot: Mutex<Option<Arc<Index>>>,
    ready: Condvar,
}

impl Job {
    fn start(dir: PathBuf, roots: &'static [&'static str], scripts: bool, max: usize) -> Arc<Job> {
        let job = Arc::new(Job::default());
        let done = Arc::clone(&job);
        std::thread::spawn(move || {
            let index = meta_index(&dir, roots, scripts, max);
            *done.slot.lock().unwrap_or_else(PoisonError::into_inner) = Some(Arc::new(index));
            done.ready.notify_all();
        });
        job
    }

    fn wait(&self, until: Instant) -> Result<Arc<Index>, Stop> {
        let mut slot = self.slot.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            if let Some(index) = slot.as_ref() {
                return if index.odd { Err(Stop::Declined) } else { Ok(Arc::clone(index)) };
            }
            let left = until.checked_duration_since(Instant::now()).ok_or(Stop::Late)?;
            slot = self.ready.wait_timeout(slot, left).unwrap_or_else(PoisonError::into_inner).0;
        }
    }
}

fn meta_index(dir: &Path, roots: &[&str], scripts: bool, max: usize) -> Index {
    let until = Instant::now() + INDEX_TIME;
    let mut index = Index::default();
    let mut files: Vec<PathBuf> = Vec::new();
    let real = fs::canonicalize(dir).ok();
    for root in roots {
        let root = dir.join(root);
        // A folder that is a link to elsewhere is the app's to read.
        if let Ok(to) = fs::canonicalize(&root) {
            if !real.as_ref().is_some_and(|d| to.starts_with(d)) {
                index.odd = true;
                return index;
            }
        }
        walk(&root, 0, scripts, max, until, &mut files, &mut index.odd);
    }
    files.truncate(max);
    let guid = |f: &PathBuf| {
        let text = lines_of(&head(f, 400)).ok()?;
        let guid = first(pattern!(r"^guid:\s*([0-9a-f]{32})"), &text)?[0].to_string();
        let rel: Vec<&str> = f.strip_prefix(dir).ok()?.iter().map(|p| p.to_str()).collect::<Option<_>>()?;
        Some((guid, rel.join("/").strip_suffix(".meta")?.to_string()))
    };
    let share = files.len().div_ceil(16).max(1);
    std::thread::scope(|scope| {
        let readers: Vec<_> = files.chunks(share).map(|part| scope.spawn(move || part.iter().take_while(|_| Instant::now() <= until).filter_map(guid).collect::<Vec<_>>())).collect();
        for reader in readers {
            index.map.extend(reader.join().unwrap_or_default());
        }
    });
    index
}

fn walk(dir: &Path, depth: usize, scripts: bool, max: usize, until: Instant, files: &mut Vec<PathBuf>, odd: &mut bool) {
    if depth > 16 || files.len() >= max || Instant::now() > until {
        return;
    }
    let Some(entries) = list_folder(dir) else {
        // A folder the app cannot list is empty to it; a name that is not UTF-8 is not.
        *odd |= fs::read_dir(dir).is_ok();
        return;
    };
    let mut subs = Vec::new();
    for (name, kind) in entries {
        if name.starts_with('.') || name.ends_with('~') {
            continue;
        }
        if kind.is_dir() {
            subs.push(name);
        } else if name.ends_with(".meta") && (!scripts || name.ends_with(".cs.meta")) {
            *odd |= kind.is_symlink();
            files.push(dir.join(name));
        }
    }
    for sub in subs {
        walk(&dir.join(sub), depth + 1, scripts, max, until, files, odd);
    }
}

type Jobs = OnceLock<Mutex<HashMap<PathBuf, (Instant, Arc<Job>)>>>;

/// The Assets index of a project, kept for a minute.
fn asset_index(dir: &Path) -> Arc<Job> {
    static KEPT: Jobs = OnceLock::new();
    let mut kept = KEPT.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner);
    kept.retain(|_, (at, _)| at.elapsed() <= INDEX_KEPT);
    let (_, job) = kept.entry(dir.to_path_buf()).or_insert_with(|| (Instant::now(), Job::start(dir.to_path_buf(), &["Assets"], false, 300_000)));
    Arc::clone(job)
}

/// The packages' scripts, read once per project.
fn package_index(dir: &Path) -> Arc<Job> {
    static KEPT: Jobs = OnceLock::new();
    let mut kept = KEPT.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner);
    let (_, job) = kept.entry(dir.to_path_buf()).or_insert_with(|| (Instant::now(), Job::start(dir.to_path_buf(), &["Library/PackageCache", "Packages"], true, 100_000)));
    Arc::clone(job)
}

/// `assetsOf`: the files behind these GUIDs.
fn assets_of(dir: &Path, wanted: &HashSet<String>, until: Instant) -> Result<HashMap<String, String>, Stop> {
    let mut out = HashMap::new();
    if wanted.is_empty() {
        return Ok(out);
    }
    let mut add = |index: &Index| {
        for g in wanted {
            if let Some(file) = index.map.get(g) {
                out.entry(g.clone()).or_insert_with(|| file.clone());
            }
        }
        out.len() < wanted.len()
    };
    if add(&*asset_index(dir).wait(until)?) {
        add(&*package_index(dir).wait(until)?);
    }
    Ok(out)
}

/// A picture's sprites by their file id.
type Sprites = HashMap<String, Obj>;

fn pivot_of(alignment: f64, custom: [f64; 2]) -> [f64; 2] {
    const ALIGN: [[f64; 2]; 9] = [[0.5, 0.5], [0.0, 1.0], [0.5, 1.0], [1.0, 1.0], [0.0, 0.5], [1.0, 0.5], [0.0, 0.0], [0.5, 0.0], [1.0, 0.0]];
    if alignment == 9.0 {
        custom
    } else {
        ALIGN.get(alignment as usize).copied().unwrap_or([0.5, 0.5])
    }
}

fn xy(s: &str) -> [f64; 2] {
    let x = first(pattern!(r"x: (-?[0-9.e+-]+)"), s).map_or(0.5, |g| yaml::number(g[0]));
    let y = first(pattern!(r"y: (-?[0-9.e+-]+)"), s).map_or(0.5, |g| yaml::number(g[0]));
    [x, y]
}

fn nums(v: &[f64]) -> Json {
    Json::Arr(v.iter().map(|&x| Json::number(x)).collect())
}

fn member(k: &str, v: Json) -> (String, Json) {
    (k.to_string(), v)
}

/// `spritesOf`: a picture's sprites from its `.meta`.
fn sprites_of(dir: &Path, file: &str) -> Result<Sprites, Stop> {
    let mut out = Sprites::new();
    let Some((meta_file, info)) = project_file(dir, &format!("{file}.meta"))? else { return Ok(out) };
    if info.len() > 8 * 1024 * 1024 {
        return Ok(out);
    }
    let meta = lines_of(&fs::read(meta_file).unwrap_or_default())?;
    let ppu = first(pattern!(r"spritePixelsToUnits: ([0-9.]+)"), &meta).map_or(100.0, |g| yaml::number(g[0]));
    let ppu = if ppu == 0.0 || ppu.is_nan() { 100.0 } else { ppu };
    // The PNG's own size (its IHDR): the single sprite is the whole picture.
    let png = if file.to_ascii_lowercase().ends_with(".png") { project_file(dir, file)?.map(|f| head(&f.0, 32)) } else { None };
    let size = png.filter(|p| p.len() >= 24 && &p[12..16] == b"IHDR").map(|p| [16, 20].map(|at| f64::from(u32::from_be_bytes([p[at], p[at + 1], p[at + 2], p[at + 3]]))));
    let alignment = first(pattern!(r"spriteAlignment: ([0-9]+)"), &meta).map_or(0.0, |g| yaml::number(g[0]));
    let pivot = xy(first(pattern!(r"spritePivot: (\{[^}]*\})"), &meta).map_or("", |g| g[0]));
    let mut whole = vec![member("ppu", Json::number(ppu)), member("pivot", nums(&pivot_of(alignment, pivot)))];
    if let Some([w, h]) = size {
        whole.push(member("rect", nums(&[0.0, 0.0, w, h])));
    }
    out.insert("21300000".into(), whole);
    let sheets = matches(pattern!(r"^\s*spriteSheet:\s*$"), &meta);
    let sheet = sheets.first().map_or("", |m| &meta[m.1..sheets.get(1).map_or(meta.len(), |n| n.0)]);
    let marks: Vec<_> = matches(pattern!(r"^\s*- serializedVersion: [0-9]+\s*\n"), sheet).into_iter().filter(|m| yaml::trim_start(&sheet[m.1..]).starts_with("name: ")).collect();
    let mut by_name: HashMap<&str, Obj> = HashMap::new();
    for (i, mark) in marks.iter().take(5000).enumerate() {
        let chunk = &sheet[mark.1..marks.get(i + 1).map_or(sheet.len(), |n| n.0)];
        let name = first(pattern!(r"^\s*name: (.*)$"), chunk).map(|g| trim(g[0])).filter(|n| !n.is_empty());
        let rect = first(pattern!(r"rect:\s*\n(?:\s*serializedVersion: [0-9]+\s*\n)?\s*x: (-?[0-9.]+)\s*\n\s*y: (-?[0-9.]+)\s*\n\s*width: ([0-9.]+)\s*\n\s*height: ([0-9.]+)"), chunk);
        let (Some(name), Some(r)) = (name, rect) else { continue };
        let alignment = first(pattern!(r"^\s*alignment: ([0-9]+)"), chunk).map_or(0.0, |g| yaml::number(g[0]));
        let pivot = xy(first(pattern!(r"^\s*pivot: (\{[^}]*\})"), chunk).map_or("", |g| g[0]));
        let rect: Vec<f64> = r.iter().map(|v| yaml::number(v)).collect();
        let sprite = vec![member("ppu", Json::number(ppu)), member("rect", nums(&rect)), member("pivot", nums(&pivot_of(alignment, pivot)))];
        if let Some(id) = first(pattern!(r"^\s*internalID: (-?[0-9]+)"), chunk).map(|g| g[0]).filter(|id| *id != "0") {
            out.insert(id.to_string(), sprite.clone());
        }
        by_name.insert(name, sprite);
    }
    // Older projects name a sheet's sprites by file id in name tables.
    let old = matches(pattern!(r"^\s+(213[0-9]{5}): (.+)$"), &meta).into_iter();
    for m in old.chain(matches(pattern!(r"- first:\s*\n\s*213: (-?[0-9]+)\s*\n\s*second: (.+)"), &meta)) {
        if let Some(sprite) = by_name.get(trim(m.2[1])) {
            out.insert(m.2[0].to_string(), sprite.clone());
        }
    }
    Ok(out)
}

/// The project's sorting layers: uniqueID → place in the list.
fn sorting_layers(dir: &Path) -> Result<Vec<f64>, Stop> {
    let Some((file, info)) = project_file(dir, "ProjectSettings/TagManager.asset")? else { return Ok(Vec::new()) };
    if info.len() > 16 * 1024 * 1024 {
        return Err(Stop::Declined);
    }
    let text = lines_of(&fs::read(file).unwrap_or_default())?;
    let parts = matches(pattern!(r"^\s*m_SortingLayers:\s*$"), &text);
    let list = parts.first().map_or("", |m| &text[m.1..parts.get(1).map_or(text.len(), |n| n.0)]);
    Ok(matches(pattern!(r"^\s*uniqueID: (-?[0-9]+)"), list).iter().map(|m| yaml::number(m.2[0])).collect())
}

const PICTURES: [&str; 4] = [".png", ".jpg", ".jpeg", ".webp"];
const MODELS: [&str; 4] = [".fbx", ".obj", ".glb", ".gltf"];

fn ends(name: &str, kinds: &[&str]) -> bool {
    let lower = name.to_ascii_lowercase();
    kinds.iter().any(|kind| lower.ends_with(kind))
}

fn text_of<'a>(o: &'a [(String, Json)], key: &str) -> Option<&'a str> {
    get(o, key).and_then(Json::as_str)
}

fn object_mut<'a>(o: &'a mut Obj, key: &str) -> Option<&'a mut Obj> {
    match o.iter_mut().find(|(k, _)| k == key) {
        Some((_, Json::Obj(members))) => Some(members),
        _ => None,
    }
}

fn tile_sprites(o: &mut Obj) -> Option<&mut Vec<Json>> {
    match object_mut(o, "tilemap")?.iter_mut().find(|(k, _)| k == "sprites") {
        Some((_, Json::Arr(sprites))) => Some(sprites),
        _ => None,
    }
}

/// Every GUID the objects name.
fn guids_of(objects: &mut [Obj]) -> HashSet<String> {
    let mut out = HashSet::new();
    for o in objects {
        let look = object_mut(o, "look").and_then(|l| text_of(l, "guid").map(str::to_string));
        out.extend(look);
        out.extend(text_of(o, "sprite").map(str::to_string));
        out.extend(object_mut(o, "ui").and_then(|ui| text_of(ui, "image").map(str::to_string)));
        for t in tile_sprites(o).into_iter().flatten() {
            out.extend(t.get("guid").and_then(Json::as_str).map(str::to_string));
        }
        if let Some(Json::Arr(list)) = get(o, "components") {
            out.extend(list.iter().filter_map(|c| c.as_str()?.strip_prefix("script:")).map(str::to_string));
        }
    }
    out
}

/// A sorting layer's place in the list, in a `sort` pair.
fn placed_layer(o: &mut Obj, layers: &[f64]) {
    if let Some((_, Json::Arr(sort))) = o.iter_mut().find(|(k, _)| k == "sort") {
        if let Some(layer) = sort.first_mut() {
            let id = layer.as_f64();
            let place = layers.iter().rposition(|&l| Some(l) == id);
            *layer = Json::number(place.map_or(0.0, |p| p as f64));
        }
    }
}

fn in_time(until: Instant) -> Result<(), Stop> {
    (Instant::now() <= until).then_some(()).ok_or(Stop::Late)
}

/// The sprite `file_id` of a picture, each picture's `.meta` read once.
fn sprite_in(sheets: &mut HashMap<String, Sprites>, dir: &Path, file: &str, file_id: &str) -> Result<Obj, Stop> {
    if !sheets.contains_key(file) {
        sheets.insert(file.to_string(), sprites_of(dir, file)?);
    }
    let all = &sheets[file];
    Ok(all.get(file_id).or_else(|| all.get("21300000")).cloned().unwrap_or_default())
}

/// `resolveLooks`: the model each object shows, its pictures and its scripts' names.
fn resolve_looks(dir: &Path, objects: &mut [Obj], until: Instant) -> Result<(), Stop> {
    let guids = guids_of(objects);
    let files = assets_of(dir, &guids, until)?;
    // Prefabs: their first mesh (a built-in one, or a model), one level deep.
    let mut in_prefab: HashMap<&str, Obj> = HashMap::new();
    for (g, f) in &files {
        if !ends(f, &[".prefab"]) {
            continue;
        }
        in_time(until)?;
        let Some((file, info)) = project_file(dir, f)? else { continue };
        if info.len() >= MAX_PREFAB_BYTES {
            continue;
        }
        let text = lines_of(&fs::read(file).unwrap_or_default())?;
        let Some(mesh) = first(pattern!(r"m_Mesh:\s*\{fileID:\s*(-?[0-9]+),\s*guid:\s*([0-9a-f]{32})"), &text) else { continue };
        if mesh[1] == "0000000000000000e000000000000000" {
            if let Some(kind) = scene::builtin(mesh[0]) {
                in_prefab.insert(g, vec![member("builtin", Json::text(kind))]);
            }
        } else {
            in_prefab.insert(g, vec![member("guid", Json::text(mesh[1]))]);
        }
    }
    let more_wanted: HashSet<String> = in_prefab.values().filter_map(|l| text_of(l, "guid").map(str::to_string)).collect();
    let more = assets_of(dir, &more_wanted, until)?;
    let mut sheets = HashMap::new();
    let layers = sorting_layers(dir)?;
    let picture = |guid: &str| files.get(guid).filter(|f| ends(f, &PICTURES));
    for o in objects {
        in_time(until)?;
        if let Some((_, Json::Arr(list))) = o.iter_mut().find(|(k, _)| k == "components") {
            for c in list {
                if let Some(g) = c.as_str().and_then(|c| c.strip_prefix("script:")) {
                    *c = Json::text(files.get(g).and_then(|f| f.split('/').next_back()).unwrap_or("Script"));
                }
            }
        }
        if let Some(g) = text_of(o, "sprite") {
            match picture(g) {
                Some(f) => set(o, "sprite", Json::text(f)),
                None => remove(o, "sprite"),
            }
        }
        let sprite = text_of(o, "sprite").map(str::to_string);
        if let Some(info) = object_mut(o, "spriteInfo") {
            if let Some(file) = &sprite {
                let file_id = text_of(info, "fileID").unwrap_or("").to_string();
                for (k, v) in sprite_in(&mut sheets, dir, file, &file_id)? {
                    set(info, &k, v);
                }
            }
            placed_layer(info, &layers);
        }
        for t in tile_sprites(o).into_iter().flatten() {
            let Json::Obj(t) = t else { continue };
            let file = text_of(t, "guid").and_then(picture);
            remove(t, "guid");
            if let Some(f) = file {
                set(t, "path", Json::text(f));
                let file_id = text_of(t, "fileID").unwrap_or("").to_string();
                for (k, v) in sprite_in(&mut sheets, dir, f, &file_id)? {
                    set(t, &k, v);
                }
            }
        }
        if let Some(tilemap) = object_mut(o, "tilemap") {
            placed_layer(tilemap, &layers);
        }
        if let Some(ui) = object_mut(o, "ui") {
            if let Some(g) = text_of(ui, "image") {
                match picture(g) {
                    Some(f) => set(ui, "image", Json::text(f)),
                    None => remove(ui, "image"),
                }
            }
        }
        let Some(g) = object_mut(o, "look").and_then(|l| text_of(l, "guid").map(str::to_string)) else { continue };
        if let Some(f) = files.get(&g).filter(|f| ends(f, &MODELS)) {
            set(o, "model", Json::text(f));
        } else if let Some(look) = in_prefab.get(g.as_str()) {
            if get(look, "builtin").is_some() {
                set(o, "look", Json::Obj(look.clone()));
            } else if let Some(f) = text_of(look, "guid").and_then(|g| more.get(g)).filter(|f| ends(f, &MODELS)) {
                set(o, "model", Json::text(f));
            }
        }
        if object_mut(o, "look").is_some_and(|l| get(l, "guid").is_some()) {
            remove(o, "look");
        }
    }
    Ok(())
}

/// The objects without what only the index could tell (the app's answer when finding the models takes too long).
fn unresolved(objects: &[Obj]) -> Vec<Obj> {
    let hex = |s: &str| s.len() == 32 && yaml::guid_at(s).is_some();
    let plain = |o: &Obj| {
        let mut rest = o.clone();
        for key in ["look", "sprite", "components", "ui"] {
            remove(&mut rest, key);
        }
        if let Some(look @ Json::Obj(members)) = get(o, "look") {
            if get(members, "builtin").is_some() {
                set(&mut rest, "look", look.clone());
            }
        }
        if let Some(Json::Arr(list)) = get(o, "components") {
            let named = list.iter().map(|c| if c.as_str().is_some_and(|c| c.starts_with("script:")) { Json::text("Script") } else { c.clone() });
            set(&mut rest, "components", Json::Arr(named.collect()));
        }
        if let Some(sprite) = text_of(o, "sprite").filter(|s| !hex(s)) {
            set(&mut rest, "sprite", Json::text(sprite));
        }
        if let Some(Json::Obj(ui)) = get(o, "ui") {
            let mut face = ui.clone();
            remove(&mut face, "image");
            if let Some(image) = text_of(ui, "image").filter(|s| !hex(s)) {
                set(&mut face, "image", Json::text(image));
            }
            set(&mut rest, "ui", Json::Obj(face));
        }
        rest
    };
    objects.iter().map(plain).collect()
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `readSceneText`: only the documents the stand-in uses, and the first line of the rest. `None` for a binary file, too
/// much kept text or too long a read, and for what the app's line reader would split in another way.
pub(crate) fn read_scene_text(file: &Path, until: Instant, max_kept: usize) -> Option<String> {
    if !head(file, 16).starts_with(b"%YAML") {
        return None;
    }
    let mut reader = std::io::BufReader::with_capacity(1 << 20, fs::File::open(file).ok()?);
    let mut out = String::new();
    let (mut keep, mut lines, mut size) = (true, 0u64, 0usize);
    let mut raw = Vec::new();
    loop {
        raw.clear();
        // A single line past what is kept of a whole file is left to the app.
        if (&mut reader).take(MAX_KEPT_CHARS as u64 * 2).read_until(b'\n', &mut raw).ok()? == 0 {
            break;
        }
        if raw.len() as u64 >= MAX_KEPT_CHARS as u64 * 2 {
            return None;
        }
        let ended = raw.last() == Some(&b'\n');
        if ended {
            raw.pop();
        }
        if raw.last() == Some(&b'\r') {
            raw.pop();
        }
        let text = String::from_utf8_lossy(&raw);
        if text.contains(['\u{2028}', '\u{2029}']) {
            return None;
        }
        // A lone `\r` ends a line too.
        for line in text.split('\r') {
            let header = line.strip_prefix("--- !u!");
            if let Some(rest) = header {
                let class = &rest[..rest.bytes().take_while(u8::is_ascii_digit).count()];
                keep = KEEP.contains(&class);
            }
            if header.is_some() || keep {
                let cut = if header.is_some() { line } else { slice_units(line, MAX_LINE_CHARS)? };
                if lines > 0 && !out.is_empty() {
                    out.push('\n');
                }
                out.push_str(cut);
                size += utf16_len(cut);
            }
            if size > max_kept {
                return None;
            }
            lines += 1;
            if lines & 0xfff == 0 && Instant::now() > until {
                return None;
            }
        }
    }
    Some(out)
}

/// `readPrefabs`: the prefabs a scene places and those inside them, as far as the time allows.
fn read_prefabs(dir: &Path, text: &str, out: &mut HashMap<String, String>, until: Instant, race: Instant) -> Result<(), Stop> {
    let mut wanted: HashSet<String> = yaml::prefab_sources(text).into_iter().collect();
    let mut kept = 0;
    for _ in 0..yaml::PREFAB_DEPTH {
        if wanted.is_empty() || Instant::now() >= until {
            break;
        }
        let mut files: Vec<(String, String)> = assets_of(dir, &wanted, race)?.into_iter().filter(|(g, f)| ends(f, &[".prefab"]) && !out.contains_key(g)).collect();
        files.sort();
        let mut next = HashSet::new();
        for (g, f) in files {
            if out.len() >= MAX_PREFABS || kept > MAX_PREFAB_CHARS || Instant::now() > until {
                continue;
            }
            let Some((file, info)) = project_file(dir, &f)? else { continue };
            if info.len() > MAX_PREFAB_BYTES {
                continue;
            }
            let Some(t) = read_scene_text(&file, until, MAX_PREFAB_BYTES as usize).filter(|t| !t.is_empty()) else { continue };
            next.extend(yaml::prefab_sources(&t).into_iter().filter(|s| !out.contains_key(s)));
            kept += utf16_len(&t);
            out.insert(g, t);
        }
        wanted = next;
    }
    in_time(race)
}

const MODELS_LATE: &str = "The models are still being found (a big project): the objects show as boxes for now. Open the scene again in a minute.";
const PREFABS_LATE: &str = "Some prefabs were not read in time (a big project): they show as boxes for now. Open the scene again in a minute.";

/// `unitySceneOf`: one scene's answer. `rel` is a plain path inside the project; `None` leaves it to the app.
pub(crate) fn scene_of(dir: &Path, rel: &str) -> Option<Json> {
    let (file, info) = inside_file(dir, rel)?;
    if info.len() > MAX_SCENE_BYTES {
        return None;
    }
    let text = read_scene_text(&file, Instant::now() + READ, MAX_KEPT_CHARS)?;
    let start = Instant::now();
    let mut prefabs = HashMap::new();
    let prefabs_late = match read_prefabs(dir, &text, &mut prefabs, start + PREFABS, start + PREFABS + Duration::from_millis(500)) {
        Ok(()) => false,
        Err(Stop::Late) => true,
        Err(Stop::Declined) => return None,
    };
    let mut objects = scene::read(&text, &prefabs)?;
    let mut resolved = objects.clone();
    let note = match resolve_looks(dir, &mut resolved, Instant::now() + LOOKS) {
        Ok(()) => {
            objects = resolved;
            prefabs_late.then_some(PREFABS_LATE)
        }
        Err(Stop::Late) => {
            objects = unresolved(&objects);
            Some(MODELS_LATE)
        }
        Err(Stop::Declined) => return None,
    };
    let view = scene::view(&objects);
    let mut out = vec![member("objects", Json::Arr(objects.into_iter().map(Json::Obj).collect()))];
    out.extend(view);
    out.push(member("mtime", Json::number(mtime_ms(&info)?)));
    if let Some(note) = note {
        out.push(member("partial", Json::Bool(true)));
        out.push(member("note", Json::text(note)));
    }
    Some(Json::Obj(out))
}
