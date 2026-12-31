//! Windows PC maintenance and game discovery with injected system access.

use kesher_base::json::Value;

/// A directory entry as reported by the filesystem, without following links.
pub struct Entry {
    pub name: String,
    pub kind: EntryKind,
}

#[derive(PartialEq, Eq)]
pub enum EntryKind {
    Directory,
    File,
    Other,
}

/// A command invocation. All commands hide their windows.
pub struct Command<'a> {
    pub program: &'a str,
    pub args: &'a [&'a str],
    pub timeout_ms: u64,
    pub max_buffer: Option<usize>,
}

#[derive(Default)]
pub struct Output {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

/// Supplies the host operations required by the port.
pub trait System {
    fn windows(&self) -> bool;
    fn pid(&self) -> u32;
    fn env(&self, name: &str) -> Option<String>;
    fn now_ms(&self) -> u64;
    fn run(&mut self, command: Command<'_>) -> Output;
    /// Runs elevated cleanup only if deletion can be confined to children of root,
    /// including when filesystem entries are concurrently replaced.
    fn run_scoped_cleanup(&mut self, root: &str, command: Command<'_>) -> Output;
    fn entries(&mut self, path: &str) -> Option<Vec<Entry>>;
    fn file_size(&mut self, path: &str) -> Option<u64>;
    fn read_file(&mut self, path: &str) -> Option<String>;
    fn exists(&mut self, path: &str) -> bool;
}

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::{date, js};
use std::collections::HashMap;
use std::sync::LazyLock;

static NEVER_CLOSE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(
    r"(?-u)^(system|idle|registry|smss|csrss|wininit|winlogon|services|lsass|lsaiso|svchost|fontdrvhost|dwm|explorer|sihost|ctfmon|taskhostw|runtimebroker|searchhost|startmenuexperiencehost|shellexperiencehost|textinputhost|securityhealth\w*|msmpeng|nissrv|mpdefendercoreservice|smartscreen|audiodg|conhost|dllhost|wmiprvse|spoolsv|memory compression|secure system|nvcontainer|nvdisplay\.container|nvidia web helper|amdrsserv|atieclxx|kesherai|llama-server|sd|whisper-server|comfyui|python|pythonw|node|electron)$",
    true,
));
static PROGRAM_NAME: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"^(?-u:[\w .()+-]){1,80}$", false));
static DRIVE: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r#"^{S}*"?([A-Za-z]):[\\/]"#, false));

fn matches(re: &RegexMatcher, input: &str) -> bool {
    re.is_match(input.as_bytes()).unwrap_or(false)
}

fn powershell<'a>(args: &'a [&'a str], timeout_ms: u64) -> Command<'a> {
    Command {
        program: "powershell.exe",
        args,
        timeout_ms,
        max_buffer: Some(16 * 1024 * 1024),
    }
}

fn ps(system: &mut dyn System, script: &str, timeout_ms: u64) -> Output {
    system.run(powershell(&["-NoProfile", "-NonInteractive", "-Command", script], timeout_ms))
}

fn object() -> Value {
    Value::Obj(Vec::new())
}

fn put(target: &mut Value, key: &str, value: Value) {
    if let Value::Obj(fields) = target {
        if let Some((_, original)) = fields.iter_mut().find(|(name, _)| name == key) {
            *original = value;
        } else {
            fields.push((key.to_owned(), value));
        }
    }
}

fn record(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(key, value)| ((*key).to_owned(), value.clone())).collect())
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn string(value: &Value) -> String {
    match value {
        Value::Str(text) => text.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(values) => values.iter().map(|value| {
            if *value == Value::Null { String::new() } else { string(value) }
        }).collect::<Vec<_>>().join(","),
        _ => value.write(),
    }
}

fn numeric(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(value) => f64::from(u8::from(*value)),
        Value::Num(_) => value.as_f64().unwrap_or(f64::NAN),
        _ => {
            let text = string(value);
            let text = js::trim(&text);
            let radix = match text.as_bytes().get(..2) {
                Some(b"0x" | b"0X") => 16,
                Some(b"0o" | b"0O") => 8,
                Some(b"0b" | b"0B") => 2,
                _ => 0,
            };
            if radix != 0 && text.len() > 2 {
                return text[2..].chars().try_fold(0.0, |sum, digit| {
                    Some(sum * f64::from(radix) + f64::from(digit.to_digit(radix)?))
                }).unwrap_or(f64::NAN);
            }
            match text {
                "" => 0.0,
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                _ if text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-')) => {
                    text.parse().unwrap_or(f64::NAN)
                }
                _ => f64::NAN,
            }
        }
    }
}

fn number_or_zero(value: &Value) -> f64 {
    let number = numeric(value);
    if number.is_nan() { 0.0 } else { number }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Str(value) => !value.is_empty(),
        Value::Num(_) => number_or_zero(value) != 0.0,
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

fn rows(raw: &str) -> Vec<Value> {
    match Value::parse(raw) {
        Some(Value::Arr(entries)) => entries,
        Some(row) => vec![row],
        None => Vec::new(),
    }
}

/// Groups working sets from supplied rows or a Windows process query.
pub fn memory_programs(system: &mut dyn System, supplied: Option<&[Value]>) -> Value {
    let queried;
    let list = match supplied {
        Some(list) => list,
        None if !system.windows() => return Value::Arr(vec![]),
        None => {
            queried = rows(&ps(system, "Get-Process | Where-Object { $_.SessionId -ne 0 } | Select-Object Id,ProcessName,WorkingSet64,MainWindowTitle,SessionId | ConvertTo-Json -Compress", 30_000).stdout);
            &queried
        }
    };
    let mut indices = HashMap::new();
    let mut groups: Vec<(Value, Value, f64, Option<String>)> = Vec::new();
    for row in list {
        let process = field(row, "ProcessName");
        let pid = field(row, "Id");
        if !truthy(process)
            || matches(&NEVER_CLOSE, &string(process))
            || field(row, "SessionId").as_f64() == Some(0.0)
            || pid.as_f64() == Some(f64::from(system.pid()))
        {
            continue;
        }
        let Some(name) = process.as_str() else { continue };
        let next = groups.len();
        let index = *indices.entry(name.to_lowercase()).or_insert(next);
        if index == next {
            groups.push((pid.clone(), process.clone(), 0.0, None));
        }
        let group = &mut groups[index];
        group.2 += number_or_zero(field(row, "WorkingSet64"));
        let title = field(row, "MainWindowTitle");
        if truthy(title) && group.3.is_none() {
            group.0 = pid.clone();
            group.3 = Some(js::head(&string(title), 120).to_owned());
        }
    }
    groups.retain(|group| group.2 > 50.0 * 1024.0 * 1024.0);
    groups.sort_by(|a, b| b.2.total_cmp(&a.2));
    Value::Arr(groups.into_iter().take(25).map(|(pid, name, bytes, title)| {
        let mut row = record(&[("pid", pid), ("name", name), ("bytes", Value::number(bytes))]);
        if let Some(title) = title {
            put(&mut row, "title", Value::text(title));
        }
        row
    }).collect())
}

fn outcome(ok: bool, message: &str) -> Value {
    record(&[("ok", Value::Bool(ok)), ("message", Value::text(message))])
}

/// Requests a normal or forced close for an eligible Windows process name.
pub fn close_program(system: &mut dyn System, name: &str, force: bool) -> Value {
    if !matches(&PROGRAM_NAME, name) || matches(&NEVER_CLOSE, name) {
        return outcome(false, "This program is not closed from here.");
    }
    if !system.windows() {
        return outcome(false, "Only on Windows.");
    }
    let image = format!("{name}.exe");
    let mut args = vec!["/IM", &image, "/T"];
    if force {
        args.push("/F");
    }
    let result = system.run(Command { program: "taskkill", args: &args, timeout_ms: 20_000, max_buffer: None });
    let message = if result.stdout.is_empty() { &result.stderr } else { &result.stdout };
    outcome(result.ok, js::head(js::trim(message), 300))
}

/// Reads the Windows Recycle Bin's byte and item counts.
pub fn recycle_bin(system: &mut dyn System) -> Value {
    let result = if system.windows() {
        let output = ps(system, "$i=(New-Object -ComObject Shell.Application).NameSpace(10).Items(); $s=0; foreach($x in $i){ $s += $x.Size }; @{ items=$i.Count; bytes=$s } | ConvertTo-Json -Compress", 60_000);
        Value::parse(&output.stdout).unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    record(&["bytes", "items"].map(|key| (key, Value::number(number_or_zero(field(&result, key))))))
}

/// Requests that Windows empty the Recycle Bin.
pub fn empty_recycle_bin(system: &mut dyn System) -> bool {
    system.windows() && ps(system, "Clear-RecycleBin -Force -ErrorAction SilentlyContinue", 120_000).ok
}

fn join(windows: bool, parts: &[&str]) -> String {
    let sep = if windows { '\\' } else { '/' };
    let first = parts.iter().copied().find(|part| !part.is_empty()).unwrap_or_default();
    let raw = parts.iter().copied().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(if windows { "\\" } else { "/" });
    let raw = if windows { raw.replace('/', "\\") } else { raw };
    let mut rest = raw.as_str();
    let mut prefix = "";
    if windows && rest.as_bytes().get(1) == Some(&b':') && rest.as_bytes()[0].is_ascii_alphabetic() {
        (prefix, rest) = rest.split_at(2);
    } else if windows && (first.starts_with("\\\\") || first.starts_with("//")) {
        let mut unc = rest[2..].splitn(3, '\\');
        let server = unc.next().filter(|server| !server.is_empty());
        let share = unc.next().filter(|share| !share.is_empty());
        if let (Some(server), Some(share)) = (server, share) {
            (prefix, rest) = rest.split_at(3 + server.len() + share.len());
        }
    }
    let absolute = rest.starts_with(sep);
    let mut stack = Vec::new();
    for part in rest.split(sep) {
        match part {
            "" | "." => {}
            ".." if stack.last().is_some_and(|previous| *previous != "..") => { stack.pop(); }
            ".." if absolute => {}
            _ => stack.push(part),
        }
    }
    let mut result = prefix.to_owned();
    if absolute {
        result.push(sep);
    }
    if stack.is_empty() && !absolute && !prefix.starts_with("\\\\") {
        result.push('.');
    }
    result.push_str(&stack.join(if windows { "\\" } else { "/" }));
    if (raw.ends_with(sep) || (prefix.starts_with("\\\\") && stack.is_empty())) && !result.ends_with(sep) {
        result.push(sep);
    }
    result
}

/// Default Windows directory that holds downloaded updates.
pub const UPDATE_CACHE: &str = r"C:\Windows\SoftwareDistribution\Download";

/// Resolves the update cache using the supplied host's SystemRoot.
pub fn update_cache(system: &dyn System) -> String {
    join(system.windows(), &[&system.env("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()), "SoftwareDistribution", "Download"])
}

fn child(windows: bool, parent: &str, name: &str) -> Option<String> {
    (!matches!(name, "" | "." | "..") && !name.contains('/') && (!windows || !name.contains(['\\', ':'])))
        .then(|| join(windows, &[parent, name]))
}

fn walk_bytes(system: &mut dyn System, dir: &str, limit: Option<u64>) -> (u64, bool) {
    let mut total = 0;
    let mut files = 0;
    let mut readable = true;
    let mut pending = vec![vec![(dir.to_owned(), EntryKind::Directory)].into_iter()];
    while let Some(level) = pending.last_mut() {
        let Some((path, kind)) = level.next() else {
            pending.pop();
            continue;
        };
        if limit.is_some_and(|limit| files > limit) {
            break;
        }
        match kind {
            EntryKind::Directory => {
                if let Some(entries) = system.entries(&path) {
                    let windows = system.windows();
                    let children = entries.into_iter().filter_map(|entry| {
                        Some((child(windows, &path, &entry.name)?, entry.kind))
                    }).collect::<Vec<_>>();
                    pending.push(children.into_iter());
                } else {
                    readable = false;
                }
            }
            EntryKind::File => {
                files += 1;
                total += system.file_size(&path).unwrap_or(0);
            }
            EntryKind::Other => {}
        }
    }
    (total, readable)
}

/// Measures the update cache, reporting an unreadable directory as None.
pub fn update_cache_bytes(system: &mut dyn System, dir: Option<&str>) -> Option<u64> {
    let default;
    let dir = match dir {
        Some(dir) => dir,
        None => {
            default = update_cache(system);
            &default
        }
    };
    let (total, readable) = walk_bytes(system, dir, None);
    readable.then_some(total)
}

/// Measures readable files in a folder, with the same threshold as the TypeScript walk.
pub fn folder_bytes(system: &mut dyn System, dir: &str) -> u64 {
    walk_bytes(system, dir, Some(200_000)).0
}

/// Requests elevated update-cache cleanup, using literal paths and skipping reparse points.
pub fn clear_update_cache(system: &mut dyn System) -> Value {
    if !system.windows() {
        return outcome(false, "Only on Windows.");
    }
    let root = update_cache(system);
    let literal = replaced(&QUOTE, &root, "''");
    let dir = if literal.contains(['\u{2018}', '\u{2019}', '\u{201a}', '\u{201b}']) {
        let encoded = crate::websocket::base64(root.as_bytes());
        format!("([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded}')))")
    } else {
        format!("'{literal}'")
    };
    // .NET deletes individual files and empty directories without wildcard expansion or recursion.
    // Reject reparse points on the cache root and its ancestors before enumerating children.
    let inner = format!(r#"Stop-Service wuauserv,bits -Force -ErrorAction SilentlyContinue; try {{
  $root = Get-Item -LiteralPath {dir} -Force -ErrorAction Stop
  if ($root -isnot [IO.DirectoryInfo]) {{ return }}
  for ($p = $root; $null -ne $p; $p = $p.Parent) {{
    if ($p.Attributes -band [IO.FileAttributes]::ReparsePoint) {{ return }}
  }}
  function Clear-Children($folder) {{
    foreach ($item in $folder.EnumerateFileSystemInfos()) {{
      try {{
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {{ continue }}
        if ($item -is [IO.DirectoryInfo]) {{
          Clear-Children $item
          $item.Delete($false)
        }} else {{
          $item.Attributes = $item.Attributes -band (-bnot [IO.FileAttributes]::ReadOnly)
          $item.Delete()
        }}
      }} catch {{}}
    }}
  }}
  Clear-Children $root
}} catch {{}} finally {{ Start-Service wuauserv,bits -ErrorAction SilentlyContinue }}"#);
    let encoded = crate::websocket::base64(&inner.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>());
    let script = format!("Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-EncodedCommand','{encoded}'");
    let args = ["-NoProfile", "-NonInteractive", "-Command", &script];
    let command = powershell(&args, 300_000);
    if system.run_scoped_cleanup(&root, command).ok {
        outcome(true, "done")
    } else {
        outcome(false, "Windows' administrator prompt was declined or closed.")
    }
}

/// Lists names and locations of Windows startup programs.
pub fn startup_programs(system: &mut dyn System) -> Value {
    if !system.windows() {
        return Value::Arr(vec![]);
    }
    let raw = ps(system, "Get-CimInstance Win32_StartupCommand | Select-Object Name,Location | ConvertTo-Json -Compress", 30_000);
    Value::Arr(rows(&raw.stdout).iter().filter_map(|row| {
        let name = field(row, "Name");
        let location = field(row, "Location");
        truthy(name).then(|| record(&[
            ("name", Value::text(js::head(&string(name), 120))),
            ("where", Value::text(if *location == Value::Null { String::new() } else { js::head(&string(location), 200).to_owned() })),
        ]))
    }).collect())
}

static VDF_TOKEN: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r#""(?:[^"\\]|\\[^\r\n\u{2028}\u{2029}])*"|[{}]"#, false));
static VDF_SLASH: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\\\\", false));
static STEAM_TOOL: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"(?-u)^Steamworks Common Redistributables$|^Steam Linux Runtime|^Proton ", true));
static STEAM_MANIFEST: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"(?-u)^appmanifest_\d+\.acf$", true));
static FORWARD_SLASH: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern("/", false));
static XBOX: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"(?-u)\\XboxGames\\", true));
static STORE_PREFIX: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^Microsoft\.", false));
static QUOTE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern("'", false));

fn replaced(re: &RegexMatcher, text: &str, replacement: &str) -> String {
    let mut result = String::new();
    let mut end = 0;
    let _ = re.find_iter(text.as_bytes(), |matched| {
        result.push_str(&text[end..matched.start()]);
        result.push_str(replacement);
        end = matched.end();
        true
    });
    result.push_str(&text[end..]);
    result
}

fn sort_vdf_keys(value: &mut Value) {
    if let Value::Obj(fields) = value {
        fields.sort_by_key(|(key, _)| {
            key.parse::<u32>().ok().filter(|index| index.to_string() == *key).unwrap_or(u32::MAX)
        });
    }
}

fn end_vdf_object(stack: &mut Vec<(Option<String>, Value)>) {
    let (key, mut value) = stack.pop().expect("open VDF object");
    sort_vdf_keys(&mut value);
    if let Some(key) = key.filter(|key| key != "__proto__") {
        put(&mut stack.last_mut().expect("VDF parent").1, &key, value);
    }
}

/// Parses the quoted tokens and braces of Valve KeyValues text.
pub fn parse_vdf(text: &str) -> Value {
    let mut stack = vec![(None, object())];
    let mut key = None;
    let _ = VDF_TOKEN.find_iter(text.as_bytes(), |matched| {
        let token = &text[matched.start()..matched.end()];
        match token {
            "{" => stack.push((key.take(), object())),
            "}" => {
                if stack.len() > 1 {
                    end_vdf_object(&mut stack);
                }
                key = None;
            }
            _ => {
                let value = replaced(&VDF_SLASH, &token[1..token.len() - 1], "\\");
                match key.take() {
                    None => key = Some(value),
                    Some(key) if key != "__proto__" => {
                        put(&mut stack.last_mut().expect("VDF root").1, &key, Value::text(value));
                    }
                    Some(_) => {}
                }
            }
        }
        true
    });
    while stack.len() > 1 {
        end_vdf_object(&mut stack);
    }
    let mut root = stack.pop().expect("VDF root").1;
    sort_vdf_keys(&mut root);
    root
}

/// Returns the Steam library paths in JavaScript property order.
pub fn steam_libraries(vdf: &str) -> Vec<String> {
    let parsed = parse_vdf(vdf);
    let folders = parsed.get("libraryfolders").or_else(|| parsed.get("LibraryFolders"));
    let Some(Value::Obj(fields)) = folders else { return Vec::new() };
    fields.iter().filter_map(|(_, value)| Some(value.get("path")?.as_str()?.to_owned())).collect()
}

fn set_drive(app: &mut Value, path: &str) {
    let Ok(mut captures) = DRIVE.new_captures() else { return };
    if DRIVE.captures(path.as_bytes(), &mut captures).unwrap_or(false) {
        let letter = captures.get(1).expect("drive letter");
        if !path[..letter.start()].trim_end_matches('"').chars().all(js::js_space) {
            return;
        }
        let letter = path[letter.start()..letter.end()].to_ascii_uppercase();
        put(app, "drive", Value::text(format!("{letter}:")));
    }
}

fn encode_uri_component(text: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

/// Returns the game described by a Steam manifest, filtering Steam's own tools.
pub fn steam_game(acf: &str, library: &str, windows: bool) -> Option<Value> {
    let parsed = parse_vdf(acf);
    let state = parsed.get("AppState")?;
    let id = state.get("appid").filter(|id| truthy(id))?;
    let name = state.get("name")?.as_str().filter(|name| !name.is_empty())?;
    if matches(&STEAM_TOOL, name) {
        return None;
    }
    let mut app = record(&[("name", Value::text(js::head(name, 200))), ("source", Value::text("steam"))]);
    let bytes = numeric(field(state, "SizeOnDisk"));
    if bytes > 0.0 {
        put(&mut app, "bytes", Value::number(bytes));
    }
    let folder = field(state, "installdir");
    if truthy(folder) {
        put(&mut app, "folder", Value::text(join(windows, &[library, "steamapps", "common", folder.as_str()?])));
    }
    set_drive(&mut app, library);
    put(&mut app, "uninstallUrl", Value::text(format!("steam://uninstall/{}", encode_uri_component(&string(id)))));
    put(&mut app, "steamAppId", id.clone());
    let last = numeric(field(state, "LastPlayed"));
    if last > 0.0 {
        let ms = last * 1000.0;
        if ms > 8.64e15 {
            return None;
        }
        let date = date::iso(ms);
        let date = if ms >= 253_402_300_800_000.0 {
            let (year, rest) = date.split_once('-').expect("ISO date");
            format!("+{year:0>6}-{rest}")
        } else {
            date
        };
        put(&mut app, "lastPlayed", Value::text(&date[..10]));
    }
    Some(app)
}

/// Returns the application described by an Epic manifest.
pub fn epic_game(json: &str) -> Option<Value> {
    let parsed = Value::parse(json)?;
    let name = parsed.get("DisplayName")?.as_str().filter(|name| !name.is_empty())?;
    if parsed.get("bIsApplication") == Some(&Value::Bool(false)) {
        return None;
    }
    let mut app = record(&[("name", Value::text(js::head(name, 200))), ("source", Value::text("epic"))]);
    let size = field(&parsed, "InstallSize");
    if truthy(size) {
        put(&mut app, "bytes", Value::number(numeric(size)));
    }
    let folder = field(&parsed, "InstallLocation");
    if truthy(folder) {
        put(&mut app, "folder", folder.clone());
    }
    set_drive(&mut app, &string(folder));
    put(&mut app, "uninstallUrl", Value::text("com.epicgames.launcher://store"));
    Some(app)
}

const HOUR_MS: u64 = 3_600_000;

#[derive(Default)]
struct CachedText {
    value: String,
    until: u64,
}

impl CachedText {
    fn read(&mut self, system: &mut dyn System, ttl: u64, read: impl FnOnce(&mut dyn System) -> String) -> &str {
        if system.now_ms() >= self.until {
            self.value = read(system);
            let ttl = if js::trim(&self.value).is_empty() { HOUR_MS } else { ttl };
            self.until = system.now_ms().saturating_add(ttl);
        }
        &self.value
    }
}

/// Holds the Steam path and Store query between scans.
#[derive(Default)]
pub struct GameScanCache {
    steam: CachedText,
    store: CachedText,
}

/// An optional caller-supplied measurement of Xbox installation directories.
pub type MeasureGames<'a> = dyn FnMut(&[String]) -> Vec<u64> + 'a;

/// Clears both cached discovery queries.
pub fn forget_game_scan_cache(cache: &mut GameScanCache) {
    *cache = GameScanCache::default();
}

fn steam_apps(system: &mut dyn System, cache: &mut CachedText, apps: &mut Vec<Value>) {
    let path = cache.read(system, 7 * 24 * HOUR_MS, |system| {
        let output = ps(system, r"(Get-ItemProperty 'HKCU:\Software\Valve\Steam' -ErrorAction SilentlyContinue).SteamPath", 10_000);
        replaced(&FORWARD_SLASH, js::trim(&output.stdout), "\\")
    });
    if path.is_empty() {
        return;
    }
    let vdf_path = join(true, &[path, "steamapps", "libraryfolders.vdf"]);
    let vdf = system.read_file(&vdf_path).unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    for library in std::iter::once(path.to_owned()).chain(steam_libraries(&vdf)) {
        let library = replaced(&FORWARD_SLASH, &library, "\\");
        if !seen.insert(library.clone()) {
            continue;
        }
        let dir = join(true, &[&library, "steamapps"]);
        for entry in system.entries(&dir).unwrap_or_default() {
            if !matches(&STEAM_MANIFEST, &entry.name) {
                continue;
            }
            let app = child(true, &dir, &entry.name)
                .and_then(|file| system.read_file(&file))
                .and_then(|acf| steam_game(&acf, &library, true));
            if let Some(app) = app {
                apps.push(app);
            }
        }
    }
}

fn epic_apps(system: &mut dyn System, apps: &mut Vec<Value>) {
    let data = system.env("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into());
    let dir = join(true, &[&data, "Epic", "EpicGamesLauncher", "Data", "Manifests"]);
    for entry in system.entries(&dir).unwrap_or_default() {
        if !entry.name.ends_with(".item") {
            continue;
        }
        let app = child(true, &dir, &entry.name)
            .and_then(|file| system.read_file(&file))
            .and_then(|text| epic_game(&text));
        if let Some(app) = app {
            apps.push(app);
        }
    }
}

fn store_location(row: &Value) -> &str {
    field(row, "InstallLocation").as_str().unwrap_or("")
}

/// Scans Steam, Epic, Microsoft Store, and Xbox. The optional measurement callback receives
/// the Xbox directories in query order, with the default walking those directories.
pub fn find_games_and_store_apps(
    system: &mut dyn System,
    cache: &mut GameScanCache,
    measure: Option<&mut MeasureGames<'_>>,
) -> Value {
    let mut apps = Vec::new();
    if !system.windows() {
        return Value::Arr(apps);
    }
    steam_apps(system, &mut cache.steam, &mut apps);
    epic_apps(system, &mut apps);
    let store = rows(cache.store.read(system, 6 * HOUR_MS, |system| {
        ps(system, "Get-AppxPackage | Where-Object { -not $_.IsFramework -and -not $_.NonRemovable -and $_.SignatureKind -eq 'Store' } | Select-Object Name,InstallLocation | ConvertTo-Json -Compress", 40_000).stdout
    }));
    let measured: Vec<String> = store.iter().filter_map(|row| {
        let path = store_location(row);
        (truthy(field(row, "Name")) && matches(&XBOX, path) && system.exists(path)).then(|| path.to_owned())
    }).collect();
    let sizes = if let Some(measure) = measure {
        measure(&measured)
    } else {
        measured.iter().map(|path| folder_bytes(system, path)).collect()
    };
    for row in store {
        let Some(name) = field(&row, "Name").as_str().filter(|name| !name.is_empty()) else { continue };
        let path = store_location(&row);
        let xbox = matches(&XBOX, path);
        let name = replaced(&STORE_PREFIX, name, "");
        let mut app = record(&[
            ("name", Value::text(js::head(&name, 200))),
            ("source", Value::text(if xbox { "xbox" } else { "store" })),
        ]);
        let bytes = measured.iter().position(|dir| dir == path).and_then(|i| sizes.get(i));
        if let Some(bytes) = bytes.filter(|&&bytes| xbox && bytes > 0) {
            put(&mut app, "bytes", Value::Num(bytes.to_string()));
        }
        if !path.is_empty() {
            put(&mut app, "folder", Value::text(path));
        }
        set_drive(&mut app, path);
        put(&mut app, "uninstallUrl", Value::text("ms-settings:appsfeatures"));
        apps.push(app);
    }
    apps.sort_by(|a, b| number_or_zero(field(b, "bytes")).total_cmp(&number_or_zero(field(a, "bytes"))));
    Value::Arr(apps)
}


