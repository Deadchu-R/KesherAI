//! mcp-oauth.ts (SIGN-02): finding where to sign in, registering, PKCE and `state`, the token and revocation requests,
//! and the address checks (auth-address.ts `reachRule`): a server elsewhere may not point the sign-in at this computer
//! or the home network. Errors carry only the service's `error` / `error_description`, never a token; nothing is
//! logged. Stricter than the TypeScript: an address that could be read two ways (a non-ASCII host, `.` or `..` in a
//! resource's path) is refused, plain `http` reaches only this computer and follows no redirect, and `https` reaches
//! only public addresses (`net::https`).

use std::cell::OnceCell;
use std::net::ToSocketAddrs;
use std::time::Duration;

use aws_lc_rs::digest;

use super::listener::{self, Closer, Listener};
use super::tokens::SignIn;
use crate::auth::same_bytes;
use crate::engines::js::encode_component;
use crate::hub::{random, to_b64url};
use crate::json::Value;
use crate::net::address::{bare, private_address, private_host_name};
use crate::net::loopback::{HttpResponse, Loopback};
use crate::net::url::Url;
use crate::net::{https, loopback};
use crate::providers::local::percent_decode;
use crate::travel_weather::form_encode;
use crate::websocket::base64;

const MCP_VERSION: &str = "2025-06-18";
const REQUEST: Duration = Duration::from_secs(15);
const REVOKE: Duration = Duration::from_secs(10);
/// The most of a metadata document, in characters.
const MAX_DOCUMENT: usize = 256 * 1024;
/// The most of any answer.
const MAX_ANSWER: usize = 1024 * 1024;
/// KesherAI's client id for servers that take a Client ID Metadata Document: the hub's public address of it.
pub const KESHER_CLIENT_ID_URL: &str = "https://hub.roeetal.com/kesherai-client.json";
const NOT_SECURE_ADDRESS: &str = "Sign-in needs a secure (https) address.";

/// One HTTP request to a sign-in service; no redirect is followed for anything but a metadata `GET`.
pub trait Web: Send + Sync {
    /// # Errors
    /// No answer.
    fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], timeout: Duration) -> Result<HttpResponse, String>;

    /// The addresses a name stands for; none when it has none. The computer's own name resolution.
    fn addresses(&self, host: &str) -> Vec<String> {
        (host, 443).to_socket_addrs().map(|all| all.map(|a| a.ip().to_string()).collect()).unwrap_or_default()
    }
}

/// The real one: verified TLS to public addresses, plain `http` to this computer only.
pub struct PublicWeb;

impl Web for PublicWeb {
    fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8], timeout: Duration) -> Result<HttpResponse, String> {
        if url.starts_with("https://") {
            let client = https::Https::system()?;
            let limits = https::Limits { timeout, max: MAX_ANSWER, ..https::Limits::default() };
            return match method {
                "GET" => client.get(url, headers, limits),
                _ => client.send(method, url, headers, body, limits),
            };
        }
        let at = Url::parse(url).ok_or("not an address")?;
        let host = at.port.map_or_else(|| at.host.clone(), |p| format!("{}:{p}", at.host));
        Loopback::parse(&format!("http://{host}"))?.request(method, &at.path, headers, body, loopback::Limits { timeout, max: MAX_ANSWER })
    }
}

/// https, or http only to this computer; no user name in it.
pub fn is_safe_auth_url(url: &str) -> bool {
    Url::parse(url).is_some_and(|u| u.protocol == "https:" || ["127.0.0.1", "localhost", "[::1]"].contains(&u.host.as_str()))
}

/// A host's addresses: the literal itself, or what its name resolves to. `None` for a name only a local network has.
fn addresses_of(web: &dyn Web, url: &Url) -> Option<Vec<String>> {
    let host = bare(&url.host).trim_end_matches('.');
    if host.parse::<std::net::IpAddr>().is_ok() {
        return Some(vec![host.to_string()]);
    }
    // `private_host_name` covers the other endings and a name without a dot.
    (!private_host_name(host) && !host.ends_with(".home.arpa")).then(|| web.addresses(host))
}

/// Where the sign-in of one server may go (`reachRule`). A server on this computer may use anything safe. Another may
/// use only `https`: its own origin, or, unless the server itself is on the home network, public addresses only.
struct Reach {
    server: Option<Url>,
    loopback: bool,
    inside: OnceCell<bool>,
}

impl Reach {
    fn of(server: &str) -> Reach {
        let server = Url::parse(server);
        let loopback = server.as_ref().is_some_and(|u| ["127.0.0.1", "localhost", "[::1]"].contains(&u.host.as_str()));
        Reach { server, loopback, inside: OnceCell::new() }
    }

    fn allows(&self, web: &dyn Web, url: &str) -> bool {
        if !is_safe_auth_url(url) {
            return false;
        }
        if self.loopback {
            return true;
        }
        let Some(u) = Url::parse(url).filter(|u| u.protocol == "https:") else { return false };
        if let Some(server) = &self.server {
            let inside = || addresses_of(web, server).is_none_or(|a| !a.is_empty() && a.iter().all(|ip| private_address(ip)));
            if origin(server) == origin(&u) || *self.inside.get_or_init(inside) {
                return true;
            }
        }
        // A name that does not resolve reaches nothing, so it is left to the request to fail.
        addresses_of(web, &u).is_some_and(|a| !a.iter().any(|ip| private_address(ip)))
    }
}

/// What a 401's `WWW-Authenticate` said.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Challenge {
    pub resource_metadata: Option<String>,
    pub scope: Option<String>,
    pub error: Option<String>,
}

/// `resource_metadata`, `scope` and `error` of a Bearer challenge; a later one wins.
pub fn parse_challenge(header: &str) -> Challenge {
    let mut out = Challenge::default();
    let mut at = 0;
    while at < header.len() {
        let rest = &header[at..];
        let Some(name) = ["resource_metadata", "scope", "error"].into_iter().find(|n| rest.starts_with(n)) else {
            at += rest.chars().next().map_or(1, char::len_utf8);
            continue;
        };
        let after = rest[name.len()..].trim_start();
        let Some(value) = after.strip_prefix('=').map(str::trim_start) else {
            at += name.len();
            continue;
        };
        let quoted = value.strip_prefix('"').and_then(|v| v.split_once('"'));
        let (found, left) = match quoted {
            Some((inside, left)) => (inside, left),
            None => value.split_at(value.find(|c: char| c.is_whitespace() || c == ',').unwrap_or(value.len())),
        };
        if quoted.is_none() && found.is_empty() {
            at += name.len();
            continue;
        }
        at = header.len() - left.len();
        if !found.is_empty() {
            match name {
                "resource_metadata" => out.resource_metadata = Some(found.to_string()),
                "scope" => out.scope = Some(found.to_string()),
                _ => out.error = Some(found.chars().take(60).collect()),
            }
        }
    }
    out
}

/// Scope lists joined without repeats, in the order first seen.
pub fn merge_scopes(lists: &[Option<&str>]) -> Option<String> {
    let mut all: Vec<&str> = Vec::new();
    for scope in lists.iter().flatten().flat_map(|l| l.split_whitespace()) {
        if !all.contains(&scope) {
            all.push(scope);
        }
    }
    (!all.is_empty()).then(|| all.join(" "))
}

/// The `state` that came back is the one sent; compared in constant time.
pub fn state_matches(got: Option<&str>, sent: &str) -> bool {
    got.is_some_and(|got| same_bytes(got.as_bytes(), sent.as_bytes()))
}

/// base64url(SHA-256(verifier)).
pub fn pkce_challenge(verifier: &str) -> String {
    to_b64url(digest::digest(&digest::SHA256, verifier.as_bytes()).as_ref())
}

/// A 43-character verifier and its S256 challenge.
///
/// # Errors
/// No randomness.
pub fn pkce_pair() -> Result<(String, String), String> {
    let verifier = to_b64url(&random::<32>()?);
    let challenge = pkce_challenge(&verifier);
    Ok((verifier, challenge))
}

/// How a client with a secret proves itself: the body when the server allows it, else what it lists.
pub fn pick_auth_method(supported: &[String]) -> &'static str {
    let has = |m| supported.iter().any(|s| s == m);
    if !has("client_secret_post") && has("client_secret_basic") {
        "basic"
    } else {
        "post"
    }
}

/// A registered or user-given client.
#[derive(Clone, PartialEq, Default)]
pub struct Client {
    pub id: String,
    pub secret: Option<String>,
    pub auth_method: Option<String>,
}

impl std::fmt::Debug for Client {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Client({})", self.id)
    }
}

type Pairs = Vec<(&'static str, String)>;

/// The extra header and body fields that carry the client's identity.
pub fn client_auth(client: &Client) -> (Pairs, Pairs) {
    match &client.secret {
        Some(secret) if client.auth_method.as_deref() == Some("basic") => {
            let enc = |v: &str| encode_component(v).replace("%20", "+");
            let pair = format!("{}:{}", enc(&client.id), enc(secret));
            (vec![("authorization", format!("Basic {}", base64(pair.as_bytes())))], Vec::new())
        }
        secret => {
            let mut fields = vec![("client_id", client.id.clone())];
            fields.extend(secret.clone().map(|s| ("client_secret", s)));
            (Vec::new(), fields)
        }
    }
}

fn origin(u: &Url) -> String {
    let port = u.port.map_or_else(String::new, |p| format!(":{p}"));
    format!("{}//{}{port}", u.protocol, u.host)
}

/// The path without the query and the last slashes.
fn path_of(u: &Url) -> &str {
    u.path.split('?').next().unwrap_or("/").trim_end_matches('/')
}

fn has_dots(path: &str) -> bool {
    path.split('/').any(|part| matches!(part.to_ascii_lowercase().replace("%2e", ".").as_str(), "." | ".."))
}

/// A metadata document's `resource` belongs to the server: the same origin, the server's path inside it.
pub fn resource_matches(resource: &str, server: &str) -> bool {
    let (Some(r), Some(s)) = (Url::parse(resource), Url::parse(server)) else { return false };
    let (rp, sp) = (path_of(&r), path_of(&s));
    origin(&r) == origin(&s) && !has_dots(rp) && !has_dots(sp) && (rp.is_empty() || sp == rp || sp.strip_prefix(rp).is_some_and(|rest| rest.starts_with('/')))
}

/// Where an issuer's metadata may be, in the MCP spec's order.
pub fn as_metadata_urls(issuer: &str) -> Vec<String> {
    let Some(u) = Url::parse(issuer) else { return Vec::new() };
    let (at, path) = (origin(&u), path_of(&u));
    if path.is_empty() {
        vec![format!("{at}/.well-known/oauth-authorization-server"), format!("{at}/.well-known/openid-configuration")]
    } else {
        vec![
            format!("{at}/.well-known/oauth-authorization-server{path}"),
            format!("{at}/.well-known/openid-configuration{path}"),
            format!("{at}{path}/.well-known/openid-configuration"),
        ]
    }
}

/// A metadata document; `None` when it is missing, too long or not an object.
fn get_json(web: &dyn Web, reach: &Reach, url: &str) -> Option<Value> {
    if !reach.allows(web, url) {
        return None;
    }
    let answer = web.send("GET", url, &[("accept", "application/json"), ("mcp-protocol-version", MCP_VERSION)], &[], REQUEST).ok()?;
    let text = String::from_utf8_lossy(&answer.body);
    if !(200..300).contains(&answer.status) || text.len() > MAX_DOCUMENT {
        return None;
    }
    Value::parse(&text).filter(|v| matches!(v, Value::Obj(_)))
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn strings(value: Option<&Value>) -> Option<Vec<String>> {
    match value {
        Some(Value::Arr(all)) => Some(all.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()),
        _ => None,
    }
}

/// Where and how to sign in.
#[derive(Debug, Clone, PartialEq)]
pub struct Discovery {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub registration_endpoint: Option<String>,
    pub resource: String,
    pub scope: Option<String>,
    pub iss_in_response: bool,
    pub client_id_metadata: bool,
    pub token_auth_methods: Option<Vec<String>>,
}

/// Steps 2 and 3: the protected resource's metadata, then the authorization server's.
///
/// # Errors
/// The service does not say how to sign in, or an answer fails a check.
pub fn discover(web: &dyn Web, server: &str, challenge: &Challenge) -> Result<Discovery, String> {
    let url = Url::parse(server).filter(|_| is_safe_auth_url(server)).ok_or(NOT_SECURE_ADDRESS)?;
    let (at, path) = (origin(&url), path_of(&url));
    let reach = Reach::of(server);
    let prm_urls = [
        challenge.resource_metadata.clone(),
        (!path.is_empty()).then(|| format!("{at}/.well-known/oauth-protected-resource{path}")),
        Some(format!("{at}/.well-known/oauth-protected-resource")),
    ];
    let prm = prm_urls.iter().flatten().find_map(|u| get_json(web, &reach, u));
    let mut resource = server.to_string();
    let mut found = None;
    // An older server without resource metadata signs in at its own origin (MCP 2025-03-26).
    let mut issuer = at;
    if let Some(prm) = &prm {
        if let Some(named) = text(prm, "resource").filter(|r| !r.is_empty()) {
            if !resource_matches(named, server) {
                return Err("This service's sign-in details are for a different address, so KesherAI did not use them.".into());
            }
            resource = named.to_string();
        }
        let servers = strings(prm.get("authorization_servers")).unwrap_or_default();
        if let Some(first) = servers.first().filter(|s| !s.is_empty()) {
            issuer = first.clone();
        }
        for candidate in servers.iter().take(5).filter(|c| reach.allows(web, c)) {
            found = as_metadata_urls(candidate).iter().find_map(|u| get_json(web, &reach, u));
            if found.is_some() {
                issuer = candidate.clone();
                break;
            }
        }
    }
    if !reach.allows(web, &issuer) {
        return Err("This service's sign-in server is not secure (https, outside your network), so KesherAI did not use it.".into());
    }
    let found = found.or_else(|| as_metadata_urls(&issuer).iter().find_map(|u| get_json(web, &reach, u)));
    let ends = found.as_ref().and_then(|m| Some((m, text(m, "authorization_endpoint")?, text(m, "token_endpoint")?)));
    let Some((meta, authorization, token)) = ends else {
        return Err("This service does not say how to sign in. If it gives you a token, add it as a header (Authorization: Bearer …) instead.".into());
    };
    if text(meta, "issuer").is_some_and(|named| named.trim_end_matches('/') != issuer.trim_end_matches('/')) {
        return Err("The sign-in server's details name a different issuer, so KesherAI stopped.".into());
    }
    let registration = text(meta, "registration_endpoint");
    if ![Some(authorization), Some(token), registration].into_iter().flatten().all(|u| reach.allows(web, u)) {
        return Err("The sign-in server's addresses are not secure (https), so KesherAI stopped.".into());
    }
    if strings(meta.get("code_challenge_methods_supported")).is_some_and(|m| !m.iter().any(|m| m == "S256")) {
        return Err("This service does not support secure sign-in (PKCE S256), so KesherAI stopped.".into());
    }
    let scopes = prm.as_ref().and_then(|p| strings(p.get("scopes_supported"))).unwrap_or_default();
    Ok(Discovery {
        issuer: text(meta, "issuer").map_or(issuer, str::to_string),
        authorization_endpoint: authorization.to_string(),
        token_endpoint: token.to_string(),
        registration_endpoint: registration.map(str::to_string),
        resource,
        scope: challenge.scope.clone().filter(|s| !s.is_empty()).or_else(|| (!scopes.is_empty()).then(|| scopes.join(" "))),
        iss_in_response: meta.get("authorization_response_iss_parameter_supported") == Some(&Value::Bool(true)),
        client_id_metadata: meta.get("client_id_metadata_document_supported") == Some(&Value::Bool(true)),
        token_auth_methods: strings(meta.get("token_endpoint_auth_methods_supported")),
    })
}

/// The service's own `error` and `error_description`, never the whole body.
fn service_error(answer: &HttpResponse) -> (Option<String>, String) {
    let Some(json) = Value::parse(&String::from_utf8_lossy(&answer.body)) else { return (None, answer.status.to_string()) };
    let cut = |key: &str, max: usize| text(&json, key).map(|t| t.chars().take(max).collect::<String>());
    let code = cut("error", 60);
    let parts: Vec<String> = [code.clone(), cut("error_description", 200)].into_iter().flatten().filter(|p| !p.is_empty()).collect();
    let said = if parts.is_empty() { answer.status.to_string() } else { parts.join(": ") };
    (code, said)
}

/// A client of KesherAI's metadata document address, when the server takes one.
pub fn metadata_document_client(d: &Discovery) -> Option<Client> {
    d.client_id_metadata.then(|| Client { id: KESHER_CLIENT_ID_URL.to_string(), ..Client::default() })
}

/// RFC 7591: a public client for this one loopback address.
///
/// # Errors
/// No registration endpoint, a refusal, or no client id.
pub fn register_client(web: &dyn Web, d: &Discovery, redirect_uri: &str) -> Result<Client, String> {
    let endpoint = d
        .registration_endpoint
        .as_deref()
        .ok_or("This service needs an app registration. Add its OAuth client ID in the connector's advanced settings, or add a token as a header (Authorization: Bearer …).")?;
    if !Reach::of(&d.resource).allows(web, endpoint) {
        return Err("The sign-in server's registration address is not secure (https, outside your network).".into());
    }
    let list = |all: &[&str]| Value::Arr(all.iter().map(|s| Value::text(*s)).collect());
    let mut body = vec![
        ("client_name", Value::text("KesherAI")),
        ("redirect_uris", list(&[redirect_uri])),
        ("grant_types", list(&["authorization_code", "refresh_token"])),
        ("response_types", list(&["code"])),
        ("token_endpoint_auth_method", Value::text("none")),
        ("application_type", Value::text("native")),
    ];
    body.extend(d.scope.as_ref().map(|s| ("scope", Value::text(s))));
    let body = Value::Obj(body.into_iter().map(|(k, v)| (k.to_string(), v)).collect()).write();
    let refused = |why: String| format!("The service refused to register KesherAI ({why}).");
    let answer = web
        .send("POST", endpoint, &[("content-type", "application/json"), ("accept", "application/json")], body.as_bytes(), REQUEST)
        .map_err(refused)?;
    if !(200..300).contains(&answer.status) {
        return Err(refused(service_error(&answer).1));
    }
    let json = Value::parse(&String::from_utf8_lossy(&answer.body)).unwrap_or(Value::Null);
    let id = text(&json, "client_id").filter(|id| !id.is_empty()).ok_or("The service did not give KesherAI a client id.")?.to_string();
    let Some(secret) = text(&json, "client_secret").filter(|s| !s.is_empty()) else { return Ok(Client { id, ..Client::default() }) };
    let method = match text(&json, "token_endpoint_auth_method") {
        Some("client_secret_basic") => "basic",
        Some("client_secret_post") => "post",
        _ => pick_auth_method(d.token_auth_methods.as_deref().unwrap_or_default()),
    };
    Ok(Client { id, secret: Some(secret.to_string()), auth_method: Some(method.to_string()) })
}

fn decode(part: &str) -> String {
    percent_decode(&part.replace('+', " "))
}

/// The query's pairs as `URLSearchParams` reads them.
pub(super) fn query_pairs(query: &str) -> Vec<(String, String)> {
    query.split('&').filter(|p| !p.is_empty()).map(|p| p.split_once('=').map_or_else(|| (decode(p), String::new()), |(k, v)| (decode(k), decode(v)))).collect()
}

fn encode_pairs<'a>(pairs: impl IntoIterator<Item = (&'a str, &'a str)>) -> String {
    pairs.into_iter().map(|(k, v)| format!("{}={}", form_encode(k), form_encode(v))).collect::<Vec<_>>().join("&")
}

/// The consent page's address (step 5).
///
/// # Errors
/// An authorization endpoint that is not an address.
pub fn authorize_url(d: &Discovery, client: &Client, redirect_uri: &str, state: &str, challenge: &str) -> Result<String, String> {
    let mut at = Url::parse(&d.authorization_endpoint).ok_or(NOT_SECURE_ADDRESS)?;
    let (path, query) = at.path.split_once('?').map_or((at.path.clone(), String::new()), |(p, q)| (p.to_string(), q.to_string()));
    let mut pairs = query_pairs(&query);
    let mut set = vec![
        ("response_type", "code"),
        ("client_id", client.id.as_str()),
        ("redirect_uri", redirect_uri),
        ("state", state),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256"),
        ("resource", d.resource.as_str()),
    ];
    set.extend(d.scope.as_deref().map(|s| ("scope", s)));
    for (key, value) in set {
        match pairs.iter().position(|(k, _)| k == key) {
            Some(first) => {
                pairs[first].1 = value.to_string();
                let mut index = 0;
                pairs.retain(|(k, _)| {
                    index += 1;
                    k != key || index == first + 1
                });
            }
            None => pairs.push((key.to_string(), value.to_string())),
        }
    }
    at.path = format!("{path}?{}", encode_pairs(pairs.iter().map(|(k, v)| (k.as_str(), v.as_str()))));
    Ok(at.href())
}

/// The tokens of a token endpoint.
#[derive(Clone, PartialEq, Default)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    /// Ms since 1970.
    pub expires_at: Option<f64>,
    pub scope: Option<String>,
    pub account: Option<String>,
}

/// A failed token request; `invalid`: the grant itself was refused (sign in again).
#[derive(Debug, Clone, PartialEq)]
pub struct TokenError {
    pub message: String,
    pub invalid: bool,
}

/// The display name in an OpenID `id_token` (only shown, never trusted).
fn account_of(id_token: &str) -> Option<String> {
    let claims = id_token.split('.').nth(1)?;
    let claims = Value::parse(&String::from_utf8_lossy(&crate::hub::from_b64url(claims)?))?;
    let name = ["name", "preferred_username", "email"].iter().find_map(|k| text(&claims, k).filter(|v| !v.is_empty()))?;
    Some(name.chars().take(80).collect())
}

fn token_request(web: &dyn Web, endpoint: &str, client: &Client, form: &[(&str, &str)], now: f64) -> Result<Tokens, TokenError> {
    let fail = |message: &str| TokenError { message: message.to_string(), invalid: false };
    let resource = form.iter().find(|(k, _)| *k == "resource").map_or("", |(_, v)| *v);
    if !Reach::of(resource).allows(web, endpoint) {
        return Err(fail("The sign-in server's address is not secure (https, outside your network)."));
    }
    let (extra, fields) = client_auth(client);
    let mut headers = vec![("content-type", "application/x-www-form-urlencoded"), ("accept", "application/json")];
    headers.extend(extra.iter().map(|(n, v)| (*n, v.as_str())));
    let body = encode_pairs(form.iter().copied().chain(fields.iter().map(|(k, v)| (*k, v.as_str()))));
    let answer = web.send("POST", endpoint, &headers, body.as_bytes(), REQUEST).map_err(|_| fail("The sign-in service did not answer."))?;
    if !(200..300).contains(&answer.status) {
        let (code, said) = service_error(&answer);
        let invalid = matches!(code.as_deref(), Some("invalid_grant" | "invalid_client")) || answer.status == 401;
        return Err(TokenError { message: format!("The service refused the sign-in ({said})."), invalid });
    }
    let json = Value::parse(&String::from_utf8_lossy(&answer.body)).unwrap_or(Value::Null);
    let access = text(&json, "access_token").filter(|t| !t.is_empty()).ok_or_else(|| fail("The service did not send a sign-in token."))?;
    // A token goes into a header: nothing that could end the line.
    if !access.bytes().all(|b| (0x20..0x7f).contains(&b)) || text(&json, "token_type").is_some_and(|t| !t.eq_ignore_ascii_case("bearer")) {
        return Err(fail("The service sent a kind of token KesherAI cannot use."));
    }
    Ok(Tokens {
        access_token: access.to_string(),
        refresh_token: text(&json, "refresh_token").filter(|t| !t.is_empty()).map(str::to_string),
        expires_at: json.get("expires_in").and_then(Value::as_f64).filter(|s| *s > 0.0).map(|s| now + s * 1000.0),
        scope: text(&json, "scope").map(str::to_string),
        account: text(&json, "id_token").and_then(account_of),
    })
}

/// What a code is traded with.
#[derive(Clone, Copy)]
pub struct Code<'a> {
    pub code: &'a str,
    pub verifier: &'a str,
    pub redirect_uri: &'a str,
    pub resource: &'a str,
}

/// Step 7: the one-time code for tokens.
///
/// # Errors
/// As the service says.
pub fn exchange_code(web: &dyn Web, endpoint: &str, client: &Client, with: Code, now: f64) -> Result<Tokens, TokenError> {
    let form = [("grant_type", "authorization_code"), ("code", with.code), ("redirect_uri", with.redirect_uri), ("code_verifier", with.verifier), ("resource", with.resource)];
    token_request(web, endpoint, client, &form, now)
}

/// The sign-in's client, as it is sent with a refresh and a revocation.
pub(super) fn client_of(s: &SignIn) -> Client {
    Client { id: s.client_id.clone(), secret: s.client_secret.clone().filter(|v| !v.is_empty()), auth_method: s.auth_method.clone() }
}

/// Renews the access token.
///
/// # Errors
/// `invalid` when the refresh token is no longer good.
pub fn refresh_tokens(web: &dyn Web, s: &SignIn, refresh_token: &str, now: f64) -> Result<Tokens, TokenError> {
    let form = [("grant_type", "refresh_token"), ("refresh_token", refresh_token), ("resource", s.resource.as_str())];
    token_request(web, &s.token_endpoint, &client_of(s), &form, now)
}

/// How a sign-out went at the service.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Revoked {
    Revoked,
    NoEndpoint,
    Failed,
}

/// RFC 7009, when the server names a revocation endpoint: the refresh token, else the access token.
pub fn revoke(web: &dyn Web, s: &SignIn) -> Revoked {
    let issuer = s.issuer.clone().or_else(|| Url::parse(&s.token_endpoint).map(|u| origin(&u)));
    let reach = Reach::of(&s.resource);
    let Some(issuer) = issuer.filter(|i| reach.allows(web, i)) else { return Revoked::Failed };
    let meta = as_metadata_urls(&issuer).iter().find_map(|u| get_json(web, &reach, u));
    let Some(endpoint) = meta.as_ref().and_then(|m| text(m, "revocation_endpoint")) else { return Revoked::NoEndpoint };
    if !reach.allows(web, endpoint) {
        return Revoked::Failed;
    }
    let (extra, fields) = client_auth(&client_of(s));
    let mut headers = vec![("content-type", "application/x-www-form-urlencoded"), ("accept", "application/json")];
    headers.extend(extra.iter().map(|(n, v)| (*n, v.as_str())));
    let (token, hint) = s.refresh_token.as_deref().map_or((s.access_token.as_str(), "access_token"), |t| (t, "refresh_token"));
    let body = encode_pairs([("token", token), ("token_type_hint", hint)].into_iter().chain(fields.iter().map(|(k, v)| (*k, v.as_str()))));
    match web.send("POST", endpoint, &headers, body.as_bytes(), REVOKE) {
        Ok(answer) if (200..300).contains(&answer.status) => Revoked::Revoked,
        _ => Revoked::Failed,
    }
}

/// A client registered before with a sign-in server (`CachedClient`).
#[derive(Debug, Clone, PartialEq)]
pub struct Registered {
    pub issuer: String,
    pub client: Client,
    pub redirect_uri: String,
}

/// What a sign-in starts from: the connector's own client (and secret), and a registration kept from before.
#[derive(Default)]
pub struct Start {
    pub own: Option<Client>,
    pub registered: Option<Registered>,
    /// How long the browser may take; `None`: [`listener::WAIT`].
    pub wait: Option<Duration>,
    /// Told as soon as the port is open, before any registration, so that a Stop can close it from then on.
    pub listening: Option<Box<dyn FnOnce(Closer)>>,
}

/// A sign-in that waits for the browser.
pub struct Pending {
    /// The consent page to open.
    pub url: String,
    /// A registration to keep for the next sign-in, made now.
    pub registered: Option<Registered>,
    /// Closing it stops the sign-in.
    pub listener: Listener,
    discovery: Discovery,
    client: Client,
    verifier: String,
}

/// The listener, then the client and the consent page's address (`startSignIn` of mcp.ts, after discovery).
///
/// # Errors
/// No port, no client, no randomness.
pub fn start_sign_in(web: &dyn Web, discovery: Discovery, start: Start) -> Result<Pending, String> {
    let state = to_b64url(&random::<16>()?);
    let kept = start.registered.filter(|r| start.own.is_none() && r.issuer == discovery.issuer);
    let port = kept.as_ref().and_then(|r| Url::parse(&r.redirect_uri)).and_then(|u| u.port);
    let issuer = discovery.iss_in_response.then(|| discovery.issuer.clone());
    let listener = Listener::start(state.clone(), issuer, start.wait.unwrap_or(listener::WAIT), port)?;
    if let Some(listening) = start.listening {
        listening(listener.closer());
    }
    let kept = kept.filter(|r| r.redirect_uri == listener.redirect_uri());
    let mut registered = None;
    let client = if let Some(mut own) = start.own {
        own.auth_method = own.secret.as_ref().map(|_| pick_auth_method(discovery.token_auth_methods.as_deref().unwrap_or_default()).to_string());
        own
    } else if let Some(cimd) = metadata_document_client(&discovery) {
        cimd
    } else if let Some(kept) = kept {
        kept.client
    } else {
        let client = register_client(web, &discovery, listener.redirect_uri())?;
        registered = Some(Registered { issuer: discovery.issuer.clone(), client: client.clone(), redirect_uri: listener.redirect_uri().to_string() });
        client
    };
    let (verifier, challenge) = pkce_pair()?;
    let url = authorize_url(&discovery, &client, listener.redirect_uri(), &state, &challenge)?;
    Ok(Pending { url, registered, listener, discovery, client, verifier })
}

impl Pending {
    /// Waits for the browser and trades the code for the sign-in (step 7).
    ///
    /// # Errors
    /// A refusal, a mismatch, a Stop or the time limit.
    pub fn finish(self, web: &dyn Web, now: &dyn Fn() -> f64) -> Result<SignIn, String> {
        let code = self.listener.wait()?;
        let d = &self.discovery;
        let with = Code { code: &code, verifier: &self.verifier, redirect_uri: self.listener.redirect_uri(), resource: &d.resource };
        let t = exchange_code(web, &d.token_endpoint, &self.client, with, now()).map_err(|e| e.message)?;
        Ok(SignIn {
            access_token: t.access_token,
            refresh_token: t.refresh_token,
            expires_at: t.expires_at,
            token_endpoint: d.token_endpoint.clone(),
            client_id: self.client.id.clone(),
            auth_method: self.client.secret.as_ref().and_then(|_| self.client.auth_method.clone()),
            client_secret: self.client.secret.clone(),
            resource: d.resource.clone(),
            issuer: Some(d.issuer.clone()),
            account: t.account,
            // No scope in the answer means the one asked for was granted (RFC 6749 §5.1).
            scope: t.scope.filter(|s| !s.is_empty()).or_else(|| d.scope.clone()),
            at: Some(now()),
        })
    }
}
