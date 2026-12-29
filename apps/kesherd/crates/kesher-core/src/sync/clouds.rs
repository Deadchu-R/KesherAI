//! Google Drive (packages/core/src/google.ts: the token and the library files) and OneDrive (onedrive.ts) as
//! [`CloudStore`]s. Change both sides together. Signing in is not here; these start from a saved refresh token, which
//! is never put in an error text. No call is retried: a pass that failed is run again.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::{lock, CloudStore, Kind, RemoteItem};
use crate::engines::js::encode_component;
use crate::json::Value;
use crate::net::https::{Https, Limits};
use crate::net::loopback::HttpResponse;
use crate::providers::local::percent_decode;
use crate::travel_weather::form_encode;

/// One HTTP call. A `GET` may follow redirects, without the `authorization` header once the host changes.
pub trait Transport: Send + Sync {
    fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8]) -> Result<HttpResponse, String>;
}

/// The public clouds, over verified TLS.
pub struct Web;

impl Transport for Web {
    fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8]) -> Result<HttpResponse, String> {
        let limits = Limits { timeout: Duration::from_secs(300), max: 128 * 1024 * 1024, ..Limits::default() };
        let https = Https::system()?;
        match method {
            "GET" => https.get(url, headers, limits),
            _ => https.send(method, url, headers, body, limits),
        }
    }
}

/// The saved sign-in.
pub trait Account: Send + Sync {
    fn refresh_token(&self) -> Option<String>;
    /// Saves a rotated refresh token.
    ///
    /// # Errors
    /// When the config could not be written; it is tried again at the next refresh.
    fn keep_refresh_token(&self, token: &str) -> Result<(), String>;
}

/// The Google sign-in, which also remembers the KesherAI folder.
pub trait DriveAccount: Account {
    fn folder(&self) -> Option<String>;
    fn keep_folder(&self, id: &str) -> Result<(), String>;
}

/// The application's own id (Google desktop apps also have a secret).
#[derive(Clone, Default)]
pub struct Client {
    pub id: String,
    pub secret: Option<String>,
}

#[derive(Default)]
struct Access {
    /// The saved refresh token all of this belongs to; another one (signed in again) starts over.
    of: String,
    token: Option<(String, Instant)>,
    /// A rotated token: the old one may already be dead, so it stays here until it is saved.
    rotated: Option<String>,
}

struct Refresh<'a> {
    url: String,
    client: &'a Client,
    scope: Option<&'a str>,
    who: &'a str,
    /// The first line of the service's reason only.
    short: bool,
    not_connected: &'a str,
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// An access token from the saved refresh token; one refresh at a time, so a rotating token is sent once.
fn access_token(http: &dyn Transport, account: &dyn Account, access: &Mutex<Access>, refresh: &Refresh) -> Result<String, String> {
    let mut held = lock(access);
    let saved = account.refresh_token().ok_or(refresh.not_connected)?;
    if saved != held.of {
        *held = Access { of: saved.clone(), ..Access::default() };
    }
    if let Some((token, until)) = &held.token {
        if Instant::now() < *until {
            return Ok(token.clone());
        }
    }
    let used = held.rotated.clone().unwrap_or_else(|| saved.clone());
    let mut fields = vec![("client_id", refresh.client.id.as_str())];
    if let Some(secret) = &refresh.client.secret {
        fields.push(("client_secret", secret));
    }
    if let Some(scope) = refresh.scope {
        fields.push(("scope", scope));
    }
    fields.push(("grant_type", "refresh_token"));
    fields.push(("refresh_token", &used));
    let body: Vec<String> = fields.iter().map(|(k, v)| format!("{k}={}", form_encode(v))).collect();
    let answer = http.send("POST", &refresh.url, &[("content-type", "application/x-www-form-urlencoded")], body.join("&").as_bytes())?;
    let json = Value::parse(&String::from_utf8_lossy(&answer.body)).unwrap_or(Value::Null);
    if !(200..300).contains(&answer.status) {
        let why = text(&json, "error_description").or_else(|| text(&json, "error")).map_or_else(|| answer.status.to_string(), str::to_string);
        let why = if refresh.short { why.split("\r\n").next().unwrap_or_default() } else { &why };
        return Err(format!("{} sign-in failed: {why}", refresh.who));
    }
    // Signed out (or in again) while the service was answering: the answer must not bring the old sign-in back.
    if account.refresh_token().as_deref() != Some(saved.as_str()) {
        return Err(refresh.not_connected.into());
    }
    let token = text(&json, "access_token").ok_or_else(|| format!("{} sign-in failed: no access token", refresh.who))?.to_string();
    if let Some(next) = text(&json, "refresh_token").filter(|next| *next != used) {
        held.rotated = Some(next.to_string());
    }
    if let Some(next) = held.rotated.clone() {
        if account.keep_refresh_token(&next).is_ok() {
            held.rotated = None;
            held.of = next;
        }
    }
    let lives = json.get("expires_in").and_then(Value::as_f64).unwrap_or(0.0);
    held.token = Some((token.clone(), Instant::now() + Duration::from_secs((lives - 60.0).max(0.0) as u64)));
    Ok(token)
}

/// The answer's JSON, or `who answered <status>: <start of the text>`. A 204 is `null`.
fn answered(who: &str, answer: &HttpResponse) -> Result<Value, String> {
    if !(200..300).contains(&answer.status) {
        let body = String::from_utf8_lossy(&answer.body);
        let start: Vec<u16> = body.encode_utf16().take(200).collect();
        return Err(format!("{who} answered {}: {}", answer.status, String::from_utf16_lossy(&start)));
    }
    if answer.status == 204 {
        return Ok(Value::Null);
    }
    Value::parse(&String::from_utf8_lossy(&answer.body)).ok_or_else(|| format!("{who} answered something that is not JSON"))
}

fn object(members: &[(&str, Value)]) -> Value {
    Value::Obj(members.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())
}

fn list<'a>(value: &'a Value, key: &str) -> Result<&'a [Value], String> {
    match value.get(key) {
        Some(Value::Arr(items)) => Ok(items),
        _ => Err(format!("the cloud's answer has no {key}")),
    }
}

// --- Google Drive ---------------------------------------------------------------------------------------------------

const FOLDER_NAME: &str = "KesherAI";
const FOLDER_MIME: &str = "application/vnd.google-apps.folder";

/// Google's addresses.
#[derive(Clone)]
pub struct GoogleEndpoints {
    pub token: String,
    pub api: String,
    pub upload: String,
}

impl Default for GoogleEndpoints {
    fn default() -> Self {
        GoogleEndpoints {
            token: "https://oauth2.googleapis.com/token".into(),
            api: "https://www.googleapis.com/drive/v3".into(),
            upload: "https://www.googleapis.com/upload/drive/v3".into(),
        }
    }
}

/// The KesherAI folder in Google Drive: one file per item, `<kind>-<id>.json`, with the item's time on the file.
pub struct GoogleCloud<T: Transport, A: DriveAccount> {
    http: T,
    account: A,
    client: Client,
    endpoints: GoogleEndpoints,
    access: Mutex<Access>,
    /// File ids by name, as seen.
    ids: Mutex<HashMap<String, String>>,
}

impl<T: Transport, A: DriveAccount> GoogleCloud<T, A> {
    pub fn new(http: T, account: A, client: Client, endpoints: GoogleEndpoints) -> Self {
        GoogleCloud { http, account, client, endpoints, access: Mutex::default(), ids: Mutex::default() }
    }

    fn call(&self, method: &str, url: &str, content_type: Option<&str>, body: &[u8]) -> Result<Value, String> {
        let refresh = Refresh { url: self.endpoints.token.clone(), client: &self.client, scope: None, who: "Google", short: false, not_connected: "Not connected to Google Drive." };
        let bearer = format!("Bearer {}", access_token(&self.http, &self.account, &self.access, &refresh)?);
        let mut headers = vec![("authorization", bearer.as_str())];
        if let Some(content_type) = content_type {
            headers.push(("content-type", content_type));
        }
        answered("Google", &self.http.send(method, url, &headers, body)?)
    }

    fn new_id(made: &Value) -> Result<String, String> {
        text(made, "id").map(str::to_string).ok_or_else(|| "Google did not say which file it made".into())
    }

    /// The id of the KesherAI folder, made the first time.
    fn folder(&self) -> Result<String, String> {
        if let Some(id) = self.account.folder().filter(|id| !id.is_empty()) {
            return Ok(id);
        }
        let api = &self.endpoints.api;
        let q = encode_component(&format!("name='{FOLDER_NAME}' and mimeType='{FOLDER_MIME}' and trashed=false"));
        // The oldest one, so computers that sign in later all use the same folder.
        let found = self.call("GET", &format!("{api}/files?q={q}&fields=files(id)&orderBy=createdTime"), None, &[])?;
        let id = match list(&found, "files")?.first() {
            Some(first) => Self::new_id(first)?,
            None => {
                let meta = object(&[("name", Value::text(FOLDER_NAME)), ("mimeType", Value::text(FOLDER_MIME))]);
                Self::new_id(&self.call("POST", &format!("{api}/files?fields=id"), Some("application/json"), meta.write().as_bytes())?)?
            }
        };
        self.account.keep_folder(&id)?;
        Ok(id)
    }

    fn file_id(&self, name: &str) -> Result<Option<String>, String> {
        if !lock(&self.ids).contains_key(name) {
            self.list()?;
        }
        Ok(lock(&self.ids).get(name).cloned())
    }
}

impl<T: Transport, A: DriveAccount> CloudStore for GoogleCloud<T, A> {
    fn connected(&self) -> bool {
        self.account.refresh_token().is_some()
    }

    fn list(&self) -> Result<Vec<RemoteItem>, String> {
        let folder = self.folder()?;
        let mut items = Vec::new();
        let mut page: Option<String> = None;
        loop {
            let q = encode_component(&format!("'{folder}' in parents and trashed=false"));
            let next = page.as_deref().map(|p| format!("&pageToken={}", encode_component(p))).unwrap_or_default();
            let url = format!("{}/files?q={q}&pageSize=1000&fields=nextPageToken,files(id,name,appProperties){next}", self.endpoints.api);
            let answer = self.call("GET", &url, None, &[])?;
            for file in list(&answer, "files")? {
                let a = |key| file.get("appProperties").and_then(|p| text(p, key)).filter(|v| !v.is_empty());
                let (Some(kind), Some(id), Some(at)) = (a("kind").and_then(Kind::parse), a("id"), a("updatedAt")) else { continue };
                let file_id = Self::new_id(file)?;
                if let Some(name) = text(file, "name") {
                    lock(&self.ids).insert(name.to_string(), file_id.clone());
                }
                items.push(RemoteItem { file_id, kind, id: id.to_string(), updated_at: at.to_string() });
            }
            page = text(&answer, "nextPageToken").filter(|p| !p.is_empty()).map(str::to_string);
            if page.is_none() {
                return Ok(items);
            }
        }
    }

    fn download(&self, file_id: &str) -> Result<Value, String> {
        self.call("GET", &format!("{}/files/{}?alt=media", self.endpoints.api, encode_component(file_id)), None, &[])
    }

    fn upload(&self, kind: Kind, id: &str, value: &Value) -> Result<(), String> {
        let name = format!("{}-{id}.json", kind.as_str());
        // Another computer may have trashed or deleted the cached file, or the whole folder: then once more, afresh.
        match self.put(&name, kind, id, value) {
            Ok(true) => return Ok(()),
            Ok(false) => {}
            Err(why) if why.starts_with("Google answered 404:") => {}
            Err(why) => return Err(why),
        }
        lock(&self.ids).remove(&name);
        self.drop_gone_folder()?;
        self.put(&name, kind, id, value).map(drop)
    }

    /// Moves every file of that name to the Drive trash (recoverable for 30 days): two computers can each have made
    /// one.
    fn remove(&self, kind: Kind, id: &str) -> Result<(), String> {
        let name = format!("{}-{id}.json", kind.as_str());
        let folder = self.folder()?;
        let quoted = name.replace('\\', "\\\\").replace('\'', "\\'");
        let q = encode_component(&format!("name='{quoted}' and '{folder}' in parents and trashed=false"));
        let mut found = Vec::new();
        let mut page: Option<String> = None;
        loop {
            let next = page.as_deref().map(|p| format!("&pageToken={}", encode_component(p))).unwrap_or_default();
            let url = format!("{}/files?q={q}&pageSize=1000&fields=nextPageToken,files(id){next}", self.endpoints.api);
            let answer = self.call("GET", &url, None, &[])?;
            for file in list(&answer, "files")? {
                found.push(Self::new_id(file)?);
            }
            page = text(&answer, "nextPageToken").filter(|p| !p.is_empty()).map(str::to_string);
            if page.is_none() {
                break;
            }
        }
        for file in found {
            let url = format!("{}/files/{}", self.endpoints.api, encode_component(&file));
            self.call("PATCH", &url, Some("application/json"), object(&[("trashed", Value::Bool(true))]).write().as_bytes())?;
        }
        lock(&self.ids).remove(&name);
        Ok(())
    }
}

impl<T: Transport, A: DriveAccount> GoogleCloud<T, A> {
    /// Forgets the KesherAI folder when it is trashed or gone, so the next use finds or makes a live one.
    fn drop_gone_folder(&self) -> Result<(), String> {
        let folder = self.folder()?;
        let url = format!("{}/files/{}?fields=trashed", self.endpoints.api, encode_component(&folder));
        match self.call("GET", &url, None, &[]) {
            Ok(f) if f.get("trashed") != Some(&Value::Bool(true)) => return Ok(()),
            Ok(_) => {}
            Err(why) if why.starts_with("Google answered 404:") => {}
            Err(why) => return Err(why),
        }
        self.account.keep_folder("")?;
        lock(&self.ids).clear();
        Ok(())
    }

    /// Writes one item's file; false when it landed in the trash.
    fn put(&self, name: &str, kind: Kind, id: &str, value: &Value) -> Result<bool, String> {
        let folder = self.folder()?;
        let existing = self.file_id(name)?;
        let at = value.get("updatedAt").cloned().unwrap_or(Value::Null);
        let properties = object(&[("kind", Value::text(kind.as_str())), ("id", Value::text(id)), ("updatedAt", at)]);
        let mut metadata = vec![("name", Value::text(name)), ("appProperties", properties)];
        if existing.is_none() {
            metadata.push(("parents", Value::Arr(vec![Value::Str(folder)])));
            metadata.push(("mimeType", Value::text("application/json")));
        }
        let content = value.write();
        let metadata = object(&metadata).write();
        let mut n = 0u32;
        let boundary = loop {
            let boundary = format!("kesher{n:016x}");
            if !content.contains(&boundary) && !metadata.contains(&boundary) {
                break boundary;
            }
            n += 1;
        };
        let body = format!("--{boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n--{boundary}\r\ncontent-type: application/json\r\n\r\n{content}\r\n--{boundary}--");
        let upload = &self.endpoints.upload;
        let (method, url) = match &existing {
            Some(file) => ("PATCH", format!("{upload}/files/{}?uploadType=multipart&fields=id,trashed", encode_component(file))),
            None => ("POST", format!("{upload}/files?uploadType=multipart&fields=id,trashed")),
        };
        let made = self.call(method, &url, Some(&format!("multipart/related; boundary={boundary}")), body.as_bytes())?;
        lock(&self.ids).insert(name.to_string(), Self::new_id(&made)?);
        Ok(made.get("trashed") != Some(&Value::Bool(true)))
    }
}

// --- OneDrive -------------------------------------------------------------------------------------------------------

const SCOPES: &str = "Files.ReadWrite.AppFolder offline_access openid email profile User.Read";

/// Microsoft's addresses.
#[derive(Clone)]
pub struct OneDriveEndpoints {
    pub login: String,
    pub graph: String,
}

impl Default for OneDriveEndpoints {
    fn default() -> Self {
        OneDriveEndpoints { login: "https://login.microsoftonline.com/common/oauth2/v2.0".into(), graph: "https://graph.microsoft.com/v1.0".into() }
    }
}

/// KesherAI's app folder in OneDrive: `<kind>/<id>.json`, each file's modified time set to the item's `updatedAt`.
pub struct OneDriveCloud<T: Transport, A: Account> {
    http: T,
    account: A,
    client: Client,
    endpoints: OneDriveEndpoints,
    access: Mutex<Access>,
}

impl<T: Transport, A: Account> OneDriveCloud<T, A> {
    pub fn new(http: T, account: A, client: Client, endpoints: OneDriveEndpoints) -> Self {
        OneDriveCloud { http, account, client, endpoints, access: Mutex::default() }
    }

    /// `None`: a 404 that `missing_is_fine` asked to take.
    fn call(&self, method: &str, url: &str, body: Option<&str>, missing_is_fine: bool) -> Result<Option<Value>, String> {
        let url_of_token = format!("{}/token", self.endpoints.login);
        let refresh = Refresh { url: url_of_token, client: &self.client, scope: Some(SCOPES), who: "Microsoft", short: true, not_connected: "Not connected to OneDrive." };
        let bearer = format!("Bearer {}", access_token(&self.http, &self.account, &self.access, &refresh)?);
        let mut headers = vec![("authorization", bearer.as_str())];
        if body.is_some() {
            headers.push(("content-type", "application/json"));
        }
        let answer = self.http.send(method, url, &headers, body.unwrap_or_default().as_bytes())?;
        if missing_is_fine && answer.status == 404 {
            return Ok(None);
        }
        answered("OneDrive", &answer).map(Some)
    }

    fn path(&self, kind: Kind, id: &str) -> String {
        format!("{}/me/drive/special/approot:/{}/{}.json", self.endpoints.graph, kind.as_str(), encode_component(id))
    }

    fn item(&self, id: &str) -> String {
        format!("{}/me/drive/items/{}", self.endpoints.graph, encode_component(id))
    }
}

impl<T: Transport, A: Account> CloudStore for OneDriveCloud<T, A> {
    fn connected(&self) -> bool {
        self.account.refresh_token().is_some()
    }

    fn list(&self) -> Result<Vec<RemoteItem>, String> {
        let mut items = Vec::new();
        for kind in [Kind::Projects, Kind::Conversations] {
            let mut url = format!("{}/me/drive/special/approot:/{}:/children?$select=id,name,fileSystemInfo&$top=999", self.endpoints.graph, kind.as_str());
            let mut first = true;
            // Only the folder may be missing: a later page that is would leave a part of the list out.
            while let Some(page) = self.call("GET", &url, None, first)? {
                first = false;
                for file in list(&page, "value")? {
                    let at = file.get("fileSystemInfo").and_then(|i| text(i, "lastModifiedDateTime")).filter(|at| !at.is_empty());
                    let (Some(id), Some(name), Some(at)) = (text(file, "id"), text(file, "name").and_then(|n| n.strip_suffix(".json")), at) else { continue };
                    items.push(RemoteItem { file_id: id.to_string(), kind, id: percent_decode(name), updated_at: at.to_string() });
                }
                match text(&page, "@odata.nextLink").filter(|next| !next.is_empty()) {
                    // The token goes to Graph only.
                    Some(next) if next.starts_with(&format!("{}/", self.endpoints.graph)) => url = next.to_string(),
                    Some(_) => return Err("OneDrive's next page is somewhere else".into()),
                    None => break,
                }
            }
        }
        Ok(items)
    }

    fn download(&self, file_id: &str) -> Result<Value, String> {
        Ok(self.call("GET", &format!("{}/content", self.item(file_id)), None, false)?.unwrap_or(Value::Null))
    }

    fn upload(&self, kind: Kind, id: &str, value: &Value) -> Result<(), String> {
        let made = self.call("PUT", &format!("{}:/content", self.path(kind, id)), Some(&value.write()), false)?;
        let Some(file) = made.as_ref().and_then(|m| text(m, "id")) else { return Ok(()) };
        let at = value.get("updatedAt").cloned().unwrap_or(Value::Null);
        let info = object(&[("fileSystemInfo", object(&[("lastModifiedDateTime", at)]))]);
        self.call("PATCH", &self.item(file), Some(&info.write()), false)?;
        Ok(())
    }

    /// Moves it to the OneDrive recycle bin (recoverable).
    fn remove(&self, kind: Kind, id: &str) -> Result<(), String> {
        self.call("DELETE", &self.path(kind, id), None, true).map(drop)
    }
}
