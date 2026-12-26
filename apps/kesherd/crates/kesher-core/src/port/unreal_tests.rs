//! `GET /api/unreal/play-tests/stub` (K65): a Functional Test stub from a gameplay test kept in
//! `Content/KesherTests`, as `functionalTestStub` in packages/core/src/play-test.ts writes it. Read-only, and it needs no
//! editor link. The app's `POST …/play-tests/stub` asks here with `project`, `name` and `kind` and answers itself on
//! anything but a 200, so every case this file is not sure of (a name or number the TypeScript would clean in a way
//! only it knows, a file that is not a valid plan) is declined. Change both sides together.
//! What stays in the app: running a test and its live state, the test list (it also reports the editor link), Keep
//! (a checkpoint and a write), Test, translate and Verse (a model).

use std::fs;
use std::path::PathBuf;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::read_text;

use super::project_facts::normal;
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/unreal/play-tests/stub", handle: |req, host| stub(req, host).unwrap_or_else(Response::declined) }];

const MAX_STEPS: usize = 40;
const MAX_PLAN_BYTES: u64 = 400_000;
const OPS: [&str; 9] = ["==", "!=", ">", "<", ">=", "<=", "contains", "exists", "near"];

/// A value of a condition or an input, kept as the TypeScript would print it with `JSON.stringify`.
#[derive(Clone)]
enum Val {
    Bool(bool),
    Int(i64),
    Str(String),
    List(Vec<i64>),
}

impl Val {
    fn js(&self) -> String {
        match self {
            Val::Bool(b) => b.to_string(),
            Val::Int(n) => n.to_string(),
            Val::Str(s) => Json::Str(s.clone()).write(),
            Val::List(v) => format!("[{}]", v.iter().map(i64::to_string).collect::<Vec<_>>().join(",")),
        }
    }
}

struct Cond {
    actor: String,
    property: String,
    op: String,
    value: Option<Val>,
}

enum Step {
    Spawn { class: String, offset: Vec<i64>, possess: bool },
    Possess(String),
    Input { action: String, value: Val, frames: i64 },
    Key { key: String, frames: i64 },
    Axis { key: String, value: i64, frames: i64 },
    WaitFor(i64),
    WaitUntil(Cond, i64),
    Assert(Cond),
    Shot(Option<String>),
}

struct Plan {
    name: String,
    map: Option<String>,
    steps: Vec<Step>,
    timeout: i64,
}

/// `testSlug`: letters, digits, `-` and `_`, at most 64 (the text is ASCII here).
fn slug(name: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            if gap && !out.is_empty() {
                out.push('_');
            }
            gap = false;
            out.push(c);
        } else {
            gap = true;
        }
    }
    let out: String = out.trim_matches('_').chars().take(64).collect();
    if out.is_empty() {
        "PlayTest".into()
    } else {
        out
    }
}

/// `short`: trimmed, at most `max` characters; only ASCII is handled here.
fn short(v: Option<&Json>, max: usize) -> Option<String> {
    let text = match v {
        None => String::new(),
        Some(Json::Str(s)) => s.trim().to_string(),
        Some(_) => return None,
    };
    (text.is_ascii() && text.len() <= max).then_some(text)
}

/// A whole number, or `None` (the TypeScript's own clean-up of other numbers is left to it).
fn int(v: &Json) -> Option<i64> {
    let n = v.as_f64()?;
    (n.fract() == 0.0 && n.abs() < 1e12).then_some(n as i64)
}

/// `num(v, lo, hi, dflt)` for whole numbers.
fn num(v: Option<&Json>, lo: i64, hi: i64, dflt: i64) -> Option<i64> {
    match v {
        Some(Json::Num(_)) => Some(int(v?)?.clamp(lo, hi)),
        _ => Some(dflt),
    }
}

/// `vec`: two or three numbers, else the default.
fn vec(v: Option<&Json>, dflt: &[i64]) -> Option<Vec<i64>> {
    if let Some(Json::Arr(items)) = v {
        if (2..=3).contains(&items.len()) && items.iter().all(|i| matches!(i, Json::Num(_))) {
            return items.iter().map(int).collect();
        }
    }
    Some(dflt.to_vec())
}

fn asset(path: &str) -> bool {
    let Some(rest) = ["/Game/", "/Script/", "/Engine/"].iter().find_map(|p| path.strip_prefix(p)) else { return false };
    (1..=200).contains(&rest.len()) && rest.chars().all(|c| c.is_ascii_alphanumeric() || "_./-".contains(c))
}

fn key_name(key: &str) -> bool {
    let mut chars = key.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic()) && key.len() <= 41 && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn condition(raw: &Json) -> Option<Cond> {
    let actor = short(raw.get("actor"), 120).filter(|a| !a.is_empty())?;
    let property = short(raw.get("property"), 120).filter(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.'))?;
    let op = match raw.get("op") {
        Some(Json::Str(s)) if OPS.contains(&s.as_str()) => s.clone(),
        Some(Json::Str(_)) | Some(Json::Num(_)) | Some(Json::Bool(_)) | Some(Json::Arr(_)) | Some(Json::Obj(_)) => return None,
        _ => "==".into(),
    };
    let value = match raw.get("value") {
        Some(Json::Str(s)) if s.is_ascii() && s.len() <= 200 => Some(Val::Str(s.clone())),
        Some(Json::Str(_)) => return None,
        Some(Json::Bool(b)) => Some(Val::Bool(*b)),
        Some(n @ Json::Num(_)) => Some(Val::Int(int(n)?)),
        Some(a @ Json::Arr(_)) => Some(Val::List(vec(Some(a), &[])?)),
        _ => None,
    };
    if op != "exists" && value.is_none() {
        return None;
    }
    // A tolerance is not part of the stub, but the TypeScript cleans it: only a plain number or none.
    match raw.get("tolerance") {
        None | Some(Json::Num(_)) => {}
        Some(_) => return None,
    }
    Some(Cond { actor, property, op, value })
}

fn step(s: &Json) -> Option<Step> {
    let frames = num(s.get("frames"), 1, 600, 10)?;
    let kind = s.get("do").and_then(Json::as_str)?;
    Some(match kind {
        "spawn" => {
            let class = short(s.get("class"), 200).filter(|c| asset(c))?;
            Step::Spawn { class, offset: vec(s.get("offset"), &[400, 0, 0])?, possess: matches!(s.get("possess"), Some(Json::Bool(true))) }
        }
        "possess" => Step::Possess(short(s.get("actor"), 120).filter(|a| !a.is_empty())?),
        "input" => {
            let action = short(s.get("action"), 200).filter(|a| asset(a))?;
            let value = match s.get("value") {
                Some(Json::Bool(b)) => Val::Bool(*b),
                Some(n @ Json::Num(_)) => Val::Int(num(Some(n), -1000, 1000, 1)?),
                Some(a @ Json::Arr(_)) => Val::List(vec(Some(a), &[1, 0])?),
                _ => Val::Bool(true),
            };
            Step::Input { action, value, frames }
        }
        "key" => Step::Key { key: short(s.get("key"), 200).filter(|k| key_name(k))?, frames },
        "axis" => Step::Axis { key: short(s.get("key"), 200).filter(|k| key_name(k))?, value: num(s.get("value"), -1000, 1000, 1)?, frames },
        "wait" => match s.get("until") {
            Some(u @ Json::Obj(_)) => Step::WaitUntil(condition(u)?, num(s.get("timeout"), 1, 60, 5)?),
            Some(Json::Null) | None | Some(Json::Bool(false)) => match s.get("seconds") {
                Some(Json::Num(_)) => Step::WaitFor(num(s.get("seconds"), 0, 60, 1)?),
                _ => return None,
            },
            _ => return None,
        },
        "assert" => Step::Assert(condition(s)?),
        "screenshot" => Step::Shot(match s.get("name") {
            None | Some(Json::Null) => None,
            Some(Json::Str(n)) if n.is_empty() => None,
            Some(Json::Str(n)) if n.is_ascii() => Some(slug(n)),
            _ => return None,
        }),
        _ => return None,
    })
}

/// `parsePlan` for a plan read from a file; `None` when the TypeScript would throw or clean it in a way not copied here.
fn parse(text: &str) -> Option<Plan> {
    let o = Json::parse(text)?;
    let list = match o.get("steps") {
        Some(Json::Arr(items)) => items,
        _ => return None,
    };
    if list.is_empty() || list.len() > MAX_STEPS {
        return None;
    }
    let map = short(o.get("map"), 200).filter(|m| !m.is_empty());
    if map.as_deref().is_some_and(|m| !asset(m)) {
        return None;
    }
    // Only the keys the stub uses are read, but a wrong type of one the TypeScript reads is left to it.
    if !matches!(o.get("description"), None | Some(Json::Str(_))) {
        return None;
    }
    let steps = list.iter().map(step).collect::<Option<Vec<_>>>()?;
    let name = slug(&short(o.get("name"), 80)?);
    Some(Plan { name, map, steps, timeout: num(o.get("timeout"), 5, 300, 60)? })
}

fn leaf(p: &str) -> String {
    p.split(['/', '.']).rfind(|s| !s.is_empty()).unwrap_or(p).to_string()
}

fn cond_text(c: &Cond) -> String {
    format!("{}.{} {}{}", c.actor, c.property, c.op, c.value.as_ref().map(|v| format!(" {}", v.js())).unwrap_or_default())
}

/// `stepLabel`.
fn label(s: &Step) -> String {
    match s {
        Step::Spawn { class, possess, .. } => format!("spawn {}{}", leaf(class), if *possess { " and possess it" } else { "" }),
        Step::Possess(a) => format!("possess {a}"),
        Step::Input { action, value, frames } => format!("press {} ({}) for {frames} frames", leaf(action), value.js()),
        Step::Key { key, frames } => format!("hold {key} for {frames} frames"),
        Step::Axis { key, value, frames } => format!("axis {key} = {value} for {frames} frames"),
        Step::WaitUntil(c, timeout) => format!("wait until {} (≤ {timeout} s)", cond_text(c)),
        Step::WaitFor(seconds) => format!("wait {seconds} s"),
        Step::Assert(c) => format!("check {}", cond_text(c)),
        Step::Shot(name) => format!("picture{}", name.as_ref().map(|n| format!(" {n}")).unwrap_or_default()),
    }
}

fn blueprint_line(i: usize, s: &Step) -> String {
    let n = i + 1;
    let join = |v: &[i64]| v.iter().map(i64::to_string).collect::<Vec<_>>().join(", ");
    match s {
        Step::Spawn { class, offset, possess } => format!("  {n}. Spawn Actor from Class ({class}) at the player + ({}){}", join(offset), if *possess { " → Get Player Controller → Possess" } else { "" }),
        Step::Possess(a) => format!("  {n}. Get Player Controller → Possess ({a})"),
        Step::Input { action, value, frames } => format!("  {n}. Get Enhanced Input Local Player Subsystem → Inject Input for Action ({action}, {}) on Tick for {frames} frames", value.js()),
        Step::Key { key, frames } => format!("  {n}. Get Player Controller → Input Key ({key}) for {frames} frames"),
        Step::Axis { key, value, frames } => format!("  {n}. Get Player Controller → Input Key ({key}, axis {value}) for {frames} frames"),
        Step::WaitUntil(..) => format!("  {n}. Loop with Delay 0.1 until {}, else Finish Test (Failed)", label(s).trim_start_matches("wait until ")),
        Step::WaitFor(seconds) => format!("  {n}. Delay {seconds}"),
        Step::Assert(c) => {
            let how = match c.op.as_str() {
                "==" => "Equal".to_string(),
                "!=" => "Not Equal".to_string(),
                "near" => "Equal (Vector, tolerance)".to_string(),
                other => format!("True ({other})"),
            };
            format!("  {n}. Assert {how}: {} {} vs {}", c.actor, c.property, c.value.as_ref().map_or("\"\"".to_string(), Val::js))
        }
        Step::Shot(name) => format!("  {n}. Take Automation Screenshot ({})", name.clone().unwrap_or_else(|| format!("step{n}"))),
    }
}

/// `functionalTestStub` with the default API macro.
fn stub_text(plan: &Plan, blueprint: bool) -> String {
    let lines: Vec<String> = plan.steps.iter().enumerate().map(|(i, s)| format!("{}. {}", i + 1, label(s))).collect();
    let map = plan.map.as_deref().unwrap_or("a test map");
    if blueprint {
        let mut out = vec![
            format!("Functional Test Blueprint for \"{}\" (Content Browser → Blueprint Class → FunctionalTest; place it in {map}):", plan.name),
            "Event Start Test →".to_string(),
        ];
        out.extend(plan.steps.iter().enumerate().map(|(i, s)| blueprint_line(i, s)));
        out.push("→ Finish Test (Succeeded)".into());
        return out.join("\n");
    }
    let cls = format!("AKesher{}Test", slug(&plan.name).chars().filter(char::is_ascii_alphanumeric).collect::<String>());
    let mut out: Vec<String> = vec![
        format!("// {cls}: Functional Test made by KesherAI from the gameplay test \"{}\".", plan.name),
        "// Put it in your game module (Build.cs: \"FunctionalTesting\", \"EnhancedInput\"), place the actor in".into(),
        format!("// {map}, and run it from Session Frontend → Automation (Project.Functional Tests)."),
        "#pragma once".into(),
        String::new(),
        "#include \"CoreMinimal.h\"".into(),
        "#include \"FunctionalTest.h\"".into(),
        format!("#include \"{}.generated.h\"", &cls[1..]),
        String::new(),
        "UCLASS()".into(),
        format!("class YOURGAME_API {cls} : public AFunctionalTest"),
        "{".into(),
        "\tGENERATED_BODY()".into(),
        String::new(),
        "public:".into(),
        format!("\t{cls}() {{ PrimaryActorTick.bCanEverTick = true; TimeLimit = {}.f; }}", plan.timeout),
        String::new(),
        "protected:".into(),
        "\tvirtual void StartTest() override".into(),
        "\t{".into(),
        "\t\tSuper::StartTest();".into(),
        "\t\tStep = 0;".into(),
        "\t\tFrames = 0;".into(),
        "\t}".into(),
        String::new(),
        "\tvirtual void Tick(float DeltaSeconds) override".into(),
        "\t{".into(),
        "\t\tSuper::Tick(DeltaSeconds);".into(),
        "\t\tif (!IsRunning()) return;".into(),
        "\t\t// One case per step of the plan; move to the next with ++Step, Frames = 0.".into(),
        "\t\tswitch (Step)".into(),
        "\t\t{".into(),
    ];
    for (i, line) in lines.iter().enumerate() {
        let go = if i == plan.steps.len() - 1 { "FinishTest(EFunctionalTestResult::Succeeded, TEXT(\"All steps passed\"));" } else { "++Step; Frames = 0;" };
        out.push(format!("\t\tcase {i}: // {line}\n\t\t\t{go} break;"));
    }
    out.extend(
        ["\t\tdefault: break;", "\t\t}", "\t}", "", "private:", "\tint32 Step = 0;", "\tint32 Frames = 0;", "};", "", "// The plan:"].map(String::from),
    );
    out.extend(lines.iter().map(|l| format!("//   {l}")));
    out.join("\n")
}

/// The project: a full path to a folder that holds a `.uproject` (as the other Unreal reads).
fn project(req: &Request<'_>) -> Option<PathBuf> {
    let dir = PathBuf::from(normal(&req.query("project").ok()??)?);
    if !dir.is_absolute() {
        return None;
    }
    let has = crate::store_files::list_folder(&dir)?.iter().any(|(name, kind)| kind.is_file() && name.to_ascii_lowercase().ends_with(".uproject"));
    has.then_some(dir)
}

fn stub(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let dir = project(req)?;
    let name = req.query("name").ok()??;
    if !name.is_ascii() {
        return None;
    }
    let tests = dir.join("Content").join("KesherTests");
    let file = tests.join(format!("{}.json", slug(&name)));
    // The folder and the file must really be inside the project (not a link out of it).
    let real_dir = fs::canonicalize(&dir).ok()?;
    let real = fs::canonicalize(&file).ok()?;
    if !real.starts_with(&real_dir) || !fs::canonicalize(&tests).ok()?.starts_with(&real_dir) || crate::guard::secret(&real) {
        return None;
    }
    if fs::metadata(&real).ok()?.len() > MAX_PLAN_BYTES {
        return None;
    }
    let plan = parse(&read_text(&real, MAX_PLAN_BYTES)?)?;
    let blueprint = req.query("kind").ok()?.as_deref() == Some("blueprint");
    Some(Response::ok(&Json::Obj(vec![("text".into(), Json::Str(stub_text(&plan, blueprint)))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAN: &str = r#"{"name":"Jump over the wall","map":"/Game/Tests/TestMap","timeout":30,"steps":[
      {"do":"spawn","class":"/Game/BP_Enemy.BP_Enemy_C","offset":[400,0,0],"possess":true},
      {"do":"input","action":"/Game/Input/IA_Jump","value":true,"frames":10},
      {"do":"wait","until":{"actor":"player","property":"location.z","op":">","value":100},"timeout":5},
      {"do":"assert","actor":"player","property":"speed","op":"==","value":0},
      {"do":"screenshot","name":"end"}]}"#;

    #[test]
    fn the_name_is_a_file_name() {
        assert_eq!(slug(" Jump over the wall "), "Jump_over_the_wall");
        assert_eq!(slug("***"), "PlayTest");
    }

    #[test]
    fn a_cpp_stub_lists_the_steps() {
        let text = stub_text(&parse(PLAN).unwrap(), false);
        assert!(text.contains("class YOURGAME_API AKesherJumpoverthewallTest : public AFunctionalTest"));
        assert!(text.contains("TimeLimit = 30.f;"));
        assert!(text.contains("\t\tcase 0: // 1. spawn BP_Enemy_C and possess it\n\t\t\t++Step; Frames = 0; break;"));
        assert!(text.contains("\t\tcase 4: // 5. picture end\n\t\t\tFinishTest("));
        assert!(text.ends_with("//   5. picture end"));
        assert!(text.contains("//   3. wait until player.location.z > 100 (≤ 5 s)"));
    }

    #[test]
    fn a_blueprint_stub_has_the_nodes() {
        let text = stub_text(&parse(PLAN).unwrap(), true);
        assert!(text.starts_with("Functional Test Blueprint for \"Jump_over_the_wall\""));
        assert!(text.contains("  3. Loop with Delay 0.1 until player.location.z > 100 (≤ 5 s), else Finish Test (Failed)"));
        assert!(text.contains("  4. Assert Equal: player speed vs 0"));
        assert!(text.ends_with("→ Finish Test (Succeeded)"));
    }

    #[test]
    fn a_plan_the_typescript_would_refuse_is_declined() {
        assert!(parse(r#"{"name":"x","steps":[]}"#).is_none());
        assert!(parse(r#"{"name":"x","steps":[{"do":"fly"}]}"#).is_none());
        assert!(parse(r#"{"name":"x","steps":[{"do":"key","key":"Space Bar"}]}"#).is_none());
        assert!(parse(r#"{"name":"x","steps":[{"do":"wait","seconds":1.5}]}"#).is_none());
    }
}
