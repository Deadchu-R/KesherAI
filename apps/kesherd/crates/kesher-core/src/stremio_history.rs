//! SD6.6: what was watched, from Stremio itself and from Trakt (`stremio-history.ts`). Library only: the host sends the
//! requests. A request can carry a password or a session key, so [`Request`] has no `Debug`, and no error names one.
//!
//! The host must not follow redirects, and must give up after the request's time.

use crate::engines::js::{as_parsed, truthy};
use crate::js_coerce;
use crate::json::Value;
use kesher_base::js;

const STREMIO_API: &str = "https://api.strem.io/api/";
const TRAKT_API: &str = "https://api.trakt.tv";
const STREMIO_LINK: &str = "https://link.stremio.com/api/v2/";

/// One request to send.
pub struct Request {
    pub post: bool,
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<String>,
    pub timeout_ms: u64,
}

/// Sends a request: the status and the body, or why there is none.
pub type Send<'a> = dyn FnMut(&Request) -> Result<(u16, String), String> + 'a;

/// A failure, with the HTTP status a route would answer (`None`: not one of this module's own).
#[derive(Debug, Clone, PartialEq)]
pub struct Fail {
    pub message: String,
    pub status: Option<u16>,
}

fn fail(message: impl Into<String>, status: u16) -> Fail {
    Fail { message: message.into(), status: Some(status) }
}

fn lost(message: impl Into<String>) -> Fail {
    Fail { message: message.into(), status: None }
}

fn ok(status: u16) -> bool {
    (200..300).contains(&status)
}

fn parsed(body: &str) -> Result<Value, Fail> {
    match Value::parse(body).map(as_parsed) {
        Some(Value::Null) | None => Err(lost("The answer was not the JSON expected.")),
        Some(value) => Ok(value),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// ASCII letters, digits, `_` and `extra`, `min` to `max` of them.
fn made_of(s: &str, extra: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

/// `STREMIO_KEY`: whether a text can be a Stremio session key.
pub fn is_stremio_key(s: &str) -> bool {
    made_of(s, "_+/=-", 10, 200)
}

fn link_code(s: &str) -> bool {
    made_of(s, "", 3, 12)
}

fn post(url: String, body: &Value) -> Request {
    Request { post: true, url, headers: vec![("content-type", "application/json".to_string())], body: Some(body.write()), timeout_ms: 20_000 }
}

fn get(url: String) -> Request {
    Request { post: false, url, headers: Vec::new(), body: None, timeout_ms: 20_000 }
}

fn stremio_call(send: &mut Send<'_>, method: &str, body: Vec<(&str, Value)>) -> Result<Value, Fail> {
    let (status, text) = send(&post(format!("{STREMIO_API}{method}"), &obj(body))).map_err(lost)?;
    if !ok(status) {
        return Err(fail(format!("Stremio answered {status}."), 502));
    }
    let answer = parsed(&text)?;
    if let Some(error) = answer.get("error").filter(|e| truthy(e)) {
        let said = error.get("message").and_then(Value::as_str).map_or_else(|| "Stremio refused.".to_string(), |m| format!("Stremio: {}", js::head(m, 200)));
        return Err(fail(said, 400));
    }
    answer.get("result").cloned().ok_or_else(|| fail("Stremio gave no answer.", 502))
}

/// `stremioLinkStart`: the code and the address on Stremio's own site.
pub fn link_start(send: &mut Send<'_>) -> Result<(String, String), Fail> {
    let (status, text) = send(&get(format!("{STREMIO_LINK}create?type=Create"))).map_err(lost)?;
    if !ok(status) {
        return Err(fail(format!("Stremio answered {status}."), 502));
    }
    let answer = parsed(&text)?;
    let member = |k: &str| answer.get("result").and_then(|r| r.get(k)).and_then(Value::as_str).unwrap_or("").to_string();
    let (code, link) = (member("code"), member("link"));
    // Only Stremio's own site is ever shown.
    if !link_code(&code) || !link.strip_prefix("https://link.stremio.com/").is_some_and(link_code) {
        return Err(fail("Stremio gave no sign-in code.", 502));
    }
    Ok((code, link))
}

/// `stremioLinkRead`: the session key once the code is confirmed.
pub fn link_read(send: &mut Send<'_>, code: &str) -> Result<Option<String>, Fail> {
    if !link_code(code) {
        return Err(fail("No sign-in code.", 400));
    }
    let (status, text) = send(&get(format!("{STREMIO_LINK}read?type=Read&code={code}"))).map_err(lost)?;
    if !ok(status) {
        return Ok(None);
    }
    let answer = match Value::parse(&text).map(as_parsed) {
        None => return Ok(None),
        Some(Value::Null) => return Err(lost("The answer was not the JSON expected.")),
        Some(answer) => answer,
    };
    match answer.get("result").and_then(|r| r.get("authKey")) {
        None => Ok(None),
        Some(Value::Str(key)) if is_stremio_key(key) => Ok(Some(key.clone())),
        Some(_) => Err(fail("Stremio confirmed, but its answer was not a session key KesherAI knows.", 502)),
    }
}

/// `name@host`, neither holding a space or `@`, of 1 to 64 and 1 to 190 units.
fn email_shape(email: &str) -> bool {
    let part = |s: &str, max| (1..=max).contains(&js::len(s)) && !s.chars().any(|c| c == '@' || js::js_space(c));
    email.split_once('@').is_some_and(|(name, host)| part(name, 64) && part(host, 190))
}

/// `stremioLogin`: the session key; the password is sent only to Stremio and not kept.
pub fn login(send: &mut Send<'_>, email: &str, password: &str) -> Result<String, Fail> {
    let email = js::trim(email);
    if !email_shape(email) || password.is_empty() || js::len(password) > 512 {
        return Err(fail("Enter your Stremio email and password.", 400));
    }
    let body = vec![("type", Value::text("Login")), ("email", Value::text(email)), ("password", Value::text(password)), ("facebook", Value::Bool(false))];
    let answer = stremio_call(send, "login", body)?;
    if answer == Value::Null {
        return Err(lost("The answer was not the JSON expected."));
    }
    match answer.get("authKey") {
        Some(Value::Str(key)) if is_stremio_key(key) => Ok(key.clone()),
        _ => Err(fail("Stremio gave no session.", 502)),
    }
}

/// `stremioEmail`: the account's email, or "Stremio" when it cannot be read.
pub fn account_email(send: &mut Send<'_>, auth_key: &str) -> String {
    let answer = stremio_call(send, "getUser", vec![("type", Value::text("GetUser")), ("authKey", Value::text(auth_key))]);
    match answer.ok().as_ref().and_then(|a| a.get("email")) {
        Some(Value::Str(email)) if js::len(email) <= 254 => email.clone(),
        _ => "Stremio".to_string(),
    }
}

/// `stremioLogout`: ends the session, as well as it can.
pub fn logout(send: &mut Send<'_>, auth_key: &str) {
    let _ = stremio_call(send, "logout", vec![("type", Value::text("Logout")), ("authKey", Value::text(auth_key))]);
}

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => &a[..a.len().min(20_000)],
        _ => &[],
    }
}

fn title(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).map_or_else(String::new, |s| js::head(js::trim(s), 200).to_string())
}

/// `stremioWatched`: the watched films and series of a library, as "seen" entries.
pub fn watched(items: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    for raw in list(items) {
        if raw.get("removed") == Some(&Value::Bool(true)) || raw.get("temp") == Some(&Value::Bool(true)) {
            continue;
        }
        let name = title(raw.get("name"));
        let kind = match raw.get("type").and_then(Value::as_str) {
            Some("movie") => "movie",
            Some("series") => "series",
            _ => continue,
        };
        if name.is_empty() {
            continue;
        }
        let num = |k: &str| raw.get("state").and_then(|s| s.get(k)).and_then(Value::as_f64).filter(|x| x.is_finite()).unwrap_or(0.0);
        let overall = num("overallTimeWatched");
        let played = if overall != 0.0 { overall } else { num("timeWatched") };
        let enough = if kind == "movie" { num("duration") > 0.0 && played / num("duration") >= 0.7 } else { played > 600_000.0 };
        if num("flaggedWatched") > 0.0 || num("timesWatched") > 0.0 || enough {
            out.push(obj(vec![("title", Value::Str(name)), ("kind", Value::text(kind)), ("from", Value::text("stremio"))]));
        }
    }
    out
}

/// `stremioLibrary`.
pub fn library(send: &mut Send<'_>, auth_key: &str) -> Result<Vec<Value>, Fail> {
    let body = vec![
        ("type", Value::text("DatastoreGet")),
        ("authKey", Value::text(auth_key)),
        ("collection", Value::text("libraryItem")),
        ("ids", Value::Arr(Vec::new())),
        ("all", Value::Bool(true)),
    ];
    Ok(watched(&stremio_call(send, "datastoreGet", body)?))
}

/// A Trakt app's keys.
#[derive(Clone)]
pub struct TraktApp {
    pub client_id: String,
    pub client_secret: String,
}

/// `traktApp`: checks and trims pasted keys (`{clientId, clientSecret}`).
pub fn trakt_app(pasted: &Value) -> Result<TraktApp, Fail> {
    let text = |k: &str| pasted.get(k).filter(|v| **v != Value::Null).map_or_else(String::new, js_coerce::string);
    let app = TraktApp { client_id: js::trim(&text("clientId")).to_string(), client_secret: js::trim(&text("clientSecret")).to_string() };
    let good = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    if !good(&app.client_id) || !good(&app.client_secret) {
        return Err(fail("Paste the Trakt app's Client ID and Client Secret (64 letters and digits each).", 400));
    }
    Ok(app)
}

/// The status, and the body when the status is good.
fn trakt_post(send: &mut Send<'_>, path: &str, body: Vec<(&str, Value)>) -> Result<(u16, Option<Value>), Fail> {
    let (status, text) = send(&post(format!("{TRAKT_API}{path}"), &obj(body))).map_err(lost)?;
    let json = if ok(status) { Some(Value::parse(&text).map(as_parsed).ok_or_else(|| lost("The answer was not the JSON expected."))?) } else { None };
    Ok((status, json))
}

/// `traktStart`: `{deviceCode, userCode, url, interval, expiresIn}`.
pub fn trakt_start(send: &mut Send<'_>, app: &TraktApp) -> Result<Value, Fail> {
    let (status, json) = trakt_post(send, "/oauth/device/code", vec![("client_id", Value::text(app.client_id.as_str()))])?;
    let member = |k: &str| json.as_ref().and_then(|j| j.get(k));
    let (Some(device), Some(user)) = (member("device_code").filter(|v| truthy(v)), member("user_code").filter(|v| truthy(v))) else {
        let said = if status == 401 || status == 403 { "Trakt did not accept this Client ID.".to_string() } else { format!("Trakt answered {status}.") };
        return Err(fail(said, 400));
    };
    let url = member("verification_url").and_then(Value::as_str).filter(|u| u.starts_with("https://trakt.tv/")).unwrap_or("https://trakt.tv/activate");
    let number = |k: &str, or: f64| Some(member(k).map_or(f64::NAN, js_coerce::number)).filter(|x| *x != 0.0 && !x.is_nan()).unwrap_or(or);
    Ok(obj(vec![
        ("deviceCode", device.clone()),
        ("userCode", Value::text(js::head(&js_coerce::string(user), 16))),
        ("url", Value::text(url)),
        ("interval", Value::number(number("interval", 5.0).clamp(5.0, 30.0))),
        ("expiresIn", Value::number(number("expires_in", 600.0).min(1800.0))),
    ]))
}

/// What a poll finds.
pub enum Poll {
    /// The access token.
    Token(Value),
    /// Not approved yet.
    Wait,
    /// The code ended or was denied.
    Gone,
}

/// `traktPoll`: asks once whether the code was approved.
pub fn trakt_poll(send: &mut Send<'_>, app: &TraktApp, device_code: &str) -> Result<Poll, Fail> {
    let body = vec![("code", Value::text(device_code)), ("client_id", Value::text(app.client_id.as_str())), ("client_secret", Value::text(app.client_secret.as_str()))];
    let (status, json) = trakt_post(send, "/oauth/device/token", body)?;
    let token = json.as_ref().and_then(|j| j.get("access_token")).filter(|t| truthy(t) && made_of(&js_coerce::string(t), "_.-", 10, 400));
    if let Some(token) = token {
        return Ok(Poll::Token(token.clone()));
    }
    Ok(if status == 400 || status == 429 { Poll::Wait } else { Poll::Gone })
}

/// `traktEntries`: watched films and shows and the ratings (1 to 10 becomes 0.5 to 5 stars).
pub fn trakt_entries(watched: &Value, ratings: &Value) -> Vec<Value> {
    let mut out: Vec<(String, Vec<(String, Value)>)> = Vec::new();
    let mut put = |x: &Value, rating: Option<f64>| {
        let movie = x.get("movie").filter(|m| **m != Value::Null);
        let m = movie.or_else(|| x.get("show"));
        let title = title(m.and_then(|m| m.get("title")));
        if title.is_empty() {
            return;
        }
        let year = m.and_then(|m| m.get("year")).and_then(Value::as_f64).filter(|y| *y > 1870.0 && *y < 2200.0);
        let kind = if x.get("movie").is_some_and(truthy) { "movie" } else { "series" };
        let key = format!("{}|{}", title.to_lowercase(), year.map_or_else(String::new, |y| Value::number(y).write()));
        let mut entry = vec![("title", Value::Str(title)), ("kind", Value::text(kind)), ("from", Value::text("trakt"))];
        entry.extend(year.map(|y| ("year", Value::number(y))));
        entry.extend(rating.filter(|r| *r != 0.0).map(|r| ("rating", Value::number(r))));
        let at = out.iter().position(|e| e.0 == key).unwrap_or_else(|| {
            out.push((key, Vec::new()));
            out.len() - 1
        });
        for (k, v) in entry {
            match out[at].1.iter_mut().find(|m| m.0 == k) {
                Some(member) => member.1 = v,
                None => out[at].1.push((k.to_string(), v)),
            }
        }
    };
    for x in list(watched) {
        put(x, None);
    }
    for x in list(ratings) {
        if !matches!(x.get("type").and_then(Value::as_str), Some("movie" | "show")) {
            continue;
        }
        let rating = x.get("rating").and_then(Value::as_f64).filter(|r| (1.0..=10.0).contains(r)).map(|r| (r + 0.5).floor() / 2.0);
        put(x, rating);
    }
    out.into_iter().map(|(_, members)| Value::Obj(members)).collect()
}

/// `traktLibrary`: the history and the ratings.
pub fn trakt_library(send: &mut Send<'_>, app: &TraktApp, token: &str) -> Result<Vec<Value>, Fail> {
    // `fetch` refuses a header value that would end its line.
    if [app.client_id.as_str(), token].iter().any(|v| v.contains(['\r', '\n', '\0'])) {
        return Err(lost("A key has a character a header cannot hold."));
    }
    let mut one = |path: &str| {
        let headers = vec![
            ("content-type", "application/json".to_string()),
            ("trakt-api-version", "2".to_string()),
            ("trakt-api-key", app.client_id.clone()),
            ("authorization", format!("Bearer {token}")),
        ];
        let request = Request { post: false, url: format!("{TRAKT_API}{path}"), headers, body: None, timeout_ms: 30_000 };
        let (status, text) = send(&request).map_err(lost)?;
        if status == 401 {
            return Err(fail("Trakt signed you out. Connect it again.", 401));
        }
        if !ok(status) {
            return Err(fail(format!("Trakt answered {status}."), 502));
        }
        Value::parse(&text).map(as_parsed).ok_or_else(|| lost("The answer was not the JSON expected."))
    };
    let movies = one("/sync/watched/movies")?;
    let shows = one("/sync/watched/shows?extended=noseasons")?;
    let ratings = one("/sync/ratings")?;
    let both = Value::Arr([list_all(&movies), list_all(&shows)].concat());
    Ok(trakt_entries(&both, &ratings))
}

fn list_all(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}
