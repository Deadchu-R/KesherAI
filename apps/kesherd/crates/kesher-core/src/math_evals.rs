//! The math harness (packages/core/src/math-evals.ts): problems with known answers asked of one model without tools;
//! the report counts correct answers, tokens and seconds. The model, the clock and the disk are behind small traits, so
//! nothing here starts a real model.
//!
//! Known differences from the TypeScript: an `id` or `question` that is not a string is refused as "needs id, ..."
//! (the TypeScript lets it through untyped), and `lang`/`level` that are not strings are left out.

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

use crate::json::Value;

/// Told to the model, so the answer can be read without judging the prose.
pub const MATH_PROMPT: &str = "Solve the problem. Work briefly, then end with one last line of the form `ANSWER: <number>` (several numbers separated by `;`). Write numbers as digits or fractions, with no units.";

/// How long one model call may take.
pub const MODEL_TIMEOUT_MS: u64 = 300_000;

const DEFAULT_BASE: &str = "http://127.0.0.1:8080/v1";
const DEFAULT_FILE: &str = "evals/math/problems.jsonl";
const USAGE: &str = "Usage: run.ts --model <model id> [--base http://127.0.0.1:8080/v1] [--file evals/math/problems.jsonl]";

/// One problem (one line of the .jsonl file).
#[derive(Debug, Clone, PartialEq)]
pub struct MathProblem {
    pub id: String,
    pub lang: Option<String>,
    pub level: Option<String>,
    pub question: String,
    /// Every number the answer must have, each as a number or a fraction like "19/12".
    pub answer: Vec<String>,
}

/// One problem's result.
#[derive(Debug, Clone, PartialEq)]
pub struct MathResult {
    pub id: String,
    pub pass: bool,
    /// The numbers read from the reply.
    pub got: Vec<f64>,
    /// Input plus output tokens, when the server reported them.
    pub tokens: Option<f64>,
    pub ms: f64,
}

impl MathResult {
    /// The result as the TypeScript writes it (`id`, `pass`, `got`, `tokens` when known, `ms`).
    pub fn to_value(&self) -> Value {
        let mut members = vec![
            ("id".to_string(), Value::text(&self.id)),
            ("pass".to_string(), Value::Bool(self.pass)),
            ("got".to_string(), Value::Arr(self.got.iter().map(|n| Value::number(*n)).collect())),
        ];
        if let Some(t) = self.tokens {
            members.push(("tokens".to_string(), Value::number(t)));
        }
        members.push(("ms".to_string(), Value::number(self.ms)));
        Value::Obj(members)
    }
}

/// What a model reports about its use.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Usage {
    pub input: Option<f64>,
    pub output: Option<f64>,
}

/// A model's reply.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelReply {
    pub text: String,
    pub usage: Option<Usage>,
}

/// One model call with a system and a user message and no tools.
pub trait ModelTurn {
    /// Asks once; an `Err` (a failure or the timeout) counts as a wrong answer.
    fn ask(&self, system: &str, user: &str, timeout_ms: u64) -> Result<ModelReply, String>;
}

/// The time, in milliseconds (`Date.now()`).
pub trait Clock {
    fn now_ms(&self) -> f64;
}

/// Everything `math_evals_main` touches outside itself.
pub trait MathEvalsEnv {
    fn read_file(&self, path: &str) -> Result<String, String>;
    /// The model `model` served at `base`.
    fn model_turn(&self, base: &str, model: &str) -> Box<dyn ModelTurn>;
    fn now_ms(&self) -> f64;
    /// A line to the output (`console.log`).
    fn out(&self, line: &str);
    /// A line to the error output (`console.error`).
    fn err(&self, line: &str);
}

fn spans(m: &RegexMatcher, s: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let _ = m.find_iter(s.as_bytes(), |x| {
        found.push((x.start(), x.end()));
        true
    });
    found
}

fn number_pattern() -> &'static RegexMatcher {
    static P: OnceLock<RegexMatcher> = OnceLock::new();
    P.get_or_init(|| kesher_base::js::pattern(r"-?[0-9]+(?:\.[0-9]+)?(?:{S}*/{S}*[0-9]+(?:\.[0-9]+)?)?%?", false))
}

/// JavaScript's `Number(text)`.
fn js_number(text: &str) -> f64 {
    let t = kesher_base::js::trim(text);
    if t.is_empty() {
        return 0.0;
    }
    let radix = |digits: &str, base: u32| -> f64 {
        if digits.is_empty() {
            return f64::NAN;
        }
        let mut n = 0.0;
        for c in digits.chars() {
            match c.to_digit(base) {
                Some(d) => n = n * f64::from(base) + f64::from(d),
                None => return f64::NAN,
            }
        }
        n
    };
    for (prefix, base) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(rest) = t.strip_prefix(prefix) {
            return radix(rest, base);
        }
    }
    let (sign, body) = match t.as_bytes()[0] {
        b'-' => (-1.0, &t[1..]),
        b'+' => (1.0, &t[1..]),
        _ => (1.0, t),
    };
    if body == "Infinity" {
        return sign * f64::INFINITY;
    }
    // The decimal grammar: digits, one point, digits, an exponent; at least one digit before or after the point.
    let b = body.as_bytes();
    let digits = |from: usize| b[from..].iter().take_while(|c| c.is_ascii_digit()).count();
    let whole = digits(0);
    let mut at = whole;
    let mut fraction = 0;
    if b.get(at) == Some(&b'.') {
        fraction = digits(at + 1);
        at += 1 + fraction;
    }
    if whole + fraction == 0 {
        return f64::NAN;
    }
    if matches!(b.get(at), Some(b'e' | b'E')) {
        let mut e = at + 1;
        if matches!(b.get(e), Some(b'+' | b'-')) {
            e += 1;
        }
        let exp = digits(e);
        if exp == 0 {
            return f64::NAN;
        }
        at = e + exp;
    }
    if at != b.len() {
        return f64::NAN;
    }
    body.parse::<f64>().map_or(f64::NAN, |n| sign * n)
}

/// `value`: a number or a fraction, with an optional `%`.
fn value(text: &str) -> f64 {
    let stripped = text.replacen('%', "", 1);
    let mut parts = stripped.split('/');
    let top = parts.next().unwrap_or("");
    let n = js_number(top) / parts.next().map_or(1.0, js_number);
    if text.ends_with('%') { n / 100.0 } else { n }
}

/// A number as JavaScript's `String(n)` writes it.
fn js_string(n: f64) -> String {
    if n.is_nan() {
        "NaN".to_string()
    } else if n.is_infinite() {
        (if n < 0.0 { "-Infinity" } else { "Infinity" }).to_string()
    } else {
        match Value::number(n) {
            Value::Num(s) => s,
            _ => "0".to_string(),
        }
    }
}

/// `Math.round(ms / 1000)`: halves go up.
fn seconds(ms: f64) -> f64 {
    (ms / 1000.0 + 0.5).floor()
}

/// Spellings of the same number: LaTeX fractions, a typographic minus and thousands separators.
fn normalise(reply: &str) -> String {
    static FRAC: OnceLock<RegexMatcher> = OnceLock::new();
    let frac = FRAC.get_or_init(|| kesher_base::js::pattern(r"\\[dt]?frac\{-?[0-9.]+\}\{[0-9.]+\}", false));
    let mut text = String::new();
    let mut at = 0;
    for (s, e) in spans(frac, reply) {
        text.push_str(&reply[at..s]);
        let m = &reply[s..e];
        let body = &m[m.find('{').unwrap_or(0) + 1..m.len() - 1];
        let (top, bottom) = body.split_once("}{").unwrap_or((body, ""));
        text.push_str(&format!("{top}/{bottom}"));
        at = e;
    }
    text.push_str(&reply[at..]);
    let text = text.replace('\u{2212}', "-");
    // `(\d),(?=\d{3}(?!\d))` -> `$1`: a comma between a digit and exactly three digits.
    let c: Vec<char> = text.chars().collect();
    let digit = |i: usize| c.get(i).is_some_and(char::is_ascii_digit);
    let mut out = String::with_capacity(text.len());
    for (i, ch) in c.iter().enumerate() {
        let thousands = *ch == ',' && i > 0 && digit(i - 1) && digit(i + 1) && digit(i + 2) && digit(i + 3) && !digit(i + 4);
        if !thousands {
            out.push(*ch);
        }
    }
    out
}

/// The numbers a reply answers with: those of its last `ANSWER:` line, else the last number it wrote.
pub fn read_answer(reply: &str) -> Vec<f64> {
    static LINE: OnceLock<RegexMatcher> = OnceLock::new();
    static HEAD: OnceLock<RegexMatcher> = OnceLock::new();
    static PARTS: OnceLock<RegexMatcher> = OnceLock::new();
    let text = normalise(reply);
    let last_number = |s: &str| spans(number_pattern(), s).last().map(|&(a, b)| value(&s[a..b]));
    let line = LINE.get_or_init(|| kesher_base::js::pattern(r"(?-u:ANSWER){S}*[:=]\**{S}*[^\n]*", true));
    let Some(&(start, end)) = spans(line, &text).last() else {
        return last_number(&text).into_iter().collect();
    };
    let found = &text[start..end];
    let head = HEAD.get_or_init(|| kesher_base::js::pattern(r"^(?-u:ANSWER){S}*[:=]\**{S}*", true));
    let rest = &found[spans(head, found).first().map_or(0, |&(_, e)| e)..];
    // Each part may be written as "x = 2": its last number is the value.
    let parts = PARTS.get_or_init(|| kesher_base::js::pattern(r";|,|{B}or{B}|{B}and{B}", true));
    let mut out = Vec::new();
    let mut at = 0;
    for (s, e) in spans(parts, rest).into_iter().chain([(rest.len(), rest.len())]) {
        out.extend(last_number(&rest[at..s]));
        at = e;
    }
    out
}

/// Whether a reply's numbers are exactly the expected ones (to 0.1 %, so a rounded decimal passes).
pub fn right_answer(expected: &[String], got: &[f64]) -> bool {
    if got.len() != expected.len() {
        return false;
    }
    let mut left = got.to_vec();
    expected.iter().all(|e| {
        let want = value(e);
        // `Math.max(1e-9, NaN)` is NaN, and nothing is within NaN.
        let room = if want.is_nan() { f64::NAN } else { 1e-9_f64.max(want.abs() * 1e-3) };
        match left.iter().position(|g| (g - want).abs() <= room) {
            Some(i) => {
                left.remove(i);
                true
            }
            None => false,
        }
    })
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Num(n)) => n.parse::<f64>().map_or(true, |x| x != 0.0 && !x.is_nan()),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn member<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// Reads problems from .jsonl text (blank lines and lines starting with // are skipped); a bad line is an error with
/// its number. A value the TypeScript would trip over is the error its engine gives.
pub fn parse_math_problems(text: &str) -> Result<Vec<MathProblem>, String> {
    let mut out = Vec::new();
    for (i, raw) in text.split('\n').enumerate() {
        let line = kesher_base::js::trim(raw);
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        let n = i + 1;
        let p = Value::parse(line).ok_or_else(|| format!("Line {n}: not JSON."))?;
        if p == Value::Null {
            return Err("Cannot read properties of null (reading 'id')".to_string());
        }
        let needs = || format!("Line {n}: needs id, question and a numeric answer list.");
        if !truthy(member(&p, "id")) || !truthy(member(&p, "question")) {
            return Err(needs());
        }
        let answer = member(&p, "answer");
        let length = match answer {
            Some(Value::Arr(a)) => !a.is_empty(),
            Some(Value::Str(s)) => !s.is_empty(),
            Some(Value::Obj(_)) => truthy(answer.and_then(|a| member(a, "length"))),
            _ => false,
        };
        if !length {
            return Err(needs());
        }
        let Some(Value::Arr(items)) = answer else {
            return Err("p.answer.every is not a function".to_string());
        };
        let mut answers = Vec::new();
        for item in items {
            match item {
                Value::Str(a) if value(a).is_finite() => answers.push(a.clone()),
                Value::Str(_) => return Err(needs()),
                Value::Null => return Err("Cannot read properties of null (reading 'replace')".to_string()),
                _ => return Err("text.replace is not a function".to_string()),
            }
        }
        let (Some(Value::Str(id)), Some(Value::Str(question))) = (member(&p, "id"), member(&p, "question")) else {
            return Err(needs());
        };
        let text_of = |key: &str| member(&p, key).and_then(Value::as_str).map(str::to_string);
        out.push(MathProblem { id: id.clone(), lang: text_of("lang"), level: text_of("level"), question: question.clone(), answer: answers });
    }
    Ok(out)
}

/// Asks the model each problem, one after another. A failed or timed-out call counts as wrong (and is told to
/// `on_error` as `<id>: <message>`).
pub fn run_math_evals(problems: &[MathProblem], turn: &dyn ModelTurn, clock: &dyn Clock, on_error: &mut dyn FnMut(&str), on_result: &mut dyn FnMut(&MathResult)) -> Vec<MathResult> {
    let mut results = Vec::new();
    for p in problems {
        let start = clock.now_ms();
        let mut got = Vec::new();
        let mut tokens = None;
        match turn.ask(MATH_PROMPT, &p.question, MODEL_TIMEOUT_MS) {
            Ok(r) => {
                got = read_answer(&r.text);
                if let Some(u) = r.usage {
                    tokens = Some(u.input.unwrap_or(0.0) + u.output.unwrap_or(0.0));
                }
            }
            Err(message) => on_error(&format!("{}: {message}", p.id)),
        }
        let result = MathResult { id: p.id.clone(), pass: right_answer(&p.answer, &got), got, tokens, ms: clock.now_ms() - start };
        on_result(&result);
        results.push(result);
    }
    results
}

/// The report's last line: correct answers, tokens and seconds.
pub fn math_summary(results: &[MathResult]) -> String {
    let tokens = if results.iter().any(|r| r.tokens.is_some()) { js_string(results.iter().fold(0.0, |n, r| n + r.tokens.unwrap_or(0.0))) } else { "not reported".to_string() };
    let correct = results.iter().filter(|r| r.pass).count();
    format!("{correct}/{} correct · tokens: {tokens} · {} s", results.len(), js_string(seconds(results.iter().fold(0.0, |n, r| n + r.ms))))
}

struct EnvClock<'a>(&'a dyn MathEvalsEnv);

impl Clock for EnvClock<'_> {
    fn now_ms(&self) -> f64 {
        self.0.now_ms()
    }
}

/// The command line of evals/math/run.ts: the exit code (0 when the run finished, 2 for a wrong call). An `Err` is
/// what the TypeScript throws (a file that cannot be read, a bad line).
pub fn math_evals_main(argv: &[String], env: &dyn MathEvalsEnv) -> Result<i32, String> {
    let arg = |k: &str| argv.iter().position(|a| *a == format!("--{k}")).and_then(|i| argv.get(i + 1)).map(String::as_str);
    let Some(model) = arg("model").filter(|m| !m.is_empty()) else {
        env.err(USAGE);
        return Ok(2);
    };
    let problems = parse_math_problems(&env.read_file(arg("file").unwrap_or(DEFAULT_FILE))?)?;
    let turn = env.model_turn(arg("base").unwrap_or(DEFAULT_BASE), model);
    let results = run_math_evals(&problems, turn.as_ref(), &EnvClock(env), &mut |line| env.err(line), &mut |r| {
        let tail = if r.pass { String::new() } else { format!(" — got {}", if r.got.is_empty() { "nothing".to_string() } else { r.got.iter().map(|n| js_string(*n)).collect::<Vec<_>>().join("; ") }) };
        env.out(&format!("{} {} {} s{tail}", if r.pass { "PASS" } else { "FAIL" }, r.id, js_string(seconds(r.ms))));
    });
    env.out(&math_summary(&results));
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    struct Fake {
        now: Cell<f64>,
        files: Vec<(String, String)>,
        lines: RefCell<Vec<String>>,
        errors: RefCell<Vec<String>>,
        made: RefCell<Vec<(String, String)>>,
    }

    struct Answers;

    impl ModelTurn for Answers {
        fn ask(&self, _: &str, user: &str, _: u64) -> Result<ModelReply, String> {
            match user {
                "2+2?" => Ok(ModelReply { text: "ANSWER: 4".into(), usage: Some(Usage { input: Some(10.0), output: Some(5.0) }) }),
                "boom" => Err("down".into()),
                _ => Ok(ModelReply { text: "ANSWER: 7".into(), usage: None }),
            }
        }
    }

    impl MathEvalsEnv for Fake {
        fn read_file(&self, path: &str) -> Result<String, String> {
            self.files.iter().find(|(p, _)| p == path).map(|(_, t)| t.clone()).ok_or_else(|| format!("ENOENT: {path}"))
        }
        fn model_turn(&self, base: &str, model: &str) -> Box<dyn ModelTurn> {
            self.made.borrow_mut().push((base.to_string(), model.to_string()));
            Box::new(Answers)
        }
        fn now_ms(&self) -> f64 {
            self.now.set(self.now.get() + 1500.0);
            self.now.get()
        }
        fn out(&self, line: &str) {
            self.lines.borrow_mut().push(line.to_string());
        }
        fn err(&self, line: &str) {
            self.errors.borrow_mut().push(line.to_string());
        }
    }

    fn fake(file: &str) -> Fake {
        Fake { now: Cell::new(0.0), files: vec![(DEFAULT_FILE.to_string(), file.to_string())], lines: RefCell::new(vec![]), errors: RefCell::new(vec![]), made: RefCell::new(vec![]) }
    }

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn answers_are_read() {
        assert_eq!(read_answer("first 4 then\nANSWER: 19/12"), vec![19.0 / 12.0]);
        assert_eq!(read_answer("**ANSWER:** x = 2; x = 3"), vec![2.0, 3.0]);
        assert_eq!(read_answer("so it is 5,624.32"), vec![5624.32]);
        assert_eq!(read_answer("ANSWER: \\frac{3}{2}"), vec![1.5]);
        assert_eq!(read_answer("no idea"), Vec::<f64>::new());
        assert_eq!(read_answer("answer = 1,2345"), vec![1.0, 2345.0]);
        assert!(right_answer(&args(&["1/6"]), &read_answer("ANSWER: 16.67%")));
        assert!(!right_answer(&args(&["2"]), &[2.0, 7.0]));
    }

    #[test]
    fn numbers_are_javascripts() {
        for (text, want) in [("", 0.0), (" 12 ", 12.0), ("0x10", 16.0), (".5", 0.5), ("5.", 5.0), ("1e3", 1000.0), ("-Infinity", f64::NEG_INFINITY)] {
            assert_eq!(js_number(text), want, "{text}");
        }
        for text in ["abc", "1e", "inf", "nan", "-0x10", "."] {
            assert!(js_number(text).is_nan(), "{text}");
        }
    }

    #[test]
    fn the_runner_scores_a_fake_model() {
        let problems = parse_math_problems("// c\n{\"id\":\"a\",\"lang\":\"en\",\"level\":\"school\",\"question\":\"2+2?\",\"answer\":[\"4\"]}\n\n{\"id\":\"b\",\"question\":\"3+3?\",\"answer\":[\"6\"]}\n{\"id\":\"c\",\"question\":\"boom\",\"answer\":[\"1\"]}").unwrap();
        assert_eq!(problems.len(), 3);
        assert!(parse_math_problems("{\"id\":\"x\"}").unwrap_err().starts_with("Line 1"));
        let env = fake("");
        let (mut errors, mut seen) = (Vec::new(), 0);
        let results = run_math_evals(&problems, &Answers, &EnvClock(&env), &mut |e| errors.push(e.to_string()), &mut |_| seen += 1);
        assert_eq!(results.iter().map(|r| r.pass).collect::<Vec<_>>(), vec![true, false, false]);
        assert_eq!((errors, seen), (vec!["c: down".to_string()], 3));
        assert_eq!(math_summary(&results), "1/3 correct · tokens: 15 · 5 s");
    }

    #[test]
    fn the_command_line_reads_the_file_and_reports() {
        let env = fake("{\"id\":\"a\",\"question\":\"2+2?\",\"answer\":[\"4\"]}\n{\"id\":\"b\",\"question\":\"x\",\"answer\":[\"6\"]}\n");
        assert_eq!(math_evals_main(&args(&["--model", "m"]), &env), Ok(0));
        assert_eq!(*env.lines.borrow(), vec!["PASS a 2 s", "FAIL b 2 s — got 7", "1/2 correct · tokens: 15 · 3 s"]);
        assert_eq!(*env.made.borrow(), vec![(DEFAULT_BASE.to_string(), "m".to_string())]);
        assert_eq!(math_evals_main(&args(&["--model"]), &env), Ok(2));
        assert_eq!(*env.errors.borrow(), vec![USAGE]);
        assert!(math_evals_main(&args(&["--model", "m", "--file", "nope"]), &env).is_err());
    }
}
