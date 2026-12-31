//! Fab browser tools and PBR texture tools with injected services.

use grep_matcher::Matcher;
use kesher_base::{js, json::{Value, as_javascript}};
use std::borrow::Cow;

/// The map names in the order used by the chat's buttons.
pub const SET_MAPS: [&str; 5] = ["albedo", "normal", "roughness", "ao", "height"];

/// The Fab system-prompt line.
pub const FAB_NOTE: &str = "Fab (Epic's asset store): fab_search searches it inside KesherAI's own browser pane, where the user is signed in to Fab; fab_open shows a listing there beside the chat. Compare a few and say why each fits. Never click Add to library, Add to cart, Buy or Checkout and never claim anything: the user clicks Fab's button themselves. Once in their library, Unreal adds it to a project from Window → Fab.";

/// The texture system-prompt line.
pub const PBR_NOTE: &str = "For a texture or material (\"tileable wall texture\", \"טקסטורת קיר שחוזרת\", wood floor, rusty metal, PBR) call make_pbr_texture, not generate_image: it makes a seamless albedo and its normal, roughness, AO and height maps. To put it on the object selected in Unity, call unity_create_pbr_material next with the albedo, normal, roughness and ao ids it returns and apply_to [\"selection\"]. For a 2D game or UI sprite (an icon, a button, a character on a clear background) call make_ui_sprite, then unity_import_sprite with its picture id when the user wants it in Unity.";

const LISTINGS: &str = "https://www.fab.com/listings/";

fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

fn js_string(value: Option<&Value>, missing: &str) -> String {
    match value {
        None => missing.into(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(items)) => items.iter().map(|v| js_string(non_null(Some(v)), "")).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Num(n)) => n.parse().map_or_else(|_| n.clone(), number_text),
        Some(v) => v.write(),
    }
}

fn number_text(n: f64) -> String {
    if n == f64::INFINITY {
        "Infinity".into()
    } else if n == f64::NEG_INFINITY {
        "-Infinity".into()
    } else {
        Value::number(n).write()
    }
}

fn non_null(value: Option<&Value>) -> Option<&Value> {
    value.filter(|v| **v != Value::Null)
}

fn number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Num(n)) => n.parse().unwrap_or(f64::NAN),
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Null) => 0.0,
        Some(Value::Str(_) | Value::Arr(_)) => {
            let text = js_string(value, "");
            let text = js::trim(&text);
            if text.is_empty() {
                return 0.0;
            }
            for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
                if let Some(digits) = text.to_ascii_lowercase().strip_prefix(prefix) {
                    return u64::from_str_radix(digits, radix).map_or(f64::NAN, |n| n as f64);
                }
            }
            match text {
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                s if s.bytes().any(|byte| byte.is_ascii_alphabetic() && !matches!(byte, b'e' | b'E')) => f64::NAN,
                s => s.parse().unwrap_or(f64::NAN),
            }
        }
        _ => f64::NAN,
    }
}

fn count(input: &Value, default: f64, max: f64) -> usize {
    let value = number(input.get("count"));
    let value = if value == 0.0 || value.is_nan() { default } else { value };
    value.round().clamp(1.0, max) as usize
}

fn input_text(input: &Value, field: &str) -> String {
    js_string(non_null(input.get(field)), "")
}

fn head(text: &str, length: usize) -> String {
    // The JSON library represents a lone surrogate with U+FFFD. URLSearchParams also uses U+FFFD here.
    String::from_utf16_lossy(&text.encode_utf16().take(length).collect::<Vec<_>>())
}

fn form_encode(text: &str) -> String {
    use std::fmt::Write;
    let mut output = String::new();
    for byte in text.bytes() {
        match byte {
            b' ' => output.push('+'),
            b'*' | b'-' | b'.' | b'_' => output.push(char::from(byte)),
            b if b.is_ascii_alphanumeric() => output.push(char::from(b)),
            b => write!(output, "%{b:02X}").expect("writing to a String"),
        }
    }
    output
}

fn matches(source: &str, any_case: bool, text: &str) -> bool {
    js::pattern(source, any_case).is_match(text.as_bytes()).unwrap_or(false)
}

fn valid_uid(uid: &str) -> bool {
    matches(r"^(?-u:[\w-]){4,80}$", false, uid)
}

/// Builds Fab's browser search path with its supported parameters in order.
pub fn fab_search_path(input: &Value) -> String {
    let mut params = Vec::new();
    let query = head(js::trim(&input_text(input, "query")), 120);
    if !query.is_empty() {
        params.push(format!("q={}", form_encode(&query)));
    }
    if input.get("free").is_some_and(as_javascript) {
        params.push("is_free=1".into());
    }
    for (key, parameter) in [("engine", "channels"), ("type", "listing_types")] {
        let slug = input_text(input, key).to_lowercase();
        let slug = js::trim(&slug);
        if matches("^[a-z0-9-]{1,40}$", false, slug) {
            params.push(format!("{parameter}={slug}"));
        }
    }
    let sort = match input_text(input, "sort").as_str() {
        "constructor" => Cow::Borrowed("function Object() { [native code] }"),
        "__proto__" => Cow::Borrowed("[object Object]"),
        method @ ("toString" | "toLocaleString" | "valueOf" | "hasOwnProperty" | "isPrototypeOf" | "propertyIsEnumerable" | "__defineGetter__" | "__defineSetter__" | "__lookupGetter__" | "__lookupSetter__") => {
            Cow::Owned(format!("function {method}() {{ [native code] }}"))
        }
        other => Cow::Borrowed(match other {
            "rating" => "-ratings.averageRating",
            "newest" => "-firstPublishedAt",
            "price" => "price",
            _ => "-relevance",
        }),
    };
    params.push(format!("sort_by={}", form_encode(&sort)));
    params.push(format!("count={}", count(input, 12.0, 24.0)));
    format!("/i/listings/search?{}", params.join("&"))
}

fn text_member<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str().map(js::trim).filter(|s| !s.is_empty())
}

fn record_member<'a>(value: &'a Value, first: &str, second: &str) -> &'a Value {
    [first, second].iter().filter_map(|key| value.get(key)).find(|v| matches!(v, Value::Obj(_))).unwrap_or(&Value::Null)
}

// JavaScript toFixed chooses the larger magnitude on exact ties.
fn fixed(number: f64, digits: usize) -> String {
    if !number.is_finite() || number.abs() >= 1e21 {
        return number_text(number);
    }
    let scale = 10_f64.powi(digits as i32);
    let magnitude = number.abs();
    let binary = magnitude * 2_f64.powi(digits as i32 + 1);
    let negative = number < 0.0;
    let rounded = if binary % 2.0 == 1.0 {
        let rounded = (magnitude * scale).ceil() as u128;
        let scale = scale as u128;
        format!("{}.{:0digits$}", rounded / scale, rounded % scale)
    } else {
        format!("{magnitude:.digits$}")
    };
    if negative { format!("-{rounded}") } else { rounded }
}

fn listing(item: &Value) -> Option<Value> {
    let uid = text_member(item, "uid").or_else(|| text_member(item, "id"))?;
    let title = text_member(item, "title").or_else(|| text_member(item, "name"))?;
    if !valid_uid(uid) {
        return None;
    }
    let seller = record_member(item, "user", "seller");
    let price = record_member(item, "startingPrice", "price");
    let amount = price.get("price").and_then(Value::as_f64).or_else(|| price.get("amount").and_then(Value::as_f64));
    let free = item.get("isFree") == Some(&Value::Bool(true)) || amount == Some(0.0);
    let ratings = record_member(item, "ratings", "rating");
    let mut fields = vec![("uid".into(), Value::text(uid)), ("title".into(), Value::text(head(title, 160)))];
    if let Some(seller) = text_member(seller, "sellerName").or_else(|| text_member(seller, "name")) {
        fields.push(("seller".into(), Value::text(head(seller, 80))));
    }
    if let Some(amount) = amount.filter(|_| !free) {
        let price = format!("{} {}", number_text(amount), text_member(price, "currencyCode").unwrap_or(""));
        fields.push(("price".into(), Value::text(js::trim(&price))));
    }
    fields.push(("free".into(), Value::Bool(free)));
    if let Some(avg) = ratings.get("averageRating").and_then(Value::as_f64) {
        let mut rating = format!("{}★", fixed(avg, 1));
        if let Some(total) = ratings.get("total").and_then(Value::as_f64).filter(|n| *n != 0.0) {
            rating.push_str(&format!(" ({})", number_text(total)));
        }
        fields.push(("rating".into(), Value::text(rating)));
    }
    if let Some(kind) = text_member(item, "listingType") {
        fields.push(("type".into(), Value::text(head(kind, 40))));
    }
    fields.push(("url".into(), Value::text(format!("{LISTINGS}{uid}"))));
    Some(Value::Obj(fields))
}

/// Extracts short listings from the first non-null results, items or listings field.
pub fn fab_listings(input: &Value) -> Value {
    let list = ["results", "items", "listings"].iter().find_map(|key| non_null(input.get(key)));
    Value::Arr(match list {
        Some(Value::Arr(items)) => items.iter().filter_map(listing).collect(),
        _ => Vec::new(),
    })
}

/// Progress reported by the texture or sprite tool and its services.
pub type Progress<'a> = dyn FnMut(&str, u32, u32) + 'a;
type Run<'a> = dyn Fn(&Value, &mut Progress<'_>) -> Result<Value, String> + 'a;

/// A tool's public metadata and its implementation against supplied services.
pub struct Tool<'a> {
    pub metadata: Value,
    pub preview: Option<fn(&Value) -> String>,
    pub scope: Option<&'static str>,
    run: Box<Run<'a>>,
}

impl Tool<'_> {
    /// Runs this tool with JSON input and a progress callback.
    pub fn run(&self, input: &Value, progress: &mut Progress<'_>) -> Result<Value, String> {
        (self.run)(input, progress)
    }
}

fn output(text: impl Into<String>) -> Value {
    object([("output", Value::text(text))])
}

fn with_assets(text: impl Into<String>, ids: Vec<String>) -> Value {
    object([("output", Value::text(text)), ("assetIds", Value::Arr(ids.into_iter().map(Value::text).collect()))])
}

fn metadata(risk: &str, name: &str, description: impl Into<String>, schema: &str) -> Value {
    object([
        ("risk", Value::text(risk)),
        ("spec", object([
            ("name", Value::text(name)),
            ("description", Value::text(description)),
            ("inputSchema", Value::parse(schema).expect("a fixed JSON schema")),
        ])),
    ])
}

/// The browser pane services used by Fab.
pub trait FabBrowser {
    fn has_pane(&self) -> bool;
    fn call(&self, operation: &str, input: Value) -> Result<Value, String>;
}

fn search(browser: &dyn FabBrowser, input: &Value) -> Result<Value, String> {
    if !browser.has_pane() {
        return Ok(output("Fab needs KesherAI's own browser pane (the desktop app)."));
    }
    let reply = browser.call("fab-search", object([("path", Value::text(fab_search_path(input)))]))?;
    match reply.get("status").and_then(Value::as_f64) {
        Some(status @ (403.0 | 429.0)) => return Ok(output(format!("Fab did not answer the search ({status}). Open the Browser pane beside the chat, load fab.com once (and pass its check if it shows one), then try again."))),
        Some(200.0) => {}
        _ => return Ok(output(format!("Fab answered {}; its search may have changed.", js_string(reply.get("status"), "undefined")))),
    }
    let Value::Arr(list) = fab_listings(reply.get("json").unwrap_or(&Value::Null)) else { unreachable!() };
    if list.is_empty() {
        return Ok(output("Nothing found on Fab for that."));
    }
    let lines = list.iter().map(|listing| {
        let field = |key| listing.get(key).and_then(Value::as_str);
        let suffix = |key| field(key).map_or_else(String::new, |s| format!(" · {s}"));
        let price = if listing.get("free") == Some(&Value::Bool(true)) { "free" } else { field("price").unwrap_or("paid") };
        format!("{}{} · {price}{}{}\n  {} (uid {})", field("title").unwrap_or(""), suffix("seller"), suffix("rating"), suffix("type"), field("url").unwrap_or(""), field("uid").unwrap_or(""))
    }).collect::<Vec<_>>();
    Ok(output(lines.join("\n")))
}

fn open(browser: &dyn FabBrowser, input: &Value) -> Result<Value, String> {
    let uid = input_text(input, "uid");
    if !valid_uid(&uid) {
        return Err("A uid from fab_search.".into());
    }
    let page = browser.call("open", object([("url", Value::text(format!("{LISTINGS}{uid}")))]))?;
    let title = input_text(&page, "title");
    let text = head(&input_text(&page, "text"), 6000);
    Ok(output(format!("{title}\n\n{text}\n\n(Shown in the Browser pane. The user adds it to the library with Fab's own button.)")))
}

/// Builds the search and open tools for a Fab browser pane.
pub fn fab_tools(browser: &dyn FabBrowser) -> [Tool<'_>; 2] {
    [
        Tool {
            metadata: metadata("read", "fab_search", format!("Search Fab (Epic's store of assets for Unreal, Unity, UEFN) in KesherAI's browser pane: titles, sellers, prices, ratings and links. {FAB_NOTE}"),
                r#"{"type":"object","properties":{"query":{"type":"string"},"free":{"type":"boolean","description":"Only free assets."},"engine":{"type":"string","description":"unreal-engine, unity, uefn, blender…"},"type":{"type":"string","description":"3d-model, material, sound, animation, game-template, tool-and-plugin…"},"sort":{"type":"string","enum":["relevance","rating","newest","price"]},"count":{"type":"number","description":"1–24, default 12."}},"required":["query"]}"#),
            preview: None,
            scope: None,
            run: Box::new(move |input, _| search(browser, input)),
        },
        Tool {
            metadata: metadata("exec", "fab_open", "Show a Fab listing in KesherAI's browser pane beside the chat (by its uid from fab_search). Returns the page's text.",
                r#"{"type":"object","properties":{"uid":{"type":"string"}},"required":["uid"]}"#),
            preview: Some(|input| format!("Open the Fab listing {} in the browser pane", js_string(input.get("uid"), "undefined"))),
            scope: Some("site:fab.com"),
            run: Box::new(move |input, _| open(browser, input)),
        },
    ]
}

/// One picture file returned by ComfyUI.
pub struct PictureFile {
    pub data: Vec<u8>,
    pub mime_type: String,
    pub filename: String,
}

/// Arguments for the albedo graph.
pub struct AlbedoRequest<'a> {
    pub checkpoint: &'a str,
    pub prompt: &'a str,
    pub count: usize,
    pub tiling: bool,
}

/// Arguments for the upload and seam-fix graph.
pub struct SeamRequest<'a> {
    pub checkpoint: &'a str,
    pub prompt: &'a str,
    pub data: &'a [u8],
    pub width: u32,
    pub height: u32,
}

/// ComfyUI graph and state boundary. The runner builds the albedo and seam-fix graphs with fresh seeds.
pub trait PbrComfy {
    fn allowed(&self) -> bool;
    fn installed(&self) -> bool;
    fn nodes(&self) -> Result<Vec<String>, String>;
    fn checkpoints(&self) -> Result<Vec<String>, String>;
    fn albedo(&self, request: AlbedoRequest<'_>, progress: &mut Progress<'_>) -> Result<Vec<PictureFile>, String>;
    fn fix_seam(&self, request: SeamRequest<'_>, progress: &mut Progress<'_>) -> Result<Vec<PictureFile>, String>;
}

/// The decoded image and seam score supplied by the PBR image pipeline.
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub score: f64,
    pub pixels: Vec<u8>,
}

/// Image operations from the PBR flow, supplied independently of the chat tools.
pub trait PbrImages {
    fn read(&self, png: &[u8]) -> Option<Picture>;
    /// PNG maps in normal, roughness, AO and height order.
    fn derive_maps(&self, picture: &Picture) -> [Vec<u8>; 4];
}

/// The picture library operations used by the PBR tools.
pub trait PbrAssets {
    fn save_png(&self, data: &[u8], source: &str, meta: Value) -> Result<String, String>;
    fn get(&self, id: &str) -> Result<Option<Vec<u8>>, String>;
}

/// The configured image generator for sprite requests.
pub trait SpriteGenerator {
    fn generate(&self, input: Value, progress: &mut Progress<'_>) -> Result<Value, String>;
}

/// The configured background remover for sprite requests.
pub trait BackgroundRemover {
    fn ready(&self) -> bool;
    fn remove(&self, data: &[u8]) -> Result<Vec<u8>, String>;
}

/// Services needed when ComfyUI is configured for textures.
pub struct TextureServices<'a> {
    pub comfy: &'a dyn PbrComfy,
    pub images: &'a dyn PbrImages,
    pub active_checkpoint: Option<&'a dyn Fn() -> Option<String>>,
}

/// Services available to the texture and sprite tools in one chat.
pub struct PbrDeps<'a> {
    pub assets: &'a dyn PbrAssets,
    pub texture: Option<TextureServices<'a>>,
    pub generate: Option<&'a dyn SpriteGenerator>,
    pub remove_background: Option<&'a dyn BackgroundRemover>,
}

const CORE_NODES: [&str; 6] = ["CheckpointLoaderSimple", "CLIPTextEncode", "EmptyLatentImage", "KSampler", "VAEDecode", "SaveImage"];
const TILING_NODES: [&str; 2] = ["SeamlessTile", "CircularVAEDecode"];
const FIX_NODES: [&str; 7] = ["LoadImage", "ImageCrop", "ImageCompositeMasked", "SolidMask", "MaskComposite", "VAEEncodeForInpaint", "GrowMask"];
const SEAM_LIMIT: f64 = 1.6;

fn missing_nodes<'a>(have: &[String], need: &'a [&str]) -> Vec<&'a str> {
    need.iter().copied().filter(|name| !have.iter().any(|node| node == name)).collect()
}

fn pick_checkpoint<'a>(list: &'a [String], active: Option<&str>) -> Option<&'a str> {
    let excluded = js::pattern(r"ace[_-]?step|stable[_-]?audio|audio|music|wan2|hunyuan|trellis|ltx|cosmos|svd|video|(^|[\\/])(3d|chat|embedding|speech|music|video)[\\/]|vae|clip|t5|umt5|lora", true);
    let preferred = js::pattern("xl|flux|sd3", true);
    let pictures = list.iter().map(String::as_str).filter(|f| !excluded.is_match(f.as_bytes()).unwrap_or(false));
    pictures.clone().find(|f| Some(*f) == active.filter(|s| !s.is_empty()))
        .or_else(|| pictures.clone().find(|f| preferred.is_match(f.as_bytes()).unwrap_or(false)))
        .or_else(|| pictures.clone().next())
}

fn material_name(prompt: &str) -> String {
    let words = js::pattern(r"[\p{L}\p{N}]+", false);
    let skip = js::pattern("^(a|an|the|of|with|and|seamless|tileable|texture|pbr|material)$", true);
    let mut selected = Vec::new();
    let _ = words.find_iter(prompt.as_bytes(), |m| {
        let word = &prompt[m.start()..m.end()];
        if js::len(word) > 1 && !skip.is_match(word.as_bytes()).unwrap_or(false) {
            let mut chars = word.chars();
            let first = chars.next().expect("non-empty word");
            selected.push(if first.len_utf16() == 1 {
                format!("{}{}", first.to_uppercase(), chars.as_str().to_lowercase())
            } else {
                format!("{first}{}", chars.as_str().to_lowercase())
            });
        }
        selected.len() < 3
    });
    if selected.is_empty() { "Texture".into() } else { selected.join(" ") }
}

fn png_file(file: &PictureFile) -> bool {
    file.mime_type == "image/png" || matches(r"\.png$", true, &file.filename)
}

fn texture(services: &TextureServices<'_>, assets: &dyn PbrAssets, input: &Value, progress: &mut Progress<'_>) -> Result<Value, String> {
    let prompt = head(js::trim(&input_text(input, "prompt")), 1000);
    if prompt.is_empty() {
        return Ok(output("Give the texture's description (prompt)."));
    }
    let comfy = services.comfy;
    if !comfy.allowed() {
        return Ok(output("ComfyUI is turned off by the organisation's business mode, so textures cannot be made here."));
    }
    if !comfy.installed() {
        return Ok(output("ComfyUI is not installed. Tell the user to install it once on the Nodes page (Install ComfyUI), then ask again."));
    }
    progress("queued", 0, 0);
    let nodes = comfy.nodes()?;
    let lacking = missing_nodes(&nodes, &CORE_NODES);
    if !lacking.is_empty() {
        return Ok(output(format!("This ComfyUI lacks its own nodes {} (an old or broken install). Tell the user to update ComfyUI on the Nodes page.", lacking.join(", "))));
    }
    let checkpoints = comfy.checkpoints()?;
    let active = services.active_checkpoint.and_then(|active| active());
    let Some(ckpt) = pick_checkpoint(&checkpoints, active.as_deref()).filter(|f| !f.is_empty()) else {
        return Ok(output("ComfyUI has no picture checkpoint to make the texture with. Tell the user to add an image model for ComfyUI (Models → Images, e.g. an SDXL checkpoint), then ask again."));
    };
    let tiling = missing_nodes(&nodes, &TILING_NODES).is_empty();
    let can_fix = missing_nodes(&nodes, &FIX_NODES).is_empty();
    let files = comfy.albedo(AlbedoRequest { checkpoint: ckpt, prompt: &prompt, count: count(input, 1.0, 4.0), tiling }, progress)?;
    let pictures = files.into_iter().filter(png_file).enumerate();
    let mut pictures = pictures.peekable();
    if pictures.peek().is_none() {
        return Ok(output("ComfyUI finished but saved no picture."));
    }
    let mut name = head(js::trim(&input_text(input, "name")), 60);
    if name.is_empty() {
        name = material_name(&prompt);
    }
    let source = format!("comfyui/{ckpt}");
    let mut sets = Vec::new();
    let mut albedos = Vec::new();
    let mut notes = Vec::new();
    for (index, file) in pictures {
        let n = index + 1;
        let mut data = file.data;
        let Some(mut pic) = services.images.read(&data) else {
            notes.push(format!("Set {n}: ComfyUI saved a picture this reader cannot open, so only its albedo was kept."));
            albedos.push(assets.save_png(&data, &source, object([("prompt", Value::text(&prompt)), ("pbr", Value::text("albedo"))]))?);
            continue;
        };
        progress("seam check", 0, 0);
        let mut how = if tiling { "tiled while made" } else { "checked" };
        if pic.score > SEAM_LIMIT && can_fix && pic.width.is_multiple_of(2) && pic.height.is_multiple_of(2) {
            progress("fixing seam", 0, 0);
            let fixed = comfy.fix_seam(SeamRequest { checkpoint: ckpt, prompt: &prompt, data: &data, width: pic.width, height: pic.height }, progress)?.into_iter().find(png_file);
            if let Some((bytes, again)) = fixed.and_then(|file| {
                services.images.read(&file.data).map(|picture| (file.data, picture))
            }) {
                data = bytes;
                pic = again;
                how = "seam fixed";
            }
        }
        let score = fixed(pic.score, 2);
        if pic.score > SEAM_LIMIT {
            let reason = if can_fix { "" } else { "; this ComfyUI lacks the nodes to fix it" };
            notes.push(format!("Set {n} may show a faint seam when tiled (score {score}{reason})."));
        }
        progress("maps", 0, 0);
        let maps = services.images.derive_maps(&pic);
        let mut ids = Vec::new();
        for (map, bytes) in SET_MAPS.into_iter().zip(std::iter::once(data).chain(maps)) {
            let source = if map == "albedo" { &source } else { "kesher/pbr-maps" };
            ids.push(assets.save_png(&bytes, source, object([("prompt", Value::text(&prompt)), ("name", Value::text(&name)), ("pbr", Value::text(map))]))?);
        }
        albedos.push(ids[0].clone());
        let fields = SET_MAPS.into_iter().zip(ids).map(|(map, id)| format!("{map}={id}")).collect::<Vec<_>>().join(" ");
        sets.push(format!("Set {n}: {fields} ({}x{}, {how}, seam {score})", pic.width, pic.height));
    }
    let total = if sets.is_empty() { albedos.len() } else { sets.len() };
    let mut lines = vec![format!("Made {total} PBR texture set(s) \"{name}\" with {ckpt}; the user sees the maps.")];
    if sets.is_empty() {
        lines.extend(notes);
    } else {
        lines.extend(sets);
        lines.extend(notes);
        lines.push(format!("To put set 1 on the object selected in Unity: unity_create_pbr_material with name \"{name}\", maps albedo, normal, roughness and ao from set 1, and apply_to [\"selection\"]."));
    }
    Ok(with_assets(lines.join("\n"), albedos))
}

fn sprite(generate: &dyn SpriteGenerator, remover: Option<&dyn BackgroundRemover>, assets: &dyn PbrAssets, input: &Value, progress: &mut Progress<'_>) -> Result<Value, String> {
    let prompt = head(js::trim(&input_text(input, "prompt")), 1000);
    if prompt.is_empty() {
        return Ok(output("Give the sprite's description (prompt)."));
    }
    let size = if number(input.get("size")) == 512.0 { 512.0 } else { 1024.0 };
    let made = generate.generate(object([
        ("prompt", Value::text(format!("{prompt}, single centered object, isolated on a plain white background, game asset, clean edges, no text"))),
        ("width", Value::number(size)),
        ("height", Value::number(size)),
    ]), progress)?;
    let Some(Value::Arr(ids)) = made.get("assetIds") else { return Ok(made) };
    let Some(id) = ids.first().filter(|id| as_javascript(id)) else { return Ok(made) };
    let id = js_string(Some(id), "");
    let Some(remover) = remover.filter(|r| r.ready()) else {
        return Ok(with_assets(format!("Made the picture ({id}), but the background remover is not set up yet, so it still has its background. Tell the user to set it up in the Image editor (Remove background), or use it as it is. Import it with unity_import_sprite (file {id})."), vec![id]));
    };
    let Some(data) = assets.get(&id)? else {
        return Ok(output(format!("Made the picture ({id}), but it is not in the library any more.")));
    };
    progress("cutting out", 0, 0);
    let cut = remover.remove(&data)?;
    let sprite = assets.save_png(&cut, "remove-background", object([("from", Value::text(id)), ("prompt", Value::text(prompt)), ("sprite", Value::Bool(true))]))?;
    Ok(with_assets(format!("Made the sprite {sprite} (a {size}x{size} cut-out PNG with a clear background). To put it into Unity: unity_import_sprite with file {sprite}."), vec![sprite]))
}

/// Builds the texture and sprite tools for the configured services, in chat order.
pub fn pbr_tools(deps: PbrDeps<'_>) -> Vec<Tool<'_>> {
    let mut tools = Vec::new();
    if let Some(services) = deps.texture {
        tools.push(Tool {
            metadata: metadata("safe", "make_pbr_texture", "Make a seamless (tileable) PBR texture set from words with ComfyUI: albedo, normal, roughness, AO and height maps that tile. The user sees the maps (grid and a lit sphere in the side canvas) with buttons to apply it to the object selected in Unity. Takes from seconds to a few minutes.",
                r#"{"type":"object","properties":{"prompt":{"type":"string","description":"The surface in English, concrete: material, colour, wear, scale. E.g. 'old red brick wall, white mortar, slightly weathered'."},"name":{"type":"string","description":"The material's name (default: from the prompt)."},"count":{"type":"integer","description":"Variations to make, 1-4 (default 1)."}},"required":["prompt"]}"#),
            preview: None,
            scope: None,
            run: Box::new(move |input, progress| texture(&services, deps.assets, input, progress)),
        });
    }
    if let Some(generate) = deps.generate {
        tools.push(Tool {
            metadata: metadata("safe", "make_ui_sprite", "Make a 2D game or UI sprite from words: a picture of one centred thing (icon, button, item, character) with the image model, then its background removed so it is a cut-out PNG. Import it into Unity with unity_import_sprite (its picture id).",
                r#"{"type":"object","properties":{"prompt":{"type":"string","description":"The sprite in English: what it is and its style. E.g. 'golden coin game icon, flat cartoon style, thick outline'."},"size":{"type":"integer","description":"Square size in pixels, 512 or 1024 (default 1024)."}},"required":["prompt"]}"#),
            preview: None,
            scope: None,
            run: Box::new(move |input, progress| sprite(generate, deps.remove_background, deps.assets, input, progress)),
        });
    }
    tools
}
