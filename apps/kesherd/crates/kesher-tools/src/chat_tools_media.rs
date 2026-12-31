//! Chat media and appearance tools. The caller supplies the underlying services.

use grep_matcher::Matcher;
use kesher_base::{js, json::Value};

/// JavaScript's support-file regex. Use [`image_support_file`] to test a path.
pub const IMAGE_SUPPORT_FILE: &str = r"(^|[\\/])(vae|text_encoders?|clip|clip_vision|loras?|upscale(rs|_models)?|image-support|embeddings)[\\/]|(^|[\\/])[^\\/]*(_vae|-vae|{B}vae)[^\\/]*\.(safetensors|ckpt|pt|gguf)$|umt5|t5xxl";

/// Whether the name identifies a support file instead of an image model.
pub fn image_support_file(path: &str) -> bool {
    // JavaScript's non-Unicode /i does not fold Unicode letters into ASCII.
    matches(&format!("(?i-u:{IMAGE_SUPPORT_FILE})"), false, path)
}

pub(crate) fn matches(source: &str, any_case: bool, text: &str) -> bool {
    js::pattern(source, any_case).is_match(text.as_bytes()).unwrap_or(false)
}

/// Whether over 30 percent of the prompt's letters are outside the Latin range used by the chat.
pub fn non_english_prompt(prompt: &str) -> bool {
    let letters = js::pattern(r"\p{L}", false);
    let latin = js::pattern(r"[A-Za-z\x{00C0}-\x{024F}]", false);
    let (mut total, mut foreign) = (0, 0);
    for c in prompt.chars() {
        let mut buffer = [0; 4];
        let bytes = c.encode_utf8(&mut buffer).as_bytes();
        if letters.is_match(bytes).unwrap_or(false) {
            total += 1;
            foreign += i32::from(!latin.is_match(bytes).unwrap_or(false));
        }
    }
    total != 0 && f64::from(foreign) / f64::from(total) > 0.3
}

/// A prompt ready to pass to a media service.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EnglishPrompt {
    pub prompt: String,
    pub translated: bool,
}

/// Translate only when needed. A missing or failed translator returns no prompt.
pub fn english_prompt_via(
    prompt: &str,
    translate: impl FnOnce(&str) -> Option<EnglishPrompt>,
) -> Option<EnglishPrompt> {
    if non_english_prompt(prompt) {
        translate(prompt)
    } else {
        Some(EnglishPrompt { prompt: prompt.into(), translated: false })
    }
}

pub(crate) fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Str(text) => text.clone(),
        Value::Num(_) => match value.as_f64() {
            Some(f64::INFINITY) => "Infinity".into(),
            Some(f64::NEG_INFINITY) => "-Infinity".into(),
            Some(number) => Value::number(number).write(),
            None => "NaN".into(),
        },
        Value::Arr(items) => items.iter().map(nullish_string).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
        _ => value.write(),
    }
}

pub(crate) fn nullish_string(value: &Value) -> String {
    if matches!(value, Value::Null) { String::new() } else { js_string(value) }
}

/// Normalize a language name or code for ACE-Step.
pub fn music_language(value: &Value) -> String {
    const LANGUAGES: &str = "ar az bg bn ca cs da de el en es fa fi fr he hi hr ht hu id is it ja ko la lt ms ne nl no pa pl pt ro ru sa sk sr sv sw ta te th tl tr uk ur vi yue zh";
    let value = nullish_string(value);
    let text = js::trim(&value).to_lowercase();
    let filtered;
    let code = match text.as_str() {
        "hebrew" | "iw" => "he",
        "english" => "en",
        "arabic" => "ar",
        "spanish" => "es",
        "french" => "fr",
        "german" => "de",
        "russian" => "ru",
        "japanese" => "ja",
        "korean" => "ko",
        "chinese" => "zh",
        "cantonese" => "yue",
        "italian" => "it",
        "portuguese" => "pt",
        _ => {
            let non_latin = js::pattern(r"[^a-z]", false);
            filtered = js::head(&text, 3)
                .chars()
                .filter(|c| !non_latin.is_match(c.encode_utf8(&mut [0; 4]).as_bytes()).unwrap_or(false))
                .collect::<String>();
            &filtered
        }
    };
    for candidate in [code, js::head(code, 2)] {
        if LANGUAGES.split_ascii_whitespace().any(|language| language == candidate) {
            return candidate.into();
        }
    }
    "en".into()
}

/// Normalize a musical key for ACE-Step.
pub fn music_key(value: &Value) -> Option<String> {
    let value = nullish_string(value);
    let space = r"[\t-\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";
    let pattern = js::pattern(
        &format!(r"^{space}*([A-Ga-g]){space}*([#b♯♭]?){space}*(maj(?:or)?|min(?:or)?|m)?{space}*$"),
        false,
    );
    let mut captures = pattern.new_captures().ok()?;
    if !pattern.captures(value.as_bytes(), &mut captures).ok()? {
        return None;
    }
    use grep_matcher::Captures;
    let group = |n| captures.get(n).map_or("", |m| &value[m.start()..m.end()]);
    let accidental = match group(2) { "♯" => "#", "♭" => "b", other => other };
    let root = format!("{}{accidental}", group(1).to_ascii_uppercase());
    if matches!(root.as_str(), "E#" | "B#" | "Fb" | "Cb") {
        return None;
    }
    let mode = group(3);
    let mode = if matches(r"^m(in)?", false, mode) && !matches(r"^maj", false, mode) {
        "minor"
    } else {
        "major"
    };
    Some(format!("{root} {mode}"))
}

pub(crate) fn object(entries: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

pub(crate) fn output(text: impl Into<String>) -> Value {
    object([("output", Value::text(text))])
}

pub(crate) fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

pub(crate) fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Num(_) => value.as_f64().is_some_and(|value| value != 0.0 && !value.is_nan()),
        Value::Str(value) => !value.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

fn spec(json: &str) -> Value {
    Value::parse(json).expect("tool specification is valid JSON")
}

/// Ordered tool descriptors and system prompt notes.
#[derive(Debug, Default)]
pub struct MediaTools {
    pub tools: Vec<Value>,
    pub notes: Vec<String>,
}

/// Capabilities and configuration read when building the tool list or running a tool.
#[derive(Default)]
pub struct MediaConfig<'a> {
    pub image: Option<&'a str>,
    pub video_model: Option<&'a str>,
    pub parts: Option<&'a Value>,
    pub ensure_image: bool,
    pub video: bool,
    pub comfy_graph: bool,
    pub look: bool,
}

impl MediaConfig<'_> {
    fn on(&self, part: &str) -> bool {
        self.parts.and_then(|parts| parts.get(part)) != Some(&Value::Bool(false))
    }
}

/// An entry returned from the model registry.
pub struct Model {
    pub provider_model_id: String,
    pub generate_image: bool,
    pub local: bool,
    pub comfy: bool,
}

/// Factories and decorators owned by the neighboring tool modules.
pub trait ToolFactories {
    fn resolve(&self, id: &str) -> Result<Model, String>;
    fn edit_image(&self, active_image: &dyn Fn() -> Option<String>) -> Value;
    fn editor(&self, path: &str) -> Option<Value>;
    fn flows(&self, notes: &mut Vec<String>) -> Vec<Value>;
    fn guard(&self, tools: &mut [Value], local: &dyn Fn(&str) -> bool);
    fn pbr(&self, comfy: bool, checkpoint: &dyn Fn() -> Option<String>, generate: Option<&Value>) -> Vec<Value>;
}

fn usable(image: Option<&str>, resolve: impl FnOnce(&str) -> Result<Model, String>) -> bool {
    image.is_some_and(|id| {
        !id.is_empty()
            && !matches(r"(?i-u:(^|[-_./ ])mlx([-_./ ]|$))", false, id)
            && !image_support_file(id)
            && resolve(id).is_ok_and(|model| model.generate_image)
    })
}

/// Register chat media tools, applying the heavy-tool guards in their original order.
pub fn media_tools(config: &MediaConfig<'_>, deps: &impl ToolFactories) -> MediaTools {
    let MediaTools { mut tools, mut notes } = MediaTools::default();
    let active = config.image;
    let usable = || usable(active, |id| deps.resolve(id));
    if config.on("images") && (usable() || config.ensure_image) {
        notes.push(if usable() {
            format!("generate_image uses the user's active image model ({}). Write the prompt in English.", active.unwrap_or_default())
        } else {
            IMAGE_FALLBACK_NOTE.into()
        });
        notes.push(IMAGE_NOTE.into());
        tools.push(spec(GENERATE_IMAGE_SPEC));
    }
    if config.on("images") {
        notes.push(EDIT_NOTE.into());
        tools.push(deps.edit_image(&|| active.filter(|_| usable()).map(str::to_owned)));
        for (file, note) in EDITORS {
            if let Some(tool) = deps.editor(file) {
                tools.push(tool);
                notes.push((*note).into());
            }
        }
    }
    if config.video {
        if config.on("video") {
            notes.push(VIDEO_NOTE.into());
            tools.push(spec(GENERATE_VIDEO_SPEC));
        } else {
            notes.push(VIDEO_OFF_NOTE.into());
        }
    }
    tools.extend(deps.flows(&mut notes));
    deps.guard(&mut tools, &|name| {
        let model = match name {
            "generate_image" => config.image,
            "generate_video" => config.video_model,
            _ => None,
        };
        model.filter(|id| !id.is_empty())
            .is_none_or(|id| deps.resolve(id).map_or(true, |model| model.local))
    });
    let mut textures = deps.pbr(
        config.comfy_graph && config.on("nodes") && config.on("images"),
        &|| {
            let model = deps.resolve(config.image.filter(|id| !id.is_empty())?).ok()?;
            model.comfy.then_some(model.provider_model_id)
        },
        tools.iter().find(|tool| field(field(tool, "spec"), "name").as_str() == Some("generate_image")),
    );
    if !textures.is_empty() {
        notes.push(PBR_NOTE.into());
    }
    deps.guard(&mut textures, &|_| true);
    tools.extend(textures);
    tools.extend(look_tools(config.look, &mut notes));
    MediaTools { tools, notes }
}

/// Register the appearance tool when a look service is present.
pub fn look_tools(enabled: bool, notes: &mut Vec<String>) -> Vec<Value> {
    if !enabled {
        return Vec::new();
    }
    notes.push(LOOK_NOTE.into());
    vec![spec(CHANGE_LOOK_SPEC)]
}

/// An output from an image or video provider.
pub struct MediaFile {
    pub data: Vec<u8>,
    pub mime_type: String,
    pub meta: Option<Value>,
}

/// Model availability and any message explaining a pending download.
#[derive(Default)]
pub struct ModelReady {
    pub model: Option<String>,
    pub message: Option<String>,
}

/// Provider parameters shared by image and video generation.
pub struct GenerationPrompt {
    pub prompt: String,
    pub negative_prompt: Option<String>,
    pub seed: u32,
}

/// Image generation parameters after JavaScript-style input coercion.
pub struct ImageRequest {
    pub provider_model_id: String,
    pub prompt: GenerationPrompt,
    pub width: f64,
    pub height: f64,
    pub steps: u32,
}

/// Video generation parameters after JavaScript-style input coercion.
pub struct VideoRequest {
    pub prompt: GenerationPrompt,
    pub seconds: f64,
}

/// Operations used by the image and video handlers. Adapters may carry cancellation and progress state.
pub trait MediaServices {
    fn active_image(&self) -> Option<String>;
    fn resolve(&self, id: &str) -> Result<Model, String>;
    fn ensure_image(&self) -> Result<ModelReady, String>;
    fn ensure_video(&self) -> Result<ModelReady, String>;
    fn translate(&self, prompt: &str) -> Option<EnglishPrompt>;
    fn seed(&self) -> u32;
    fn generate_image(&self, request: &ImageRequest) -> Result<Vec<MediaFile>, String>;
    fn generate_video(&self, path: &str, request: &VideoRequest) -> Result<MediaFile, String>;
    fn save(&self, file: MediaFile, source_model: &str) -> Result<String, String>;
}

fn asks_for_music(text: &str) -> bool {
    let text = text.replace('ſ', "s").replace('K', "k");
    let pictures = r"{B}(?:pictures?|images?|photos?|drawings?|illustrations?|logos?|covers?|artwork|wallpapers?|posters?){B}|תמונ|תצייר|לצייר|צייר|ציור|איור|לוגו|כריכה|עטיפה|פוסטר|טפט";
    if matches(pictures, true, &text) {
        return false;
    }
    if matches(r"{B}(?:songs?|music|melody|melodies|mp3|tracks?|beats?|tunes?|jingles?|lyrics|soundtrack){B}", true, &text) {
        return true;
    }
    // Check the two Hebrew lookarounds at candidate boundaries because the matcher has no lookaround.
    let hebrew = |c: char| ('א'..='ת').contains(&c);
    let words = js::pattern(
        r"^[והשבלכמ]{0,2}(?:שיר|שירים|שירה|שירי|מנגינה|מנגינות|מוזיקה|מוזיקת|אמפי[\t-\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]?3|אמפי)(?:[^א-ת]|$)",
        false,
    );
    let mut previous_hebrew = false;
    for (offset, ch) in text.char_indices() {
        if !previous_hebrew && hebrew(ch) && words.is_match(&text.as_bytes()[offset..]).unwrap_or(false) {
            return true;
        }
        previous_hebrew = hebrew(ch);
    }
    false
}

pub(crate) fn number(value: &Value, fallback: f64) -> f64 {
    match value {
        Value::Null => fallback,
        Value::Bool(value) => if *value { 1.0 } else { 0.0 },
        Value::Num(_) => value.as_f64().unwrap_or(f64::NAN),
        _ => {
            let text = js_string(value);
            let text = js::trim(&text);
            if text.is_empty() {
                return 0.0;
            }
            for (prefixes, radix) in [(["0x", "0X"], 16), (["0b", "0B"], 2), (["0o", "0O"], 8)] {
                if let Some(digits) = prefixes.iter().find_map(|prefix| text.strip_prefix(prefix)) {
                    if digits.is_empty() {
                        return f64::NAN;
                    }
                    return digits.chars().try_fold(0.0, |value, digit| {
                        Some(value * f64::from(radix) + f64::from(digit.to_digit(radix)?))
                    }).unwrap_or(f64::NAN);
                }
            }
            match text {
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                _ if text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'+' | b'-' | b'.' | b'e' | b'E')) =>
                    text.parse().unwrap_or(f64::NAN),
                _ => f64::NAN,
            }
        }
    }
}

fn request(input: &Value, en: &EnglishPrompt, deps: &impl MediaServices) -> GenerationPrompt {
    let negative_prompt = field(input, "negative_prompt").as_str().map(|negative| {
        english_prompt_via(negative, |p| deps.translate(p)).map_or_else(|| negative.into(), |en| en.prompt)
    });
    GenerationPrompt { prompt: en.prompt.clone(), negative_prompt, seed: deps.seed() }
}

fn waiting_error(error: String) -> String {
    if matches(r"(?i-u:getting ready|still downloading)", false, &error) {
        format!("{error} {WAIT_NOTE}")
    } else {
        error
    }
}

fn translated_note(en: &EnglishPrompt, medium: &str) -> String {
    if en.translated {
        format!(" The prompt was translated to English and is shown under the {medium}: \"{}\".", en.prompt)
    } else {
        String::new()
    }
}

/// Run generate_image and save the provider's files in result order.
pub fn generate_image(input: &Value, last_user: &str, deps: &impl MediaServices) -> Result<Value, String> {
    if asks_for_music(last_user) {
        return Ok(output(MUSIC_REFUSAL));
    }
    let Some(en) = english_prompt_via(&nullish_string(field(input, "prompt")), |p| deps.translate(p)) else {
        return Ok(output(IMAGE_TRANSLATE));
    };
    let active = deps.active_image();
    let mut switched = String::new();
    let image = if usable(active.as_deref(), |id| deps.resolve(id)) {
        active.unwrap_or_default()
    } else {
        let ready = deps.ensure_image()?;
        let before = active.as_deref().filter(|id| !id.is_empty());
        let why = before.map_or_else(String::new, |id| {
            let mlx = if matches(r"(?i-u:mlx)", false, id) { " (it is an Apple MLX build, for Macs only)" } else { "" };
            format!("The user's image model {id} does not run on this computer{mlx}. ")
        });
        let Some(model) = ready.model.filter(|id| !id.is_empty()) else {
            let message = ready.message.as_deref().unwrap_or("No image model is available. Ask the user to pick one under Models → Images.");
            return Ok(output(format!("{why}{message} {WAIT_NOTE}")));
        };
        if before.is_some() {
            switched = format!(" {why}KesherAI switched to {model}, which runs here; tell the user, and that they can change it under Models → Images.");
        }
        model
    };
    let model = deps.resolve(&image)?;
    let request = ImageRequest {
        provider_model_id: model.provider_model_id,
        prompt: request(input, &en, deps),
        width: number(field(input, "width"), 1024.0),
        height: number(field(input, "height"), 1024.0),
        steps: 0,
    };
    let files = deps.generate_image(&request).map_err(waiting_error)?;
    let ids = files.into_iter().map(|file| deps.save(file, &image)).collect::<Result<Vec<_>, _>>()?;
    let text = format!("Generated {} image(s); the user can see them (ids: {}).{switched}{}", ids.len(), ids.join(", "), translated_note(&en, "picture"));
    Ok(object([
        ("output", Value::text(text)),
        ("assetIds", Value::Arr(ids.into_iter().map(Value::text).collect())),
        ("promptUsed", Value::text(en.prompt)),
    ]))
}

/// Run generate_video and save the clip.
pub fn generate_video(input: &Value, deps: &impl MediaServices) -> Result<Value, String> {
    let Some(en) = english_prompt_via(&nullish_string(field(input, "prompt")), |p| deps.translate(p)) else {
        return Ok(output(VIDEO_TRANSLATE));
    };
    let ready = deps.ensure_video()?;
    let Some(path) = ready.model.filter(|path| !path.is_empty()) else {
        return Ok(output(format!("{} {WAIT_NOTE}", ready.message.as_deref().unwrap_or("No video model is available."))));
    };
    let request = VideoRequest {
        prompt: request(input, &en, deps),
        seconds: number(field(input, "seconds"), 2.0),
    };
    let file = deps.generate_video(&path, &request).map_err(waiting_error)?;
    let id = deps.save(file, "sdcpp-video")?;
    Ok(object([
        ("output", Value::text(format!("Generated a video; the user can watch it.{}", translated_note(&en, "video")))),
        ("videoIds", Value::Arr(vec![Value::text(id)])),
        ("promptUsed", Value::text(en.prompt)),
    ]))
}

/// The pictures found for a named appearance, with their asset references and credits.
#[derive(Default)]
pub struct StylePictures {
    pub background: Option<Value>,
    pub icons: Option<Value>,
    pub credits: Vec<String>,
}

/// Appearance state, validation, and picture lookup supplied by their owning services.
pub trait LookServices {
    fn undo(&mut self) -> Result<bool, String>;
    fn get(&self) -> Value;
    fn set(&mut self, appearance: Value) -> Result<(), String>;
    fn clean(&self, candidate: &Value) -> Value;
    fn pictures(&self, style: &str, background: bool, icon_pages: &[&str]) -> Result<StylePictures, String>;
}

fn entries(value: &Value) -> Vec<(String, Value)> {
    match value {
        Value::Obj(fields) => fields.clone(),
        Value::Arr(items) => items.iter().cloned().enumerate().map(|(i, value)| (i.to_string(), value)).collect(),
        _ => Vec::new(),
    }
}

fn insert(fields: &mut Vec<(String, Value)>, key: String, value: Value) {
    if let Some((_, old)) = fields.iter_mut().find(|(name, _)| *name == key) {
        *old = value;
    } else {
        fields.push((key, value));
    }
}

fn merge(left: &Value, right: &Value) -> Vec<(String, Value)> {
    let mut fields = entries(left);
    for (key, value) in entries(right) {
        insert(&mut fields, key, value);
    }
    fields
}

pub(crate) fn replace_all(text: &str, pattern: &str, replacement: &str) -> String {
    let pattern = js::pattern(pattern, false);
    let mut result = String::new();
    let mut end = 0;
    pattern.find_iter(text.as_bytes(), |m| {
        result.push_str(&text[end..m.start()]);
        result.push_str(replacement);
        end = m.end();
        true
    }).expect("fixed regex is infallible");
    result.push_str(&text[end..]);
    result
}

/// Run change_look, preserving the cleaner's property order and merging the current appearance.
pub fn change_look(input: &Value, deps: &mut impl LookServices) -> Result<Value, String> {
    if field(input, "undo") == &Value::Bool(true) {
        return Ok(output(if deps.undo()? { "Went back to the previous look." } else { "There is nothing to undo." }));
    }
    if field(input, "reset") == &Value::Bool(true) {
        deps.set(object([]))?;
        return Ok(output("Back to the default look."));
    }
    let background = truthy(field(input, "background"));
    let icons = truthy(field(input, "icons"));
    let name = if !background && !icons { field(input, "name").as_str().unwrap_or("") } else { "" };
    let named = replace_all(name, r"[-_]+", " ");
    let named = replace_all(&named, r"(?i-u:{B}(style|theme|look|inspired|design){B})", "");
    let style = js::head(js::trim(field(input, "style").as_str().unwrap_or(&named)), 80);
    let want = field(input, "pictures").as_str().unwrap_or("both");
    let mut candidate = entries(input);
    let mut credits = Vec::new();
    let mut found = String::new();
    if !style.is_empty() && want != "none" {
        const ICON_PAGES: &[&str] = &["#/images", "#/pages", "#/knowledge", "#/models", "#/day", "#/memory"];
        let pages = if want != "background" && !icons { ICON_PAGES } else { &[] };
        match deps.pictures(style, want != "icons" && !background, pages) {
            Ok(pictures) => {
                if pictures.background.is_none() && pictures.icons.is_none() {
                    found = format!(" Found no pictures of \"{style}\" on the web; use emoji icons and a gradient background that fit instead (call again with icons and background).");
                }
                if let Some(background) = pictures.background {
                    insert(&mut candidate, "background".into(), background);
                }
                if let Some(icons) = pictures.icons {
                    insert(&mut candidate, "icons".into(), icons);
                }
                credits = pictures.credits;
            }
            Err(error) => found = format!(" Could not search for pictures ({error}); use emoji icons and a gradient instead."),
        }
    }
    let change = deps.clean(&Value::Obj(candidate));
    let keys = entries(&change).into_iter().map(|(key, _)| key).collect::<Vec<_>>();
    if keys.is_empty() {
        return Ok(output(format!("Nothing valid to change. Colours must be #rrggbb; fonts and groups must be from the lists.{found}")));
    }
    let current = deps.get();
    let mut next = if truthy(field(&change, "preset")) {
        entries(&change)
    } else {
        let mut next = merge(&current, &change);
        let colors = merge(field(&current, "colors"), field(&change, "colors"));
        insert(&mut next, "colors".into(), Value::Obj(colors));
        if truthy(field(&change, "icons")) {
            let icons = merge(field(&current, "icons"), field(&change, "icons"));
            insert(&mut next, "icons".into(), Value::Obj(icons));
        }
        next
    };
    next.retain(|(key, value)| key != "colors" || !entries(value).is_empty());
    deps.set(Value::Obj(next))?;
    let credits = if credits.is_empty() { String::new() } else { format!(" Pictures: {}.", credits.join("; ")) };
    Ok(output(format!("Changed the look: {}.{credits}{found}", keys.join(", "))))
}

const GENERATE_IMAGE_SPEC: &str = r###"{
  "risk": "safe",
  "spec": {
    "name": "generate_image",
    "description": "Generate an image (a picture, photo, illustration) from a text prompt. The image is shown to the user. If no image model is ready yet, one is downloaded and the result says how long to wait. Never for a graph of a function, a chart of numbers or a diagram: write a ```graph, ```chart or ```mermaid block in the answer instead (the app draws it, interactive).",
    "inputSchema": {
      "type": "object",
      "properties": {
        "prompt": {
          "type": "string",
          "description": "Detailed description of the image, in English."
        },
        "negative_prompt": {
          "type": "string"
        },
        "width": {
          "type": "integer",
          "description": "Default 1024."
        },
        "height": {
          "type": "integer",
          "description": "Default 1024."
        }
      },
      "required": [
        "prompt"
      ]
    }
  }
}"###;

const GENERATE_VIDEO_SPEC: &str = r###"{
  "risk": "safe",
  "spec": {
    "name": "generate_video",
    "description": "Generate a short video clip (1–5 seconds) from a text description. The video is shown to the user. Slow (minutes). If no video model is ready, one is downloaded and the result says so.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "prompt": {
          "type": "string",
          "description": "Detailed description of the scene and the motion, in English."
        },
        "negative_prompt": {
          "type": "string"
        },
        "seconds": {
          "type": "number",
          "description": "Length, 1–5 (default 2)."
        }
      },
      "required": [
        "prompt"
      ]
    }
  }
}"###;

const CHANGE_LOOK_SPEC: &str = r###"{
  "risk": "safe",
  "spec": {
    "name": "change_look",
    "description": "Change how the KesherAI app looks. Every field is optional; what is not given stays as it is. The page updates at once.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "preset": {
          "type": "string",
          "enum": [
            "graphite",
            "midnight",
            "paper",
            "forest",
            "sunset",
            "fulldark",
            "contrast"
          ],
          "description": "Start from a ready-made look (graphite is the default; paper is light). Clears the user's own colours."
        },
        "colors": {
          "type": "object",
          "description": "Colours as #rrggbb. bg: page; panel: cards; panel-2: fields and menus; raised: hover; text; muted: secondary text; accent: buttons and what is selected. Keep text readable on bg.",
          "properties": {
            "bg": {
              "type": "string"
            },
            "panel": {
              "type": "string"
            },
            "panel-2": {
              "type": "string"
            },
            "raised": {
              "type": "string"
            },
            "text": {
              "type": "string"
            },
            "muted": {
              "type": "string"
            },
            "accent": {
              "type": "string"
            }
          }
        },
        "font": {
          "type": "string",
          "description": "One of: heebo, rubik, assistant, varela-round, secular-one, inter (no Hebrew letters), system."
        },
        "fontSize": {
          "type": "number",
          "description": "Text size in px, 12–20 (default 15)."
        },
        "radius": {
          "type": "number",
          "description": "Corner roundness in px, 0 (square) – 28 (very round); default 16."
        },
        "density": {
          "type": "string",
          "enum": [
            "compact",
            "normal",
            "roomy"
          ]
        },
        "background": {
          "type": "object",
          "description": "{ kind: 'plain' }, { kind: 'gradient', from: '#rrggbb', to: '#rrggbb', angle: 0–360 }, or a picture: { kind: 'image', assetId: '<id of a picture made in this chat>', dim: 0–90 (how much the page colour covers it, default 55) }. For a picture background, make the picture first (generate_image, wide), then use its id."
        },
        "navOrder": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "create",
              "work",
              "assistant",
              "system"
            ]
          },
          "description": "The tool groups top to bottom (create, work, assistant, system)."
        },
        "navHide": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "create",
              "work",
              "assistant",
              "system"
            ]
          },
          "description": "Tool groups to hide from the menus."
        },
        "motion": {
          "type": "string",
          "enum": [
            "none",
            "subtle",
            "lively"
          ],
          "description": "How much moves: lively adds a slowly moving background, cards that lift and page transitions."
        },
        "icons": {
          "type": "object",
          "description": "Icons for tools, by page: { \"#/images\": { \"emoji\": \"🏴‍☠️\" } } or { \"assetId\": \"<id of a picture made in this chat>\" }. Pages: #/images, #/pages, #/knowledge, #/models, #/settings, #/nodes, #/unreal, #/unity, #/day, #/compare, #/pipelines, #/personas, #/memory."
        },
        "css": {
          "type": "string",
          "description": "Extra CSS for looks (replaces the previous extra CSS): rules, @media and @keyframes; no @import, no outside addresses (pictures only as url(\"/api/assets/<id>\")), no position: fixed. Classes: .card, .sidebar, .appbar, .page, .home, .greeting, .composer, .app-tile, .phone-tabs, button.primary. Keep it short."
        },
        "style": {
          "type": "string",
          "description": "A style the user named, in English (\"One Piece\", \"Studio Ghibli\", \"cyberpunk city\"): finds pictures of it on the web (a wallpaper for the background, icons for the tools), unless background or icons are given too."
        },
        "pictures": {
          "type": "string",
          "enum": [
            "both",
            "background",
            "icons",
            "none"
          ],
          "description": "With style: which pictures to look for (default both)."
        },
        "name": {
          "type": "string",
          "description": "A name for the look."
        },
        "homeOrder": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "ideas",
              "recent",
              "pins"
            ]
          },
          "description": "The start screen under the message box, top to bottom: ideas, recent chats, pinned tools."
        },
        "homeShow": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "ideas",
              "recent",
              "pins"
            ]
          },
          "description": "Start-screen parts to add (recent chats and pinned tools are off by default)."
        },
        "homeHide": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "ideas",
              "recent",
              "pins"
            ]
          },
          "description": "Start-screen parts to hide."
        },
        "tabsOrder": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "chats",
              "new",
              "tools",
              "settings"
            ]
          },
          "description": "The phone's bottom bar, start to end."
        },
        "agentBar": {
          "type": "boolean",
          "description": "The green bar at the bottom while an agent works on the PC itself (off by default)."
        },
        "reset": {
          "type": "boolean",
          "description": "Back to the default look."
        },
        "undo": {
          "type": "boolean",
          "description": "Go back one step."
        }
      }
    }
  }
}"###;

pub(crate) const WAIT_NOTE: &str = r###"Tell the user the image model is downloading and that they can follow it in the downloads circle, then stop. Do not try to make the image another way (no torch/diffusers installs, no drawing code)."###;

const IMAGE_FALLBACK_NOTE: &str = r###"generate_image makes pictures with KesherAI's built-in image engine; if no image model is ready it downloads one that fits this computer and says so. Write the prompt in English."###;

const IMAGE_NOTE: &str = r###"For every request for a picture, photo, drawing, illustration or image, call generate_image. Never make images another way: do not install torch, diffusers or Stable Diffusion, and do not draw with turtle, PIL, matplotlib or SVG code, unless the user explicitly asks for code. If generate_image says the model is still downloading, tell the user that and stop."###;

const EDIT_NOTE: &str = r###"edit_image changes a picture already made or attached (crop, rotate, resize, repaint an area) and saves a new version; use it instead of generate_image when the user wants the same picture changed."###;

const VIDEO_OFF_NOTE: &str = r###"Making videos is switched off (Settings → Parts → Video). If the user asks for a video, tell them it can be switched on there (it downloads the video model, about 7 GB)."###;

const VIDEO_NOTE: &str = r###"generate_video makes a short video clip (about 2 seconds) from an English description with the built-in video engine; it takes a few minutes. If the model is still downloading, tell the user and stop."###;

const LOOK_NOTE: &str = r###"change_look changes how KesherAI itself looks (colours, font, text size, corners, spacing, background, icons, motion and the order of the tool groups) when the user asks for it. When the user names a style (a series, a film, a game, a place: "like One Piece"), ALWAYS pass style with its name in English — change_look then finds real pictures of it on the web by itself (a wallpaper as the background, icons for the tools) — and in the same call give colours, font and motion that feel like it. Pass only what should change; undo: true goes back one step. After it, tell the user in one line what changed (and the picture credits it gives) and that they can say "undo" or open Settings → Appearance."###;

const MUSIC_REFUSAL: &str = r###"Not generated: the user asked for music; use make_music. If make_music is not available, tell the user that music cannot be made right now (ComfyUI or its music model is missing) and offer to install it; do not draw instead."###;

const IMAGE_TRANSLATE: &str = r###"Not generated: the prompt is not in English, and image models only understand English. Translate the user's request into a detailed English prompt (keep every subject, style and detail) and call generate_image again. Do not mention this step to the user."###;

const VIDEO_TRANSLATE: &str = r###"Not generated: the prompt is not in English, and video models only understand English. Translate the user's request into a detailed English prompt and call the tool again. Do not mention this step to the user."###;

const EDITORS: &[(&str, &str)] = &[
    ("ui/texture-denoise.js", r###"texture_denoise cleans noise from a material texture (map = albedo, normal, roughness, height, ao or packed), seam-safe so the tile still repeats, and saves a new picture; the user can do the same in the picture editor's denoise panel (Texture mode)."###),
    ("ui/layer-styles.js", r###"style_image adds a drop shadow, inner shadow, outer glow, stroke, colour overlay or bevel to a picture's transparent shape (a cut-out, a logo, a sprite) and saves a new picture, a little larger for the shadow; the user can do the same, non-destructively, in the picture editor's Layer styles (fx) panel."###),
    ("ui/retouch.js", r###"heal_image removes small blemishes at given pixel positions (spots: x, y, radius) by blending in a nearby matching texture, and saves a new picture; the user can do the same with the picture editor's Spot healing tool (J)."###),
    ("ui/liquify.js", r###"liquify_image reshapes a picture with strokes (mode push / bloat / pucker / twirl at x, y with a radius, push also toX, toY) and saves a new picture; the user can do the same with the picture editor's Liquify tool."###),
    ("ui/export-presets.js", r###"export_image writes a picture at preset sizes (square-1080, story-1080x1920, share-1200x630, web-1600, icon-512 and more; call it with no presets to list them) as new pictures; the user can do the same with the picture editor's Export sizes."###),
    ("ui/refine.js", r###"refine_edge cleans the soft or jagged edge of a cut-out picture with transparency (radius, detail, shift, contrast, decontaminate; optionally only where a brush stroke passed) and saves a new picture; the user can do the same in the picture editor (Layer > Refine edge)."###),
    ("ui/layer-effects.js", r###"effect_image sharpens (unsharp), adds a vignette, film grain, a lens blur or a tilt-shift (miniature) look to a whole picture and saves a new version; the user can do the same, live and with a mask, as effect layers in the picture editor's Layers tab."###),
];

const PBR_NOTE: &str = r###"For a texture or material ("tileable wall texture", "טקסטורת קיר שחוזרת", wood floor, rusty metal, PBR) call make_pbr_texture, not generate_image: it makes a seamless albedo and its normal, roughness, AO and height maps. To put it on the object selected in Unity, call unity_create_pbr_material next with the albedo, normal, roughness and ao ids it returns and apply_to ["selection"]. For a 2D game or UI sprite (an icon, a button, a character on a clear background) call make_ui_sprite, then unity_import_sprite with its picture id when the user wants it in Unity."###;
