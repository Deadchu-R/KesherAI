//! KS4.3: the privacy guard and business mode refuse and hide what the TypeScript does (KS4.1's recording,
//! tools/identity/fixtures/privacy-refusals.ts; made-up data only). The route steps are played through the library's
//! request checks, as a host would use them.

mod golden;

use kesher_core::json::Value;
use kesher_core::leak_guard::{read_leaks, Context};
use kesher_core::privacy_rules as p;
use kesher_core::privacy_small::BusinessPolicy;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no text {key}"))
}

fn flag(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {key}"),
    }
}

fn texts(v: &Value, key: &str) -> Vec<String> {
    list(v, key).iter().map(|x| x.as_str().unwrap().to_string()).collect()
}

/// The recording's lines, without the mark that keeps made-up secrets from a scanner.
fn part(name: &str) -> Value {
    let (line, _) = golden::cases("privacy-refusals").into_iter().find(|(_, v)| text(v, "part") == name).expect("the part");
    Value::parse(&line.replace('⟂', "")).unwrap()
}

fn context(source: &Value) -> Context {
    Context { username: Some(text(source, "username").into()), home: Some(text(source, "home").into()), never_send: texts(source, "neverSend"), windows: Some(false) }
}

fn refused(b: p::Blocked) -> Vec<(&'static str, Value)> {
    vec![("refused", Value::text(&b.0)), ("skip", Value::Bool(b.is_skip()))]
}

#[test]
fn the_guard_hides_and_refuses_as_the_typescript() {
    let part = part("guard");
    let source = part.get("source").unwrap();
    let sets = part.get("sets").unwrap();
    for case in list(&part, "cases") {
        let guard = p::Guard { mode: text(case, "mode"), context: context(source), code_may_train: None };
        let messages = list(sets, text(case, "messages"));
        match guard.messages(text(case, "modelId"), messages, flag(case, "unattended"), None) {
            Ok(g) => {
                let got = obj(vec![("messages", Value::Arr(g.messages)), ("hidden", Value::number(g.hidden as f64))]);
                assert_eq!(Some(got.write()), case.get("out").map(Value::write), "{}", case.write());
            }
            Err(b) => {
                for (key, value) in refused(b) {
                    assert_eq!(Some(&value), case.get(key), "{}", case.write());
                }
            }
        }
    }
}

#[test]
fn a_folders_code_is_held_back_as_the_typescript() {
    let part = part("code");
    let settings = part.get("settings").unwrap();
    for case in list(&part, "cases") {
        let got = p::code_may_train(settings.get(text(case, "settings")).unwrap(), "", text(case, "modelId"), flag(case, "unattended"));
        assert_eq!(got, flag(case, "mayTrain"), "{}", case.write());
    }
    for case in list(&part, "refusals") {
        let may = flag(case, "may");
        let consent = move |_: &str, _: &str, _: bool| may;
        let guard = p::Guard { mode: "ask", context: Context::default(), code_may_train: Some(&consent) };
        let (model, folder, unattended) = (text(case, "modelId"), case.get("folder").and_then(Value::as_str), flag(case, "unattended"));
        let result = if case.get("why").is_some() {
            let hello = obj(vec![("role", Value::text("user")), ("content", Value::text("hello"))]);
            guard.messages(model, &[hello], unattended, folder).map(|_| ())
        } else {
            assert_eq!(guard.code_held_back(model, folder, unattended), flag(case, "heldBack"), "{}", case.write());
            guard.assert_code_may_go(model, folder, unattended)
        };
        match result {
            Ok(()) => assert!(case.get("refused").is_none(), "{}", case.write()),
            Err(b) => {
                for (key, value) in refused(b) {
                    assert_eq!(Some(&value), case.get(key), "{}", case.write());
                }
            }
        }
    }
}

#[test]
fn what_was_read_and_what_the_chat_asks_match() {
    let part = part("reads");
    let source = part.get("source").unwrap();
    let guard = p::Guard { mode: "ask", context: context(source), code_may_train: None };
    for case in list(&part, "cases") {
        let input = text(case, "text");
        assert_eq!(read_leaks(input, &guard.context).map_or(Value::Null, Value::Str), *case.get("stops").unwrap(), "{input}");
        assert_eq!(guard.check_text("gemini/example", input).unwrap().write(), case.get("check").unwrap().write());
        assert_eq!(guard.check_text("ollama/example", input).unwrap().write(), case.get("local").unwrap().write());
    }
}

/// The settings the routes keep.
struct Saved {
    mode: &'static str,
    never_send: Vec<String>,
    folders: Vec<(String, bool)>,
    tailnet: String,
}

#[test]
fn the_privacy_routes_refuse_what_the_typescript_refuses() {
    let part = part("routes");
    let guard_part = self::part("guard");
    let context = context(guard_part.get("source").unwrap());
    let mut saved = Saved { mode: "ask", never_send: Vec::new(), folders: Vec::new(), tailnet: String::new() };
    for step in list(&part, "steps") {
        let (method, url) = (text(step, "method"), text(step, "url"));
        // The one address recorded by its length is the folder that is too long.
        let url = if url.starts_with('<') { "/api/privacy/code-folder?folder=<1001 characters>" } else { url };
        let (path, query) = url.split_once('?').unwrap_or((url, ""));
        // A long input is recorded by its length.
        let long = |v: &str| v.strip_prefix('<').and_then(|v| v.strip_suffix(" characters>")).map(|n| "a".repeat(n.parse().unwrap()));
        let mut body = step.get("body").cloned().unwrap_or(Value::Null);
        if let Value::Obj(members) = &mut body {
            for (_, v) in members.iter_mut() {
                if let Some(a) = v.as_str().and_then(long) {
                    *v = Value::Str(a);
                }
            }
        }
        let asked = query.strip_prefix("folder=").map(|q| long(q).unwrap_or_else(|| q.replace("%20", " ")));
        let status = step.get("status").and_then(Value::as_f64).unwrap() as u16;
        // The own-network name's check is not part of this library.
        if path == "/api/own-network" {
            if status == 200 {
                saved.tailnet = text(&body, "tailnet").into();
            }
            continue;
        }
        let state = |saved: &Saved, folder: &str| {
            let answer = saved.folders.iter().find(|(f, _)| f == folder).map_or(Value::Null, |(_, a)| Value::Bool(*a));
            obj(vec![("everywhere", Value::Bool(false)), ("answer", answer)])
        };
        let privacy = |saved: &Saved| obj(vec![("mode", Value::text(saved.mode)), ("neverSend", Value::Arr(saved.never_send.iter().map(Value::text).collect()))]);
        let error = |words: &str| obj(vec![("error", Value::text(words))]);
        let got = match (method, path) {
            ("GET", "/api/privacy/code-folder") => p::request_folder(asked.as_deref()).map(|f| state(&saved, f)),
            ("PUT", "/api/privacy/code-folder") => p::request_answer(&body).map(|(folder, allow)| {
                saved.folders.push((folder.to_string(), allow));
                state(&saved, folder)
            }),
            ("GET", "/api/privacy") => Ok(privacy(&saved)),
            ("PUT", "/api/privacy") => {
                if body.get("mode").is_some() {
                    saved.mode = p::privacy_mode_of(body.get("mode"));
                }
                if let Some(v) = body.get("neverSend") {
                    saved.never_send = p::clean_never_send(v);
                }
                let Value::Obj(mut members) = privacy(&saved) else { unreachable!() };
                members.push(("codeToTraining".into(), Value::Bool(false)));
                // The recording names the folder's key, which is the machine's full path.
                members.push(("codeFolders".into(), obj(vec![("<the folder's full path>", Value::Bool(saved.folders[0].1))])));
                Ok(Value::Obj(members))
            }
            // As recorded, the guard reads the made-up source, not the settings saved above.
            ("POST", "/api/privacy/check") => p::request_check(&body).map(|(model, input)| {
                let guard = p::Guard { mode: "ask", context: context.clone(), code_may_train: None };
                guard.check_text(&model, input).unwrap()
            }),
            _ => panic!("{method} {url}"),
        };
        let (got_status, reply) = match got {
            Ok(reply) => (200, reply),
            Err(words) => (400, error(words)),
        };
        assert_eq!(got_status, status, "{}", step.write());
        assert_eq!(reply.write(), step.get("reply").unwrap().write(), "{}", step.write());
    }
    assert_eq!(saved.tailnet, "");
    let many = Value::Arr((0..250).map(|i| Value::Str(format!("word {i}"))).collect());
    assert_eq!(p::clean_never_send(&many).len() as f64, part.get("neverSendMax").and_then(Value::as_f64).unwrap());
}

fn policy_of(v: &Value) -> BusinessPolicy {
    BusinessPolicy { enabled: flag(v, "enabled"), allowed: texts(v, "allowed") }
}

#[test]
fn business_mode_refuses_as_the_typescript() {
    let part = part("business");
    let root = std::env::temp_dir().join(format!("kesher-privacy-rules-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let providers = [("copilot", "Copilot", "cloud"), ("example", "Example cloud", "cloud"), ("comfyui", "ComfyUI", "local")];
    for (at, scenario) in list(&part, "scenarios").iter().enumerate() {
        let data = root.join(at.to_string());
        std::fs::create_dir_all(&data).unwrap();
        if let Some(written) = scenario.get("policy").and_then(Value::as_str) {
            std::fs::write(data.join("policy.json"), written).unwrap();
        }
        let mut config = policy_of(scenario.get("config").unwrap());
        let mut chat = scenario.get("chat").and_then(Value::as_str).map(str::to_string);
        let connected = flag(scenario, "connected");
        let mut saved = 0;
        for step in list(scenario, "steps") {
            let (policy, managed) = p::business_in_force(&data, &config);
            let status = step.get("status").and_then(Value::as_f64).unwrap() as u16;
            let reply = step.get("reply").unwrap();
            if text(step, "method") == "GET" {
                assert_eq!(policy, policy_of(reply), "{}", step.write());
                assert_eq!(managed, flag(reply, "managed"));
                for row in list(reply, "providers") {
                    assert_eq!(policy.allows(text(row, "id")), flag(row, "on"), "{}", step.write());
                }
                continue;
            }
            let local = step.get("from").and_then(Value::as_str) != Some("phone");
            match p::put_business(local, managed, &config, step.get("body").unwrap()) {
                Err((code, words)) => {
                    assert_eq!(code, status, "{}", step.write());
                    assert_eq!(words, text(reply, "error"));
                }
                Ok(next) => {
                    assert_eq!(status, 200, "{}", step.write());
                    assert_eq!(next, policy_of(reply), "{}", step.write());
                    chat = p::chat_model_after(&next, chat.as_deref(), connected);
                    config = next;
                    saved += 1;
                }
            }
        }
        let (policy, _) = p::business_in_force(&data, &config);
        for (row, (id, name, _)) in list(scenario, "models").iter().zip(providers) {
            assert_eq!(p::provider_refusal(&policy, id, name).as_deref(), row.get("refused").and_then(Value::as_str), "{}", row.write());
        }
        assert_eq!(chat.as_deref(), scenario.get("chatModel").and_then(Value::as_str), "{}", scenario.write());
        assert_eq!(f64::from(saved), scenario.get("saved").and_then(Value::as_f64).unwrap());
    }
    std::fs::remove_dir_all(&root).unwrap();
    for row in list(&part, "comfy") {
        match row.get("tool") {
            Some(_) => assert_eq!(text(row, "output"), p::COMFY_TOOL_REFUSAL),
            None => assert_eq!(text(row.get("reply").unwrap(), "error"), p::COMFY_ROUTE_REFUSAL),
        }
    }
}

#[test]
fn what_cannot_be_read_is_not_sent() {
    let guard = p::Guard { mode: "ask", context: Context::default(), code_may_train: None };
    let odd = obj(vec![("role", Value::text("user")), ("content", Value::Arr(vec![]))]);
    assert!(guard.messages("gemini/example", std::slice::from_ref(&odd), false, None).is_err());
    assert!(guard.messages("ollama/example", &[odd], false, None).is_ok());
    // A saved answer that is not a yes holds the folder's code back, also where everything else would send it.
    let key = p::code_folder_key("example-folder");
    let settings = obj(vec![("privacy", obj(vec![("codeToTraining", Value::Bool(true)), ("codeFolders", obj(vec![(key.as_str(), Value::Null)]))]))]);
    assert!(!p::code_may_train(&settings, "example-folder", "gemini/example", false));
    assert!(!p::code_may_train(&settings, "other/../example-folder", "gemini/example", false));
    for (model, risk) in [("openrouter/a/b:free", Some("may")), ("openrouter/a b:free", None), ("openrouter/:free", None), ("opencode-go/x-contributor-free", Some("yes")), ("/x", None), ("gemini", None)] {
        assert_eq!(p::training_risk(model), risk, "{model}");
    }
}
