//! The rules of a computer task (MC1.3), as a library: the same pure rules as packages/core/src/control-task-rules.ts
//! (with `shrinkRgba` of shot-store.ts), which stay the ones in use: change both together. Nothing calls it yet.
//! `tests/control_task_rules.rs` replays a fixture that the TypeScript writes
//! (tools/identity/fixtures/control-task-rules.ts).

use kesher_base::js::{self, js_space};

use crate::js_rules::{filled, Rule};
use crate::json::Value;

/// The most characters of a goal.
pub const GOAL_CHARS: usize = 2000;
/// The most apps of a request.
pub const APPS: usize = 8;
/// The most steps of a task.
pub const MAX_STEPS: u32 = 120;
/// The most minutes of a task.
pub const MAX_MINUTES: u32 = 120;
/// Steps when the owner sets no budget.
pub const DEFAULT_STEPS: u32 = 40;
/// Minutes when the request names none.
pub const DEFAULT_MINUTES: u32 = 15;
/// The width of the tiny grey frame the change detection compares.
pub const FRAME_W: usize = 32;
/// Enough controls in the tree to work without a picture.
pub const TREE_ENOUGH: usize = 5;

/// Which model plans.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Model {
    /// The free Gemini key, then a local vision model.
    Auto,
    /// Gemini.
    Gemini,
    /// A local model.
    Local,
}

impl Model {
    /// The TypeScript's word.
    pub fn as_str(self) -> &'static str {
        match self {
            Model::Auto => "auto",
            Model::Gemini => "gemini",
            Model::Local => "local",
        }
    }
}

/// A task as asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    /// What to do.
    pub goal: String,
    /// Apps the task may act in without asking.
    pub apps: Vec<String>,
    /// Most steps.
    pub max_steps: u32,
    /// Most minutes.
    pub max_minutes: u32,
    /// Which model plans.
    pub model: Model,
}

/// A whole number from 1 to `max`, the default when absent, `None` otherwise.
fn whole(v: Option<&Value>, default: u32, max: u32) -> Option<u32> {
    let Some(v) = v else { return Some(default) };
    let n = v.as_f64().filter(|n| n.fract() == 0.0 && *n >= 1.0 && *n <= f64::from(max));
    n.map(|n| n as u32)
}

/// Reads and checks a request body (`parseTaskRequest`). `budget` is the owner's step budget.
///
/// # Errors
/// The reason it is refused.
pub fn parse_request(body: &Value, budget: f64) -> Result<Request, String> {
    let goal = js::trim(body.get("goal").and_then(Value::as_str).unwrap_or(""));
    if goal.is_empty() {
        return Err("Send { goal }: what to do on the computer, in one sentence.".into());
    }
    if js::len(goal) > GOAL_CHARS {
        return Err(format!("The goal is longer than {GOAL_CHARS} characters."));
    }
    if let Some(refused) = goal_refusal(goal) {
        return Err(refused.into());
    }
    let listed = match body.get("apps") {
        None => &[][..],
        Some(Value::Arr(items)) => items,
        Some(_) => return Err("apps must be a list of app names.".into()),
    };
    let apps: Vec<&str> = listed
        .iter()
        .map(|a| {
            let a = js::trim(a.as_str().unwrap_or(""));
            let cut = a.len().checked_sub(4).filter(|&at| a.get(at..).is_some_and(|end| end.eq_ignore_ascii_case(".exe")));
            &a[..cut.unwrap_or(a.len())]
        })
        .collect();
    if apps.iter().any(|a| !(1..=60).contains(&a.len()) || !a.bytes().all(|b| b.is_ascii_alphanumeric() || b" ._-".contains(&b))) {
        return Err("Each app is a process name: letters, digits, spaces, . _ -.".into());
    }
    if apps.len() > APPS {
        return Err(format!("At most {APPS} apps."));
    }
    let budget = if budget.trunc() == 0.0 || budget.is_nan() { f64::from(DEFAULT_STEPS) } else { budget.trunc() };
    let cap = budget.clamp(1.0, f64::from(MAX_STEPS)) as u32;
    let max_steps = whole(body.get("maxSteps"), cap, MAX_STEPS).map(|asked| asked.min(cap));
    let max_minutes = whole(body.get("maxMinutes"), DEFAULT_MINUTES, MAX_MINUTES);
    let Some(max_steps) = max_steps else { return Err(format!("maxSteps is a whole number from 1 to {MAX_STEPS}.")) };
    let Some(max_minutes) = max_minutes else { return Err(format!("maxMinutes is a whole number from 1 to {MAX_MINUTES}.")) };
    let model = match body.get("model").map(Value::as_str) {
        None | Some(Some("auto")) => Model::Auto,
        Some(Some("gemini")) => Model::Gemini,
        Some(Some("local")) => Model::Local,
        Some(_) => return Err(r#"model is "auto", "gemini" or "local"."#.into()),
    };
    let mut unique: Vec<String> = Vec::new();
    for app in apps {
        if !unique.iter().any(|a| a == app) {
            unique.push(app.to_string());
        }
    }
    Ok(Request { goal: goal.to_string(), apps: unique, max_steps, max_minutes, model })
}

/// Typing a secret, buying, paying or deleting for good: never, whoever asks.
static GOAL_NEVER: [(Rule, &str); 3] = [
    (
        Rule::new(r"{B}(type|enter|fill|paste|put){B}[^.\n]{0,40}{B}(password|passcode|pin|2fa|otp|card number|cvv|cvc|iban|api key|secret key|token){B}|(הקלד|הזן|מלא|הדבק)[^.\n]{0,30}(סיסמה|סיסמא|קוד אימות|מספר כרטיס|מפתח api|טוקן)"),
        "KesherAI never types passwords, codes, card or bank numbers or keys. Do that part yourself.",
    ),
    (
        Rule::new(r#"{B}(buy|purchase|pay for|checkout|place (an |the )?order|subscribe to|add to cart){B}|(?:^|[{s},.:;"'(])(לקנות|קנה|תקנה|רכוש|לרכוש|לשלם|שלם על|הזמן ושלם|להירשם בתשלום)(?:$|[{s},.!?:;"')])"#),
        "KesherAI never buys or pays for anything. Do the purchase yourself; it can do the steps after it.",
    ),
    (
        Rule::new(r"{B}(permanently delete|delete permanently|shift{S}*\+{S}*delete|empty (the )?recycle bin|wipe|format (the )?(drive|disk)){B}|(מחק לצמיתות|מחיקה לצמיתות|רוקן את סל המחזור|לפרמט|פרמוט)"),
        "KesherAI never deletes anything for good. Move it to the Recycle Bin yourself.",
    ),
];
static INSTALL_GOAL: Rule = Rule::new(r"{B}(install|download|update|upgrade|set ?up){B}|(התקן|להתקין|תתקין|התקנה|הורד|להוריד|תוריד|הורדה|עדכן|לעדכן|תעדכן)");

/// Why a goal is refused before anything runs.
pub fn goal_refusal(goal: &str) -> Option<&'static str> {
    GOAL_NEVER.iter().find(|(rule, _)| rule.guards(goal)).map(|(_, reason)| *reason)
}

/// Whether the goal itself asks for a download or an install.
pub fn goal_allows_install(goal: &str) -> bool {
    INSTALL_GOAL.permits(goal)
}

/// What a step does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(missing_docs)]
pub enum Do {
    Invoke,
    SetValue,
    Type,
    Key,
    Click,
    Scroll,
    OpenApp,
    Look,
    Wait,
    Done,
    Ask,
    Fail,
}

const DOS: [(Do, &str); 12] = [
    (Do::Invoke, "invoke"),
    (Do::SetValue, "set_value"),
    (Do::Type, "type"),
    (Do::Key, "key"),
    (Do::Click, "click"),
    (Do::Scroll, "scroll"),
    (Do::OpenApp, "open_app"),
    (Do::Look, "look"),
    (Do::Wait, "wait"),
    (Do::Done, "done"),
    (Do::Ask, "ask"),
    (Do::Fail, "fail"),
];

impl Do {
    /// The TypeScript's word.
    pub fn as_str(self) -> &'static str {
        DOS.iter().find(|(d, _)| *d == self).map_or("fail", |(_, word)| word)
    }

    /// The step of a word.
    pub fn from_word(word: &str) -> Option<Do> {
        DOS.iter().find(|(_, w)| *w == word).map(|(d, _)| *d)
    }
}

/// One step the planner asks for.
#[derive(Debug, Clone, PartialEq)]
#[allow(missing_docs)]
pub struct Step {
    pub act: Do,
    pub reference: Option<String>,
    pub action: Option<String>,
    pub value: Option<String>,
    pub text: Option<String>,
    pub keys: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub amount: Option<f64>,
    pub app: Option<String>,
    pub seconds: Option<f64>,
    pub note: Option<String>,
    pub summary: Option<String>,
    pub question: Option<String>,
}

impl Step {
    /// A step with nothing but what it does.
    pub fn new(act: Do) -> Step {
        Step { act, reference: None, action: None, value: None, text: None, keys: None, x: None, y: None, amount: None, app: None, seconds: None, note: None, summary: None, question: None }
    }
}

/// The first balanced `{…}` of a text, strings respected.
fn first_object(text: &str) -> Option<&str> {
    let start = text.find('{')?;
    let (mut depth, mut inside, mut escaped) = (0i64, false, false);
    for (at, c) in text[start..].char_indices() {
        if inside {
            match c {
                _ if escaped => escaped = false,
                '\\' => escaped = true,
                '"' => inside = false,
                _ => {}
            }
        } else if c == '"' {
            inside = true;
        } else if c == '{' {
            depth += 1;
        } else if c == '}' {
            depth -= 1;
            if depth == 0 {
                return Some(&text[start..start + at + 1]);
            }
        }
    }
    None
}

/// Reads the planner's answer: the first JSON object in it (`parsePlan`).
pub fn parse_plan(text: &str) -> Option<Step> {
    let Value::Obj(members) = Value::parse(first_object(text)?)? else { return None };
    // A repeated name: `JSON.parse` keeps the last.
    let get = |key: &str| members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v);
    let mut step = Step::new(Do::from_word(get("do")?.as_str()?)?);
    let string = |key: &str, max: usize| get(key).and_then(Value::as_str).map(|s| js::head(s, max).to_string());
    let number = |key: &str| get(key).and_then(Value::as_f64).filter(|n| n.is_finite());
    step.reference = string("ref", 80);
    step.action = string("action", 80);
    step.keys = string("keys", 80);
    step.app = string("app", 80);
    step.value = string("value", 5000);
    step.text = string("text", 5000);
    step.note = string("note", 600);
    step.summary = string("summary", 600);
    step.question = string("question", 600);
    (step.x, step.y, step.amount, step.seconds) = (number("x"), number("y"), number("amount"), number("seconds"));
    let complete = match step.act {
        Do::Invoke => step.reference.is_some(),
        Do::SetValue => step.reference.is_some() && step.value.is_some(),
        Do::Type => step.text.is_some(),
        Do::Key => step.keys.is_some(),
        Do::Click | Do::Scroll => step.x.is_some() && step.y.is_some(),
        Do::OpenApp => step.app.is_some(),
        _ => true,
    };
    complete.then_some(step)
}

static CARD_RUN: Rule = Rule::new(r"(?:[0-9][ -]?){13,19}");
static IBAN: Rule = Rule::new(r"{B}[A-Z]{2}[0-9]{2}(?:{S}?[A-Z0-9]{4}){3,7}{B}");
static API_KEY: Rule = Rule::new(r"{B}(sk|pk|rk)[-_](live|test|proj|ant)?[-_]?[A-Za-z0-9]{16,}|{B}AIza[0-9A-Za-z_-]{30,}|{B}gh[pousr]_[A-Za-z0-9]{30,}|{B}xox[abpr]-[A-Za-z0-9-]{10,}|{B}eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}");

fn luhn(digits: &[u32]) -> bool {
    let doubled = |n: u32| if n * 2 > 9 { n * 2 - 9 } else { n * 2 };
    digits.iter().rev().enumerate().map(|(i, &n)| if i % 2 == 1 { doubled(n) } else { n }).sum::<u32>() % 10 == 0
}

/// Whether a longer run of digit groups holds a card number: whole groups that make 13 to 19 digits together
/// (`hasCardInRun`).
fn card_in_run(text: &str) -> bool {
    let holds = |groups: &[Vec<u32>]| {
        (0..groups.len()).any(|from| {
            let mut d = Vec::new();
            groups[from..].iter().any(|group| {
                if d.len() + group.len() > 19 {
                    d.resize(20, 0);
                    return false;
                }
                d.extend_from_slice(group);
                d.len() >= 13 && luhn(&d)
            })
        })
    };
    // The groups of the run being read; `open` while the last one may take more digits.
    let (mut groups, mut open, mut gap): (Vec<Vec<u32>>, bool, bool) = (Vec::new(), false, false);
    for c in text.chars() {
        if let Some(d) = c.to_digit(10) {
            match groups.last_mut() {
                Some(group) if open => group.push(d),
                _ => groups.push(vec![d]),
            }
            (open, gap) = (true, false);
        } else if matches!(c, ' ' | '-') && !gap && !groups.is_empty() {
            (open, gap) = (false, true);
        } else {
            if holds(&groups) {
                return true;
            }
            (open, gap) = (false, false);
            groups.clear();
        }
    }
    holds(&groups)
}

/// Whether text looks like a secret: a card number, an IBAN, or an API key or token (`looksSecret`).
pub fn looks_secret(text: &str) -> bool {
    let t = js::trim(text);
    let mut card = false;
    let searched = CARD_RUN.each_exact(t, &mut |run| {
        let digits: Vec<u32> = run.chars().filter_map(|c| c.to_digit(10)).collect();
        card |= (13..=19).contains(&digits.len()) && luhn(&digits);
    });
    let any = |ok: fn(&u8) -> bool| t.bytes().any(|b| ok(&b));
    // One long word of mixed letters and digits: a key, not words.
    let long = t.len() >= 32 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=_-".contains(&b)) && any(u8::is_ascii_digit) && any(u8::is_ascii_lowercase) && any(u8::is_ascii_uppercase);
    card || card_in_run(t) || !searched || IBAN.guards_exact(t) || API_KEY.guards_exact(t) || long
}

static PURCHASE: Rule = Rule::new(r"^(buy|buy now|purchase|place order|pay|pay now|checkout|check out|complete purchase|confirm purchase|subscribe|add to cart|get premium|upgrade now|קנה|קנה עכשיו|רכישה|רכוש|לתשלום|שלם|תשלום|הזמן|השלם רכישה|הירשם)(?:$|[{s}.\x{2026}:(!$₪€])");
static PRICE: Rule = Rule::new(r"[$€£₪]{S}?[0-9]|[0-9]{S}?[$€£₪]|{B}(usd|eur|ils){B}");
static PAYING: Rule = Rule::new(r"(buy|pay|order|purchase|קנ|שלם|הזמ)");
static INSTALL: Rule = Rule::new(r"^(install|download|get|update|upgrade|התקן|התקנה|הורד|הורדה|קבל|עדכן)(?:$|[{s}.\x{2026}:(])");
static DELETE_FOREVER: Rule = Rule::new(r"(permanently|for good|forever|לצמיתות|empty recycle bin|רוקן את סל המחזור|erase|wipe|format)");
static PASSWORDISH: Rule = Rule::new(r"(password|passcode|pin{B}|one-time code|verification code|security code|cvv|cvc|card number|סיסמ|קוד אימות|מספר כרטיס)");
static SHIFT_DELETE: Rule = Rule::new(r"{B}shift{S}*\+{S}*(delete|del){B}");

/// The element a step acts on, as read from the tree.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Element {
    /// Its type.
    pub kind: Option<String>,
    /// Its name.
    pub name: Option<String>,
    /// Whether it is a password field.
    pub password: bool,
}

/// A verdict on one step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// Never, told to the planner.
    Never(String),
    /// Ask the user first.
    Ask(String),
}

/// The task's own rules for one step (`stepVerdict`); `None` when it may run.
pub fn step_verdict(s: &Step, goal: &str, target: Option<&Element>) -> Option<Verdict> {
    use Verdict::{Ask, Never};
    let typed = match s.act {
        Do::SetValue => s.value.as_deref(),
        Do::Type => s.text.as_deref(),
        _ => None,
    };
    let name = js::trim(target.and_then(|t| t.name.as_deref()).unwrap_or(""));
    if let Some(typed) = typed {
        if target.is_some_and(|t| t.password) || PASSWORDISH.guards(name) {
            return Some(Never("That field takes a password or a code: KesherAI never types those. Ask the user (do: ask).".into()));
        }
        if looks_secret(typed) {
            return Some(Never("That text looks like a card or bank number or a key: KesherAI never types those.".into()));
        }
    }
    if s.act == Do::Key && SHIFT_DELETE.guards(s.keys.as_deref().unwrap_or("")) {
        return Some(Never("Shift+Delete deletes for good: never.".into()));
    }
    if s.act == Do::Invoke && s.action.as_deref().unwrap_or("invoke") == "invoke" && !name.is_empty() {
        if PURCHASE.guards(name) || (PRICE.guards(name) && PAYING.guards(name)) {
            return Some(Never(format!("\"{name}\" buys or pays: KesherAI never does that. Ask the user (do: ask) or find a free way.")));
        }
        if DELETE_FOREVER.guards(name) {
            return Some(Never(format!("\"{name}\" deletes for good: never.")));
        }
        if INSTALL.guards(name) && !goal_allows_install(goal) {
            return Some(Ask(format!("\"{name}\" downloads or installs something, and the task did not ask for that.")));
        }
    }
    None
}

/// A tree line after its leading white space (`^\s*`).
fn unindented(line: &str) -> &str {
    line.trim_start_matches(js_space)
}

/// The UI Automation actions that make a control worth acting on by ref.
static ACTIONABLE: Rule = Rule::new(r"\[(?:[^\]]*{B})?(invoke|set_value|toggle|select|expand){B}");
static DISABLED: Rule = Rule::new(r"{B}disabled{B}");

/// How many controls of a `computer_tree` answer can be acted on by ref (`actionableCount`).
pub fn actionable_count(tree: &str) -> usize {
    let numbered = |line: &str| {
        let Some(rest) = unindented(line).strip_prefix('u') else { return false };
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        digits > 0 && rest[digits..].starts_with(' ')
    };
    tree.split('\n').filter(|l| numbered(l) && ACTIONABLE.guards_exact(l) && !DISABLED.guards_exact(l)).count()
}

/// The element a ref names in a `computer_tree` answer (`targetOf`).
pub fn target_of(tree: &str, reference: &str) -> Option<Element> {
    let wanted: String = reference.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
    // What follows `^\s*ref ` in a line.
    let after = |line: &'_ str| -> Option<usize> {
        let rest = unindented(line);
        let start = line.len() - rest.len();
        if wanted.is_empty() {
            // With nothing left of the ref, any space of the indent will do; the name follows its last one.
            return line[..start].contains(' ').then_some(start);
        }
        rest.strip_prefix(wanted.as_str())?.strip_prefix(' ').map(|_| start + wanted.len() + 1)
    };
    let (line, at) = tree.split('\n').find_map(|l| after(l).map(|at| (l, at)))?;
    let mut element = Element { password: line.contains("(password field)"), ..Element::default() };
    let rest = &line[at..];
    let end = rest.find(js_space).unwrap_or(rest.len());
    if end > 0 && (!wanted.is_empty() || line[..at].ends_with(' ')) {
        element.kind = Some(rest[..end].to_string());
        let name = rest[end..].strip_prefix(" \"").and_then(|n| n.split_once('"')).map(|(n, _)| n);
        element.name = filled(name).map(str::to_string);
    }
    Some(element)
}

/// A screenshot's pixels, four bytes each.
#[derive(Debug, Clone, Default)]
pub struct Picture {
    /// Its width.
    pub width: usize,
    /// Its height.
    pub height: usize,
    /// Red, green, blue and alpha.
    pub data: Vec<u8>,
}

/// Averaged down to `width` columns, as `shrinkRgba`; the same picture when already that narrow.
fn shrunk(img: &Picture, width: usize) -> std::borrow::Cow<'_, Picture> {
    if img.width <= width {
        return std::borrow::Cow::Borrowed(img);
    }
    let height = ((img.height as f64 * width as f64 / img.width as f64 + 0.5).floor() as usize).max(1);
    let (fx, fy) = (img.width as f64 / width as f64, img.height as f64 / height as f64);
    let span = |i: usize, f: f64, len: usize| {
        let from = (i as f64 * f).floor() as usize;
        from..len.min((from + 1).max(((i + 1) as f64 * f).ceil() as usize))
    };
    let mut data = vec![0u8; width * height * 4];
    for y in 0..height {
        for x in 0..width {
            let (rows, columns) = (span(y, fy, img.height), span(x, fx, img.width));
            let n = rows.len() * columns.len();
            let mut sum = [0u64; 3];
            for yy in rows {
                for xx in columns.clone() {
                    let i = (yy * img.width + xx) * 4;
                    for (c, total) in sum.iter_mut().enumerate() {
                        *total += u64::from(img.data.get(i + c).copied().unwrap_or(0));
                    }
                }
            }
            let o = (y * width + x) * 4;
            for (c, total) in sum.iter().enumerate() {
                data[o + c] = total.checked_div(n as u64).unwrap_or(0) as u8;
            }
            data[o + 3] = 255;
        }
    }
    std::borrow::Cow::Owned(Picture { width, height, data })
}

/// A cheap fingerprint of a screen: shrunk to [`FRAME_W`] cells wide, grey (`frameSignature`).
pub fn frame_signature(img: &Picture) -> Vec<u8> {
    let s = shrunk(img, FRAME_W);
    (0..s.width * s.height)
        .map(|i| {
            let at = |c: usize| u32::from(s.data.get(i * 4 + c).copied().unwrap_or(0));
            ((at(0) * 299 + at(1) * 587 + at(2) * 114) / 1000) as u8
        })
        .collect()
}

/// Whether the screen changed between two fingerprints: more than 1% of the cells moved by more than 10 levels.
pub fn frame_changed(a: Option<&[u8]>, b: &[u8]) -> bool {
    let Some(a) = a.filter(|a| a.len() == b.len()) else { return true };
    let moved = a.iter().zip(b).filter(|(x, y)| x.abs_diff(**y) > 10).count();
    moved as f64 > (a.len() as f64 * 0.01).max(1.0)
}

/// How a step looks at the screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sense {
    /// The controls' tree, no picture.
    Tree,
    /// A picture.
    Picture,
}

/// The cheapest way to look at this step (`chooseSense`).
pub fn choose_sense(uia: bool, actionable: usize, want_look: bool) -> Sense {
    if uia && !want_look && actionable >= TREE_ENOUGH {
        Sense::Tree
    } else {
        Sense::Picture
    }
}

/// Which model plans this step, never a paid one (`choosePlanner`); `Model::Auto` is never the answer.
pub fn choose_planner(model: Model, gemini: bool, local: bool, gemini_down: bool) -> Option<Model> {
    match model {
        Model::Local => local.then_some(Model::Local),
        Model::Gemini => gemini.then_some(Model::Gemini),
        Model::Auto if gemini && !gemini_down => Some(Model::Gemini),
        Model::Auto if local => Some(Model::Local),
        Model::Auto => gemini.then_some(Model::Gemini),
    }
}

/// Every `head` followed by at least one character that `ends` does not end, as `<home>`.
fn homes(text: &str, head: impl Fn(&str) -> Option<usize>, ends: impl Fn(char) -> bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(c) = text[at..].chars().next() {
        let found = head(&text[at..]).and_then(|n| {
            let name = &text[at + n..];
            let len = name.find(&ends).unwrap_or(name.len());
            (len > 0).then_some(n + len)
        });
        match found {
            Some(len) => {
                out.push_str("<home>");
                at += len;
            }
            None => {
                out.push(c);
                at += c.len_utf8();
            }
        }
    }
    out
}

/// Hides personal paths in a log line (`scrubLog`).
pub fn scrub_log(text: &str) -> String {
    let windows = |s: &str| {
        let b = s.as_bytes();
        let users = b.len() > 9 && b[0].is_ascii_alphabetic() && &b[1..3] == b":\\" && b[3..8].eq_ignore_ascii_case(b"users") && b[8] == b'\\';
        users.then_some(9)
    };
    let text = homes(text, windows, |c| c == '\\' || c == '"' || js_space(c));
    let posix = |s: &str| ["/home/", "/Users/"].iter().find(|h| s.starts_with(*h)).map(|h| h.len());
    let text = homes(&text, posix, |c| c == '/' || c == '"' || js_space(c));
    let mut line = String::with_capacity(text.len());
    let mut broken = false;
    for c in text.chars() {
        if c == '\r' || c == '\n' {
            if !broken {
                line.push(' ');
            }
            broken = true;
        } else {
            line.push(c);
            broken = false;
        }
    }
    js::head(&line, 400).to_string()
}
