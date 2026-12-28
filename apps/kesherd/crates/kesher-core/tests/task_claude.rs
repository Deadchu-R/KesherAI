//! The task engine's program runs (TR5) against the app's: the answers recorded by
//! tools/identity/fixtures/task-programs.ts, and fake `claude` and `codex` programs (shell scripts) run to their end,
//! stopped by a cap, a stall or the user, with everything they started.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::tasks::api::{ProcessRunner, RunEvent, RunSpec};
use kesher_core::tasks::claude_run::*;
use kesher_core::tasks::codex_run::*;
use kesher_core::tasks::runner::SystemRunner;
use kesher_core::tasks::watch::*;

const FIXTURE: &str = include_str!("fixtures/task-programs.jsonl");
const NOW: f64 = 1_798_452_000_000.0;

fn text(s: &str) -> Value {
    Value::text(s)
}

fn num(n: f64) -> Value {
    Value::number(n)
}

fn flag(b: bool) -> Value {
    Value::Bool(b)
}

fn list(items: impl IntoIterator<Item = Value>) -> Value {
    Value::Arr(items.into_iter().collect())
}

/// An object of the members that are there.
fn obj<const N: usize>(members: [(&str, Option<Value>); N]) -> Value {
    Value::Obj(members.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect())
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

fn f64_of(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn texts(v: Option<&Value>) -> Vec<String> {
    items(v).iter().map(|i| i.as_str().unwrap().to_string()).collect()
}

fn env_of(v: Option<&Value>) -> Vec<(String, String)> {
    let Some(Value::Obj(members)) = v else { return Vec::new() };
    members.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect()
}

/// Members in name order, `null` members left out (JavaScript's `undefined`).
fn plain(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(plain).collect()),
        Value::Obj(members) => {
            let mut members: Vec<(String, Value)> = members.iter().filter(|m| m.1 != Value::Null).map(|(k, v)| (k.clone(), plain(v))).collect();
            members.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(members)
        }
        other => other.clone(),
    }
}

fn until(limit: Option<Option<f64>>) -> Option<Value> {
    limit.map(|at| obj([("until", at.map(num))]))
}

fn claude_event(e: &ClaudeEvent) -> Value {
    let used = |u: &ClaudeUse| obj([("input", Some(num(u.input))), ("cacheRead", Some(num(u.cache_read))), ("cacheWrite", Some(num(u.cache_write))), ("output", Some(num(u.output))), ("turns", Some(num(u.turns)))]);
    match e {
        ClaudeEvent::Init(model) => obj([("kind", Some(text("init"))), ("model", model.as_deref().map(text))]),
        ClaudeEvent::Step { tool, args, id } => obj([("kind", Some(text("step"))), ("step", Some(obj([("tool", Some(text(tool))), ("args", Some(args.clone()))]))), ("id", id.as_deref().map(text))]),
        ClaudeEvent::Text(t) => obj([("kind", Some(text("text"))), ("text", Some(text(t)))]),
        ClaudeEvent::Usage { id, tokens } => obj([("kind", Some(text("usage"))), ("id", Some(text(id))), ("tokens", Some(num(*tokens)))]),
        ClaudeEvent::ToolResult { id, error } => obj([("kind", Some(text("toolResult"))), ("id", Some(text(id))), ("error", error.as_deref().map(text))]),
        ClaudeEvent::Limit { window, used, resets_at, status } => obj([("kind", Some(text("limit"))), ("window", window.as_deref().map(text)), ("used", used.map(num)), ("resetsAt", resets_at.map(num)), ("status", status.as_deref().map(text))]),
        ClaudeEvent::Result { ok, text: t, subtype, tokens, usage } => obj([("kind", Some(text("result"))), ("ok", Some(flag(*ok))), ("text", Some(text(t))), ("subtype", subtype.as_deref().map(text)), ("tokens", (*tokens > 0.0).then(|| num(*tokens))), ("use", usage.as_ref().map(used))]),
    }
}

fn codex_event(e: &CodexEvent) -> Value {
    match e {
        CodexEvent::Thread(id) => obj([("kind", Some(text("thread"))), ("id", Some(text(id)))]),
        CodexEvent::Step { id, step } => obj([("kind", Some(text("step"))), ("id", id.as_deref().map(text)), ("step", Some(obj([("tool", Some(text(&step.tool))), ("args", Some(step.args.clone()))])))]),
        CodexEvent::Output(t) => obj([("kind", Some(text("output"))), ("text", Some(text(t)))]),
        CodexEvent::Text(t) => obj([("kind", Some(text("text"))), ("text", Some(text(t)))]),
        CodexEvent::Turn { ok, tokens, error } => obj([("kind", Some(text("turn"))), ("ok", Some(flag(*ok))), ("tokens", (*tokens > 0.0).then(|| num(*tokens))), ("error", error.as_deref().map(text))]),
        CodexEvent::Error(m) => obj([("kind", Some(text("error"))), ("message", Some(text(m)))]),
    }
}

fn cli(found: Option<Cli>) -> Value {
    found.map_or(Value::Null, |c| obj([("program", Some(text(&c.program))), ("pre", Some(list(c.pre.iter().map(|p| text(p)))))]))
}

fn env_value(env: Vec<(String, String)>) -> Value {
    Value::Obj(env.into_iter().map(|(k, v)| (k, Value::Str(v))).collect())
}

fn reason(r: StopReason) -> &'static str {
    match r {
        StopReason::Stall => "stall",
        StopReason::Repeat => "repeat",
        StopReason::Budget => "budget",
        StopReason::Ceiling => "ceiling",
        StopReason::Danger => "danger",
    }
}

fn answer(function: &str, input: &Value) -> Value {
    let s = |k: &str| str_of(input, k);
    let find = |codex: bool| {
        let files = texts(input.get("files"));
        let exists = move |p: &str| files.iter().any(|f| f == p);
        let (win, env, home) = (s("platform") == "win32", env_of(input.get("env")), s("home"));
        cli(if codex { find_codex(win, s("arch") == "arm64", &env, home, "/node", &exists) } else { find_claude(win, &env, home, "/node", &exists) })
    };
    let asks = || {
        let answers: Vec<(i32, String)> = items(input.get("answers")).iter().map(|a| (f64_of(a, "code").unwrap() as i32, str_of(a, "out").to_string())).collect();
        let next = std::cell::Cell::new(0);
        move |_: &[&str]| {
            next.set(next.get() + 1);
            answers.get(next.get() - 1).cloned().unwrap_or((-1, String::new()))
        }
    };
    match function {
        "findClaude" => find(false),
        "findCodex" => find(true),
        "claudeEnv" => env_value(claude_env(&env_of(input.get("env")), matches!(input.get("electron"), Some(Value::Bool(true))))),
        "codexEnv" => env_value(codex_env(&env_of(input.get("env")), matches!(input.get("electron"), Some(Value::Bool(true))))),
        "claudeArgs" => list(claude_args("/d/settings.json", &texts(input.get("commands")), s("model"), s("effort"), f64_of(input, "maxTurns").unwrap_or(0.0)).iter().map(|a| text(a))),
        "codexArgs" => list(codex_args("/w", "/d/last.txt", s("model"), s("effort")).iter().map(|a| text(a))),
        "settings" => {
            let dir = scratch("settings");
            let written = write_claude_settings(&dir, s("node")).unwrap();
            assert_eq!(std::fs::read_to_string(&written.hook).unwrap(), SAFETY_HOOK_SCRIPT);
            let file = std::fs::read_to_string(&written.settings).unwrap().replace(&dir.to_string_lossy().into_owned(), "<dir>");
            std::fs::remove_dir_all(&dir).unwrap();
            text(&file)
        }
        "scripts" => obj([("statusline", Some(text(STATUS_LINE_SCRIPT))), ("hook", Some(text(SAFETY_HOOK_SCRIPT)))]),
        "parseClaudeLine" => list(parse_claude_line(s("line")).iter().map(claude_event)),
        "parseCodexLine" => list(parse_codex_line(s("line")).iter().map(codex_event)),
        "usageLimitOf" => until(usage_limit_of(s("text"))).unwrap_or(Value::Null),
        "codexWords" => {
            let t = s("text");
            obj([("limit", Some(until(codex_limit_of(t, NOW, 0.0)).unwrap_or(Value::Null))), ("busy", Some(flag(codex_busy(t)))), ("auth", Some(flag(codex_auth_problem(t)))), ("server", Some(flag(codex_server_problem(t))))])
        }
        "codexVerdict" => {
            let v = codex_verdict(None, s("stderr"), NOW, 0.0);
            obj([("limit", Some(until(v.limit).unwrap_or(Value::Null))), ("auth", Some(flag(v.auth))), ("busy", Some(flag(v.busy))), ("server", Some(flag(v.server)))])
        }
        "capWatch" => {
            let caps = ClaudeCaps { max_tokens: f64_of(input, "maxTokens").unwrap(), same_failure_stop: f64_of(input, "sameFailureStop").unwrap() as u32 };
            let mut watch = ClaudeCapWatch::new(caps, &texts(input.get("commands")));
            list(items(input.get("events")).iter().map(|e| {
                let id = str_of(e, "id").to_string();
                let event = match str_of(e, "kind") {
                    "usage" => ClaudeEvent::Usage { id, tokens: f64_of(e, "tokens").unwrap() },
                    "step" => {
                        let step = e.get("step").unwrap();
                        ClaudeEvent::Step { tool: str_of(step, "tool").into(), args: step.get("args").unwrap().clone(), id: Some(id) }
                    }
                    _ => ClaudeEvent::ToolResult { id, error: e.get("error").and_then(Value::as_str).map(str::to_string) },
                };
                watch.feed(&event).map_or(Value::Null, |note| text(&note))
            }))
        }
        "quota" => {
            let dir = scratch("quota");
            let file = dir.join("quota.json");
            let out = items(input.get("events"))
                .iter()
                .enumerate()
                .map(|(i, e)| {
                    let owned = |k: &str| e.get(k).and_then(Value::as_str).map(str::to_string);
                    let event = ClaudeEvent::Limit { window: owned("window"), used: f64_of(e, "used"), resets_at: f64_of(e, "resetsAt"), status: owned("status") };
                    let q = merge_claude_limit(&file, &event, 100.0 + i as f64).unwrap();
                    assert_eq!(q, read_claude_quota(&file));
                    let window = |w: Window| obj([("usedPercentage", Some(num(w.used_percentage))), ("resetsAt", Some(num(w.resets_at)))]);
                    let q = q.map_or(Value::Null, |q| obj([("fiveHour", q.five_hour.map(window)), ("sevenDay", q.seven_day.map(window)), ("at", Some(num(q.at)))]));
                    // The file's text is compared as a value: its members may come in another order.
                    obj([("q", Some(q)), ("file", Some(Value::parse(&std::fs::read_to_string(&file).unwrap()).unwrap()))])
                })
                .collect::<Vec<_>>();
            std::fs::remove_dir_all(&dir).unwrap();
            list(out)
        }
        "checkClaude" => {
            let c = check_claude(&asks());
            obj([("installed", Some(flag(c.installed))), ("version", c.version.as_deref().map(text)), ("loggedIn", c.logged_in.map(flag)), ("account", c.account.map(text)), ("plan", c.plan.as_deref().map(text))])
        }
        "checkCodex" => {
            let c = check_codex(&asks());
            obj([("installed", Some(flag(c.installed))), ("version", c.version.as_deref().map(text)), ("loggedIn", c.logged_in.map(flag)), ("account", c.account.map(text))])
        }
        "limitsFor" => {
            let l = limits_for(f64_of(input, "task").unwrap(), f64_of(input, "maxMinutes"), f64_of(input, "stallMinutes"), f64_of(input, "maxRequests"));
            let notes = [StopReason::Stall, StopReason::Repeat, StopReason::Budget, StopReason::Ceiling, StopReason::Danger].map(|r| text(&stop_note(r, &l)));
            obj([
                ("stallMs", Some(num(l.stall_minutes * 60_000.0))),
                ("maxRequests", Some(num(l.max_requests))),
                ("ceilingMs", Some(num(l.ceiling_minutes * 60_000.0))),
                ("stallMinutes", Some(num(l.stall_minutes))),
                ("ceilingMinutes", Some(num(l.ceiling_minutes))),
                ("notes", Some(list(notes))),
            ])
        }
        "watch" => {
            let mut guard = Guard::new(limits_for(0.0, None, f64_of(input, "stallMinutes"), f64_of(input, "maxRequests")), "/w", false, 0.0);
            let mut out = Vec::new();
            for act in items(input.get("acts")) {
                let at = f64_of(act, "at").unwrap();
                let stopped = match items(act.get("step")) {
                    [tool, args] => guard.step(tool.as_str().unwrap(), args, at),
                    _ => guard.tick(at, matches!(act.get("hold"), Some(Value::Bool(true))), &mut || str_of(act, "look").to_string()),
                };
                let done = stopped.is_some();
                out.push(stopped.map_or(Value::Null, |s| text(reason(s.reason))));
                if done {
                    break;
                }
            }
            list(out)
        }
        "shellCommandOf" => shell_command_of(s("tool"), input.get("args").unwrap()).map_or(Value::Null, |c| text(&c)),
        "hardBlockReason" => hard_block_reason(s("command"), s("workspace")).map_or(Value::Null, |c| text(&c)),
        other => panic!("no such function: {other}"),
    }
}

#[test]
fn what_the_app_answered_kesherd_answers() {
    let mut seen = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).unwrap();
        let (function, input) = (str_of(&case, "fn"), case.get("in").unwrap());
        let mut expect = case.get("out").unwrap().clone();
        if function == "quota" {
            let Value::Arr(steps) = &mut expect else { unreachable!() };
            for step in steps {
                let file = Value::parse(str_of(step, "file")).unwrap();
                *step = obj([("q", step.get("q").cloned()), ("file", Some(file))]);
            }
        }
        assert_eq!(plain(&answer(function, input)).write(), plain(&expect).write(), "{function}: {}", input.write());
        seen += 1;
    }
    assert!(seen > 150, "{seen}");
}

// ---- fake programs, run for real ----

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesherd-task-claude-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A fake program: `/bin/sh` running `script`, with the folder for what it records as `$1`.
fn fake(dir: &Path, script: &str) -> Cli {
    Cli { program: "/bin/sh".into(), pre: ["-c", script, "fake", dir.to_str().unwrap()].map(String::from).to_vec() }
}

fn base_env() -> Vec<(String, String)> {
    let mut env = vec![("PATH".to_string(), std::env::var("PATH").unwrap())];
    env.extend([("ANTHROPIC_API_KEY", "made-up"), ("OPENAI_API_KEY", "made-up"), ("KESHERD_TOKEN", "made-up")].map(|(k, v)| (k.to_string(), v.to_string())));
    env
}

/// Whether a process the test's fake started still runs (a zombie does not).
fn alive(pid: &str) -> bool {
    std::fs::read_to_string(format!("/proc/{}/stat", pid.trim())).is_ok_and(|s| !s.rsplit_once(')').is_some_and(|(_, rest)| rest.trim_start().starts_with('Z')))
}

fn gone(dir: &Path, file: &str) {
    let pid = std::fs::read_to_string(dir.join(file)).unwrap();
    let from = Instant::now();
    while cfg!(target_os = "linux") && alive(&pid) {
        assert!(from.elapsed() < Duration::from_secs(10), "{file} {pid} still runs");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Stops by the guard and the caps as the engine will, or sends one hint.
struct Watcher {
    events: Vec<ClaudeEvent>,
    caps: ClaudeCapWatch,
    guard: Guard,
    clock: f64,
    /// How far the run's clock moves at each look.
    look_ms: f64,
    note: Option<String>,
    hint: Option<String>,
    stop_at_text: bool,
}

impl Watcher {
    fn new(dir: &Path) -> Self {
        let caps = ClaudeCaps { max_tokens: 1000.0, same_failure_stop: 2 };
        let guard = Guard::new(limits_for(0.0, None, Some(1.0), Some(50.0)), dir.to_str().unwrap(), true, 0.0);
        Watcher { events: Vec::new(), caps: ClaudeCapWatch::new(caps, &["pnpm test".into()]), guard, clock: 0.0, look_ms: 1.0, note: None, hint: None, stop_at_text: false }
    }
}

impl ClaudeWatcher for Watcher {
    fn event(&mut self, event: &ClaudeEvent) {
        self.events.push(event.clone());
        if let Some(note) = self.caps.feed(event) {
            self.note.get_or_insert(note);
        }
        if let ClaudeEvent::Step { tool, args, .. } = event {
            if let Some(stop) = self.guard.step(tool, args, self.clock) {
                self.note.get_or_insert(stop.log.unwrap_or_else(|| reason(stop.reason).to_string()));
            }
        }
        if self.stop_at_text && matches!(event, ClaudeEvent::Text(_)) {
            self.note.get_or_insert("Stopped by you.".into());
        }
    }

    fn poll(&mut self) -> Option<Order> {
        if let Some(hint) = self.hint.take() {
            return Some(Order::Hint(hint));
        }
        self.clock += self.look_ms;
        if self.events.iter().any(|e| matches!(e, ClaudeEvent::Init(_))) {
            if let Some(stop) = self.guard.tick(self.clock, false, &mut || "same".into()) {
                self.note.get_or_insert(reason(stop.reason).to_string());
            }
        }
        self.note.as_ref().map(|_| Order::Stop)
    }
}

fn run_fake(dir: &Path, script: &str, watcher: &mut Watcher) -> ClaudeRunEnd {
    let cli = fake(dir, script);
    let run = ClaudeRun { cli: &cli, cwd: dir.to_str().unwrap(), args: claude_args("/d/s.json", &["pnpm test".into()], "opus", "high", 5.0), env: claude_env(&base_env(), false), prompt: "Do it, \"now\"\nשלום" };
    run_claude(&mut SystemRunner::given_environment_only(), run, watcher)
}

const RECORD: &str = r#"printf '%s\n' "$@" > "$1/args"; env > "$1/env"; pwd > "$1/cwd"; read -r first; printf '%s\n' "$first" > "$1/stdin"; "#;
/// Starts two children the run must end too: one holding the output, one not.
const TREE: &str = r#"sleep 60 & echo $! > "$1/held"; sleep 60 >/dev/null 2>&1 & echo $! > "$1/quiet"; "#;
const INIT: &str = r#"echo '{"type":"system","subtype":"init","model":"m"}'; "#;

#[test]
fn claude_is_given_the_apps_arguments_environment_and_prompt_and_ends_by_itself() {
    let dir = scratch("done");
    let script = format!(
        r#"{RECORD}{INIT}echo '{{"type":"result","subtype":"success","result":"Done.","usage":{{"input_tokens":5,"output_tokens":2,"cache_read_input_tokens":9}},"num_turns":1}}'; cat > "$1/rest"; echo tail >&2"#
    );
    let mut watcher = Watcher::new(&dir);
    let end = run_fake(&dir, &script, &mut watcher);
    let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap();
    let args: Vec<String> = claude_args("/d/s.json", &["pnpm test".into()], "opus", "high", 5.0);
    // The script's own `$1` comes first.
    assert_eq!(read("args"), format!("{}\n{}\n", dir.display(), args.join("\n")));
    assert_eq!(read("cwd").trim(), std::fs::canonicalize(&dir).unwrap().to_str().unwrap());
    let env = read("env");
    // As in the app: Claude Code's billing routes and the token are gone; another service's key is not its concern.
    assert!(!env.contains("ANTHROPIC_API_KEY") && !env.contains("KESHERD_TOKEN") && env.contains("PATH="), "{env}");
    assert_eq!(read("stdin").trim_end(), r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"Do it, \"now\"\nשלום"}]}}"#);
    // The input was closed after the result, with nothing more sent.
    assert_eq!(read("rest"), "");
    assert_eq!((end.code, end.result, end.tokens, end.limit, end.stderr.as_str()), (Some(0), Some((true, "Done.".into(), Some("success".into()))), 7.0, None, "tail"));
    assert_eq!(end.usage.unwrap().cache_read, 9.0);
    assert_eq!(watcher.events.len(), 2);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_hint_is_one_more_message_and_the_input_stays_open_for_its_result() {
    let dir = scratch("hint");
    let result = r#"echo '{"type":"result","subtype":"success","result":"ok"}'; "#;
    let script = format!(r#"read -r a; read -r b; printf '%s\n' "$b" > "$1/hint"; {result}{result}cat > /dev/null"#);
    let mut watcher = Watcher::new(&dir);
    watcher.hint = Some("try the other file".into());
    let end = run_fake(&dir, &script, &mut watcher);
    assert!(std::fs::read_to_string(dir.join("hint")).unwrap().contains("try the other file"));
    assert_eq!((end.code, watcher.events.len()), (Some(0), 2));
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_stop_a_cap_a_stall_and_a_blocked_command_end_the_whole_tree() {
    let step = |name: &str, command: &str| format!(r#"echo '{{"type":"assistant","message":{{"content":[{{"type":"tool_use","name":"{name}","id":"t","input":{{"command":"{command}"}}}}]}}}}'; "#);
    let cases = [
        ("stop", r#"echo '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}'; "#.to_string(), "Stopped by you."),
        ("tokens", r#"echo '{"type":"assistant","message":{"id":"m","content":[],"usage":{"input_tokens":5000}}}'; "#.to_string(), "Stopped at the token cap (5,000 of 1,000"),
        ("stall", String::new(), "stall"),
        ("repeat", step("Bash", "ls").repeat(4), "repeat"),
        ("danger", step("Bash", "git push --force"), "Blocked command (force-pushes): git push --force"),
    ];
    for (name, lines, note) in cases {
        let dir = scratch(name);
        let script = format!("{TREE}read -r a; {INIT}{lines}wait");
        let mut watcher = Watcher::new(&dir);
        watcher.stop_at_text = name == "stop";
        // Twenty seconds a look: a silent run stalls.
        if name == "stall" {
            watcher.look_ms = 20_000.0;
        }
        let from = Instant::now();
        let end = run_fake(&dir, &script, &mut watcher);
        assert!(from.elapsed() < Duration::from_secs(20), "{name}");
        assert!(watcher.note.as_deref().is_some_and(|n| n.starts_with(note)), "{name}: {:?}", watcher.note);
        assert_eq!((end.code, end.result), (None, None), "{name}");
        gone(&dir, "held");
        gone(&dir, "quiet");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[test]
fn claudes_usage_limit_is_read_from_the_stream_and_from_its_errors() {
    let dir = scratch("limit");
    let script = r#"read -r a; echo '{"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"five_hour","status":"rejected","resetsAt":1798460000}}'; echo '{"type":"result","is_error":true,"result":"usage limit reached"}'; cat >/dev/null; exit 1"#;
    let end = run_fake(&dir, script, &mut Watcher::new(&dir));
    assert_eq!((end.code, end.limit), (Some(1), Some(Some(1_798_460_000_000.0))));
    let end = run_fake(&dir, "read -r a; echo 'Claude AI usage limit reached|1798460001' >&2; exit 1", &mut Watcher::new(&dir));
    assert_eq!((end.result, end.limit), (None, Some(Some(1_798_460_001_000.0))));
    let cli = Cli { program: "/no/such/claude".into(), pre: Vec::new() };
    let run = ClaudeRun { cli: &cli, cwd: "/", args: Vec::new(), env: Vec::new(), prompt: "p" };
    let end = run_claude(&mut SystemRunner::given_environment_only(), run, &mut Watcher::new(&dir));
    assert!(end.code == Some(-1) && !end.stderr.is_empty(), "{end:?}");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_fake_codex_gets_its_environment_and_its_tree_ends_on_stop() {
    let dir = scratch("codex");
    let script = format!(r#"env > "$1/env"; cat > "$1/stdin"; {TREE}echo '{{"type":"thread.started","thread_id":"th"}}'; wait"#);
    let cli = fake(&dir, &script);
    let mut runner = SystemRunner::given_environment_only();
    let spec = RunSpec { program: cli.program, args: cli.pre, cwd: dir.to_str().unwrap().into(), env: codex_env(&base_env(), false), stdin: Some("the task".into()) };
    let run = runner.start(&spec).unwrap();
    let mut out = String::new();
    let from = Instant::now();
    while !out.contains('\n') {
        assert!(from.elapsed() < Duration::from_secs(20));
        for event in runner.poll(run) {
            if let RunEvent::Stdout(t) = event {
                out.push_str(&t);
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(parse_codex_line(out.trim()), [CodexEvent::Thread("th".into())]);
    runner.stop(run);
    loop {
        assert!(from.elapsed() < Duration::from_secs(30));
        if runner.poll(run).contains(&RunEvent::Exit(None)) {
            break;
        }
    }
    gone(&dir, "held");
    gone(&dir, "quiet");
    assert_eq!(std::fs::read_to_string(dir.join("stdin")).unwrap(), "the task");
    let env = std::fs::read_to_string(dir.join("env")).unwrap();
    assert!(!env.contains("made-up"), "{env}");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_check_runs_the_program_with_the_given_environment_and_gives_up_in_time() {
    let dir = scratch("check");
    let cli = fake(&dir, r#"echo "2.5.0 ${ANTHROPIC_API_KEY:-no-key} $2""#);
    assert_eq!(run_once(&cli, &["--version"], &claude_env(&base_env(), false), ask_limit()), (0, "2.5.0 no-key --version\n".to_string()));
    let slow = fake(&dir, &format!("{TREE}wait"));
    assert_eq!(run_once(&slow, &[], &base_env(), Duration::from_secs(1)).0, -1);
    gone(&dir, "held");
    gone(&dir, "quiet");
    std::fs::remove_dir_all(&dir).unwrap();
}
