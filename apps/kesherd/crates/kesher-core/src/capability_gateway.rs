//! The tool-call authorization gateway: the logic of packages/core/src/capability-gateway.ts. Library only: nothing
//! calls it yet. A call runs only with a capability token signed (Ed25519) for exactly that tool, those arguments and
//! that workspace root, until it expires, and once. The key file and the spent nonces are behind [`Files`].

use std::collections::BTreeMap;
use std::path::Path;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use grep_matcher::Matcher;
use kesher_base::js::{len, pattern};
use kesher_base::json::Value;

use crate::agent_files::resolve_in_workspace;
use crate::parts_manifest::base64;

const DOMAIN: &str = "kesher-capability-v1.";
/// Default token lifetime: one call, so short.
pub const CAPABILITY_TTL_MS: f64 = 60_000.0;
const MAX_TOKEN: usize = 8192;

/// The key file and the nonce file.
pub trait Files {
    /// The text of a file, `None` when it cannot be read.
    fn read(&self, file: &Path) -> Option<String>;
    /// Writes a whole file at once, readable by its owner only.
    ///
    /// # Errors
    /// When the disk refuses.
    fn write(&self, file: &Path, text: &str) -> std::io::Result<()>;
}

/// The real disk.
pub struct Disk;

impl Files for Disk {
    fn read(&self, file: &Path) -> Option<String> {
        std::fs::read(file).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
    }
    fn write(&self, file: &Path, text: &str) -> std::io::Result<()> {
        crate::settings_store::write_safe(file, text.as_bytes())
    }
}

/// Random bytes from the system.
///
/// # Errors
/// When there is no random source.
pub fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "no random source")?;
    Ok(bytes)
}

fn base64url(data: &[u8]) -> String {
    crate::websocket::base64(data).trim_end_matches('=').replace('+', "-").replace('/', "_")
}

/// The canonical JSON of a value: object keys sorted at every level.
pub fn canonical_json(value: &Value) -> String {
    match value {
        Value::Arr(items) => format!("[{}]", items.iter().map(canonical_json).collect::<Vec<_>>().join(",")),
        Value::Obj(fields) => {
            // A repeated key keeps its last value, as `JSON.parse` does; keys sort by UTF-16 units.
            let sorted: BTreeMap<Vec<u16>, (&str, &Value)> = fields.iter().map(|(k, v)| (k.encode_utf16().collect(), (k.as_str(), v))).collect();
            let fields: Vec<_> = sorted.values().map(|(k, v)| format!("{}:{}", Value::text(*k).write(), canonical_json(v))).collect();
            format!("{{{}}}", fields.join(","))
        }
        Value::Num(_) => Value::number(value.as_f64().unwrap_or(f64::NAN)).write(),
        value => value.write(),
    }
}

/// The hash a token binds a call's arguments with.
pub fn args_hash(args: Option<&Value>) -> String {
    let empty = Value::Obj(Vec::new());
    let args = args.filter(|a| !matches!(a, Value::Null)).unwrap_or(&empty);
    crate::hash::sha256(canonical_json(args).as_bytes())
}

/// Argument names that hold a path (lower case, without `-` and `_`).
const PATH_KEYS: [&str; 18] = ["path", "paths", "file", "files", "filepath", "filename", "dir", "directory", "folder", "cwd", "root", "workdir", "target", "source", "src", "dest", "destination", "uri"];

fn is_path_key(key: &str) -> bool {
    let k = key.to_lowercase().replace(['-', '_'], "");
    PATH_KEYS.contains(&k.as_str()) || ["path", "paths", "file", "files", "dir", "directory", "folder"].iter().any(|end| k.ends_with(end))
}

/// `decodeURIComponent`, `None` where it throws.
fn decode_component(text: &str) -> Option<String> {
    let mut out = Vec::new();
    let mut bytes = text.bytes();
    while let Some(b) = bytes.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        let hex = |b: Option<u8>| char::from(b?).to_digit(16);
        let (high, low) = (hex(bytes.next())?, hex(bytes.next())?);
        out.push((high * 16 + low) as u8);
    }
    String::from_utf8(out).ok()
}

/// `new URL(v).pathname` of a `file:` address, percent-encoding left as written; `None` where the URL is refused.
fn url_path(v: &str) -> Option<String> {
    let cleaned: String = v.trim_end_matches(|c: char| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let rest = cleaned.get(5..)?.split(['?', '#']).next()?.replace('\\', "/");
    let path = match rest.strip_prefix("//") {
        Some(after) => {
            let (host, path) = after.split_at(after.find('/').unwrap_or(after.len()));
            let drive = host.len() == 2 && host.as_bytes()[0].is_ascii_alphabetic() && host.ends_with([':', '|']);
            if drive {
                after
            } else if host.contains([' ', '<', '>', '^', '|', '%', '@', ':', '[', ']']) {
                return None;
            } else {
                path
            }
        }
        None => &rest,
    };
    let mut parts: Vec<&str> = Vec::new();
    let segments: Vec<&str> = path.strip_prefix('/').unwrap_or(path).split('/').collect();
    for (n, segment) in segments.iter().enumerate() {
        let dots = segment.to_ascii_lowercase().replace("%2e", ".");
        if dots == ".." {
            parts.pop();
        } else if dots != "." {
            parts.push(segment);
            continue;
        }
        if n + 1 == segments.len() {
            parts.push("");
        }
    }
    Some(format!("/{}", parts.join("/")))
}

fn without_drive_slash(path: &str) -> &str {
    let b = path.as_bytes();
    let drive = b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':';
    if drive { &path[1..] } else { path }
}

fn take(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Str(s) => {
            if s.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("file:")) {
                let decoded = url_path(s).and_then(|p| decode_component(without_drive_slash(&p)));
                out.push(decoded.unwrap_or_else(|| s.clone()));
            } else if !pattern(r"^[a-z][a-z0-9+.-]+://", true).is_match(s.as_bytes()).unwrap_or(false) {
                out.push(s.clone());
            }
        }
        Value::Arr(items) => items.iter().for_each(|x| take(x, out)),
        _ => {}
    }
}

fn walk(v: &Value, depth: usize, extra: &[String], out: &mut Vec<String>) {
    if depth > 20 {
        return;
    }
    match v {
        Value::Arr(items) => items.iter().for_each(|x| walk(x, depth + 1, extra, out)),
        Value::Obj(fields) => {
            for (k, x) in fields {
                if is_path_key(k) || extra.contains(k) {
                    take(x, out);
                }
                walk(x, depth + 1, extra, out);
            }
        }
        _ => {}
    }
}

/// The path arguments of a call: strings (or arrays of strings) under a path-like name, at any depth. A `file:` address
/// counts as its path; other addresses are not paths.
pub fn path_arguments(args: &Value, extra_keys: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    walk(args, 0, extra_keys, &mut out);
    out
}

/// Mints capability tokens with this computer's Ed25519 key.
pub struct CapabilityMinter {
    key: Ed25519KeyPair,
    /// The raw 32-byte public key, base64url (give it to the gateway).
    pub public_key: String,
}

impl CapabilityMinter {
    /// A minter from a raw 32-byte seed.
    ///
    /// # Errors
    /// When the seed is not 32 bytes.
    pub fn from_seed(seed: &[u8]) -> Result<Self, String> {
        let key = Ed25519KeyPair::from_seed_unchecked(seed).map_err(|_| "an Ed25519 seed must be 32 bytes")?;
        let public_key = base64url(key.public_key().as_ref());
        Ok(Self { key, public_key })
    }

    /// Loads the seed from a file in the data folder, or makes one when it is missing or broken.
    ///
    /// # Errors
    /// When a new key cannot be made or saved.
    pub fn from_file(files: &dyn Files, file: &Path) -> Result<Self, String> {
        let raw = files.read(file).unwrap_or_default();
        let mut seed = base64(kesher_base::js::trim(&raw));
        if seed.len() != 32 {
            seed = random::<32>()?.to_vec();
            files.write(file, &base64url(&seed)).map_err(|e| e.to_string())?;
        }
        Self::from_seed(&seed)
    }

    /// Mints a token for exactly one call. `nonce` is 16 bytes from [`random`].
    ///
    /// # Errors
    /// When the root is not absolute.
    pub fn mint(&self, tool: &str, args: Option<&Value>, root: &str, now: f64, ttl_ms: f64, nonce: [u8; 16]) -> Result<(String, Value), String> {
        // As node's `path.isAbsolute`: on Windows `\\x` and `/x` count, without a drive.
        if !Path::new(root).has_root() {
            return Err("workspace_root must be an absolute path".into());
        }
        let claims = Value::Obj(vec![
            ("v".into(), Value::number(1.0)),
            ("tool".into(), Value::text(tool)),
            ("args".into(), Value::text(args_hash(args))),
            ("root".into(), Value::text(root)),
            ("exp".into(), Value::number(now + ttl_ms)),
            ("nonce".into(), Value::text(base64url(&nonce))),
        ]);
        let payload = base64url(claims.write().as_bytes());
        let signature = self.key.sign(format!("{DOMAIN}{payload}").as_bytes());
        Ok((format!("{payload}.{}", base64url(signature.as_ref())), claims))
    }
}

/// Why a call was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub reason: &'static str,
    pub detail: Option<String>,
}

fn refuse<T>(reason: &'static str) -> Result<T, Refusal> {
    Err(Refusal { reason, detail: None })
}

/// Verifies capability tokens and decides whether a call may run.
pub struct CapabilityGateway<'a> {
    key: Vec<u8>,
    files: &'a dyn Files,
    workspace_root: Option<String>,
    nonce_file: Option<&'a Path>,
    path_keys: Vec<String>,
    /// Spent nonce to its token's expiry.
    spent: Vec<(String, f64)>,
    loaded: bool,
}

impl<'a> CapabilityGateway<'a> {
    /// `public_key` is the minter's, base64url.
    ///
    /// # Errors
    /// When the public key is not 32 bytes.
    pub fn new(public_key: &str, files: &'a dyn Files, workspace_root: Option<String>, nonce_file: Option<&'a Path>, path_keys: Vec<String>) -> Result<Self, String> {
        let key = base64(public_key);
        if key.len() != 32 {
            return Err("an Ed25519 public key must be 32 bytes".into());
        }
        Ok(Self { key, files, workspace_root, nonce_file, path_keys, spent: Vec::new(), loaded: false })
    }

    fn load(&mut self, now: f64) {
        if std::mem::replace(&mut self.loaded, true) {
            return;
        }
        let raw = self.nonce_file.and_then(|f| self.files.read(f)).unwrap_or_default();
        if let Some(Value::Obj(fields)) = Value::parse(&raw) {
            for (nonce, expiry) in &fields {
                if let Some(expiry) = expiry.as_f64().filter(|&e| e >= now) {
                    self.spent.push((nonce.clone(), expiry));
                }
            }
        }
    }

    fn persist(&mut self, now: f64) -> bool {
        let Some(file) = self.nonce_file else { return true };
        self.spent.retain(|(_, e)| *e >= now);
        let map = Value::Obj(self.spent.iter().map(|(n, e)| (n.clone(), Value::number(*e))).collect());
        self.files.write(file, &map.write()).is_ok()
    }

    /// The claims of a well-signed, well-formed token, or why not.
    fn check(&self, token: &str) -> Result<Value, Refusal> {
        if len(token) > MAX_TOKEN {
            return refuse("malformed");
        }
        let mut parts = token.split('.');
        let (payload, signature) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let word = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if parts.next().is_some() || !word(payload) || !word(signature) {
            return refuse("malformed");
        }
        let signed = format!("{DOMAIN}{payload}");
        if UnparsedPublicKey::new(&ED25519, &self.key).verify(signed.as_bytes(), &base64(signature)).is_err() {
            return refuse("bad-signature");
        }
        let Some(c) = Value::parse(&String::from_utf8_lossy(&base64(payload))) else { return refuse("malformed") };
        let text = |key| c.get(key).and_then(Value::as_str);
        let ok = c.get("v").and_then(Value::as_f64) == Some(1.0)
            && text("tool").is_some()
            && text("args").is_some_and(|a| a.len() == 64 && a.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
            && text("root").is_some_and(|r| Path::new(r).has_root())
            && c.get("exp").and_then(Value::as_f64).is_some()
            && text("nonce").is_some_and(|n| len(n) >= 16);
        if ok { Ok(c) } else { refuse("malformed") }
    }

    /// Decides whether a call may run with a token and gives the claims. Spends the token only when every check passes,
    /// and saves it as spent before saying yes. `clock` gives the time in milliseconds.
    ///
    /// # Errors
    /// The reason the call is refused.
    pub fn authorize(&mut self, token: &str, tool: &str, args: Option<&Value>, clock: &dyn Fn() -> f64) -> Result<Value, Refusal> {
        self.load(clock());
        let claims = self.check(token)?;
        let text = |key| claims.get(key).and_then(Value::as_str).unwrap_or("");
        let (nonce, root) = (text("nonce"), text("root"));
        let expiry = claims.get("exp").and_then(Value::as_f64).unwrap_or(0.0);
        if clock() > expiry {
            return refuse("expired");
        }
        if self.spent.iter().any(|(n, _)| n == nonce) {
            return refuse("replayed");
        }
        if tool != text("tool") {
            return Err(Refusal { reason: "tool-mismatch", detail: Some(format!("token is for {}", text("tool"))) });
        }
        if args_hash(args) != text("args") {
            return refuse("args-mismatch");
        }
        if self.workspace_root.as_deref().is_some_and(|w| w != root) {
            return refuse("root-mismatch");
        }
        for path in args.map_or_else(Vec::new, |a| path_arguments(a, &self.path_keys)) {
            if let Err(e) = resolve_in_workspace(Path::new(root), &path) {
                return Err(Refusal { reason: "path-outside", detail: Some(e) });
            }
        }
        // The path checks took time: check the clock again.
        let now = clock();
        if now > expiry {
            return refuse("expired");
        }
        self.spent.push((nonce.to_string(), expiry));
        if !self.persist(now) {
            return refuse("store-error");
        }
        Ok(claims)
    }
}
