//! Reads equations for the SymPy part of `calculate` into a plain data tree (port of `packages/core/src/sympy-parse.ts`,
//! `parseProblem`). The model's text never reaches Python as code: only this tree does, and it can hold nothing but
//! numbers, one-letter unknowns, pi, the operators and the functions listed here.
//!
//! The TypeScript's token regular expression `/\d+(?:\.\d+)?|\.\d+|[A-Za-z]+|\*\*|\S/g` is written by hand in
//! [`tokens`] (same alternatives, same order; `\S` is one character, so letters outside the BMP are one token here and
//! two half tokens in JavaScript: not covered).

use std::collections::BTreeSet;

use kesher_base::js::{js_space, len, trim};

use crate::json::Value;

/// One node: a whole number (digits), an unknown, pi, or an operation on other nodes.
#[derive(Debug, Clone, PartialEq)]
pub enum MathNode {
    /// `["n", digits]`.
    Num(String),
    /// `["s", letter]`.
    Sym(String),
    /// `["pi"]`.
    Pi,
    /// `["+" | "*" | "^", a, b]`.
    Op(&'static str, Box<MathNode>, Box<MathNode>),
    /// `["f", name, a]`.
    Func(String, Box<MathNode>),
}

/// The equations (each `left - right`, to be zero) and the unknowns in them.
#[derive(Debug, Clone, PartialEq)]
pub struct MathProblem {
    /// One tree per equation.
    pub equations: Vec<MathNode>,
    /// The unknowns, in order of the alphabet.
    pub unknowns: Vec<String>,
}

impl MathNode {
    /// The node as the TypeScript's array.
    pub fn to_value(&self) -> Value {
        match self {
            MathNode::Num(n) => Value::Arr(vec![Value::text("n"), Value::text(n.as_str())]),
            MathNode::Sym(s) => Value::Arr(vec![Value::text("s"), Value::text(s.as_str())]),
            MathNode::Pi => Value::Arr(vec![Value::text("pi")]),
            MathNode::Op(op, a, b) => Value::Arr(vec![Value::text(*op), a.to_value(), b.to_value()]),
            MathNode::Func(name, a) => Value::Arr(vec![Value::text("f"), Value::text(name.as_str()), a.to_value()]),
        }
    }
}

impl MathProblem {
    /// The problem as the TypeScript's object (key order: `equations`, `unknowns`).
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("equations".to_string(), Value::Arr(self.equations.iter().map(MathNode::to_value).collect())),
            ("unknowns".to_string(), Value::Arr(self.unknowns.iter().map(|u| Value::text(u.as_str())).collect())),
        ])
    }
}

const FUNCTIONS: [&str; 11] = ["sqrt", "abs", "sin", "cos", "tan", "asin", "acos", "atan", "exp", "ln", "log"];
const MAX_TEXT: usize = 500;
const MAX_EQUATIONS: usize = 6;
const MAX_UNKNOWNS: usize = 6;
const MAX_DEPTH: usize = 60;
const MAX_DIGITS: usize = 30;
/// The largest exponent, also for powers inside powers multiplied together.
const MAX_POWER: f64 = 100.0;

type Parsed<T> = Result<T, String>;

fn int(n: &str) -> MathNode {
    MathNode::Num(n.to_string())
}

fn op(o: &'static str, a: MathNode, b: MathNode) -> MathNode {
    MathNode::Op(o, Box::new(a), Box::new(b))
}

fn minus(a: MathNode) -> MathNode {
    op("*", int("-1"), a)
}

fn inverse(a: MathNode) -> MathNode {
    op("^", a, int("-1"))
}

fn number(s: &str) -> f64 {
    s.parse().unwrap_or(f64::NAN)
}

fn is_minus_one(a: &MathNode) -> bool {
    matches!(a, MathNode::Num(s) if s == "-1")
}

/// A number written in an exponent (with its sign, or a fraction of two numbers), or `None` for anything else.
fn literal(a: &MathNode) -> Option<f64> {
    match a {
        MathNode::Num(n) => Some(number(n)),
        MathNode::Op("^", base, exp) => match (&**base, is_minus_one(exp)) {
            (MathNode::Num(b), true) => Some(1.0 / number(b)),
            _ => None,
        },
        MathNode::Op("*", x, y) => Some(literal(x)? * literal(y)?),
        _ => None,
    }
}

fn children(a: &MathNode) -> Vec<&MathNode> {
    match a {
        MathNode::Op(_, x, y) => vec![x, y],
        MathNode::Func(_, x) => vec![x],
        _ => vec![],
    }
}

fn has_unknown(a: &MathNode) -> bool {
    matches!(a, MathNode::Sym(_)) || children(a).into_iter().any(has_unknown)
}

/// `Math.max(1, x)`: NaN stays NaN.
fn at_least_one(x: f64) -> f64 {
    if x.is_nan() { x } else { x.max(1.0) }
}

/// Refuses powers whose value would be too large to work out. `outer` is the product of the powers around the node.
fn bounded(a: &MathNode, outer: f64, in_exponent: bool) -> Parsed<()> {
    let too_large = || format!("Powers go up to {}.", MAX_POWER);
    if in_exponent {
        let refuse = match a {
            MathNode::Op("^", _, exp) => !is_minus_one(exp),
            MathNode::Num(n) => number(n).abs() > MAX_POWER,
            _ => false,
        };
        if refuse {
            return Err(too_large());
        }
    }
    let MathNode::Op("^", base, exp) = a else {
        return children(a).into_iter().try_for_each(|c| bounded(c, outer, in_exponent));
    };
    let mut power = outer;
    if !has_unknown(exp) {
        let value = literal(exp).ok_or_else(|| "A power must be a number, a fraction, or hold an unknown.".to_string())?;
        power *= at_least_one(value.abs());
        if power > MAX_POWER {
            return Err(too_large());
        }
    }
    bounded(base, power, in_exponent)?;
    bounded(exp, outer, true)
}

/// `text.match(/\d+(?:\.\d+)?|\.\d+|[A-Za-z]+|\*\*|\S/g)`.
fn tokens(text: &str) -> Vec<String> {
    let c: Vec<char> = text.chars().collect();
    let digits_from = |mut i: usize| {
        while i < c.len() && c[i].is_ascii_digit() {
            i += 1;
        }
        i
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < c.len() {
        let start = i;
        if js_space(c[i]) {
            i += 1;
            continue;
        }
        if c[i].is_ascii_digit() {
            i = digits_from(i);
            if i + 1 < c.len() && c[i] == '.' && c[i + 1].is_ascii_digit() {
                i = digits_from(i + 1);
            }
        } else if c[i] == '.' && i + 1 < c.len() && c[i + 1].is_ascii_digit() {
            i = digits_from(i + 1);
        } else if c[i].is_ascii_alphabetic() {
            while i < c.len() && c[i].is_ascii_alphabetic() {
                i += 1;
            }
        } else if c[i] == '*' && i + 1 < c.len() && c[i + 1] == '*' {
            i += 2;
        } else {
            i += 1;
        }
        out.push(c[start..i].iter().collect());
    }
    out
}

struct Side<'a> {
    tokens: Vec<String>,
    at: usize,
    depth: usize,
    unknowns: &'a mut BTreeSet<String>,
}

impl Side<'_> {
    fn peek(&self) -> String {
        self.tokens.get(self.at).cloned().unwrap_or_default()
    }

    fn take(&mut self, want: &str) -> Parsed<()> {
        let got = self.tokens.get(self.at);
        self.at += 1;
        if got.map(String::as_str) != Some(want) {
            return Err(format!("Expected \"{want}\"."));
        }
        Ok(())
    }

    fn enter(&mut self) -> Parsed<()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("Too many levels of parentheses or signs.".to_string());
        }
        Ok(())
    }

    fn sum(&mut self) -> Parsed<MathNode> {
        let mut a = self.product()?;
        loop {
            let p = self.peek();
            if p != "+" && p != "-" {
                return Ok(a);
            }
            self.at += 1;
            let b = self.product()?;
            a = op("+", a, if p == "-" { minus(b) } else { b });
        }
    }

    fn product(&mut self) -> Parsed<MathNode> {
        let mut a = self.signed()?;
        loop {
            let t = self.peek();
            if t == "*" || t == "/" {
                self.at += 1;
                let b = self.signed()?;
                a = op("*", a, if t == "/" { inverse(b) } else { b });
            } else if t.starts_with(|ch: char| ch.is_ascii_alphabetic() || ch == '(') {
                a = op("*", a, self.raised()?); // 5x, 2(x + 1)
            } else {
                return Ok(a);
            }
        }
    }

    fn signed(&mut self) -> Parsed<MathNode> {
        self.enter()?;
        let t = self.peek();
        let out = if t == "+" {
            self.at += 1;
            self.signed()?
        } else if t == "-" {
            self.at += 1;
            minus(self.signed()?)
        } else {
            self.raised()?
        };
        self.depth -= 1;
        Ok(out)
    }

    fn raised(&mut self) -> Parsed<MathNode> {
        let a = self.atom()?;
        let t = self.peek();
        if t != "^" && t != "**" {
            return Ok(a);
        }
        self.at += 1;
        Ok(op("^", a, self.signed()?))
    }

    /// `deeper(sum)` then the closing bracket.
    fn inside(&mut self) -> Parsed<MathNode> {
        self.enter()?;
        let a = self.sum()?;
        self.depth -= 1;
        self.take(")")?;
        Ok(a)
    }

    fn atom(&mut self) -> Parsed<MathNode> {
        let t = self.tokens.get(self.at).cloned().unwrap_or_default();
        self.at += 1;
        if !t.is_empty() && t.chars().all(|ch| ch.is_ascii_digit() || ch == '.') {
            let (whole, frac) = t.split_once('.').unwrap_or((&t, ""));
            if whole.len() + frac.len() > MAX_DIGITS || whole.len() + frac.len() == 0 {
                return Err("A number is too long.".to_string());
            }
            let n: u128 = format!("{whole}{frac}").parse().map_err(|_| "A number is too long.".to_string())?;
            let n = int(&n.to_string());
            if frac.is_empty() {
                return Ok(n);
            }
            let scale = 10u128.pow(frac.len() as u32);
            return Ok(op("*", n, inverse(int(&scale.to_string()))));
        }
        if t == "(" {
            return self.inside();
        }
        if FUNCTIONS.contains(&t.as_str()) {
            self.take("(")?;
            let a = self.inside()?;
            let name = if t == "log" { "ln".to_string() } else { t };
            return Ok(MathNode::Func(name, Box::new(a)));
        }
        if t == "pi" {
            return Ok(MathNode::Pi);
        }
        if t.len() == 1 && t.starts_with(|ch: char| ch.is_ascii_alphabetic()) {
            self.unknowns.insert(t.clone());
            return Ok(MathNode::Sym(t));
        }
        if !t.is_empty() && t.chars().all(|ch| ch.is_ascii_alphabetic()) {
            return Err(format!("Unknown word \"{t}\": unknowns are one letter each, with * between them."));
        }
        Err(if t.is_empty() { "The expression is not complete.".to_string() } else { format!("Unexpected \"{t}\".") })
    }
}

fn side(text: &str, unknowns: &mut BTreeSet<String>) -> Parsed<MathNode> {
    let mut s = Side { tokens: tokens(text), at: 0, depth: 0, unknowns };
    let out = s.sum()?;
    if s.at < s.tokens.len() {
        return Err(format!("Unexpected \"{}\".", s.peek()));
    }
    Ok(out)
}

/// `parseProblem`. `text` is one equation, or several separated by ";" or new lines. Gives the equations as data and
/// their unknowns in order of the alphabet, or the message the TypeScript throws.
pub fn parse_problem(text: &str) -> Result<MathProblem, String> {
    if len(text) > MAX_TEXT {
        return Err("The expression is too long.".to_string());
    }
    let lines: Vec<&str> = text.split([';', '\n']).filter(|l| !trim(l).is_empty()).collect();
    if lines.is_empty() || lines.len() > MAX_EQUATIONS {
        return Err(format!("Give 1 to {MAX_EQUATIONS} equations."));
    }
    let mut unknowns = BTreeSet::new();
    let mut equations = Vec::new();
    for line in lines {
        let sides: Vec<&str> = line.split('=').collect();
        if sides.len() != 2 {
            return Err("Each equation needs one \"=\".".to_string());
        }
        let left = side(sides[0], &mut unknowns)?;
        let right = side(sides[1], &mut unknowns)?;
        let out = op("+", left, minus(right));
        bounded(&out, 1.0, false)?;
        equations.push(out);
    }
    if unknowns.is_empty() || unknowns.len() > MAX_UNKNOWNS {
        return Err(format!("Equations need 1 to {MAX_UNKNOWNS} unknown letters."));
    }
    Ok(MathProblem { equations, unknowns: unknowns.into_iter().collect() })
}
