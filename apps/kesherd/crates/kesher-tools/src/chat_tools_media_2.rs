//! ComfyUI chat tools (make_music, make_sound, animate_picture, make_3d) and media helpers, ported from
//! `chat-tools-media.ts`. External work is supplied by the caller; the picture and model files of a chat are read and
//! written here, never outside the chat's folder.

use crate::chat_tools_media::*;
use kesher_base::{js, json::Value};
use std::path::{Component, Path, PathBuf};

/// What a ready-made flow needs before it can run.
pub struct FlowState {
    pub allowed: bool,
    pub installed: bool,
    pub ready: bool,
    pub downloading: bool,
    /// As the runner reports it; written into the answer as JavaScript would.
    pub missing_gb: Value,
}

/// A file a flow saved.
pub struct FlowFile {
    pub data: Vec<u8>,
    pub mime_type: String,
    pub filename: String,
}

/// One input set on the flow's graph: node, input name, value. Applied in order.
pub type Edit = (&'static str, &'static str, Value);

/// Gives the flow's engine a file (bytes, name, subfolder) and returns the name it got.
pub type Upload<'a> = dyn FnMut(&[u8], &str, Option<&str>) -> Result<String, String> + 'a;

/// The flow runner, beside the media services. Adapters carry cancellation and progress.
pub trait FlowServices: MediaServices {
    fn state(&self, id: &str) -> FlowState;
    /// Starts the download; it does not wait, and a failure is not reported here.
    fn setup(&self, id: &str);
    fn run(
        &self,
        id: &str,
        patch: &mut dyn FnMut(&mut Upload<'_>) -> Result<Vec<Edit>, String>,
    ) -> Result<Vec<FlowFile>, String>;
    /// A number below 1e9 that keeps uploaded names apart.
    fn upload_number(&self) -> u32;
    /// Milliseconds since 1970, for the names of saved models.
    fn now_ms(&self) -> u64;
}

/// The tools' descriptors and the system prompt note. None without flows or with the Nodes part off.
pub fn flow_tools(has_flows: bool, parts: Option<&Value>, notes: &mut Vec<String>) -> Vec<Value> {
    if !has_flows || parts.and_then(|parts| parts.get("nodes")) == Some(&Value::Bool(false)) {
        return Vec::new();
    }
    notes.push(FLOW_NOTE.into());
    [MAKE_MUSIC_SPEC, MAKE_SOUND_SPEC, ANIMATE_PICTURE_SPEC, MAKE_3D_SPEC]
        .into_iter()
        .map(|json| Value::parse(json).expect("tool specification is valid JSON"))
        .collect()
}

fn english_or(prompt: &str, deps: &impl FlowServices) -> String {
    english_prompt_via(prompt, |p| deps.translate(p)).map_or_else(|| prompt.into(), |en| en.prompt)
}

fn gate(id: &str, download: &Value, deps: &impl FlowServices) -> Option<String> {
    let state = deps.state(id);
    if !state.allowed {
        return Some("ComfyUI is turned off by the organisation's business mode.".into());
    }
    if !state.installed {
        return Some("ComfyUI is not installed. Tell the user to install it once on the Nodes page (Install ComfyUI), then ask again.".into());
    }
    if state.ready {
        return None;
    }
    let gb = js_string(&state.missing_gb);
    if state.downloading {
        return Some(format!("The model is still downloading (about {gb} GB left in total); the user can follow it in the downloads circle. {WAIT_NOTE}"));
    }
    if download == &Value::Bool(true) {
        deps.setup(id);
        return Some(format!("Started downloading the model (about {gb} GB); tell the user to follow it in the downloads circle and ask again when it is done."));
    }
    Some(format!("This needs a model download of about {gb} GB first. Ask the user whether to download it; only if they agree, call again with download: true."))
}

/// The approval card's text when a call would start a download: the yes is the person's, never the model's.
pub fn ask_first(tool: &str, input: &Value, deps: &impl FlowServices) -> Option<String> {
    let id = match tool {
        "make_music" => music_flow(deps),
        "make_sound" => SFX_FLOW,
        "animate_picture" => VIDEO_FLOW,
        "make_3d" => model_flow(field(input, "colours") != &Value::Bool(false)),
        _ => return None,
    };
    if field(input, "download") != &Value::Bool(true) {
        return None;
    }
    let state = deps.state(id);
    (!state.ready && !state.downloading)
        .then(|| format!("Downloads a model of about {} GB.", js_string(&state.missing_gb)))
}

const SFX_FLOW: &str = "sfx-stable-audio-3-small";
const VIDEO_FLOW: &str = "video-wan22-ti2v";

fn model_flow(colours: bool) -> &'static str {
    if colours { "3d-trellis2" } else { "3d-hunyuan3d" }
}

fn music_flow(deps: &impl FlowServices) -> &'static str {
    pick_music_flow(|id| deps.state(id).ready)
}

/// `Number(input[key] ?? fallback) || fallback`.
fn number_or(input: &Value, key: &str, fallback: f64) -> f64 {
    let value = number(field(input, key), fallback);
    if value == 0.0 || value.is_nan() { fallback } else { value }
}

fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

fn save(
    deps: &impl FlowServices,
    file: FlowFile,
    source: &str,
    meta: Value,
) -> Result<Value, String> {
    let file = MediaFile { data: file.data, mime_type: file.mime_type, meta: Some(meta) };
    deps.save(file, source).map(Value::text)
}

/// A square cover picture for a song with the active image model; `None` when none can draw one.
pub fn song_cover(
    parts: Option<&Value>,
    tags: &str,
    title: Option<&str>,
    deps: &impl MediaServices,
) -> Result<Option<String>, String> {
    let Some(id) = deps.active_image().filter(|id| !id.is_empty()) else {
        return Ok(None);
    };
    if image_support_file(&id) || parts.and_then(|parts| parts.get("images")) == Some(&Value::Bool(false)) {
        return Ok(None);
    }
    let model = deps.resolve(&id)?;
    if !model.generate_image {
        return Ok(None);
    }
    let called = title
        .filter(|title| !title.is_empty())
        .map_or_else(String::new, |title| format!(" called \"{}\"", js::head(title, 80)));
    let prompt = format!("Album cover art for a {} song{called}. Striking, simple composition, rich colors, square. No text, no letters, no words.", js::head(tags, 300));
    let files = deps.generate_image(&ImageRequest {
        provider_model_id: model.provider_model_id,
        prompt: GenerationPrompt { prompt, negative_prompt: None, seed: deps.seed() },
        width: 768.0,
        height: 768.0,
        steps: 0,
    })?;
    let Some(mut file) = files.into_iter().next() else {
        return Ok(None);
    };
    file.meta = Some(object([("use", Value::text("song-cover"))]));
    deps.save(file, &id).map(Some)
}

/// Run make_music: the song, and a cover picture unless `cover` is false (a failed cover leaves the song without).
pub fn make_music(
    input: &Value,
    last_user: &str,
    parts: Option<&Value>,
    deps: &impl FlowServices,
) -> Result<Value, String> {
    let words = nullish_string(field(input, "lyrics"));
    let words = js::trim(&words);
    let tags = nullish_string(field(input, "tags"));
    let instrumental = matches(
        "(?i-u:instrumental)|ללא מילים|בלי מילים|כלי בלבד|רק מוזיקה",
        false,
        &format!("{words} {last_user} {tags}"),
    );
    let sung = replace_all(words, r"\[[^\]]*\]", "");
    if deps.state(music_flow(deps)).ready && !instrumental && js::trim(&sung).encode_utf16().count() < 40 {
        return Ok(output("Not made yet: a sung song needs its full lyrics. First write the complete lyrics in the user's language (Hebrew in Hebrew letters unless asked otherwise) with [Verse], [Chorus] and [Bridge] markers, show them to the user in your answer, then call make_music again with them in `lyrics`. For music without singing, put [Instrumental] in lyrics."));
    }
    let id = music_flow(deps);
    if let Some(blocked) = gate(id, field(input, "download"), deps) {
        return Ok(output(blocked));
    }
    let v15 = id.starts_with("music-ace-step-15");
    let seconds = number_or(input, "seconds", 60.0).clamp(10.0, if v15 { 600.0 } else { 240.0 });
    let english = english_or(&tags, deps);
    let english = js::head(&english, 1000);
    let lyrics = match field(input, "lyrics") {
        Value::Null => if v15 { "[Instrumental]" } else { "[instrumental]" }.into(),
        value => js_string(value),
    };
    let files = deps.run(id, &mut |_| {
        let mut edits: Vec<Edit> = vec![
            ("2", "tags", Value::text(english)),
            ("2", "lyrics", Value::text(js::head(&lyrics, 8000))),
            ("4", "seconds", Value::number(seconds)),
            ("8", "seed", Value::number(f64::from(deps.seed()))),
        ];
        if v15 {
            edits.push(("2", "duration", Value::number(seconds)));
            edits.push(("2", "seed", Value::number(f64::from(deps.seed()))));
            edits.push(("2", "language", Value::text(music_language(field(input, "language")))));
            let bpm = number(field(input, "bpm"), f64::NAN);
            if (40.0..=220.0).contains(&bpm) {
                edits.push(("2", "bpm", Value::number(round(bpm))));
            }
            if let Some(key) = music_key(field(input, "key")) {
                edits.push(("2", "keyscale", Value::text(key)));
            }
        }
        Ok(edits)
    })?;
    let audio: Vec<_> = files.into_iter().filter(|f| f.mime_type.starts_with("audio/")).collect();
    if audio.is_empty() {
        return Ok(output("ComfyUI finished but saved no sound."));
    }
    let source = if id == "music-ace-step-15-xl" {
        "comfyui/ace-step-1.5-xl"
    } else if v15 {
        "comfyui/ace-step-1.5"
    } else {
        "comfyui/ace-step"
    };
    let title = field(input, "title");
    let title = truthy(title).then(|| js_string(title));
    let mut meta = vec![
        ("tags".into(), Value::text(js::head(&tags, 1000))),
        ("lyrics".into(), Value::text(js::head(&nullish_string(field(input, "lyrics")), 8000))),
    ];
    if let Some(title) = &title {
        meta.push(("title".into(), Value::text(js::head(title, 200))));
    }
    let meta = Value::Obj(meta);
    let mut ids = Vec::new();
    for file in audio {
        ids.push(save(deps, file, source, meta.clone())?);
    }
    let cover = if field(input, "cover") == &Value::Bool(false) {
        None
    } else {
        song_cover(parts, &tags, title.as_deref(), deps).ok().flatten()
    };
    let seconds = Value::number(seconds).write();
    Ok(match cover {
        Some(cover) => object([
            ("output", Value::text(format!("Made the song ({seconds} s) and its cover picture; the user can play and download them."))),
            ("audioIds", Value::Arr(ids)),
            ("assetIds", Value::Arr(vec![Value::text(cover)])),
        ]),
        None => {
            let first = if v15 { "" } else { ", with the first ACE-Step: ACE-Step 1.5 sings in more languages, on the Nodes page" };
            object([
                ("output", Value::text(format!("Made the song ({seconds} s{first}); the user can play and download it."))),
                ("audioIds", Value::Arr(ids)),
            ])
        }
    })
}

/// Run make_sound.
pub fn make_sound(input: &Value, deps: &impl FlowServices) -> Result<Value, String> {
    if let Some(blocked) = gate(SFX_FLOW, field(input, "download"), deps) {
        return Ok(output(blocked));
    }
    let seconds = round(number_or(input, "seconds", 10.0)).clamp(1.0, 120.0);
    let prompt = english_or(&nullish_string(field(input, "prompt")), deps);
    let prompt = js::head(&prompt, 1000);
    let files = deps.run(SFX_FLOW, &mut |_| {
        Ok(vec![
            ("3", "text", Value::text(prompt)),
            ("5", "seconds", Value::number(seconds)),
            ("6", "seed", Value::number(f64::from(deps.seed()))),
        ])
    })?;
    let mut ids = Vec::new();
    for file in files.into_iter().filter(|f| f.mime_type.starts_with("audio/")) {
        let meta = object([("prompt", Value::text(prompt))]);
        ids.push(save(deps, file, "comfyui/stable-audio-3-small-sfx", meta)?);
    }
    if ids.is_empty() {
        return Ok(output("ComfyUI finished but saved no sound."));
    }
    Ok(object([
        ("output", Value::text(format!("Made the sound ({} s); the user can play and download it.", Value::number(seconds).write()))),
        ("audioIds", Value::Arr(ids)),
        ("promptUsed", Value::text(prompt)),
    ]))
}

/// `"[Attached: a.png]"` to `a.png`.
fn attached(image: &str) -> String {
    let space = r"[\t-\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]*";
    let text = replace_all(image, &format!(r"^\[?(?i-u:Attached):{space}"), "");
    js::trim(text.strip_suffix(']').unwrap_or(&text)).into()
}

/// `path.resolve`: the path with `.` and `..` taken out, without touching the disk.
fn normal(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// The file `rel` names in the chat's folder, and its path there; `None` when it is outside. Stricter than the
/// TypeScript on one point: a path on another drive is refused too.
fn inside(workspace: &Path, rel: &str) -> Option<(PathBuf, PathBuf)> {
    let root = normal(&std::path::absolute(workspace).ok()?);
    let file = normal(&root.join(rel));
    let relative = file.strip_prefix(&root).ok()?.to_path_buf();
    (!relative.to_string_lossy().starts_with("..")).then_some((file, relative))
}

fn base_name(file: &Path) -> String {
    file.file_name().map_or_else(String::new, |name| name.to_string_lossy().into_owned())
}

fn stem(name: &str) -> &str {
    match name.rfind('.') {
        Some(at) if at + 1 < name.len() => &name[..at],
        _ => name,
    }
}

fn base36(mut value: u64) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push(char::from_digit((value % 36) as u32, 36).unwrap_or('0'));
        value /= 36;
        if value == 0 {
            return digits.iter().rev().collect();
        }
    }
}

fn is_glb(file: &FlowFile) -> bool {
    file.filename.to_ascii_lowercase().ends_with(".glb") || file.mime_type == "model/gltf-binary"
}

fn write(workspace: &Path, relative: &str, data: &[u8]) -> Result<(), String> {
    let target = workspace.join(relative);
    if let Some(folder) = target.parent() {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    std::fs::write(target, data).map_err(|e| e.to_string())
}

/// Run animate_picture: a video that starts from a picture of the chat's folder.
pub fn animate_picture(
    input: &Value,
    workspace: Option<&Path>,
    deps: &impl FlowServices,
) -> Result<Value, String> {
    if let Some(blocked) = gate(VIDEO_FLOW, field(input, "download"), deps) {
        return Ok(output(blocked));
    }
    let rel = attached(&nullish_string(field(input, "image")));
    let Some(workspace) = workspace else {
        return Ok(output("There is no folder for this chat to read the picture from."));
    };
    let Some((file, _)) = inside(workspace, &rel) else {
        return Ok(output("The picture must be one attached to this chat."));
    };
    let Ok(data) = std::fs::read(&file) else {
        return Ok(output(format!("No picture at {rel}. Ask the user to attach it.")));
    };
    let tall = picture_size(&data).is_some_and(|(w, h)| h > w);
    let seconds = number_or(input, "seconds", 5.0).clamp(1.0, 5.0);
    let frames = 4.0 * round(seconds * 24.0 / 4.0) + 1.0;
    let prompt = english_or(&nullish_string(field(input, "prompt")), deps);
    let prompt = js::head(&prompt, 1000);
    let files = deps.run(VIDEO_FLOW, &mut |upload| {
        let name = upload(&data, &format!("kesher-{}-{}", deps.upload_number(), base_name(&file)), None)?;
        let (width, height) = if tall { (704.0, 1280.0) } else { (1280.0, 704.0) };
        Ok(vec![
            ("4", "image", Value::text(name)),
            ("5", "text", Value::text(prompt)),
            ("7", "width", Value::number(width)),
            ("7", "height", Value::number(height)),
            ("7", "length", Value::number(frames)),
            ("9", "seed", Value::number(f64::from(deps.seed()))),
        ])
    })?;
    let Some(video) = files.into_iter().find(|f| f.mime_type.starts_with("video/")) else {
        return Ok(output("ComfyUI finished but saved no video."));
    };
    let meta = object([("prompt", Value::text(prompt))]);
    let id = save(deps, video, "comfyui/wan-2.2-ti2v-5b", meta)?;
    Ok(object([
        ("output", Value::text(format!("Made a {}-second video from the picture; the user can watch it.", Value::number(seconds).write()))),
        ("videoIds", Value::Arr(vec![id])),
        ("promptUsed", Value::text(prompt)),
    ]))
}

/// A picture of one object turned into a GLB saved under `3d/` in the chat's folder. The outer error is a failure of
/// the runner or the disk; the inner one is the answer to show.
pub fn picture_to_3d(
    workspace: &Path,
    image: &str,
    colours: bool,
    deps: &impl FlowServices,
) -> Result<Result<String, String>, String> {
    let rel = attached(image);
    let Some((file, _)) = inside(workspace, &rel) else {
        return Ok(Err("The picture must be one attached to this chat.".into()));
    };
    let Ok(data) = std::fs::read(&file) else {
        return Ok(Err(format!("No picture at {rel}. Ask the user to attach it.")));
    };
    let files = deps.run(model_flow(colours), &mut |upload| {
        let name = upload(&data, &format!("kesher-{}-{}", deps.upload_number(), base_name(&file)), None)?;
        let (picture, seed) = if colours { ("122", "3") } else { ("2", "7") };
        Ok(vec![
            (picture, "image", Value::text(name)),
            (seed, "seed", Value::number(f64::from(deps.seed()))),
        ])
    })?;
    let Some(glb) = files.into_iter().find(is_glb) else {
        return Ok(Err("ComfyUI finished but saved no 3D model.".into()));
    };
    let out = format!("3d/{}-{}.glb", stem(&base_name(&file)), base36(deps.now_ms()));
    write(workspace, &out, &glb.data)?;
    Ok(Ok(out))
}

/// Run make_3d.
pub fn make_3d(
    input: &Value,
    workspace: Option<&Path>,
    deps: &impl FlowServices,
) -> Result<Value, String> {
    let colours = field(input, "colours") != &Value::Bool(false);
    if let Some(blocked) = gate(model_flow(colours), field(input, "download"), deps) {
        return Ok(output(blocked));
    }
    let Some(workspace) = workspace else {
        return Ok(output("There is no folder for this chat to read the picture from."));
    };
    Ok(match picture_to_3d(workspace, &nullish_string(field(input, "image")), colours, deps)? {
        Err(error) => output(error),
        Ok(out) => {
            let kind = if colours { "with its colours and materials" } else { "shape only" };
            object([
                ("output", Value::text(format!("Made the 3D model {out} (GLB, {kind}); the user can download it and open it in Blender, Unreal or Unity."))),
                ("files", Value::Arr(vec![Value::text(out)])),
            ])
        }
    })
}

/// Paints a GLB of the chat's folder by the words and saves it beside it. Errors as [`picture_to_3d`].
pub fn paint_model(
    workspace: &Path,
    model: &str,
    look: &str,
    deps: &impl FlowServices,
) -> Result<Result<String, String>, String> {
    let found = inside(workspace, model)
        .filter(|(file, _)| file.to_string_lossy().to_ascii_lowercase().ends_with(".glb"));
    let Some((file, relative)) = found else {
        return Ok(Err("The model must be a GLB in this chat's files.".into()));
    };
    let Ok(data) = std::fs::read(&file) else {
        return Ok(Err(format!("No model at {model}.")));
    };
    let files = deps.run("3d-paint-views", &mut |upload| {
        let name = upload(&data, &format!("kesher-{}-{}", deps.upload_number(), base_name(&file)), Some("3d"))?;
        Ok(vec![
            ("1", "model_file", Value::text(name)),
            ("9", "text", Value::text(format!("{}, the whole object, evenly lit, flat studio light, no shadows, detailed texture", js::head(look, 600)))),
            ("13", "seed", Value::number(f64::from(deps.seed()))),
        ])
    })?;
    let Some(glb) = files.into_iter().find(is_glb) else {
        return Ok(Err("ComfyUI finished but saved no model.".into()));
    };
    let name = format!("{}-painted-{}.glb", stem(&base_name(&file)), base36(deps.now_ms()));
    let folder: Vec<_> = relative
        .parent()
        .into_iter()
        .flat_map(Path::components)
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect();
    let out = folder.into_iter().chain([name]).collect::<Vec<_>>().join("/");
    write(workspace, &out, &glb.data)?;
    Ok(Ok(out))
}

/// Read the dimensions from a PNG header or a JPEG frame segment.
pub fn picture_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let be = |offset, count| {
        (offset..offset + count).fold(0, |value, i| {
            value * 256 + u32::from(bytes.get(i).copied().unwrap_or(0))
        })
    };
    if bytes.starts_with(b"\x89PNG") {
        return Some((be(16, 4), be(20, 4)));
    }
    if bytes.starts_with(b"\xff\xd8") {
        let mut i = 2;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xff {
                return None;
            }
            let marker = bytes[i + 1];
            if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
                return Some((be(i + 7, 2), be(i + 5, 2)));
            }
            i += 2 + be(i + 2, 2) as usize;
        }
    }
    None
}

/// Prefer XL, then 1.5, or the original ACE-Step if only it is ready.
pub fn pick_music_flow(mut ready: impl FnMut(&str) -> bool) -> &'static str {
    if ready("music-ace-step-15-xl") {
        return "music-ace-step-15-xl";
    }
    if !ready("music-ace-step-15") && ready("music-ace-step") {
        return "music-ace-step";
    }
    "music-ace-step-15"
}

const FLOW_NOTE: &str = r###"animate_picture sets a picture in motion (Wan 2.2 5B; a video that starts from it, e.g. a shot's last frame to continue it). make_sound makes a sound effect or ambiance from a description (Stable Audio 3 Small-SFX), seconds long; make_music writes a song (style tags and lyrics, in the song's own language and letters, Hebrew too) with ACE-Step 1.5 in ComfyUI; check the lyrics' spelling and rhythm before calling it (a song sung from clumsy lyrics sounds clumsy). make_3d turns a picture of one object into a 3D model (GLB) with Hunyuan3D 2. Both take minutes. If they say a download is needed, ask the user first."###;

const MAKE_MUSIC_SPEC: &str = r###"{
  "risk": "safe",
  "spec": {
    "name": "make_music",
    "description": "Make a song or a piece of music from style tags and lyrics (ACE-Step 1.5 in ComfyUI), 10 seconds to 10 minutes. The user gets a player. Takes from seconds to a few minutes.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "tags": {
          "type": "string",
          "description": "Style in English: genre, mood, instruments, voice, production. E.g. 'pop, upbeat, female vocals, piano, warm'."
        },
        "lyrics": {
          "type": "string",
          "description": "Lyrics with [Verse], [Chorus], [Bridge] markers, in the song's language and its own letters (Hebrew in Hebrew letters). Write them to be sung: short lines of about the same length (6-9 syllables), simple everyday words spelled correctly, a chorus that repeats, rhymes at line ends; no long or rare words. For music without singing use [Instrumental]."
        },
        "language": {
          "type": "string",
          "description": "The lyrics' language code: en, he, ar, es, fr, de, ru, ja, ko, zh… (default en)."
        },
        "seconds": {
          "type": "number",
          "description": "Length in seconds, 10–600 (default 60)."
        },
        "bpm": {
          "type": "number",
          "description": "Tempo, 40–220 (optional)."
        },
        "key": {
          "type": "string",
          "description": "Key, like 'A minor' or 'F# major' (optional)."
        },
        "title": {
          "type": "string",
          "description": "The song's title (for its cover picture)."
        },
        "cover": {
          "type": "boolean",
          "description": "Also make a cover picture with the image model (default true; false when the user does not want one)."
        },
        "download": {
          "type": "boolean",
          "description": "Only after the user agreed: download the model if it is missing."
        }
      },
      "required": [
        "tags"
      ]
    }
  }
}"###;

const MAKE_SOUND_SPEC: &str = r###"{
  "risk": "safe",
  "spec": {
    "name": "make_sound",
    "description": "Make a sound effect or ambiance from a description (Stable Audio 3 Small-SFX in ComfyUI): rain, a door creaking, footsteps, an engine, a crowd, birds; 1 second to 2 minutes. Not for songs or music (use make_music). The user gets a player. Takes seconds to a minute.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "prompt": {
          "type": "string",
          "description": "The sound in English, concrete: what makes it, where, how near, how it changes. E.g. 'heavy rain on a tin roof, distant thunder, close'."
        },
        "seconds": {
          "type": "number",
          "description": "Length in seconds, 1–120 (default 10)."
        },
        "download": {
          "type": "boolean",
          "description": "Only after the user agreed: download the model if it is missing (about 3.5 GB)."
        }
      },
      "required": [
        "prompt"
      ]
    }
  }
}"###;

const ANIMATE_PICTURE_SPEC: &str = r###"{
  "risk": "safe",
  "spec": {
    "name": "animate_picture",
    "description": "Set a picture in motion: a 1–5 second video that starts from the picture (Wan 2.2 5B in ComfyUI, 24 fps), with the motion described in words. Use it to continue a video's shot from its last frame, or to bring a still to life. Slow (minutes on a gaming graphics card).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "image": {
          "type": "string",
          "description": "The picture: the path the user attached it as (\"[Attached: …]\"), a file in this chat's folder."
        },
        "prompt": {
          "type": "string",
          "description": "The motion and what happens, in English: camera move, subject's action, mood."
        },
        "seconds": {
          "type": "number",
          "description": "Length, 1–5 (default 5)."
        },
        "download": {
          "type": "boolean",
          "description": "Only after the user agreed: download the model if it is missing."
        }
      },
      "required": [
        "image",
        "prompt"
      ]
    }
  }
}"###;

const MAKE_3D_SPEC: &str = r###"{
  "risk": "safe",
  "spec": {
    "name": "make_3d",
    "description": "Turn a picture of one object into a 3D model (GLB): with colours: true, painted with its colours and materials (TRELLIS.2, PBR textures; better, slower, needs ComfyUI 0.34+); otherwise the shape only (Hunyuan3D 2, faster). The user gets the file. Slow (minutes).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "image": {
          "type": "string",
          "description": "The picture: the path the user attached it as (\"[Attached: …]\"), a file in this chat's folder."
        },
        "colours": {
          "type": "boolean",
          "description": "With its colours and materials (TRELLIS.2). Default true; false for the shape only."
        },
        "download": {
          "type": "boolean",
          "description": "Only after the user agreed: download the model if it is missing."
        }
      },
      "required": [
        "image"
      ]
    }
  }
}"###;
