//! GE1.2: a Figma frame as Unreal widget operations (`figma-umg.ts`) and changing a graph in words with the graph tools
//! (`graph-edit.ts`). Library only. The editor bridge, the model and the graph helpers that are not ported are the
//! host's ([`GraphHost`]).

use std::collections::HashSet;

use kesher_base::js;
use kesher_core::engines::js::{head, truthy};
use kesher_core::json::Value;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// A member that is there and not `null` (what `??` keeps).
fn some<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get(key).filter(|m| **m != Value::Null)
}

/// A number as JavaScript prints it.
fn written(x: f64) -> String {
    match Value::number(x) {
        Value::Num(t) => t,
        _ if x.is_nan() => "NaN".to_string(),
        _ if x > 0.0 => "Infinity".to_string(),
        _ => "-Infinity".to_string(),
    }
}

/// `String(v)`; a missing member is "undefined".
fn said(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Num(n)) => n.parse().map_or_else(|_| n.clone(), written),
        Some(Value::Arr(a)) => a.iter().map(|i| if *i == Value::Null { String::new() } else { said(Some(i)) }).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
    }
}

/// `Number(v)` of a tool's input.
fn number_of(v: &Value) -> f64 {
    match v {
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Num(_) => v.as_f64().unwrap_or(f64::NAN),
        Value::Null => 0.0,
        other => {
            let s = said(Some(other));
            let s = js::trim(&s);
            if s.is_empty() { 0.0 } else { s.parse().ok().filter(|x: &f64| x.is_finite()).unwrap_or(f64::NAN) }
        }
    }
}

fn num(v: &Value, key: &str) -> f64 {
    some(v, key).and_then(Value::as_f64).unwrap_or(0.0)
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 { low + 1.0 } else { low }
}

/// `x.toFixed(digits)` of a number that is not negative: an exact half goes up.
fn fixed(x: f64, digits: usize) -> String {
    let x = if x == 0.0 { 0.0 } else { x };
    let halves = x * f64::from(2_u32 << digits);
    let x = if halves.fract() == 0.0 && (halves / 2.0).fract() != 0.0 { x + 1e-9 } else { x };
    format!("{x:.digits$}")
}

/// A Figma colour (sRGB, 0 to 1) as UMG's linear one.
fn linear(colour: &Value, opacity: f64) -> String {
    let channel = |k: &str| fixed(num(colour, k).clamp(0.0, 1.0).powf(2.2), 4);
    format!("(R={},G={},B={},A={})", channel("r"), channel("g"), channel("b"), fixed(num(colour, "a") * opacity, 3))
}

fn shown_fill<'a>(n: &'a Value, kind: &str) -> Option<&'a Value> {
    list(n.get("fills")).iter().find(|f| f.get("type").and_then(Value::as_str) == Some(kind) && f.get("visible") != Some(&Value::Bool(false)) && (kind != "SOLID" || f.get("color").is_some_and(truthy)))
}

/// The linear colour of a node's first shown solid fill.
fn solid(n: &Value) -> Option<String> {
    let fill = shown_fill(n, "SOLID")?;
    let opacity = some(fill, "opacity").and_then(Value::as_f64).unwrap_or(1.0);
    fill.get("color").map(|c| linear(c, opacity))
}

/// x, y, width and height.
fn frame_box(n: &Value) -> [f64; 4] {
    some(n, "absoluteBoundingBox").map_or([0.0, 0.0, 100.0, 100.0], |b| [num(b, "x"), num(b, "y"), num(b, "width"), num(b, "height")])
}

fn pair(a: f64, b: f64) -> String {
    format!("{},{}", written(round(a)), written(round(b)))
}

struct Builder {
    ops: Vec<Value>,
    notes: Vec<String>,
    images: Vec<Value>,
    used: HashSet<String>,
    max: usize,
}

/// Where a child goes in its panel.
#[derive(Clone, Copy)]
struct Slot<'a> {
    origin: Option<(f64, f64)>,
    layout: Option<&'a str>,
    spacing: f64,
    last: bool,
}

impl Builder {
    fn name_for(&mut self, name: &str, fallback: &str) -> String {
        let mut base = String::new();
        let mut gap = false;
        for c in name.chars() {
            if c.is_ascii_alphanumeric() || c == '_' {
                base.push(c);
                gap = false;
            } else if !gap {
                base.push('_');
                gap = true;
            }
        }
        let mut base = base.trim_matches('_').to_string();
        if base.is_empty() {
            base = fallback.to_string();
        }
        if base.starts_with(|c: char| c.is_ascii_digit()) {
            base.insert(0, '_');
        }
        base.truncate(48);
        let mut out = base.clone();
        let mut i = 2;
        while self.used.contains(&out) {
            out = format!("{base}_{i}");
            i += 1;
        }
        self.used.insert(out.clone());
        out
    }

    fn add(&mut self, class: &str, name: &str, into: &str, fallback: &str) -> String {
        let name = self.name_for(name, fallback);
        let mut op = vec![("op", text("add")), ("class", text(class))];
        if !into.is_empty() {
            op.push(("parent", text(into)));
        }
        op.push(("name", text(name.as_str())));
        self.ops.push(obj(op));
        name
    }

    fn set(&mut self, widget: &str, property: &str, value: &str) {
        self.ops.push(obj(vec![("op", text("set")), ("widget", text(widget)), ("property", text(property)), ("value", text(value))]));
    }

    /// The child's place when its panel is a canvas, else the gap after it in a box.
    fn seat(&mut self, widget: &str, n: &Value, slot: Slot<'_>) {
        if let Some((x, y)) = slot.origin {
            let [bx, by, w, h] = frame_box(n);
            self.set(widget, "slot.position", &pair(bx - x, by - y));
            self.set(widget, "slot.size", &pair(w, h));
        }
        let Some(layout) = slot.layout.filter(|_| slot.spacing != 0.0 && !slot.last) else { return };
        let gap = written(slot.spacing);
        let padding = if layout == "HORIZONTAL" { format!("(Left=0,Top=0,Right={gap},Bottom=0)") } else { format!("(Left=0,Top=0,Right=0,Bottom={gap})") };
        self.set(widget, "slot.Padding", &padding);
    }

    fn visit(&mut self, n: &Value, into: &str, slot: Slot<'_>) {
        if n.get("visible") == Some(&Value::Bool(false)) || self.ops.len() >= self.max.saturating_mul(3) {
            return;
        }
        let kind = n.get("type").and_then(Value::as_str).unwrap_or("");
        let name = said(n.get("name"));
        if kind == "TEXT" {
            let widget = self.add("TextBlock", &name, into, "Text");
            let words = some(n, "characters").map_or_else(String::new, |c| said(Some(c)));
            self.set(&widget, "Text", head(&words, 2000));
            let style = n.get("style");
            if let Some(size) = style.and_then(|s| s.get("fontSize")).and_then(Value::as_f64).filter(|x| *x != 0.0) {
                self.set(&widget, "fontSize", &written(round(size)));
            }
            if let Some(colour) = solid(n) {
                self.set(&widget, "ColorAndOpacity", &format!("(SpecifiedColor={colour},ColorUseRule=UseColor_Specified)"));
            }
            match style.and_then(|s| s.get("textAlignHorizontal")).and_then(Value::as_str) {
                Some("CENTER") => self.set(&widget, "Justification", "Center"),
                Some("RIGHT") => self.set(&widget, "Justification", "Right"),
                _ => {}
            }
            self.seat(&widget, n, slot);
            return;
        }
        let container = matches!(kind, "FRAME" | "GROUP" | "COMPONENT" | "COMPONENT_SET" | "INSTANCE" | "SECTION");
        let shape = matches!(kind, "RECTANGLE" | "ELLIPSE" | "VECTOR" | "STAR" | "POLYGON" | "LINE" | "BOOLEAN_OPERATION");
        if shape || (container && list(n.get("children")).is_empty()) {
            let widget = self.add("Image", &name, into, "Shape");
            if shown_fill(n, "IMAGE").is_some() {
                self.set(&widget, "ColorAndOpacity", "(R=0.2,G=0.2,B=0.2,A=1)");
                let [_, _, w, h] = frame_box(n);
                let mut image = vec![("widget", text(widget.as_str()))];
                image.extend(n.get("id").map(|id| ("node", id.clone())));
                image.extend([("w", Value::number(round(w))), ("h", Value::number(round(h)))]);
                self.images.push(obj(image));
            } else if let Some(colour) = solid(n) {
                self.set(&widget, "ColorAndOpacity", &colour);
            } else if kind != "RECTANGLE" {
                self.notes.push(format!("{widget}: a {} without a plain colour, shown as a white box.", kind.to_lowercase()));
            }
            self.seat(&widget, n, slot);
            return;
        }
        if !container {
            self.notes.push(format!("{name}: {} is not brought over.", said(n.get("type"))));
            return;
        }
        self.container(n, &name, into, slot);
    }

    /// A Border for the fill and padding when there are any, then the panel for the children.
    fn container(&mut self, n: &Value, name: &str, into: &str, slot: Slot<'_>) {
        let [x, y, ..] = frame_box(n);
        let fill = solid(n);
        let auto = n.get("layoutMode").and_then(Value::as_str).filter(|m| matches!(*m, "HORIZONTAL" | "VERTICAL"));
        let sides = ["paddingLeft", "paddingTop", "paddingRight", "paddingBottom"];
        let pad = (auto.is_some() && sides.iter().any(|s| n.get(s).is_some_and(truthy))).then(|| {
            let [l, t, r, b] = sides.map(|s| some(n, s).map_or_else(|| "0".to_string(), |v| said(Some(v))));
            format!("(Left={l},Top={t},Right={r},Bottom={b})")
        });
        let mut outer = None;
        if (fill.is_some() || pad.is_some()) && !into.is_empty() {
            let border = self.add("Border", &format!("{name}_Bg"), into, "Background");
            self.set(&border, "BrushColor", fill.as_deref().unwrap_or("(R=0,G=0,B=0,A=0)"));
            if let Some(pad) = &pad {
                self.set(&border, "Padding", pad);
            }
            self.seat(&border, n, slot);
            outer = Some(border);
        }
        let class = match auto {
            Some("HORIZONTAL") => "HorizontalBox",
            Some(_) => "VerticalBox",
            None => "CanvasPanel",
        };
        let panel = self.add(class, name, outer.as_deref().unwrap_or(into), "Panel");
        if outer.is_none() {
            self.seat(&panel, n, slot);
        }
        // The root of an empty Widget Blueprint with a fill: a stretched Image behind the children.
        if let (true, Some(colour), None) = (into.is_empty(), &fill, auto) {
            let background = self.add("Image", &format!("{name}_Background"), &panel, "Background");
            self.set(&background, "ColorAndOpacity", colour);
            self.set(&background, "slot.anchors", "0,0,1,1");
            self.set(&background, "slot.position", "0,0");
            self.set(&background, "slot.size", "0,0");
        }
        let kids: Vec<&Value> = list(n.get("children")).iter().filter(|k| k.get("visible") != Some(&Value::Bool(false))).collect();
        let origin = auto.is_none().then_some((x, y));
        for (i, kid) in kids.iter().enumerate() {
            self.visit(kid, &panel, Slot { origin, layout: auto, spacing: num(n, "itemSpacing"), last: i + 1 == kids.len() });
        }
    }
}

/// `figmaToWidgetOps`: `{ops, notes, images}`. `parent`: the panel the frame goes into (empty: it becomes the root);
/// `taken`: names already used; `max`: at most this many widgets (the TypeScript's default is 300).
pub fn figma_to_widget_ops(frame: &Value, parent: &str, taken: &[&str], max: usize, parent_is_canvas: bool) -> Value {
    let used = taken.iter().map(|t| (*t).to_string()).collect();
    let mut b = Builder { ops: Vec::new(), notes: Vec::new(), images: Vec::new(), used, max };
    b.visit(frame, parent, Slot { origin: None, layout: None, spacing: 0.0, last: true });
    let is_add = |o: &Value| o.get("op").and_then(Value::as_str) == Some("add");
    // In a canvas, the frame keeps its size.
    if let Some(at) = b.ops.iter().position(is_add).filter(|_| !parent.is_empty() && parent_is_canvas) {
        let [_, _, w, h] = frame_box(frame);
        let widget = said(b.ops[at].get("name"));
        let size = obj(vec![("op", text("set")), ("widget", Value::Str(widget)), ("property", text("slot.size")), ("value", Value::Str(pair(w, h)))]);
        b.ops.insert(at + 1, size);
    }
    if b.ops.iter().filter(|o| is_add(o)).count() >= max {
        b.notes.push(format!("Only the first {max} widgets came over; pick a smaller frame for the rest."));
    }
    obj(vec![("ops", Value::Arr(b.ops)), ("notes", Value::Arr(b.notes.into_iter().map(Value::Str).collect())), ("images", Value::Arr(b.images))])
}

/// Which editor's graphs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Unreal,
    Unity,
}

impl Kind {
    pub fn word(self) -> &'static str {
        match self {
            Kind::Unreal => "unreal",
            Kind::Unity => "unity",
        }
    }
}

/// A Play In Editor run: the game view and the text of the run.
pub struct TestRun {
    pub picture: Option<Vec<u8>>,
    pub described: String,
}

/// The editor bridge, the model and the graph helpers, as `graph-edit.ts` uses them. `Err` is a thrown error.
pub trait GraphHost {
    /// `b.graph(path)`: `{graph, offline?}`.
    fn graph(&mut self, path: &str) -> Result<Value, String>;
    /// `b.list()`: `{project?, offline?, blueprints}`.
    fn list(&mut self) -> Result<Value, String>;
    fn connected(&self) -> bool;
    /// Whether Unreal can run without a window.
    fn available(&self) -> bool;
    fn offline(&mut self, commands: &Value) -> Result<Vec<Value>, String>;
    fn remember(&mut self, path: &str, graph: &Value) -> Result<(), String>;
    fn project(&mut self) -> Result<Option<String>, String>;
    /// Queues a change for when Unreal opens: its id.
    fn enqueue(&mut self, change: &Value) -> Result<String, String>;
    /// `b.request(command, args, timeout)`; 0: the bridge's own limit.
    fn request(&mut self, command: &str, args: &Value, timeout_ms: u64) -> Result<Value, String>;
    /// The model's answer to `blueprintPrompt` or `unityPrompt`, given up after 300 seconds or when stopped.
    fn ask_model(&mut self, kind: Kind, model: &str, graph: &Value, graph_name: &str, request: &str) -> Result<String, String>;
    /// `parseOps`: the operations and the note.
    fn parse_ops(&mut self, answer: &str) -> Result<(Vec<Value>, String), String>;
    /// `proposalItems`.
    fn proposal_items(&mut self, graph: &Value, graph_name: &str, ops: &[Value]) -> Value;
    /// `summarizeChange`; `None` when the graphs cannot be compared.
    fn summarize_change(&mut self, before: &Value, after: &Value, graph_name: &str, kind: Kind) -> Option<Value>;
    /// `changeLine`.
    fn change_line(&self, change: &Value) -> String;
    /// `codeText(blueprintToCode(nodes))`.
    fn graph_code(&self, nodes: &Value) -> String;
    /// `runBlueprintTest` and `describeRun`.
    fn test_blueprint(&mut self, path: &str, seconds: f64, place: bool) -> Result<TestRun, String>;
    /// Keeps a picture and gives its id; `None` when pictures are not kept.
    fn save_image(&mut self, png: &[u8]) -> Result<Option<String>, String>;
}

/// What to change.
pub struct Edit<'a> {
    pub path: &'a str,
    pub graph: Option<&'a str>,
    pub request: &'a str,
    /// The exact operations (already accepted by the user): no model writes them.
    pub ops: Option<&'a [Value]>,
    /// Only write the changes down; apply nothing.
    pub propose: bool,
}

/// `editGraph`: `{ops, note, applied, change?, queued?, result?, compile?, proposal?}`.
pub fn edit_graph(kind: Kind, host: &mut dyn GraphHost, model: &str, edit: &Edit<'_>) -> Result<Value, String> {
    let found = host.graph(edit.path)?;
    let graph = found.get("graph").cloned().unwrap_or(Value::Null);
    let first = list(graph.get("graphs")).first().and_then(|g| g.get("name")).and_then(Value::as_str);
    let name = edit.graph.filter(|g| !g.is_empty()).or_else(|| first.filter(|g| !g.is_empty())).unwrap_or("EventGraph").to_string();
    let answer = match edit.ops {
        Some(ops) => obj(vec![("ops", Value::Arr(ops.iter().take(500).cloned().collect())), ("note", text("Applied the accepted changes."))]).write(),
        None => host.ask_model(kind, model, &graph, &name, edit.request)?,
    };
    let (ops, note) = host.parse_ops(&answer)?;
    let done = |ops: &[Value], note: &str, applied: bool, rest: Vec<(&str, Value)>| {
        let mut out = vec![("ops", Value::Arr(ops.to_vec())), ("note", text(note)), ("applied", Value::Bool(applied))];
        out.extend(rest);
        obj(out)
    };
    if ops.is_empty() {
        return Ok(done(&ops, if note.is_empty() { "Nothing to change." } else { &note }, false, Vec::new()));
    }
    if edit.propose {
        let items = host.proposal_items(&graph, &name, &ops);
        let proposal = obj(vec![("path", text(edit.path)), ("graph", text(name.as_str())), ("kind", text(kind.word())), ("note", text(note.as_str())), ("items", items)]);
        return Ok(done(&ops, &note, false, vec![("proposal", proposal)]));
    }
    let closed = kind == Kind::Unreal && !host.connected();
    let ok = |v: &Value| v.get("ok").is_some_and(truthy);
    let result_of = |v: &Value| v.get("result").cloned().unwrap_or(Value::Null);
    if closed && host.available() {
        let command = |cmd: &str| vec![("cmd", text(cmd)), ("path", text(edit.path))];
        let mut apply = command("apply");
        apply.extend([("graph", text(name.as_str())), ("ops", Value::Arr(ops.clone()))]);
        let commands = Value::Arr(vec![obj(apply), obj(command("compile")), obj(command("graph"))]);
        // When the headless editor cannot start, the change waits for Unreal.
        if let Ok(answers) = host.offline(&commands) {
            let applied = answers.first().filter(|a| ok(a));
            let Some(applied) = applied else {
                let why = answers.first().and_then(|a| some(a, "error"));
                return Err(why.map_or_else(|| "Unreal could not apply the change.".to_string(), |w| said(Some(w))));
            };
            let mut rest = Vec::new();
            if let Some(read) = answers.get(2).filter(|a| ok(a)) {
                let after = result_of(read);
                host.remember(edit.path, &after)?;
                rest.extend(host.summarize_change(&graph, &after, &name, kind).map(|c| ("change", c)));
            }
            rest.push(("result", result_of(applied)));
            rest.extend(answers.get(1).filter(|a| ok(a)).map(|a| ("compile", result_of(a))));
            return Ok(done(&ops, &note, true, rest));
        }
    }
    if closed {
        let project = host.project()?.unwrap_or_else(|| "Project".to_string());
        let change = obj(vec![("project", Value::Str(project)), ("path", text(edit.path)), ("graph", text(name.as_str())), ("ops", Value::Arr(ops.clone())), ("request", text(edit.request))]);
        let queued = host.enqueue(&change)?;
        return Ok(done(&ops, &note, false, vec![("queued", Value::Str(queued))]));
    }
    let listed = Value::Arr(ops.clone());
    let sent = if kind == Kind::Unity { Value::Str(listed.write()) } else { listed };
    let args = obj(vec![("path", text(edit.path)), ("graph", text(name.as_str())), ("ops", sent)]);
    let result = host.request("apply", &args, if kind == Kind::Unity { 120_000 } else { 30_000 })?;
    let compile = host.request("compile", &obj(vec![("path", text(edit.path))]), 0).ok();
    let after = host.graph(edit.path).ok().and_then(|r| r.get("graph").cloned());
    let mut rest = Vec::new();
    if let Some(after) = after.filter(truthy) {
        rest.extend(host.summarize_change(&graph, &after, &name, kind).map(|c| ("change", c)));
    }
    rest.push(("result", result));
    rest.extend(compile.filter(truthy).map(|c| ("compile", c)));
    Ok(done(&ops, &note, true, rest))
}

/// `graphTools`: each tool's `{risk, spec}`.
pub fn tool_specs(kind: Kind) -> Vec<Value> {
    let unreal = kind == Kind::Unreal;
    let what = if unreal { "Unreal Blueprint" } else { "Unity Script Graph or State Graph" };
    let pre = kind.word();
    let prop = |kind: &str, description: &str| {
        let mut p = vec![("type", text(kind))];
        if !description.is_empty() {
            p.push(("description", text(description)));
        }
        obj(p)
    };
    let tool = |risk: &str, name: String, description: String, properties: Vec<(&str, Value)>, required: &[&str]| {
        let mut schema = vec![("type", text("object")), ("properties", obj(properties))];
        if !required.is_empty() {
            schema.push(("required", Value::Arr(required.iter().map(|r| text(*r)).collect())));
        }
        let spec = obj(vec![("name", Value::Str(name)), ("description", Value::Str(description)), ("inputSchema", obj(schema))]);
        obj(vec![("risk", text(risk)), ("spec", spec)])
    };
    let editor = if unreal { "Unreal" } else { "Unity" };
    let waits = if unreal { "; with Unreal closed it waits and applies when the project opens" } else { "" };
    let ops = obj(vec![("type", text("array")), ("items", prop("object", "")), ("description", text("The exact operations to apply (the ones the user accepted); then no model writes them."))]);
    let mut tools = vec![
        tool("read", format!("{pre}_list_graphs"), format!("List the {what}s in the user's {editor} project (path, name, parent)."), vec![("filter", prop("string", "Part of a name, to narrow the list."))], &[]),
        tool(
            "read",
            format!("{pre}_read_graph"),
            format!("Read one {what} as code: each event a block, its nodes in the order they run, wired values as arguments (much shorter than a node list)."),
            vec![("path", prop("string", ""))],
            &["path"],
        ),
        tool(
            "write",
            format!("{pre}_change_graph"),
            format!("Change one {what} as the user asked, in words (e.g. \"on BeginPlay print Hello, and if Open is true call OpenDoor\"). It is applied in the open editor as one undo step and compiled{waits}. Report the note and any compile errors."),
            vec![
                ("path", prop("string", "")),
                ("graph", prop("string", "Which graph inside it (default: the first).")),
                ("request", prop("string", "")),
                ("propose", prop("boolean", "Only list the changes for the user to accept or reject one by one in the chat; nothing is applied.")),
                ("ops", ops),
            ],
            &["path"],
        ),
    ];
    if unreal {
        tools.push(tool(
            "write",
            "unreal_test_blueprint".to_string(),
            "Test a Blueprint by running the game in the open Unreal Editor (Play In Editor) for a few seconds: it is compiled, an Actor Blueprint is placed in front of the player (in the play world only; the level is not changed), then you get what the game wrote (Print String, warnings, Blueprint errors such as Accessed None) and a picture of the game view. Use it after changing a Blueprint to check it works, and fix what it shows. Overlap/input events run only when triggered, so their silence is not a failure.".to_string(),
            vec![
                ("path", prop("string", "The Blueprint's path (empty: just play the level).")),
                ("seconds", prop("number", "How long to play, 1\u{2013}30 (default 6).")),
                ("place", prop("boolean", "Place an Actor Blueprint in front of the player (default true).")),
            ],
            &[],
        ));
    }
    tools
}

/// `String(v ?? "")`.
fn given(input: &Value, key: &str) -> String {
    some(input, key).map_or_else(String::new, |v| said(Some(v)))
}

/// The list tool's answer.
pub fn list_graphs(input: &Value, host: &mut dyn GraphHost) -> Result<String, String> {
    let r = host.list()?;
    let filter = given(input, "filter").to_lowercase();
    let member = |v: &Value, k: &str| v.get(k).map_or_else(String::new, |m| said(Some(m)));
    let rows: Vec<String> = list(r.get("blueprints"))
        .iter()
        .filter(|x| filter.is_empty() || member(x, "name").to_lowercase().contains(&filter))
        .take(200)
        .map(|x| {
            let parent = x.get("parent").filter(|p| truthy(p)).map_or_else(String::new, |p| format!(" ({})", said(Some(p))));
            format!("{}{parent}", member(x, "path"))
        })
        .collect();
    let project = r.get("project").filter(|p| truthy(p)).map_or_else(|| "No project".to_string(), |p| format!("Project {}", said(Some(p))));
    let offline = if r.get("offline").is_some_and(truthy) { " (editor closed: saved copies)" } else { "" };
    let rows = rows.join("\n");
    Ok(format!("{project}{offline}\n{}", if rows.is_empty() { "None." } else { &rows }))
}

/// The read tool's answer: the graph as code.
pub fn read_graph(input: &Value, host: &mut dyn GraphHost) -> Result<String, String> {
    let found = host.graph(&given(input, "path"))?;
    let graph = found.get("graph").cloned().unwrap_or(Value::Null);
    let lines: Vec<String> = list(graph.get("graphs"))
        .iter()
        .map(|g| {
            let kind = g.get("kind").filter(|k| truthy(k)).map_or_else(String::new, |k| format!(" ({})", said(Some(k))));
            format!("## {}{kind}\n{}", said(g.get("name")), host.graph_code(g.get("nodes").unwrap_or(&Value::Null)))
        })
        .collect();
    let variables: Vec<String> = list(graph.get("variables")).iter().map(|v| format!("{}: {}", said(v.get("name")), said(v.get("type")))).collect();
    let variables = if variables.is_empty() { String::new() } else { format!("Variables: {}\n", variables.join(", ")) };
    let saved = if found.get("offline").is_some_and(truthy) { "\n(saved copy: the editor is closed)" } else { "" };
    let out = format!("{variables}{}{saved}", lines.join("\n"));
    Ok(if js::len(&out) > 9000 { format!("{}\n\u{2026} (cut)", head(&out, 9000)) } else { out })
}

/// " · graph" when one is named.
fn which(input: &Value) -> String {
    input.get("graph").filter(|g| truthy(g)).map_or_else(String::new, |g| format!(" \u{b7} {}", said(Some(g))))
}

/// The change tool's line on the approval card.
pub fn change_preview(input: &Value) -> String {
    let (path, graph) = (given(input, "path"), which(input));
    match input.get("ops") {
        Some(Value::Arr(ops)) => format!("Apply {} accepted change(s) to {path}{graph}", ops.len()),
        _ => {
            let verb = if input.get("propose") == Some(&Value::Bool(true)) { "Propose changes to" } else { "Change" };
            format!("{verb} {path}{graph}:\n{}", given(input, "request"))
        }
    }
}

/// The change tool. `model`: the chat's model.
pub fn change_graph(kind: Kind, input: &Value, model: Option<&str>, host: &mut dyn GraphHost) -> Result<String, String> {
    let Some(model) = model.filter(|m| !m.is_empty()) else { return Ok("No chat model is chosen to write the change.".to_string()) };
    let path = given(input, "path");
    let request = given(input, "request");
    let graph = input.get("graph").filter(|g| truthy(g)).map(|g| said(Some(g)));
    let ops = match input.get("ops") {
        Some(Value::Arr(ops)) => Some(ops.as_slice()),
        _ => None,
    };
    let edit = Edit { path: &path, graph: graph.as_deref(), request: head(&request, 2000), ops, propose: input.get("propose") == Some(&Value::Bool(true)) };
    let r = edit_graph(kind, host, model, &edit)?;
    let note = said(r.get("note"));
    let count = list(r.get("ops")).len();
    if let Some(proposal) = r.get("proposal") {
        let out = format!("{note}\nProposed {count} change(s); nothing is applied. The user reviews them in the chat and the accepted ones come back as an unreal_change_graph / unity_change_graph call with \"ops\".\n[graph-proposal] {}", proposal.write());
        return Ok(head(&out, 40_000).to_string());
    }
    if r.get("applied") != Some(&Value::Bool(true)) {
        let queued = r.get("queued").is_some_and(truthy);
        return Ok(if queued { format!("Saved the change to apply when the project opens in Unreal ({count} operations). {note}") } else { note });
    }
    let result = r.get("result");
    let failed = result.and_then(|x| some(x, "failed")).and_then(Value::as_f64).unwrap_or(0.0);
    let mut out = format!("{note}\nApplied {}/{count} operations.", written(count as f64 - failed));
    if failed != 0.0 {
        let errors = list(result.and_then(|x| x.get("results"))).iter().filter(|x| !x.get("ok").is_some_and(truthy));
        let errors: Vec<String> = errors.map(|x| some(x, "error").map_or_else(String::new, |e| said(Some(e)))).collect();
        out.push_str(&format!(" Failed: {}", errors.join("; ")));
    }
    if let Some(compile) = r.get("compile") {
        if compile.get("ok").is_some_and(truthy) {
            out.push_str(" Compiled with no errors.");
        } else {
            let errors: Vec<String> = list(compile.get("messages"))
                .iter()
                .filter(|m| said(m.get("severity")).to_ascii_lowercase().contains("error"))
                .map(|m| said(m.get("text")))
                .collect();
            let errors = errors.join("; ");
            out.push_str(&format!(" Compile errors: {}", if errors.is_empty() { "see the editor" } else { &errors }));
        }
    }
    if let Some(change) = r.get("change") {
        out.push('\n');
        out.push_str(&host.change_line(change));
    }
    Ok(out)
}

/// The test tool's line on the approval card.
pub fn test_preview(input: &Value) -> String {
    let seconds = some(input, "seconds").map_or(6.0, number_of);
    let what = some(input, "path").map_or_else(|| "the level".to_string(), |p| said(Some(p)));
    format!("Play the game in Unreal for {} s to test {what}", written(seconds))
}

/// The test tool's answer.
pub struct TestAnswer {
    pub output: String,
    pub asset_id: Option<String>,
    pub picture: Option<Vec<u8>>,
}

/// `unreal_test_blueprint`: at most 30 seconds of play.
pub fn test_graph(input: &Value, host: &mut dyn GraphHost) -> Result<TestAnswer, String> {
    let seconds = some(input, "seconds").map_or(6.0, number_of);
    // `Math.min` keeps a value that is not a number.
    let seconds = if seconds.is_nan() { seconds } else { seconds.min(30.0) };
    let run = host.test_blueprint(&given(input, "path"), seconds, input.get("place") != Some(&Value::Bool(false)))?;
    let asset_id = match &run.picture {
        Some(picture) => host.save_image(picture)?.filter(|id| !id.is_empty()),
        None => None,
    };
    Ok(TestAnswer { output: head(&run.described, 8000).to_string(), asset_id, picture: run.picture })
}
