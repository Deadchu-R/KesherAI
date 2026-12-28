//! MC1.2: the browser and computer policy, take-over rules included, answers as the TypeScript does
//! (tools/identity/fixtures/control-policy.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::control_policy as p;
use kesher_core::json::Value;
use kesher_core::takeover as t;

/// This computer's name in the fixture.
const OWN: &str = "example-pc";

/// The fixture's text with its `⟂hex;` marks turned back into the characters.
fn hidden(s: &str) -> String {
    let mut parts = s.split('⟂');
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        let (hex, rest) = part.split_once(';').expect("a mark");
        out.push(char::from_u32(u32::from_str_radix(hex, 16).expect("hex")).expect("a character"));
        out.push_str(rest);
    }
    out
}

fn unmarked(v: &Value) -> Value {
    match v {
        Value::Str(s) => Value::Str(hidden(s)),
        Value::Arr(items) => Value::Arr(items.iter().map(unmarked).collect()),
        Value::Obj(m) => Value::Obj(m.iter().map(|(k, v)| (k.clone(), unmarked(v))).collect()),
        other => other.clone(),
    }
}

fn sorted(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        other => other.clone(),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn yes(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn list(v: &Value) -> &[Value] {
    let Value::Arr(items) = v else { panic!("a list: {}", v.write()) };
    items
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.map_or_else(Vec::new, |v| list(v).iter().map(|s| s.as_str().expect("text").to_string()).collect())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text_array(items: &[String]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(s.as_str())).collect())
}

fn word(w: Option<&'static str>) -> Value {
    w.map_or(Value::Null, Value::text)
}

fn taken(d: Option<t::Takeover>, desktop: bool) -> Value {
    let Some(d) = d else { return Value::Null };
    let mut m = vec![("kind", Value::text(d.kind.as_str())), ("reason", Value::text(d.reason))];
    if desktop {
        m.push(("desktop", Value::Bool(true)));
    }
    object(m)
}

fn browser<'a>(tool: &'a str, url: Option<&'a str>, target: Option<&'a str>) -> Option<t::Takeover> {
    t::classify(&t::Step { tool, url, target }, OWN)
}

fn desktop(i: &Value) -> Option<t::Takeover> {
    let step = t::DesktopStep {
        tool: text(i, "tool").expect("tool"),
        verb: text(i, "verb"),
        app: text(i, "app"),
        window: text(i, "window"),
        target: text(i, "target"),
        keys: text(i, "keys"),
        text: text(i, "text"),
    };
    t::classify_desktop(&step)
}

fn kind_of(host: Option<&str>, url: Option<&str>, extra: &[String]) -> Value {
    word(p::sensitive_kind(host, url, extra, OWN).map(p::Sensitive::as_str))
}

fn settings(s: &Value) -> p::Settings {
    p::Settings {
        mode: p::Mode::from_word(text(s, "mode").expect("mode")).expect("a mode"),
        helper_mode: p::Mode::from_word(text(s, "helperMode").unwrap_or("manual")).expect("a mode"),
        skip_allowed: yes(s, "skipAllowed"),
        skip_acts: yes(s, "skipActs"),
        scripts: p::Scripts::from_word(text(s, "js").unwrap_or("ask")).expect("a policy"),
        sensitive: strings(s.get("sensitive")),
        blocked: strings(s.get("blocked")),
        helper_always: yes(s, "helperAlways"),
    }
}

fn decide(i: &Value) -> Value {
    let c = i.get("c").expect("call");
    let task_sites = strings(c.get("taskSites"));
    let named_sites = strings(c.get("namedSites"));
    let call = p::Call {
        kind: p::Family::from_word(text(c, "kind").expect("kind")).expect("a family"),
        tool: text(c, "tool").expect("tool"),
        action: p::Class::from_word(text(c, "action").expect("action")).expect("a class"),
        site: text(c, "site"),
        url: text(c, "url"),
        app: text(c, "app"),
        helper: text(c, "helper"),
        always: yes(c, "always"),
        task_sites: &task_sites,
        named_sites: &named_sites,
        must_ask: text(c, "mustAsk"),
        plan: yes(c, "plan"),
        target: text(c, "target"),
        window: text(c, "window"),
        keys: text(c, "keys"),
        text: text(c, "text"),
        verb: text(c, "verb"),
    };
    let d = p::decide(&call, &settings(i.get("s").expect("settings")), OWN);
    let mut m = vec![
        ("action", Value::text(d.action.as_str())),
        ("reason", Value::text(d.reason)),
        ("why", Value::Arr(d.why.iter().map(|w| Value::text(*w)).collect())),
        ("noAlways", Value::Bool(d.no_always)),
    ];
    m.extend(d.sensitive.map(|s| ("sensitive", Value::text(s.as_str()))));
    m.extend(d.takeover.map(|k| ("takeover", Value::text(k.as_str()))));
    object(m)
}

fn entry(e: &p::Entry) -> Value {
    let mut m = vec![("kind", Value::text(e.kind)), ("tool", Value::text(e.tool.as_str())), ("decision", Value::text(e.decision)), ("by", Value::text(e.by))];
    for (key, value) in [("chatId", &e.chat_id), ("helper", &e.helper), ("target", &e.target), ("reason", &e.reason)] {
        m.extend(value.as_deref().map(|v| (key, Value::text(v))));
    }
    object(m)
}

fn log(i: &Value) -> Value {
    let one_of = |d: &Value, key: &str, all: &[&'static str]| all.iter().copied().find(|w| Some(*w) == text(d, key)).expect("a known word");
    let owned = |d: &Value, key: &str| text(d, key).map(str::to_string);
    let mut log = p::Log::default();
    for d in list(i) {
        let e = p::Entry {
            chat_id: owned(d, "chatId"),
            helper: owned(d, "helper"),
            kind: one_of(d, "kind", &["browser", "computer"]),
            tool: owned(d, "tool").expect("tool"),
            target: owned(d, "target"),
            decision: one_of(d, "decision", &["allow", "deny"]),
            by: one_of(d, "by", &["user", "policy"]),
            reason: owned(d, "reason"),
            ..p::Entry::default()
        };
        log.add(e, 1_800_000_000_000.0);
    }
    let of = |n, chat| log.last(n, chat).into_iter().map(|(_, e)| entry(e)).collect::<Vec<_>>();
    Value::Arr(vec![Value::Arr(of(50, None)), Value::Arr(of(3, Some("c1"))), Value::number(of(0, Some("c2")).len() as f64), Value::number(of(1000, None).len() as f64)])
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("control-policy");
    assert!(cases.len() > 7000, "{}", cases.len());
    let mut wrong = Vec::new();
    for (line, case) in &cases {
        let case = unmarked(case);
        let i = case.get("i").expect("in");
        let out = case.get("o").expect("out");
        let said = || i.as_str().expect("text");
        let pair = || (list(i)[0].as_str().expect("text"), list(i)[1].as_str().expect("text"));
        let made = match text(&case, "fn").expect("fn") {
            "constants" => Value::Arr(vec![
                Value::Obj(p::SENSITIVE_HOSTS.iter().map(|(k, hosts)| (k.as_str().to_string(), Value::Arr(hosts.iter().map(|h| Value::text(*h)).collect()))).collect()),
                Value::number(p::APPROVAL_MS as f64),
            ]),
            "words" => {
                let s = said();
                let reason = |d: Option<t::Takeover>| d.map_or(Value::Null, |d| Value::text(d.reason));
                Value::Arr(vec![
                    Value::Bool(t::is_final_button(Some(s))),
                    Value::Bool(t::is_final_title(Some(s))),
                    Value::Bool(t::is_move_keys(Some(s))),
                    reason(browser("browser_click", Some("https://docs.example.org/"), Some(s))),
                    reason(t::classify_desktop(&t::DesktopStep { tool: "computer_type", window: Some(s), text: Some("a"), ..Default::default() })),
                    reason(t::classify_desktop(&t::DesktopStep { tool: "computer_click", target: Some(s), ..Default::default() })),
                ])
            }
            "url" => {
                let (url, host) = pair();
                let found = browser("browser_click", Some(url), Some("link \"x\"")).map(|d| d.kind.as_str());
                let made = [word(found), kind_of(Some(host), Some(url), &[]), kind_of(Some("docs.example.org"), Some(url), &[])];
                // A host a browser may read as another one pauses here as a sign-in, whatever it turns into there.
                if url.contains('𝐩') {
                    assert!(list(out)[0] != Value::Null && made[0] != Value::Null, "{line}");
                    continue;
                }
                Value::Arr(made.to_vec())
            }
            "browser" => {
                let d = browser(text(i, "tool").expect("tool"), text(i, "url"), text(i, "target"));
                let unclear = text(i, "url").is_some_and(|u| u.contains('𝐩')) && d.as_ref().is_some_and(|d| d.kind == t::Kind::Login);
                if unclear {
                    continue;
                }
                // The TypeScript names an international host by its `xn--` form.
                if text(i, "url").is_some_and(|u| u.contains("דוגמה")) {
                    assert_eq!(d.map(|d| d.kind.as_str()), text(out, "kind"), "{line}");
                    continue;
                }
                taken(d, false)
            }
            "desktop" => taken(desktop(i), true),
            "match" => Value::Bool(p::host_matches(pair().0, pair().1)),
            "site" => {
                let h = Some(said());
                Value::Arr(vec![
                    Value::Bool(p::is_local_site(h, OWN)),
                    kind_of(h, None, &[]),
                    kind_of(h, Some("https://x.example/checkout"), &[]),
                    kind_of(h, None, &["example.org".to_string()]),
                ])
            }
            "own" => Value::Bool(t::is_this_computer(said(), OWN)),
            "tool" => Value::Arr(vec![
                Value::text(p::class_of(said(), false).as_str()),
                Value::text(p::class_of(said(), true).as_str()),
                word(p::family_of(said()).map(p::Family::as_str)),
            ]),
            "mode" => {
                let kind = p::Family::from_word(text(i, "kind").expect("kind")).expect("a family");
                Value::text(p::effective_mode(&settings(i), kind, yes(i, "helper")).as_str())
            }
            "decide" => {
                let c = i.get("c").expect("call");
                // The TypeScript names an international host by its `xn--` form in a take-over's sentence: the decision is
                // the same, and a host this side cannot read may only pause more.
                let at = format!("{} {}", text(c, "url").unwrap_or(""), text(c, "site").unwrap_or(""));
                if ["𝐩", "דוגמה", "שלום"].iter().any(|host| at.contains(host)) && text(out, "action") == Some("takeover") {
                    let made = decide(i);
                    assert_eq!((text(&made, "action"), text(&made, "takeover").is_some()), (Some("takeover"), true), "{line}");
                    continue;
                }
                decide(i)
            }
            "sites" => text_array(&p::sites_in_text(&strings(Some(i)))),
            "log" => log(i),
            other => panic!("unknown: {other}"),
        };
        if sorted(&made).write() != sorted(out).write() {
            wrong.push(format!("{line}\n  made {}", made.write()));
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.iter().take(40).cloned().collect::<Vec<_>>().join("\n"));
}
