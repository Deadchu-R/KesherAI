//! On-demand dependencies, ported from `packages/core/src/lazy-deps.ts`, `native-sync.ts`, `optional-deps-lock.ts` and
//! `optional-deps.ts` (library only, nothing calls it yet).
//!
//! Not ported here: the loaders themselves (`require` and `import` of an npm package have no Rust twin; the caller
//! passes in how to load) and `createMemorySync()` of `@kesher/shared` (the in-memory fallback is only named, as
//! [`LoadedSync::Memory`]). The tables at the end of the file are generated from the TypeScript.

use crate::json::Value;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts(items: &[&str]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(*s)).collect())
}

/// One optional package, as the Install card shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct OptionalDep {
    pub pkg: &'static str,
    pub id: &'static str,
    pub he: &'static str,
    pub en: &'static str,
    pub about_he: &'static str,
    pub about_en: &'static str,
}

impl OptionalDep {
    /// As the TypeScript object, keys in its order.
    pub fn to_value(&self) -> Value {
        obj(vec![
            ("pkg", Value::text(self.pkg)),
            ("id", Value::text(self.id)),
            ("he", Value::text(self.he)),
            ("en", Value::text(self.en)),
            ("aboutHe", Value::text(self.about_he)),
            ("aboutEn", Value::text(self.about_en)),
        ])
    }
}

/// The installable's id for an npm package, or `None` when it is not one of the optional packages.
pub fn dep_id_of(pkg: &str) -> Option<&'static str> {
    OPTIONAL_DEPS.iter().find(|d| d.pkg == pkg).map(|d| d.id)
}

/// One tarball of the lock.
#[derive(Debug, Clone, PartialEq)]
pub struct LockFile {
    pub path: &'static str,
    pub name: &'static str,
    pub version: &'static str,
    pub integrity: &'static str,
    pub os: Option<&'static [&'static str]>,
    pub cpu: Option<&'static [&'static str]>,
    pub libc: Option<&'static [&'static str]>,
    pub bytes: u64,
}

impl LockFile {
    /// As the TypeScript object: `os`, `cpu` and `libc` only when present.
    pub fn to_value(&self) -> Value {
        let mut m = vec![
            ("path", Value::text(self.path)),
            ("name", Value::text(self.name)),
            ("version", Value::text(self.version)),
            ("integrity", Value::text(self.integrity)),
        ];
        for (key, list) in [("os", self.os), ("cpu", self.cpu), ("libc", self.libc)] {
            if let Some(list) = list {
                m.push((key, texts(list)));
            }
        }
        m.push(("bytes", Value::number(self.bytes as f64)));
        obj(m)
    }
}

/// One optional package and its tarballs (the first is the package itself).
#[derive(Debug, Clone, PartialEq)]
pub struct LockRoot {
    pub pkg: &'static str,
    pub version: &'static str,
    pub files: &'static [LockFile],
}

impl LockRoot {
    /// As the TypeScript object.
    pub fn to_value(&self) -> Value {
        obj(vec![
            ("pkg", Value::text(self.pkg)),
            ("version", Value::text(self.version)),
            ("files", Value::Arr(self.files.iter().map(LockFile::to_value).collect())),
        ])
    }
}

/// The package is not installed: what to tell the user, and which part installs it.
#[derive(Debug, Clone, PartialEq)]
pub struct MissingDependencyError {
    pub pkg: String,
    pub feature: String,
    pub feature_he: String,
    pub message: String,
}

impl MissingDependencyError {
    pub const NAME: &'static str = "MissingDependencyError";
    pub const CODE: &'static str = "KESHER_DEP_MISSING";
    pub const STATUS_CODE: u16 = 424;

    /// `feature_he` defaults to `feature` when `None`.
    pub fn new(pkg: &str, feature: &str, feature_he: Option<&str>) -> Self {
        MissingDependencyError {
            pkg: pkg.to_string(),
            feature: feature.to_string(),
            feature_he: feature_he.unwrap_or(feature).to_string(),
            message: format!("{feature} needs an optional part that is not installed yet ({pkg}). Install it with the Install button (or in Settings › Parts), then try again."),
        }
    }

    /// The installable that installs the package.
    pub fn install_id(&self) -> Option<&'static str> {
        dep_id_of(&self.pkg)
    }

    /// The same message in Hebrew.
    pub fn message_he(&self) -> String {
        format!(
            "{} צריך רכיב אופציונלי שעדיין לא הותקן ({}). אפשר להתקין אותו בלחיצה על התקנה (או בהגדרות › רכיבים) ולנסות שוב.",
            self.feature_he, self.pkg
        )
    }

    /// The fields the identity test compares (the TypeScript test builds the same object).
    pub fn to_value(&self) -> Value {
        let mut m = vec![
            ("name", Value::text(Self::NAME)),
            ("code", Value::text(Self::CODE)),
            ("statusCode", Value::number(f64::from(Self::STATUS_CODE))),
            ("pkg", Value::text(&self.pkg)),
            ("feature", Value::text(&self.feature)),
            ("featureHe", Value::text(&self.feature_he)),
            ("message", Value::text(&self.message)),
            ("messageHe", Value::text(self.message_he())),
        ];
        if let Some(id) = self.install_id() {
            m.push(("installId", Value::text(id)));
        }
        obj(m)
    }
}

/// What a failed load of a package carried (`code` and `message` of the thrown error; either may be missing).
#[derive(Debug, Clone, PartialEq)]
pub struct LoadError {
    pub code: Option<String>,
    pub message: Option<String>,
}

/// True when the error means "the package is not there" (not a bug inside the package).
pub fn is_not_found(err: &LoadError, pkg: &str) -> bool {
    let code_ok = matches!(err.code.as_deref(), Some("MODULE_NOT_FOUND") | Some("ERR_MODULE_NOT_FOUND"));
    code_ok && err.message.as_deref().unwrap_or("").contains(pkg)
}

/// Why a lazy load failed.
#[derive(Debug, Clone, PartialEq)]
pub enum LazyError {
    /// The package is not installed.
    Missing(MissingDependencyError),
    /// Another error from inside the package: passed on as it is.
    Other(LoadError),
}

/// The shared rule of `lazyRequire` and `lazyImport`: load; when "not found", try the one-tap install's folder; else
/// the missing-package error.
pub fn lazy_load<T>(
    pkg: &str,
    feature: &str,
    feature_he: Option<&str>,
    load: impl FnOnce() -> Result<T, LoadError>,
    installed: impl FnOnce() -> Option<T>,
) -> Result<T, LazyError> {
    match load() {
        Ok(module) => Ok(module),
        Err(e) if !is_not_found(&e, pkg) => Err(LazyError::Other(e)),
        Err(_) => installed().ok_or_else(|| LazyError::Missing(MissingDependencyError::new(pkg, feature, feature_he))),
    }
}

/// `lazyRequire`: the first call loads, later calls reuse the module.
pub struct LazyRequire<T: Clone> {
    pkg: String,
    feature: String,
    feature_he: Option<String>,
    module: Option<T>,
}

impl<T: Clone> LazyRequire<T> {
    pub fn new(pkg: &str, feature: &str, feature_he: Option<&str>) -> Self {
        LazyRequire { pkg: pkg.to_string(), feature: feature.to_string(), feature_he: feature_he.map(str::to_string), module: None }
    }

    /// The module (loaded on the first call).
    pub fn get(&mut self, load: impl FnOnce() -> Result<T, LoadError>, installed: impl FnOnce() -> Option<T>) -> Result<T, LazyError> {
        if let Some(m) = &self.module {
            return Ok(m.clone());
        }
        let m = lazy_load(&self.pkg, &self.feature, self.feature_he.as_deref(), load, installed)?;
        self.module = Some(m.clone());
        Ok(m)
    }
}

// ---- native-sync.ts ----

/// The version this process speaks: `SYNC_API_VERSION` of the Rust binding.
pub const SYNC_FFI_VERSION: u32 = 1;

/// Every function the binding must export before it is used at all.
pub const REQUIRED: [&str; 8] =
    ["syncApiVersion", "subscribe", "unsubscribe", "applyDelta", "threadState", "subscriptionCount", "threadCount", "syncReset"];

/// One update of a thread (`SyncUpdate` of `@kesher/shared`).
#[derive(Debug, Clone, PartialEq)]
pub struct SyncUpdate {
    pub thread_id: String,
    pub seq: f64,
    pub hlc: String,
    pub messages: Vec<String>,
}

impl SyncUpdate {
    /// As the TypeScript object.
    pub fn to_value(&self) -> Value {
        obj(vec![
            ("threadId", Value::text(&self.thread_id)),
            ("seq", Value::number(self.seq)),
            ("hlc", Value::text(&self.hlc)),
            ("messages", Value::Arr(self.messages.iter().map(Value::text).collect())),
        ])
    }
}

/// The napi callback: error-first.
pub type SyncCallback = Box<dyn FnMut(Option<&str>, &SyncUpdate)>;

/// A call into the addon that threw.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Thrown;

/// The addon's sync binding (the functions napi exports).
pub trait SyncBinding {
    /// The binding's version; `Err` when the call throws.
    fn sync_api_version(&self) -> Result<f64, Thrown>;
    fn subscribe(&mut self, thread_id: &str, callback: SyncCallback) -> u32;
    fn unsubscribe(&mut self, sub_id: u32) -> bool;
    fn apply_delta(&mut self, thread_id: &str, hlc: &str, delta: &[u8]) -> SyncUpdate;
    fn thread_state(&self, thread_id: &str) -> Option<SyncUpdate>;
    fn subscription_count(&self) -> usize;
    fn thread_count(&self) -> usize;
    fn sync_reset(&mut self) -> usize;
}

/// What the loader found in the `.node` file.
pub enum Loaded<B> {
    /// Not an object (`null`, a number, text, ...).
    NotObject,
    /// An object: the names of its members that are functions, and the binding made from it.
    Object { functions: Vec<String>, binding: B },
}

/// Load the addon's sync binding and check it. Never fails: a binding that cannot be trusted gives `None`.
pub fn load_sync_binding<B: SyncBinding>(file: Option<&str>, load: impl FnOnce(&str) -> Result<Loaded<B>, ()>) -> Option<B> {
    let file = file.filter(|f| !f.is_empty())?;
    let Ok(Loaded::Object { functions, binding }) = load(file) else { return None };
    if REQUIRED.iter().any(|name| !functions.iter().any(|f| f == name)) {
        return None;
    }
    match binding.sync_api_version() {
        Ok(v) if v == f64::from(SYNC_FFI_VERSION) => Some(binding),
        _ => None,
    }
}

/// A checked binding as an adapter, mode `"napi"`.
pub struct NapiAdapter<B: SyncBinding> {
    binding: B,
}

/// The adapter that wraps a binding that passed [`load_sync_binding`].
pub fn sync_adapter<B: SyncBinding>(binding: B) -> NapiAdapter<B> {
    NapiAdapter { binding }
}

impl<B: SyncBinding> NapiAdapter<B> {
    pub const MODE: &'static str = "napi";

    /// The wrapped binding (the tests reach their fake through it).
    pub fn binding_mut(&mut self) -> &mut B {
        &mut self.binding
    }

    /// The napi callback is error-first: an update that came with an error is dropped.
    pub fn subscribe(&mut self, thread_id: &str, mut on_delta: Box<dyn FnMut(&SyncUpdate)>) -> u32 {
        self.binding.subscribe(
            thread_id,
            Box::new(move |error, update| {
                if error.is_none() {
                    on_delta(update);
                }
            }),
        )
    }

    pub fn unsubscribe(&mut self, sub_id: u32) -> bool {
        self.binding.unsubscribe(sub_id)
    }

    /// A delta goes over as bytes (a text delta as its UTF-8 bytes).
    pub fn apply_delta(&mut self, thread_id: &str, hlc: &str, delta: &[u8]) -> SyncUpdate {
        self.binding.apply_delta(thread_id, hlc, delta)
    }

    pub fn thread_state(&self, thread_id: &str) -> Option<SyncUpdate> {
        self.binding.thread_state(thread_id)
    }

    pub fn subscription_count(&self) -> usize {
        self.binding.subscription_count()
    }

    pub fn thread_count(&self) -> usize {
        self.binding.thread_count()
    }

    pub fn reset(&mut self) -> usize {
        self.binding.sync_reset()
    }
}

/// The adapter the app uses: the checked native binding, or the in-memory store (not ported here).
pub enum LoadedSync<B: SyncBinding> {
    Napi(NapiAdapter<B>),
    Memory,
}

impl<B: SyncBinding> LoadedSync<B> {
    /// `"napi"` or `"memory"`.
    pub fn mode(&self) -> &'static str {
        match self {
            LoadedSync::Napi(_) => NapiAdapter::<B>::MODE,
            LoadedSync::Memory => "memory",
        }
    }
}

/// `loadSync`: the checked binding when it loads, the in-memory store otherwise.
pub fn load_sync<B: SyncBinding>(file: Option<&str>, load: impl FnOnce(&str) -> Result<Loaded<B>, ()>) -> LoadedSync<B> {
    match load_sync_binding(file, load) {
        Some(binding) => LoadedSync::Napi(sync_adapter(binding)),
        None => LoadedSync::Memory,
    }
}

// ---- GENERATED from optional-deps.ts and optional-deps-lock.ts: do not edit by hand ----

/// Every optional package.
pub static OPTIONAL_DEPS: [OptionalDep; 8] = [
    OptionalDep { pkg: "@agentclientprotocol/sdk", id: "dep-acp", he: "סוכני קוד (ACP)", en: "Coding agents (ACP)", about_he: "מחבר סוכני קוד חיצוניים כמו Gemini CLI ו-Claude Code לצ'אט.", about_en: "Connects outside coding agents such as Gemini CLI and Claude Code to the chat." },
    OptionalDep { pkg: "@lydell/node-pty", id: "dep-terminal", he: "מסוף מלא", en: "Full terminal", about_he: "מסוף אמיתי עם צבעים ותוכניות אינטראקטיביות.", about_en: "A real terminal with colours and interactive programs." },
    OptionalDep { pkg: "docx", id: "dep-docx", he: "ייצוא Word", en: "Word export", about_he: "שומר מסמכים וטבלאות כקובץ Word.", about_en: "Saves documents and tables as a Word file." },
    OptionalDep { pkg: "fflate", id: "dep-zip", he: "קובצי ZIP", en: "Zip files", about_he: "פותח ויוצר קובצי ZIP, גם בתוך Word, Excel ו-PowerPoint.", about_en: "Opens and makes zip files, also inside Word, Excel and PowerPoint." },
    OptionalDep { pkg: "mammoth", id: "dep-mammoth", he: "קריאת Word", en: "Word reading", about_he: "קורא קובצי Word לצ'אט ולתצוגה מקדימה.", about_en: "Reads Word files for the chat and for previews." },
    OptionalDep { pkg: "sharp", id: "dep-sharp", he: "עיבוד תמונות מהיר", en: "Fast picture processing", about_he: "מקטין, חותך וממיר תמונות מהר (תמונות ממוזערות, מסגרות טלפון).", about_en: "Resizes, crops and converts pictures fast (thumbnails, phone frames)." },
    OptionalDep { pkg: "tesseract.js", id: "dep-ocr", he: "קריאת טקסט מתמונות (OCR)", en: "Reading text from pictures (OCR)", about_he: "מוציא טקסט מתמונות וסריקות.", about_en: "Reads text from pictures and scans." },
    OptionalDep { pkg: "ts-fsrs", id: "dep-fsrs", he: "חזרות מרווחות", en: "Spaced repetition", about_he: "מתזמן כרטיסי לימוד לפי מתי כדאי לחזור עליהם.", about_en: "Schedules study cards for when you should review them." },
];

/// Every npm tarball each optional package needs.
pub static OPTIONAL_LOCK: [LockRoot; 8] = [
    LockRoot { pkg: "@agentclientprotocol/sdk", version: "2.5.0", files: &[
        LockFile { path: "node_modules/@agentclientprotocol/sdk", name: "@agentclientprotocol/sdk", version: "2.5.0", integrity: "sha512-MFlXeIuwN6nZSK45SAsSnVjbLgQ2r4fnthoF1lQoGJP3PdaPRpOZeCF2Dds8S4cN8yZP5QbxB1bkJccGskmcYw==", os: None, cpu: None, libc: None, bytes: 818775 },
        LockFile { path: "node_modules/zod", name: "zod", version: "4.6.7", integrity: "sha512-g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==", os: None, cpu: None, libc: None, bytes: 1141941 },
    ] },
    LockRoot { pkg: "@lydell/node-pty", version: "1.2.0-beta.18", files: &[
        LockFile { path: "node_modules/@lydell/node-pty", name: "@lydell/node-pty", version: "1.2.0-beta.18", integrity: "sha512-ryy4liRcw6QBBKWDIbJgTW7Pw8NI2xjri/5s/LZg/jJ8ZVg8MgA1xI/vjpT5qTvDvPjUpU5NybJBrKRgK/QvlA==", os: None, cpu: None, libc: None, bytes: 5563 },
        LockFile { path: "node_modules/@lydell/node-pty-darwin-arm64", name: "@lydell/node-pty-darwin-arm64", version: "1.2.0-beta.18", integrity: "sha512-gJizeNHkkKCoggtj5Q0yf4btK6dPfr7E063SrOh1jHXp3IyjiErU4KwT7Cn29qb/OY5pBo/Utctenl03MyBtAg==", os: Some(&["darwin"]), cpu: Some(&["arm64"]), libc: None, bytes: 31204 },
        LockFile { path: "node_modules/@lydell/node-pty-darwin-x64", name: "@lydell/node-pty-darwin-x64", version: "1.2.0-beta.18", integrity: "sha512-xnJQz+i5v7pkR1xo14ffTwvMm2DoK3KqPACQaJqxtMVkM7ojv14/KmkaV2jte7Q0BIzfU+VbKVUL9Zmf23G8VQ==", os: Some(&["darwin"]), cpu: Some(&["x64"]), libc: None, bytes: 31080 },
        LockFile { path: "node_modules/@lydell/node-pty-linux-arm64", name: "@lydell/node-pty-linux-arm64", version: "1.2.0-beta.18", integrity: "sha512-fM8jRcZDZwG7ihEOx/R7N1aGHdT4Fd6IQj1d6Jp7Qb9FeDWlIwLuVlxUkJOsW4V1ZmJe1xZl2+WR0RjqMvb2+Q==", os: Some(&["linux"]), cpu: Some(&["arm64"]), libc: None, bytes: 34424 },
        LockFile { path: "node_modules/@lydell/node-pty-linux-x64", name: "@lydell/node-pty-linux-x64", version: "1.2.0-beta.18", integrity: "sha512-LGikvfcvoPrxXO7o1gCsd5ErrRWnQFYLxjJfX0uwBpi0oGPiTERUBLzKspzZs7wjXZqF30mnNB/C09uotu5vRA==", os: Some(&["linux"]), cpu: Some(&["x64"]), libc: None, bytes: 36293 },
        LockFile { path: "node_modules/@lydell/node-pty-win32-arm64", name: "@lydell/node-pty-win32-arm64", version: "1.2.0-beta.18", integrity: "sha512-S6h4G3zYGe+pPQxhlNxg+MvJNUIwXFxhnUufx1QT45TgratKMxQfoGPidvnwoLwuXQ3hqQ7SsI93rH8RUoL09g==", os: Some(&["win32"]), cpu: Some(&["arm64"]), libc: None, bytes: 2825382 },
        LockFile { path: "node_modules/@lydell/node-pty-win32-x64", name: "@lydell/node-pty-win32-x64", version: "1.2.0-beta.18", integrity: "sha512-wBSMeAwEL04t694ln+QbLnc98YeF3mAwWm/NP8acYDAobPw/WK7KKpk8z07iyxv0gRH2Z2/L/f6vgtnBgxE0Bg==", os: Some(&["win32"]), cpu: Some(&["x64"]), libc: None, bytes: 3028279 },
    ] },
    LockRoot { pkg: "docx", version: "9.16.1", files: &[
        LockFile { path: "node_modules/docx", name: "docx", version: "9.16.1", integrity: "sha512-AL6ECiw4TIz74jTk5/DpLCDNyhONelWLyLy35rKAbhihhpX28AuirWStdUsNn9DuTtzxCv+sT7Ta4WBlF7JixQ==", os: None, cpu: None, libc: None, bytes: 5106997 },
        LockFile { path: "node_modules/fflate", name: "fflate", version: "0.8.3", integrity: "sha512-tbZNuJrLwGUp3zshBtdy4W+ORxZuIh8a5ilyIEQDC5rY1f3U20JMry0Ll3WBzU58EZKsEuJFXhb5gwv8CsPvgA==", os: None, cpu: None, libc: None, bytes: 173034 },
        LockFile { path: "node_modules/nanoid", name: "nanoid", version: "6.0.2", integrity: "sha512-hIvVOb9Qr1p/9CNNLOe0OlWvgx/ziTsVwKN/GDSsuArN2K0wDiafP3s0SWmsm7o2BdnyS8Z9Z64NFBUbn6ziBg==", os: None, cpu: None, libc: None, bytes: 5146 },
    ] },
    LockRoot { pkg: "fflate", version: "0.8.3", files: &[
        LockFile { path: "node_modules/fflate", name: "fflate", version: "0.8.3", integrity: "sha512-tbZNuJrLwGUp3zshBtdy4W+ORxZuIh8a5ilyIEQDC5rY1f3U20JMry0Ll3WBzU58EZKsEuJFXhb5gwv8CsPvgA==", os: None, cpu: None, libc: None, bytes: 173034 },
    ] },
    LockRoot { pkg: "mammoth", version: "1.13.0", files: &[
        LockFile { path: "node_modules/mammoth", name: "mammoth", version: "1.13.0", integrity: "sha512-2cawcYFcP7ISfXbBcL9lmVgTNWo88v/52ND1gnywHtVT/pX0//puPnf0iMPV9ZgmuvNOE+zkIhDgZ9M2c2dDDg==", os: None, cpu: None, libc: None, bytes: 438003 },
        LockFile { path: "node_modules/@xmldom/xmldom", name: "@xmldom/xmldom", version: "0.8.15", integrity: "sha512-/5NV/vDALVFDXgLmfsy9TRCBlKwO2LNBFzpzvb9iIj+jR+eSc6DLYYvVOdivT/jm7MtU6TebYuRmzEOI7w40UA==", os: None, cpu: None, libc: None, bytes: 62474 },
        LockFile { path: "node_modules/argparse", name: "argparse", version: "1.0.10", integrity: "sha512-o5Roy6tNG4SL/FOkCAN6RzjiakZS25RLYFrcMttJqbdd8BWrnA+fGz57iN5Pb06pvBGvl5gQ0B48dJlslXvoTg==", os: None, cpu: None, libc: None, bytes: 29761 },
        LockFile { path: "node_modules/base64-js", name: "base64-js", version: "1.5.1", integrity: "sha512-AKpaYlHn8t4SVbOHCy+b5+KKgvR4vrsD8vbvrbiQJps7fKDTkjkDry6ji0rUJjC0kzbNePLwzxq8iypo41qeWA==", os: None, cpu: None, libc: None, bytes: 4109 },
        LockFile { path: "node_modules/dingbat-to-unicode", name: "dingbat-to-unicode", version: "1.0.2", integrity: "sha512-R0bRerYzy/EZP6QzD3Hkl6JjUDA1Mnn+pd928w0nWjPzihnbAR6dcjGJGiRyznj5E4S1duEKzWrTqw02DPcdzg==", os: None, cpu: None, libc: None, bytes: 8230 },
        LockFile { path: "node_modules/jszip", name: "jszip", version: "3.10.2", integrity: "sha512-3l+rb15IOWtUhU0H5MFqES/T6Kh7abYwjosBey/vD6hDt8zoEffkSC5Ws5SGtgVw3gBx2NEbhTeSW1+kWkpyTQ==", os: None, cpu: None, libc: None, bytes: 179348 },
        LockFile { path: "node_modules/lop", name: "lop", version: "0.4.2", integrity: "sha512-RefILVDQ4DKoRZsJ4Pj22TxE3omDO47yFpkIBoDKzkqPRISs5U1cnAdg/5583YPkWPaLIYHOKRMQSvjFsO26cw==", os: None, cpu: None, libc: None, bytes: 15484 },
        LockFile { path: "node_modules/underscore", name: "underscore", version: "1.13.8", integrity: "sha512-DXtD3ZtEQzc7M8m4cXotyHR+FAS18C64asBYY5vqZexfYryNNnDc02W4hKg3rdQuqOYas1jkseX0+nZXjTXnvQ==", os: None, cpu: None, libc: None, bytes: 218015 },
        LockFile { path: "node_modules/xmlbuilder", name: "xmlbuilder", version: "10.1.1", integrity: "sha512-OyzrcFLL/nb6fMGHbiRDuPup9ljBycsdCypwuyg5AAHvyWzGfChJpCXMG88AGTIMFhGZ9RccFN1e6lhg3hkwKg==", os: None, cpu: None, libc: None, bytes: 19484 },
        LockFile { path: "node_modules/sprintf-js", name: "sprintf-js", version: "1.0.3", integrity: "sha512-D9cPgkvLlV3t3IzL0D0YLvGA9Ahk4PcvVwUbN0dSGr1aP0Nrt4AEnTUbuGvquEC0mA64Gqt1fzirlRs5ibXx8g==", os: None, cpu: None, libc: None, bytes: 10330 },
        LockFile { path: "node_modules/lie", name: "lie", version: "3.3.0", integrity: "sha512-UaiMJzeWRlEujzAuw5LokY1L5ecNQYZKfmyZ9L7wDHb/p5etKaxXhohBcrw0EYby+G/NA52vRSN4N39dxHAIwQ==", os: None, cpu: None, libc: None, bytes: 8877 },
        LockFile { path: "node_modules/pako", name: "pako", version: "1.0.11", integrity: "sha512-4hLB8Py4zZce5s4yd9XzopqwVv/yGNhV1Bl8NTmCq1763HeK2+EwVTv+leGeL13Dnh2wfbqowVPXCIO0z4taYw==", os: None, cpu: None, libc: None, bytes: 204482 },
        LockFile { path: "node_modules/readable-stream", name: "readable-stream", version: "2.3.8", integrity: "sha512-8p0AUk4XODgIewSi0l8Epjs+EVnWiK7NoDIEGU0HhE7+ZyY8D1IMY7odu5lRrFXGg71L15KG8QrPmum45RTtdA==", os: None, cpu: None, libc: None, bytes: 25747 },
        LockFile { path: "node_modules/setimmediate", name: "setimmediate", version: "1.0.5", integrity: "sha512-MATJdZp8sLqDl/68LfQmbP8zKPLQNV6BIZoIgrscFDQ+RsvK/BxeDQOgyxKKoh0y/8h3BqVFnCqQ/gd+reiIXA==", os: None, cpu: None, libc: None, bytes: 3255 },
        LockFile { path: "node_modules/duck", name: "duck", version: "0.1.12", integrity: "sha512-wkctla1O6VfP89gQ+J/yDesM0S7B7XLXjKGzXxMDVFg7uEn706niAtyYovKbyq1oT9YwDcly721/iUWoc8MVRg==", os: None, cpu: None, libc: None, bytes: 5161 },
        LockFile { path: "node_modules/option", name: "option", version: "0.2.4", integrity: "sha512-pkEqbDyl8ou5cpq+VsnQbe/WlEy5qS7xPzMS1U55OCG9KPvwFD46zDbxQIj3egJSFc3D+XhYOPUzz49zQAVy7A==", os: None, cpu: None, libc: None, bytes: 3159 },
        LockFile { path: "node_modules/immediate", name: "immediate", version: "3.0.6", integrity: "sha512-XXOFtyqDjNDAQxVfYxuF7g9Il/IbWmmlQg2MYKOH8ExIT1qg6xc4zyS3HaEEATgs1btfzxq15ciUiY7gjSXRGQ==", os: None, cpu: None, libc: None, bytes: 4905 },
        LockFile { path: "node_modules/core-util-is", name: "core-util-is", version: "1.0.3", integrity: "sha512-ZQBvi1DcpJ4GDqanjucZ2Hj3wEO5pZDS89BWbkcrvdxksJorwUDDZamX9ldFkp9aw2lmBDLgkObEA4DWNJ9FYQ==", os: None, cpu: None, libc: None, bytes: 1897 },
        LockFile { path: "node_modules/inherits", name: "inherits", version: "2.0.4", integrity: "sha512-k/vGaX4/Yla3WzyMCvTQOXYeIHvqOKtnqBduzTHpzpQZzAskKMhZ2K+EnBiSM9zGSoIFeMpXKxa4dYeZIQqewQ==", os: None, cpu: None, libc: None, bytes: 2030 },
        LockFile { path: "node_modules/isarray", name: "isarray", version: "1.0.0", integrity: "sha512-VLghIWNM6ELQzo7zwmcg0NmTVyWKYjvIeM83yjp0wRDTmUnrM678fQbcKBo6n2CJEF0szoG//ytg+TKla89ALQ==", os: None, cpu: None, libc: None, bytes: 2021 },
        LockFile { path: "node_modules/process-nextick-args", name: "process-nextick-args", version: "2.0.1", integrity: "sha512-3ouUOpQhtgrbOa17J7+uxOTpITYWaGP7/AhoR3+A+/1e9skrzelGi/dXzEYyvbxubEF6Wn2ypscTKiKJFFn1ag==", os: None, cpu: None, libc: None, bytes: 1654 },
        LockFile { path: "node_modules/safe-buffer", name: "safe-buffer", version: "5.1.2", integrity: "sha512-Gd2UZBJDkXlY7GbJxfsE8/nvKkUEU1G38c1siN6QP6a9PT9MmHB8GnpscSmMJSoF8LOIrt8ud/wPtojys4G6+g==", os: None, cpu: None, libc: None, bytes: 9822 },
        LockFile { path: "node_modules/string_decoder", name: "string_decoder", version: "1.1.1", integrity: "sha512-n/ShnvDi6FHbbVfviro+WojiFzv+s8MPMHBczVePfUpDJLwoLT0ht1l4YwBCbi8pJAveEEdnkHyPyTP/mzRfwg==", os: None, cpu: None, libc: None, bytes: 4831 },
        LockFile { path: "node_modules/util-deprecate", name: "util-deprecate", version: "1.0.2", integrity: "sha512-EPD5q1uXyFxJpCrLnCc1nHnq3gOa6DZBocAIiI2TaSCA7VCJ1UJDMagCzIkXNsUYfD1daK//LTEQ8xiIbrHtcw==", os: None, cpu: None, libc: None, bytes: 2246 },
    ] },
    LockRoot { pkg: "sharp", version: "0.35.5", files: &[
        LockFile { path: "node_modules/sharp", name: "sharp", version: "0.35.5", integrity: "sha512-Ywn4OnzGukp7CDMrp08RQ50YKmuwG47brZgIVPTvBaaAfQlRlygrRqSrxdCiL9M+LlzLBiJ68IR1QqvzHyjC7g==", os: None, cpu: None, libc: None, bytes: 214749 },
        LockFile { path: "node_modules/@img/colour", name: "@img/colour", version: "1.1.0", integrity: "sha512-Td76q7j57o/tLVdgS746cYARfSyxk8iEfRxewL9h4OMzYhbW4TAcppl0mT4eyqXddh6L/jwoM75mo7ixa/pCeQ==", os: None, cpu: None, libc: None, bytes: 17410 },
        LockFile { path: "node_modules/detect-libc", name: "detect-libc", version: "2.1.2", integrity: "sha512-Btj2BOOO83o3WyH59e8MgXsxEQVcarkUOpEYrubB0urwnN10yQ364rsiByU11nZlqWYZm05i/of7io4mzihBtQ==", os: None, cpu: None, libc: None, bytes: 7776 },
        LockFile { path: "node_modules/semver", name: "semver", version: "7.8.6", integrity: "sha512-9lpSSU4Mly3mrtruwLs1eLK6+gzbzqeBFwRNjIjE+9LuDpWdYctrQlQ3ej1Ilgi7gknpsTRnPoLP8DpCHqHIJw==", os: None, cpu: None, libc: None, bytes: 33566 },
        LockFile { path: "node_modules/@img/sharp-darwin-arm64", name: "@img/sharp-darwin-arm64", version: "0.35.5", integrity: "sha512-QRUlFQ0WxvdWyqqG/WtI3iupfD5rBzmCHXSdPsY91sAtVtTo7Q4cb6zOccZ3gqEqkr0f1As1ehLqmEpDsRf+lg==", os: Some(&["darwin"]), cpu: Some(&["arm64"]), libc: None, bytes: 110737 },
        LockFile { path: "node_modules/@img/sharp-darwin-x64", name: "@img/sharp-darwin-x64", version: "0.35.5", integrity: "sha512-+BR255RhDlpygUpOc/Jdt1nT6DQ3XG/ERo5wbcdOf5Q320dKtPCKPLR1LJs9VGXRaMa8l1uUa0tkCNOXiAxZUw==", os: Some(&["darwin"]), cpu: Some(&["x64"]), libc: None, bytes: 115473 },
        LockFile { path: "node_modules/@img/sharp-freebsd-wasm32", name: "@img/sharp-freebsd-wasm32", version: "0.35.5", integrity: "sha512-Y/z91nEZ4uIBX5X3nfTovjU9lHNKFYbL2lpHCLVNmXQK03VIZvXBBt0KxbPGp2SdGSF+2mQU4e+hQaWOt86iAw==", os: Some(&["freebsd"]), cpu: None, libc: None, bytes: 4682 },
        LockFile { path: "node_modules/@img/sharp-libvips-darwin-arm64", name: "@img/sharp-libvips-darwin-arm64", version: "1.3.4", integrity: "sha512-5R89nBYiRdUlSWJxPhO+GVtaXzXSxKnRu/xqMn3KTA3L9EB9Oy/P+Nn2f2vlhPuUdy/Zusb2DarbyTpGCfEDuw==", os: Some(&["darwin"]), cpu: Some(&["arm64"]), libc: None, bytes: 8341921 },
        LockFile { path: "node_modules/@img/sharp-libvips-darwin-x64", name: "@img/sharp-libvips-darwin-x64", version: "1.3.4", integrity: "sha512-iR2OKH80yi0U+dUplyh3/xdpFvps6YkCwsXenIJxqxR1v9o+xtKTGbS9H7cps+2Vxjc8B1j96p75NmTGjIhtpQ==", os: Some(&["darwin"]), cpu: Some(&["x64"]), libc: None, bytes: 8936495 },
        LockFile { path: "node_modules/@img/sharp-libvips-linux-arm", name: "@img/sharp-libvips-linux-arm", version: "1.3.4", integrity: "sha512-LmRtTsOHuvM2+wlO2Db37dx5MiZhB0FvSunciw48YjdOkZz9KAiRbm8ujeMOA1INqmei5NapFxYEK1D1ZSidmw==", os: Some(&["linux"]), cpu: Some(&["arm"]), libc: None, bytes: 7082055 },
        LockFile { path: "node_modules/@img/sharp-libvips-linux-arm64", name: "@img/sharp-libvips-linux-arm64", version: "1.3.4", integrity: "sha512-Y3dgX/6lE2QhQb+Gxy0WZxfg9MEm/JBjamZpS2IklP7xIQoKN4hzAm7KcMVGtaVDt3neE9OKBC7vAfonA/Lr1A==", os: Some(&["linux"]), cpu: Some(&["arm64"]), libc: Some(&["glibc"]), bytes: 8485392 },
        LockFile { path: "node_modules/@img/sharp-libvips-linux-ppc64", name: "@img/sharp-libvips-linux-ppc64", version: "1.3.4", integrity: "sha512-Le6boB8Tai0Nis+gIxIpKx68UDVVIqdR8Tin5Yf1z2LJJQLDJvCDRqRu+jC2qCoD+eIomonmOwB4smBRxfVpYQ==", os: Some(&["linux"]), cpu: Some(&["ppc64"]), libc: None, bytes: 8274142 },
        LockFile { path: "node_modules/@img/sharp-libvips-linux-riscv64", name: "@img/sharp-libvips-linux-riscv64", version: "1.3.4", integrity: "sha512-aHkkIEHPRdQEegJN20MLmGtxYD9R2wQr3Cwpddnu5+YKMt6Uzax7S9h5gpZTo8wyrGuZSlfQ63OevL5mTyOC7Q==", os: Some(&["linux"]), cpu: Some(&["riscv64"]), libc: None, bytes: 7585547 },
        LockFile { path: "node_modules/@img/sharp-libvips-linux-s390x", name: "@img/sharp-libvips-linux-s390x", version: "1.3.4", integrity: "sha512-ra/mB6MikESDUO7Yg+Mi95bFBb9GsObURuhnOv3OqknjGe9sZrG8tCe9q0xSIGrtLgvgw0gKnFWcK4blSgQOuQ==", os: Some(&["linux"]), cpu: Some(&["s390x"]), libc: None, bytes: 7312373 },
        LockFile { path: "node_modules/@img/sharp-libvips-linux-x64", name: "@img/sharp-libvips-linux-x64", version: "1.3.4", integrity: "sha512-GJ//SSXbnwSDes02umB3nDJLFcQzw8a18V8fyhqr6tV515tOEMdImjjxj1AoafMRz56F3PHgftnj1QEKSU1zkw==", os: Some(&["linux"]), cpu: Some(&["x64"]), libc: Some(&["glibc"]), bytes: 8219515 },
        LockFile { path: "node_modules/@img/sharp-libvips-linuxmusl-arm64", name: "@img/sharp-libvips-linuxmusl-arm64", version: "1.3.4", integrity: "sha512-hvulFwtjUcagsis6BBxHwGFwWoNZjgYmULGVrZcyfNbjA8hKILbRxGg15/7w5HDyXHXUos/j6baAWqnCyQ2DWA==", os: Some(&["linux"]), cpu: Some(&["arm64"]), libc: Some(&["musl"]), bytes: 8526011 },
        LockFile { path: "node_modules/@img/sharp-libvips-linuxmusl-x64", name: "@img/sharp-libvips-linuxmusl-x64", version: "1.3.4", integrity: "sha512-6zXKeE/p39I1AmA3cJG35eyBGNqNddLnUXjhwBnsGjFPWqf5VKkDBEqaEkPDoTEtkxwi2vv8Tcr2mDyP4So7Fg==", os: Some(&["linux"]), cpu: Some(&["x64"]), libc: Some(&["musl"]), bytes: 8269018 },
        LockFile { path: "node_modules/@img/sharp-linux-arm", name: "@img/sharp-linux-arm", version: "0.35.5", integrity: "sha512-LEaXK2WdXVK5ykcw0buWyPMsmLLL2vpHLD6yrNSW+JGEL3BZPA4tpKN6iaMc4AxTTAoaX/sU1rOL51lcIz48ZQ==", os: Some(&["linux"]), cpu: Some(&["arm"]), libc: None, bytes: 101935 },
        LockFile { path: "node_modules/@img/sharp-linux-arm64", name: "@img/sharp-linux-arm64", version: "0.35.5", integrity: "sha512-LYVx5JTsOM2CBzmxreh+nl64/3H6Xb09iSLknqH47z2T2DFFxDeFLP5y4dJwe6H7uGQlHPyEEtIqyo3DYsRwdQ==", os: Some(&["linux"]), cpu: Some(&["arm64"]), libc: Some(&["glibc"]), bytes: 174710 },
        LockFile { path: "node_modules/@img/sharp-linux-ppc64", name: "@img/sharp-linux-ppc64", version: "0.35.5", integrity: "sha512-QVxAAq8evVRI9ia2vqgwrmWucn5Dfv+JdWzj75pD8omHLPSP7f8p20O8jxzjCcuCEQEOtYOZUmX1hkiZ0kdevA==", os: Some(&["linux"]), cpu: Some(&["ppc64"]), libc: None, bytes: 115005 },
        LockFile { path: "node_modules/@img/sharp-linux-riscv64", name: "@img/sharp-linux-riscv64", version: "0.35.5", integrity: "sha512-LtdreXguaavKODPIfzJ4kffx7UNt1omwtK0rch4EBbbSTXPnxWmYSayXdLJw0fJzQ97kHt1gL/yh4tvU+nCyRQ==", os: Some(&["linux"]), cpu: Some(&["riscv64"]), libc: None, bytes: 105196 },
        LockFile { path: "node_modules/@img/sharp-linux-s390x", name: "@img/sharp-linux-s390x", version: "0.35.5", integrity: "sha512-UZasTOFiYzotTsGOCu42BfUzP6Tu6Do/947iRm1RsLKvlllxwGcn4RN27LibGWceix4Y+Pmw3jsnTcCQIgWjqA==", os: Some(&["linux"]), cpu: Some(&["s390x"]), libc: None, bytes: 108341 },
        LockFile { path: "node_modules/@img/sharp-linux-x64", name: "@img/sharp-linux-x64", version: "0.35.5", integrity: "sha512-SxFtLTeJInhAA9Q836kux2vZNeOBQEx658qvbboZScr0wIARym3IcGmW7KpVD5sbVg0Ojy+udFQdayYIZyoNog==", os: Some(&["linux"]), cpu: Some(&["x64"]), libc: Some(&["glibc"]), bytes: 186507 },
        LockFile { path: "node_modules/@img/sharp-linuxmusl-arm64", name: "@img/sharp-linuxmusl-arm64", version: "0.35.5", integrity: "sha512-9HbMclmI1zlNkFRs3z9/eBtDjfD0sGlrX1z6b1qwmiFY5ElDLh4BC0LPBdVp7z1DXFiKlIcznf+ZlsuZzLxQqg==", os: Some(&["linux"]), cpu: Some(&["arm64"]), libc: Some(&["musl"]), bytes: 122760 },
        LockFile { path: "node_modules/@img/sharp-linuxmusl-x64", name: "@img/sharp-linuxmusl-x64", version: "0.35.5", integrity: "sha512-4KOphqB035HrVdqLZfCgMzzERrQkkzOwRhl4OAkRO1YCldbaFjySXMaK534Mo0V+LndnlJk+sbUyLeU0ULyD1A==", os: Some(&["linux"]), cpu: Some(&["x64"]), libc: Some(&["musl"]), bytes: 126941 },
        LockFile { path: "node_modules/@img/sharp-webcontainers-wasm32", name: "@img/sharp-webcontainers-wasm32", version: "0.35.5", integrity: "sha512-hfhF/FmoQyTUkA0bIKFOtw536BQSeBMe6BF6QyWlrPxT754+TFLaZ7sKKTfvvM0yJgKgaYTwnFCIZ/GuDw5SUA==", os: None, cpu: Some(&["wasm32"]), libc: None, bytes: 4683 },
        LockFile { path: "node_modules/@img/sharp-win32-arm64", name: "@img/sharp-win32-arm64", version: "0.35.5", integrity: "sha512-X4t7g+7ZA5DKblCBEXGjUqqemj4vczING/5viFwAL8h4N3qYeyjwdCvRLHi4EdOUI+2Z7UFlp1VM+p/AuEtm6Q==", os: Some(&["win32"]), cpu: Some(&["arm64"]), libc: None, bytes: 7895045 },
        LockFile { path: "node_modules/@img/sharp-win32-ia32", name: "@img/sharp-win32-ia32", version: "0.35.5", integrity: "sha512-5Zm82LoBc43nhwNybZlG7Y1KO//Zhsn306fQl29ZOuStHLGTo3BWL83q3cznX0poxSAMuYL1On/BHBxkBeKr6A==", os: Some(&["win32"]), cpu: Some(&["ia32"]), libc: None, bytes: 8525151 },
        LockFile { path: "node_modules/@img/sharp-win32-x64", name: "@img/sharp-win32-x64", version: "0.35.5", integrity: "sha512-x76eH0vEiHlcMQu8Y8IenntaACtddpT6W0wmXtWrnKcnKI7ME5DdgqhAD6SEWOEl1v2zDvkZDhFA9KnURwpfqg==", os: Some(&["win32"]), cpu: Some(&["x64"]), libc: None, bytes: 8575353 },
        LockFile { path: "node_modules/@img/sharp-wasm32", name: "@img/sharp-wasm32", version: "0.35.5", integrity: "sha512-Ptsga1su4tQx+LLF1ECS9U6nz5kmrXKo6XVbtR48Ke3ZRxxgaWBu7IDtEe1quo8hiupwm6WFqxVlXaSf7IINGQ==", os: None, cpu: None, libc: None, bytes: 3646133 },
        LockFile { path: "node_modules/@emnapi/runtime", name: "@emnapi/runtime", version: "1.11.3", integrity: "sha512-Xz4Tpyki7XyrpbUK1jR1AhdAdaXyhhY4lZ3neLodmhpuWfy2PAQN5B46sAiU4liOXGLkHypn/qU+jvfWSCYYLA==", os: None, cpu: None, libc: None, bytes: 68501 },
        LockFile { path: "node_modules/tslib", name: "tslib", version: "2.9.1", integrity: "sha512-a4Ux9VKuIMHsOS7ENbEq6hK2ZGYIT27Rtl0E4eD9KqwxhKiQeMZE/9xb3IdYwWaSOyIBQLExhQgXDTYoiCxnWA==", os: None, cpu: None, libc: None, bytes: 19229 },
    ] },
    LockRoot { pkg: "tesseract.js", version: "6.0.1", files: &[
        LockFile { path: "node_modules/tesseract.js", name: "tesseract.js", version: "6.0.1", integrity: "sha512-/sPvMvrCtgxnNRCjbTYbr7BRu0yfWDsMZQ2a/T5aN/L1t8wUQN6tTWv6p6FwzpoEBA0jrN2UD2SX4QQFRdoDbA==", os: None, cpu: None, libc: None, bytes: 616142 },
        LockFile { path: "node_modules/bmp-js", name: "bmp-js", version: "0.1.0", integrity: "sha512-vHdS19CnY3hwiNdkaqk93DvjVLfbEcI8mys4UjuWrlX1haDmroo8o4xCzh4wD6DGV6HxRCyauwhHRqMTfERtjw==", os: None, cpu: None, libc: None, bytes: 43502 },
        LockFile { path: "node_modules/idb-keyval", name: "idb-keyval", version: "6.3.0", integrity: "sha512-um+2dgAWmYsu615EXpWVwSmapJhON0G43t3Ka/EVaohzPQXSMqKEqeDK/oIW3Ow+BXaF2PvSc+oBTFp793A5Ow==", os: None, cpu: None, libc: None, bytes: 8152 },
        LockFile { path: "node_modules/is-url", name: "is-url", version: "1.2.4", integrity: "sha512-ITvGim8FhRiYe4IQ5uHSkj7pVaPDrCTkNd3yq3cV7iZAcJdHTUMPMEHcqSOy9xZ9qFenQCvi+2wjH9a1nXqHww==", os: None, cpu: None, libc: None, bytes: 2466 },
        LockFile { path: "node_modules/node-fetch", name: "node-fetch", version: "2.7.0", integrity: "sha512-c4FRfUm/dbcWZ7U+1Wq0AwCyFL+3nt2bEw05wfxSz+DWpWsitgmSgYmy2dQdWyKC1694ELPqMs/YzUSNozLt8A==", os: None, cpu: None, libc: None, bytes: 44644 },
        LockFile { path: "node_modules/opencollective-postinstall", name: "opencollective-postinstall", version: "2.0.3", integrity: "sha512-8AV/sCtuzUeTo8gQK5qDZzARrulB3egtLzFgteqB2tcT4Mw7B8Kt7JcDHmltjz6FOAHsvTevk70gZEbhM4ZS9Q==", os: None, cpu: None, libc: None, bytes: 1947 },
        LockFile { path: "node_modules/regenerator-runtime", name: "regenerator-runtime", version: "0.13.11", integrity: "sha512-kY1AZVr2Ra+t+piVaJ4gxaFaReZVH40AKNo7UCX6W+dEwBo/2oZJzqfuN1qLq1oL45o56cPaTXELwrTh8Fpggg==", os: None, cpu: None, libc: None, bytes: 8520 },
        LockFile { path: "node_modules/tesseract.js-core", name: "tesseract.js-core", version: "6.1.2", integrity: "sha512-pv4GjmramjdObhDyR1q85Td8X60Puu/lGQn7Kw2id05LLgHhAcWgnz6xSdMCSxBMWjQDmMyDXPTC2aqADdpiow==", os: None, cpu: None, libc: None, bytes: 11339835 },
        LockFile { path: "node_modules/wasm-feature-detect", name: "wasm-feature-detect", version: "1.9.0", integrity: "sha512-zonE+xlIIYtxPy++L24ow0hAD8CICb4+FgPyROd3buyXIqsJvUEDkBgfCCoXOd1Hu3DUr0GOfnPIdcGV+YpNaA==", os: None, cpu: None, libc: None, bytes: 8247 },
        LockFile { path: "node_modules/zlibjs", name: "zlibjs", version: "0.3.1", integrity: "sha512-+J9RrgTKOmlxFSDHo0pI1xM6BLVUv+o0ZT9ANtCxGkjIVCCUdx9alUF8Gm+dGLKbkkkidWIHFDZHDMpfITt4+w==", os: None, cpu: None, libc: None, bytes: 1119325 },
        LockFile { path: "node_modules/whatwg-url", name: "whatwg-url", version: "5.0.0", integrity: "sha512-saE57nupxk6v3HY35+jzBwYa0rKSy0XR8JSxZPwgLr7ys0IBzhGviA1/TUGJLmSVqs8pb9AnvICXEuOHLprYTw==", os: None, cpu: None, libc: None, bytes: 11073 },
        LockFile { path: "node_modules/encoding", name: "encoding", version: "0.1.14", integrity: "sha512-pqH+jIxIhwX5U4w+Tnu3jjowTo5QTACbqef2C5Cw2RhApr7COQqgnai53u8VbtqjWRcSoAcTf7uZ62dO5kC8Iw==", os: None, cpu: None, libc: None, bytes: 2455 },
        LockFile { path: "node_modules/tr46", name: "tr46", version: "0.0.3", integrity: "sha512-N3WMsuqV66lT30CrXNbEjx4GEwlow3v6rr4mCcv6prnfwhS01rkgyFdjPNBYd9br7LpXV1+Emh01fHnq2Gdgrw==", os: None, cpu: None, libc: None, bytes: 64681 },
        LockFile { path: "node_modules/webidl-conversions", name: "webidl-conversions", version: "3.0.1", integrity: "sha512-2JAn3z8AR6rjK8Sm8orRC0h/bcl/DqL7tRPdGZ4I1CjdF+EaMLmYxBHyXuKL849eucPFhvBoxMsflfOb8kxaeQ==", os: None, cpu: None, libc: None, bytes: 4727 },
        LockFile { path: "node_modules/iconv-lite", name: "iconv-lite", version: "0.7.3", integrity: "sha512-IKXpvIzjnC9XTAUbVBcMfGS0EPaIXtW6v+zr+RRp+hqULEpo0owZax6wyRwPOJbWbzjYspQwusTsfVr0ifh4uQ==", os: None, cpu: None, libc: None, bytes: 189859 },
        LockFile { path: "node_modules/safer-buffer", name: "safer-buffer", version: "2.1.2", integrity: "sha512-YZo3K82SD7Riyi0E1EQPojLz7kpepnSQI9IyPbHHg1XXXevb5dJI7tpyN2ADxGcQbHG7vcyRHk0cbwqcQriUtg==", os: None, cpu: None, libc: None, bytes: 12035 },
    ] },
    LockRoot { pkg: "ts-fsrs", version: "6.0.0", files: &[
        LockFile { path: "node_modules/ts-fsrs", name: "ts-fsrs", version: "6.0.0", integrity: "sha512-kX03GIEhXgBtUrgZuv7k7Aax8oYF3GCO0lASqJFw/8cvvI7qjE83J8IzFhHugux7//W0yquG7zidk3e9NRgEwg==", os: None, cpu: None, libc: None, bytes: 171657 },
        LockFile { path: "node_modules/@open-spaced-repetition/srs-kit", name: "@open-spaced-repetition/srs-kit", version: "1.0.0", integrity: "sha512-f++JAMpRw7Yh1U4JcHzTtVknJ1bYKz/4yejsus6TRl+ueGJpvexNBrOoqaeUWCgH/e1j046oiqjzy4Nf4RW/vw==", os: None, cpu: None, libc: None, bytes: 76216 },
    ] },
];

/// Package names only the optional packages need: the lean installer leaves them out.
pub static LEAN_EXCLUDES: [&str; 79] = [
    "@agentclientprotocol/sdk",
    "@emnapi/runtime",
    "@img/colour",
    "@img/sharp-darwin-arm64",
    "@img/sharp-darwin-x64",
    "@img/sharp-freebsd-wasm32",
    "@img/sharp-libvips-darwin-arm64",
    "@img/sharp-libvips-darwin-x64",
    "@img/sharp-libvips-linux-arm",
    "@img/sharp-libvips-linux-arm64",
    "@img/sharp-libvips-linux-ppc64",
    "@img/sharp-libvips-linux-riscv64",
    "@img/sharp-libvips-linux-s390x",
    "@img/sharp-libvips-linux-x64",
    "@img/sharp-libvips-linuxmusl-arm64",
    "@img/sharp-libvips-linuxmusl-x64",
    "@img/sharp-linux-arm",
    "@img/sharp-linux-arm64",
    "@img/sharp-linux-ppc64",
    "@img/sharp-linux-riscv64",
    "@img/sharp-linux-s390x",
    "@img/sharp-linux-x64",
    "@img/sharp-linuxmusl-arm64",
    "@img/sharp-linuxmusl-x64",
    "@img/sharp-wasm32",
    "@img/sharp-webcontainers-wasm32",
    "@img/sharp-win32-arm64",
    "@img/sharp-win32-ia32",
    "@img/sharp-win32-x64",
    "@lydell/node-pty",
    "@lydell/node-pty-darwin-arm64",
    "@lydell/node-pty-darwin-x64",
    "@lydell/node-pty-linux-arm64",
    "@lydell/node-pty-linux-x64",
    "@lydell/node-pty-win32-arm64",
    "@lydell/node-pty-win32-x64",
    "@open-spaced-repetition/srs-kit",
    "@xmldom/xmldom",
    "argparse",
    "base64-js",
    "bmp-js",
    "core-util-is",
    "detect-libc",
    "dingbat-to-unicode",
    "docx",
    "duck",
    "encoding",
    "fflate",
    "iconv-lite",
    "idb-keyval",
    "immediate",
    "is-url",
    "isarray",
    "jszip",
    "lie",
    "lop",
    "mammoth",
    "nanoid",
    "node-fetch",
    "opencollective-postinstall",
    "option",
    "pako",
    "process-nextick-args",
    "regenerator-runtime",
    "safer-buffer",
    "setimmediate",
    "sharp",
    "sprintf-js",
    "tesseract.js",
    "tesseract.js-core",
    "tr46",
    "ts-fsrs",
    "tslib",
    "underscore",
    "wasm-feature-detect",
    "webidl-conversions",
    "whatwg-url",
    "xmlbuilder",
    "zlibjs",
];
