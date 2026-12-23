//! The payloads of the batch APIs and of Gemini's search (K157), as packages/providers/src/batch.ts,
//! batch-anthropic.ts, batch-gemini.ts and gemini-grounding.ts have them: change them together.
//! `tests/provider_batch.rs` replays what the TypeScript writes. Keys, addresses and the sending are not here.

use crate::agent_rules::js_space;
use crate::json::Value;
use crate::record;

record! {
    /// One item to send.
    BatchRequest {
        id: String => "id",
        model: String => "model",
        prompt: String => "prompt",
        system: Option<String> => "system",
        max_tokens: Option<f64> => "maxTokens",
    }
}

record! {
    /// One item's answer.
    BatchItemResult {
        id: String => "id",
        ok: bool => "ok",
        text: Option<String> => "text",
        error: Option<String> => "error",
        input_tokens: Option<f64> => "inputTokens",
        output_tokens: Option<f64> => "outputTokens",
    }
}

record! {
    /// What a poll found: `running`, `ended`, `failed`, `cancelled` or `expired`.
    BatchPoll {
        state: String => "state",
        results: Option<Vec<BatchItemResult>> => "results",
        error: Option<String> => "error",
    }
}

record! {
    /// A page the search found.
    GroundedHit { title: String => "title", url: String => "url", snippet: String => "snippet", }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// At most `n` UTF-16 units, as `slice(0, n)` (a cut pair is dropped).
fn clip(text: &str, n: usize) -> String {
    let mut used = 0;
    text.chars().take_while(|c| {
        used += c.len_utf16();
        used <= n
    }).collect()
}

fn one_line(text: &str) -> String {
    text.split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

fn str_at<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a str> {
    v.and_then(|v| v.get(key)).and_then(Value::as_str)
}

fn object<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    v.and_then(|v| v.get(key)).filter(|v| matches!(v, Value::Obj(_)))
}

fn array<'a>(v: Option<&'a Value>, key: &str) -> &'a [Value] {
    match v.and_then(|v| v.get(key)) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// The words of an error answer.
pub fn error_words(text: &str) -> String {
    if let Some(j) = Value::parse(text) {
        let error = j.get("error");
        let said = error.and_then(Value::as_str).or_else(|| str_at(error, "message")).or_else(|| if error.and_then(Value::as_str).is_some() { None } else { str_at(Some(&j), "message") });
        if let Some(said) = said.filter(|s| !s.is_empty()) {
            return clip(said, 300);
        }
    }
    let line = clip(&one_line(text), 300);
    if line.is_empty() { "no details".to_string() } else { line }
}

/// An item's id as the services take it.
pub fn custom_id(id: &str) -> String {
    let mut out = String::new();
    for c in id.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            out.push(c);
        } else {
            // One for each UTF-16 unit, as the expression replaces them.
            out.extend(std::iter::repeat_n('_', c.len_utf16()));
        }
    }
    out.truncate(64);
    if out.is_empty() { "item".to_string() } else { out }
}

fn user_text(role_key: &str, value: Value) -> Value {
    obj(vec![("role", Value::text("user")), (role_key, value)])
}

/// The body of an Anthropic batch submit.
pub fn anthropic_submit_body(items: &[BatchRequest]) -> Result<String, String> {
    if items.is_empty() {
        return Err("Anthropic batch: nothing to send.".to_string());
    }
    let requests = items.iter().map(|it| {
        let mut params = vec![("model", Value::text(&it.model)), ("max_tokens", Value::number(it.max_tokens.unwrap_or(8000.0)))];
        if let Some(system) = it.system.as_ref().filter(|s| !s.is_empty()) {
            params.push(("system", Value::text(system)));
        }
        params.push(("messages", Value::Arr(vec![user_text("content", Value::text(&it.prompt))])));
        obj(vec![("custom_id", Value::Str(custom_id(&it.id))), ("params", obj(params))])
    });
    Ok(obj(vec![("requests", Value::Arr(requests.collect()))]).write())
}

/// The model and body of a Gemini batch submit, named `kesher-<now>`.
pub fn gemini_submit_body(items: &[BatchRequest], now: u64) -> Result<(String, String), String> {
    let bare = |m: &str| m.strip_prefix("models/").unwrap_or(m).to_string();
    let model = bare(&items.first().ok_or("Gemini batch: nothing to send.")?.model);
    if items.iter().any(|it| bare(&it.model) != model) {
        return Err("Gemini batch: one model per batch.".to_string());
    }
    let parts = |text: &str| Value::Arr(vec![obj(vec![("text", Value::text(text))])]);
    let requests = items.iter().map(|it| {
        let mut request = vec![("contents", Value::Arr(vec![user_text("parts", parts(&it.prompt))]))];
        if let Some(system) = it.system.as_ref().filter(|s| !s.is_empty()) {
            request.push(("systemInstruction", obj(vec![("parts", parts(system))])));
        }
        request.push(("generationConfig", obj(vec![("maxOutputTokens", Value::number(it.max_tokens.unwrap_or(8000.0)))])));
        obj(vec![("request", obj(request)), ("metadata", obj(vec![("key", Value::Str(custom_id(&it.id)))]))])
    });
    let input = obj(vec![("requests", obj(vec![("requests", Value::Arr(requests.collect()))]))]);
    let body = obj(vec![("batch", obj(vec![("display_name", Value::Str(format!("kesher-{now}"))), ("input_config", input)]))]);
    Ok((model, body.write()))
}

/// The path of a Gemini batch, `batches/<name>`.
pub fn gemini_batch_name(name: &str) -> Result<String, String> {
    let full = if name.starts_with("batches/") { name.to_string() } else { format!("batches/{name}") };
    let rest = &full["batches/".len()..];
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-') {
        return Err("Gemini batch: not a batch name.".to_string());
    }
    Ok(full)
}

fn result(id: String, outcome: Result<(String, Option<f64>, Option<f64>), String>) -> BatchItemResult {
    match outcome {
        Ok((text, input_tokens, output_tokens)) => BatchItemResult { id, ok: true, text: Some(text), error: None, input_tokens, output_tokens },
        Err(error) => BatchItemResult { id, ok: false, text: None, error: Some(error), input_tokens: None, output_tokens: None },
    }
}

/// The lines of an Anthropic results file.
pub fn parse_anthropic_results(text: &str) -> Vec<BatchItemResult> {
    let mut out = Vec::new();
    for line in text.split('\n') {
        let Some(j) = Value::parse(line.trim_matches(js_space)) else { continue };
        let Some(id) = str_at(Some(&j), "custom_id") else { continue };
        let r = j.get("result");
        let kind = str_at(r, "type");
        let outcome = if kind == Some("succeeded") {
            let message = r.and_then(|r| r.get("message"));
            let said = array(message, "content").iter().filter(|c| str_at(Some(c), "type") == Some("text")).filter_map(|c| str_at(Some(c), "text")).collect::<Vec<_>>().join("\n");
            let tokens = |key: &str| message.and_then(|m| m.get("usage")).and_then(|u| u.get(key)).and_then(Value::as_f64);
            Ok((said.trim_matches(js_space).to_string(), tokens("input_tokens"), tokens("output_tokens")))
        } else {
            let error = r.and_then(|r| r.get("error"));
            let said = str_at(error.and_then(|e| e.get("error")), "message").or_else(|| str_at(error, "message"));
            Err(said.map_or_else(|| format!("Anthropic batch: {}", kind.unwrap_or("no result")), |m| clip(m, 300)))
        };
        out.push(result(id.to_string(), outcome));
    }
    out
}

fn gemini_item(at: usize, v: &Value) -> BatchItemResult {
    let e = Some(v);
    let id = str_at(object(e, "metadata"), "key").map_or_else(|| format!("#{at}"), str::to_string);
    if let Some(error) = object(e, "error") {
        return result(id, Err(str_at(Some(error), "message").map_or_else(|| "Gemini batch: the item failed.".to_string(), |m| clip(m, 300))));
    }
    let r = object(e, "response");
    let candidate = array(r, "candidates").first();
    let said: String = array(object(candidate, "content"), "parts").iter().filter_map(|p| str_at(Some(p), "text")).collect();
    let said = said.trim_matches(js_space);
    if said.is_empty() {
        let why = str_at(candidate, "finishReason").map_or_else(String::new, |w| format!(" ({w})"));
        return result(id, Err(format!("Gemini batch: no text in the answer{why}.")));
    }
    let tokens = |key: &str| object(r, "usageMetadata").and_then(|u| u.get(key)).and_then(Value::as_f64);
    result(id, Ok((said.to_string(), tokens("promptTokenCount"), tokens("candidatesTokenCount"))))
}

/// A Gemini batch's answer to a poll.
pub fn parse_gemini_batch(j: &Value) -> BatchPoll {
    let j = Some(j);
    let metadata = object(j, "metadata");
    let response = object(j, "response");
    let raw = str_at(metadata, "state").or_else(|| str_at(response, "state")).or_else(|| str_at(j, "state")).unwrap_or_default();
    let done = j.and_then(|j| j.get("done")) == Some(&Value::Bool(true)) && response.is_some();
    let state = if raw.contains("SUCCEEDED") {
        "ended"
    } else if raw.contains("FAILED") {
        "failed"
    } else if raw.contains("CANCELLED") || raw.contains("CANCELED") {
        "cancelled"
    } else if raw.contains("EXPIRED") {
        "expired"
    } else if done {
        "ended"
    } else {
        "running"
    };
    let poll = |state: &str, results, error| BatchPoll { state: state.to_string(), results, error };
    if state != "ended" {
        let error = (state != "running").then(|| str_at(object(j, "error"), "message").map_or_else(|| format!("Gemini batch {state}."), |m| clip(m, 300)));
        return poll(state, None, error);
    }
    // Where the inline responses sit: response.inlinedResponses(.inlinedResponses), metadata.output, dest, output.
    let holders = [response, object(metadata, "output"), object(response, "output"), object(j, "dest"), object(response, "dest"), object(j, "output")];
    let list = holders.into_iter().find_map(|h| match h.and_then(|h| h.get("inlinedResponses")) {
        Some(Value::Arr(a)) => Some(a),
        Some(inner) => match inner.get("inlinedResponses") {
            Some(Value::Arr(a)) => Some(a),
            _ => None,
        },
        None => None,
    });
    match list {
        Some(list) => poll("ended", Some(list.iter().enumerate().map(|(at, v)| gemini_item(at, v)).collect()), None),
        None => poll("failed", None, Some("Gemini batch ended without inline results (results in a file are not read yet).".to_string())),
    }
}

/// The models the search asks, in order.
pub const GROUNDING_MODELS: [&str; 2] = ["gemini-flash-latest", "gemini-flash-lite-latest"];
/// The host of the redirect links the search answers.
pub const GROUNDING_REDIRECT_HOST: &str = "vertexaisearch.cloud.google.com";

/// The body of a search.
pub fn grounding_body(query: &str) -> String {
    let text = format!("Search the web with Google Search for: {query}\nAnswer in 3-5 short sentences, citing the pages you found.");
    let contents = user_text("parts", Value::Arr(vec![obj(vec![("text", Value::Str(text))])]));
    obj(vec![
        ("contents", Value::Arr(vec![contents])),
        ("tools", Value::Arr(vec![obj(vec![("google_search", obj(vec![]))])])),
        ("generationConfig", obj(vec![("maxOutputTokens", Value::number(512.0)), ("temperature", Value::number(0.0))])),
    ])
    .write()
}

/// The host of an `https` address, lower case.
fn https_host(url: &str) -> Option<String> {
    if !url.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("https://")) {
        return None;
    }
    let authority = url[8..].split(['/', '?', '#']).next().unwrap_or_default();
    let host = authority.rsplit('@').next().unwrap_or_default();
    Some(host.split(':').next().unwrap_or_default().to_ascii_lowercase())
}

/// The pages of a search answer, each with the sentences that cite it.
pub fn parse_grounding(json: &str) -> Vec<GroundedHit> {
    let Some(a) = Value::parse(json) else { return Vec::new() };
    let meta = array(Some(&a), "candidates").first().and_then(|c| c.get("groundingMetadata"));
    let chunks = array(meta, "groundingChunks");
    let mut cites: Vec<Vec<String>> = vec![Vec::new(); chunks.len()];
    for support in array(meta, "groundingSupports") {
        let Some(text) = str_at(support.get("segment"), "text").map(one_line).filter(|t| !t.is_empty()) else { continue };
        for at in array(Some(support), "groundingChunkIndices").iter().filter_map(Value::as_f64) {
            if let Some(list) = cites.get_mut(at as usize).filter(|l| !l.contains(&text)) {
                list.push(text.clone());
            }
        }
    }
    let mut out: Vec<GroundedHit> = Vec::new();
    for (chunk, cites) in chunks.iter().zip(cites) {
        let web = chunk.get("web");
        let url = str_at(web, "uri").unwrap_or_default().trim_matches(js_space);
        let Some(host) = https_host(url) else { continue };
        if out.iter().any(|h| h.url == url) {
            continue;
        }
        let title = str_at(web, "title").unwrap_or_default().trim_matches(js_space);
        let title = if title.is_empty() { host } else { title.to_string() };
        out.push(GroundedHit { title, url: url.to_string(), snippet: clip(&cites.join(" "), 300) });
    }
    out
}

/// Why a search failed, in words for the user.
pub fn grounding_error(status: u16, body: &str) -> String {
    let low = body.to_ascii_lowercase();
    if status == 429 || body.contains("RESOURCE_EXHAUSTED") {
        "Gemini search: the free limit is used up (429).".to_string()
    } else if ["billing", "failed_precondition", "free tier", "paid plan", "upgrade"].iter().any(|w| low.contains(w)) {
        "Gemini search: Google search grounding needs billing on this key, which KesherAI never turns on.".to_string()
    } else if status == 401 || status == 403 {
        format!("Gemini search: the key was refused ({status}).")
    } else {
        format!("Gemini search answered {status}.")
    }
}
