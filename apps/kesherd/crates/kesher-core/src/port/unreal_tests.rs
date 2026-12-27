//! `GET /api/unreal/play-tests/stub` (K65): a Functional Test stub from a gameplay test kept in
//! `Content/KesherTests`, as `functionalTestStub` in packages/core/src/play-test.ts writes it. Read-only, and it needs no
//! editor link. The app's `POST …/play-tests/stub` asks here with `project`, `name` and `kind` and answers itself on
//! anything but a 200, so every case this file is not sure of (a name or number the TypeScript would clean in a way
//! only it knows, a file that is not a valid plan) is declined. Change both sides together.
//! What stays in the app: running a test and its live state, the test list (it also reports the editor link), Keep
//! (a checkpoint and a write), Test, translate and Verse (a model).

use crate::api::{Host, Json, Request, Response};
use crate::unreal_plan::{self, member, slug, Kept, OPS};

use super::unreal_files::project;
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/unreal/play-tests/stub", handle: |req, host| stub(req, host).unwrap_or_else(Response::declined) }];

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

/// A string the stub can print as the TypeScript would: ASCII, trimmed, and short enough that nothing is cut.
fn exact(v: Option<&Json>, max: usize) -> Option<String> {
    unreal_plan::short(v, max + 1).filter(|t| t.is_ascii() && t.len() <= max)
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

/// A condition of a plan [`unreal_plan::valid`] accepted.
fn condition(raw: &Json) -> Option<Cond> {
    let actor = exact(member(raw, "actor"), 120)?;
    let property = exact(member(raw, "property"), 120)?;
    let op = member(raw, "op").and_then(Json::as_str).filter(|o| OPS.contains(o)).unwrap_or("==").to_string();
    let value = match member(raw, "value") {
        Some(Json::Str(s)) if s.is_ascii() && s.len() <= 200 => Some(Val::Str(s.clone())),
        Some(Json::Str(_)) => return None,
        Some(Json::Bool(b)) => Some(Val::Bool(*b)),
        Some(n @ Json::Num(_)) => Some(Val::Int(int(n)?)),
        Some(a @ Json::Arr(_)) => Some(Val::List(vec(Some(a), &[])?)),
        _ => None,
    };
    Some(Cond { actor, property, op, value })
}

/// A step of a plan [`unreal_plan::valid`] accepted.
fn step(s: &Json) -> Option<Step> {
    let frames = num(member(s, "frames"), 1, 600, 10)?;
    let kind = member(s, "do").and_then(Json::as_str)?;
    Some(match kind {
        "spawn" => Step::Spawn { class: exact(member(s, "class"), 200)?, offset: vec(member(s, "offset"), &[400, 0, 0])?, possess: matches!(member(s, "possess"), Some(Json::Bool(true))) },
        "possess" => Step::Possess(exact(member(s, "actor"), 120)?),
        "input" => {
            let action = exact(member(s, "action"), 200)?;
            let value = match member(s, "value") {
                Some(Json::Bool(b)) => Val::Bool(*b),
                Some(n @ Json::Num(_)) => Val::Int(num(Some(n), -1000, 1000, 1)?),
                Some(a @ Json::Arr(_)) => Val::List(vec(Some(a), &[1, 0])?),
                _ => Val::Bool(true),
            };
            Step::Input { action, value, frames }
        }
        "key" => Step::Key { key: exact(member(s, "key"), 200)?, frames },
        "axis" => Step::Axis { key: exact(member(s, "key"), 200)?, value: num(member(s, "value"), -1000, 1000, 1)?, frames },
        "wait" => match member(s, "until") {
            // The app keeps a limit under one second (down to 0.1); this file prints whole seconds only.
            Some(u @ Json::Obj(_)) if member(s, "timeout").and_then(Json::as_f64).is_none_or(|t| t >= 1.0) => Step::WaitUntil(condition(u)?, num(member(s, "timeout"), 1, 60, 5)?),
            Some(Json::Null) | None | Some(Json::Bool(false)) => Step::WaitFor(num(member(s, "seconds"), 0, 60, 1)?),
            _ => return None,
        },
        "assert" => Step::Assert(condition(s)?),
        "screenshot" => Step::Shot(match member(s, "name") {
            None | Some(Json::Null) => None,
            Some(Json::Str(n)) if n.is_empty() => None,
            Some(Json::Str(n)) if n.is_ascii() => Some(slug(n)),
            _ => return None,
        }),
        _ => return None,
    })
}

/// The plan of a kept file's text; `None` when it is not a plan, or holds something the stub would print differently.
fn parse(text: &str) -> Option<Plan> {
    let o = Json::parse(text)?;
    if !unreal_plan::valid(&o)? {
        return None;
    }
    let Some(Json::Arr(list)) = member(&o, "steps") else { return None };
    let steps = list.iter().map(step).collect::<Option<Vec<_>>>()?;
    let name = slug(&exact(member(&o, "name"), 80)?);
    let map = exact(member(&o, "map"), 200)?;
    Some(Plan { name, map: (!map.is_empty()).then_some(map), steps, timeout: num(member(&o, "timeout"), 5, 300, 60)? })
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

fn stub(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let (_, dir) = project(req)?;
    let name = req.query("name").ok()??;
    if !name.is_ascii() {
        return None;
    }
    let Kept::Text(text) = unreal_plan::read(&dir, &name) else { return None };
    let plan = parse(&text)?;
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
        assert!(parse(r#"{"name":"\u00a0x","steps":[{"do":"screenshot"}]}"#).is_none());
        assert!(parse(r#"{"name":"x","steps":[{"do":"fly"}]}"#).is_none());
        assert!(parse(r#"{"name":"x","steps":[{"do":"key","key":"Space Bar"}]}"#).is_none());
        assert!(parse(r#"{"name":"x","steps":[{"do":"wait","seconds":1.5}]}"#).is_none());
        // The app says "≤ 0.1 s" here, not "≤ 1 s".
        assert!(parse(r#"{"name":"x","steps":[{"do":"wait","until":{"actor":"a","property":"p","op":"exists"},"timeout":0}]}"#).is_none());
    }
}
