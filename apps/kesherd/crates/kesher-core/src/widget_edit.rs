//! Widget Blueprints (UMG) in words: the widget tree goes to a model as an
//! indented outline, it answers with operations (add / set / remove / move),
//! and the KesherAI Bridge applies them in the editor as one undo step.
//!
//! How others do it (researched first): Unreal's UMG Designer edits the same
//! tree (panels with slots: Canvas Panel positions, Horizontal/Vertical Box
//! padding and fill); figma2umg turns Figma frames into the same operations.
//!
//! Port of `packages/core/src/widget-edit.ts` (R151). The TypeScript's
//! `editWidget` drives a live `UnrealBridge` and a model turn; here the bridge
//! and the turn are injected as a [`Bridge`] and a closure, so the pure parts
//! (`widget_outline`, `widget_prompt`, `linear_color`, `expand_style`,
//! `clean_widget_ops`, `parse_ops`) are testable without an editor.

use kesher_base::json::Value;

/// One widget as the plugin sends it.
#[derive(Debug, Clone, PartialEq)]
pub struct WidgetNode {
    pub name: String,
    pub class: String,
    pub props: Vec<(String, Value)>,
    pub slot: Vec<(String, Value)>,
    pub children: Vec<WidgetNode>,
}

impl WidgetNode {
    /// A widget with no props, slot or children.
    pub fn new(name: impl Into<String>, class: impl Into<String>) -> Self {
        Self { name: name.into(), class: class.into(), props: Vec::new(), slot: Vec::new(), children: Vec::new() }
    }
}

/// The tree as a short outline: one widget per line, its slot and the properties that matter.
pub fn widget_outline(root: Option<&WidgetNode>) -> String {
    let Some(root) = root else { return "(empty: no root widget yet)".to_string() };
    let mut lines = Vec::new();
    walk(root, 0, &mut lines);
    lines.join("\n")
}

fn walk(w: &WidgetNode, depth: usize, lines: &mut Vec<String>) {
    let mut where_ = String::new();
    if let Some(x) = slot_num(&w.slot, "x") {
        where_.push_str(&format!(" @({},{}) size({},{}){}", x, slot_num(&w.slot, "y").unwrap_or(0), slot_num(&w.slot, "w").unwrap_or(0), slot_num(&w.slot, "h").unwrap_or(0), if slot_bool(&w.slot, "autoSize") { " auto" } else { "" }));
    } else if let Some(padding) = slot_text(&w.slot, "Padding") {
        where_.push_str(&format!(" padding{padding}"));
    }
    let props: Vec<String> = w
        .props
        .iter()
        .filter(|(k, v)| {
            let text = value_text(v);
            !(text.is_empty()
                || (*k == "Visibility" && text == "Visible")
                || (*k == "RenderOpacity" && text.parse::<f64>().is_ok_and(|n| n == 1.0))
                || (*k == "bIsEnabled" && text == "True"))
        })
        .map(|(k, v)| format!("{k}={}", truncate(&value_text(v), 80)))
        .collect();
    let mut line = format!("{}{}: {}{}", "  ".repeat(depth), w.name, w.class, where_);
    if !props.is_empty() {
        line.push_str(&format!(" {{{}}} ", props.join(" ")));
    }
    lines.push(line.trim_end().to_string());
    for child in &w.children {
        walk(child, depth + 1, lines);
    }
}

fn slot_num(slot: &[(String, Value)], key: &str) -> Option<i64> {
    slot.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_f64()).map(|n| n as i64)
}

fn slot_bool(slot: &[(String, Value)], key: &str) -> bool {
    slot.iter().find(|(k, _)| k == key).and_then(|(_, v)| match v { Value::Bool(b) => Some(*b), _ => None }).unwrap_or(false)
}

fn slot_text(slot: &[(String, Value)], key: &str) -> Option<String> {
    slot.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_str().map(str::to_string))
}

/// The text of a prop value, as `String(v)` writes it in the TypeScript.
fn value_text(v: &Value) -> String {
    match v {
        Value::Str(s) => s.clone(),
        Value::Num(n) => n.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        _ => v.write(),
    }
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max { s.to_string() } else { s.chars().take(max).collect() }
}

/// The messages for the model: what the operations are and the tree as it is.
pub fn widget_prompt(root: Option<&WidgetNode>, request: &str, selected: Option<&str>) -> Vec<(String, String)> {
    let system = [
        "You change an Unreal Engine Widget Blueprint (UMG). Answer with ONE JSON object and nothing else:",
        r#"{"ops":[...],"note":"one short sentence saying what changed"}"#,
        "Make widgets with add, then describe each one with ONE style operation (plain words; KesherAI turns them into Unreal settings):",
        r#"{"op":"add","class":"CanvasPanel","name":"Root"}   (only when the tree is empty: the root)"#,
        r#"{"op":"add","class":"TextBlock","parent":"Root","name":"TitleText"}"#,
        r#"{"op":"add","class":"Button","parent":"Root","name":"StartButton"}   {"op":"add","class":"TextBlock","parent":"StartButton","name":"StartLabel"}"#,
        r#"{"op":"style","widget":"TitleText","text":"MY GAME","fontSize":96,"color":"orange","place":"top","size":[900,140],"offset":[0,120],"align":"center"}"#,
        r#"{"op":"style","widget":"StartButton","background":"blue","place":"center","size":[400,100]}"#,
        r#"{"op":"style","widget":"StartLabel","text":"START","fontSize":48,"color":"white"}"#,
        "style fields (all optional): text, fontSize, color, background (a name like red, blue, orange, white, black, green, yellow, purple, gray, or #RRGGBB), place (top-left, top, top-right, left, center, right, bottom-left, bottom, bottom-right, fill), size [width,height], offset [x,y] (pixels from that place), align (left|center|right for text), padding (number), visible (true|false).",
        "Widget classes: TextBlock, Image, Button, Border, CanvasPanel, HorizontalBox, VerticalBox, Overlay, SizeBox, ProgressBar, Spacer. A Button or Border takes ONE child.",
        r#"{"op":"remove","widget":"<name>"}   {"op":"move","widget":"<name>","parent":"<panel>","index":0}"#,
        "The design is 1920×1080. Use the names already in the tree for widgets that exist. Only change what was asked.",
    ].join("\n");
    let mut user = format!("The widget tree now:\n{}", widget_outline(root));
    if let Some(selected) = selected {
        user.push_str(&format!("\n\nThe user has selected: {selected}"));
    }
    user.push_str(&format!("\n\nChange: {request}"));
    vec![("system".to_string(), system), ("user".to_string(), user)]
}

const NAMED: &[(&str, [f64; 3])] = &[
    ("red", [1.0, 0.1, 0.1]),
    ("orange", [1.0, 0.55, 0.1]),
    ("yellow", [1.0, 0.9, 0.1]),
    ("green", [0.15, 0.8, 0.25]),
    ("blue", [0.15, 0.4, 1.0]),
    ("cyan", [0.1, 0.85, 0.95]),
    ("purple", [0.6, 0.25, 0.95]),
    ("pink", [1.0, 0.4, 0.7]),
    ("white", [1.0, 1.0, 1.0]),
    ("black", [0.0, 0.0, 0.0]),
    ("gray", [0.5, 0.5, 0.5]),
    ("grey", [0.5, 0.5, 0.5]),
    ("dark gray", [0.15, 0.15, 0.17]),
    ("gold", [1.0, 0.8, 0.2]),
    ("brown", [0.5, 0.3, 0.15]),
];

/// A colour name or #RRGGBB (screen colours) → UMG's linear colour, or `None`.
pub fn linear_color(v: &Value) -> Option<String> {
    let raw = value_text(v);
    let s = raw.trim().to_lowercase();
    let mut rgb: Option<[f64; 3]> = NAMED.iter().find(|(name, _)| *name == s).map(|(_, rgb)| *rgb);
    if let Some(hex) = s.strip_prefix('#').or(Some(s.as_str())).filter(|h| h.len() == 6 && h.chars().all(|c| c.is_ascii_hexdigit())).map(|h| h.to_string()) {
        rgb = Some([0, 2, 4].map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0) as f64 / 255.0));
    }
    if rgb.is_none() {
        return raw.starts_with("(R=").then_some(raw.clone());
    }
    let l = |x: f64| format!("{:.4}", x.powf(2.2));
    let [r, g, b] = rgb?;
    Some(format!("(R={},G={},B={},A=1)", l(r), l(g), l(b)))
}

const PLACES: &[(&str, [f64; 2])] = &[
    ("top-left", [0.0, 0.0]),
    ("top", [0.5, 0.0]),
    ("top-center", [0.5, 0.0]),
    ("top-right", [1.0, 0.0]),
    ("left", [0.0, 0.5]),
    ("center-left", [0.0, 0.5]),
    ("center", [0.5, 0.5]),
    ("middle", [0.5, 0.5]),
    ("right", [1.0, 0.5]),
    ("center-right", [1.0, 0.5]),
    ("bottom-left", [0.0, 1.0]),
    ("bottom", [0.5, 1.0]),
    ("bottom-center", [0.5, 1.0]),
    ("bottom-right", [1.0, 1.0]),
];

/// One "style" operation (plain words) → the exact set operations for that widget's class and slot.
pub fn expand_style(op: &[(String, Value)], cls: &str, in_canvas: bool, parent_cls: &str) -> Vec<(String, Value)> {
    let mut out: Vec<(String, Value)> = Vec::new();
    let mut set = |property: &str, value: String| out.push((property.to_string(), Value::text(value)));
    // Inside a Border or a Button the content is centred, as people expect from a button (found on the real editor:
    // START sat in the top-left corner of its blue box). "align" left/right moves it to that side.
    if parent_cls == "Border" || parent_cls == "Button" {
        let a = op_str(op, "align").unwrap_or_else(|| "center".to_string()).to_lowercase();
        set("slot.HorizontalAlignment", if a == "left" { "HAlign_Left" } else if a == "right" { "HAlign_Right" } else { "HAlign_Center" }.to_string());
        set("slot.VerticalAlignment", "VAlign_Center".to_string());
    }
    if let Some(text) = op_str(op, "text") {
        if cls.contains("Text") {
            set("Text", text);
        }
    }
    if let Some(font_size) = op_num(op, "fontSize") {
        if cls.contains("Text") {
            let rounded = font_size.round() as i64;
            set("fontSize", format!("{}", if rounded == 0 { 24 } else { rounded }));
        }
    }
    if let Some(color) = op_str(op, "color").and_then(|c| linear_color(&Value::text(c))) {
        let property = if cls.contains("Text") || cls.contains("Image") { "ColorAndOpacity" } else if cls.contains("Border") { "BrushColor" } else if cls.contains("Button") { "BackgroundColor" } else { "ColorAndOpacity" };
        set(property, if cls.contains("Text") { format!("(SpecifiedColor={color},ColorUseRule=UseColor_Specified)") } else { color });
    }
    if let Some(background) = op_str(op, "background").and_then(|c| linear_color(&Value::text(c))) {
        let property = if cls.contains("Button") { "BackgroundColor" } else if cls.contains("Border") { "BrushColor" } else { "ColorAndOpacity" };
        set(property, background);
    }
    if let Some(align) = op_str(op, "align") {
        if cls.contains("Text") {
            let lower = align.to_lowercase();
            set("Justification", if lower.contains("center") { "Center" } else if lower.contains("right") { "Right" } else { "Left" }.to_string());
        }
    }
    if let Some(padding) = op_num(op, "padding") {
        if cls.contains("Border") {
            let p = padding as i64;
            set("Padding", format!("(Left={p},Top={p},Right={p},Bottom={p})"));
        }
    }
    if let Some(visible) = op_bool(op, "visible") {
        set("Visibility", if visible { "Visible" } else { "Collapsed" }.to_string());
    }
    if in_canvas {
        let place = op_str(op, "place").unwrap_or_default().to_lowercase().split_whitespace().collect::<Vec<_>>().join("-");
        let offset = op_pair(op, "offset");
        if place == "fill" {
            set("slot.anchors", "0,0,1,1".to_string());
            set("slot.position", "0,0".to_string());
            set("slot.size", "0,0".to_string());
        } else if let Some([x, y]) = PLACES.iter().find(|(name, _)| *name == place).map(|(_, xy)| *xy) {
            set("slot.anchors", format!("{x},{y},{x},{y}"));
            set("slot.alignment", format!("{x},{y}"));
            // Offsets go inward from the edges (a "top" widget 120 down, a "bottom-right" one up and left).
            set("slot.position", format!("{},{}", if x == 1.0 { -1.0 } else { 1.0 } * offset[0], if y == 1.0 { -1.0 } else { 1.0 } * offset[1]));
        } else if op_has(op, "offset") {
            set("slot.position", format!("{},{}", offset[0], offset[1]));
        }
        if op_has(op, "size") {
            let size = op_pair(op, "size");
            if size.iter().all(|n| n.is_finite() && *n > 0.0) {
                set("slot.size", format!("{},{}", size[0].round() as i64, size[1].round() as i64));
            }
        }
    }
    out
}

fn op_has(op: &[(String, Value)], key: &str) -> bool {
    op.iter().any(|(k, _)| k == key)
}

fn op_str(op: &[(String, Value)], key: &str) -> Option<String> {
    op.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_str().map(str::to_string))
}

fn op_num(op: &[(String, Value)], key: &str) -> Option<f64> {
    op.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_f64())
}

fn op_bool(op: &[(String, Value)], key: &str) -> Option<bool> {
    op.iter().find(|(k, _)| k == key).and_then(|(_, v)| match v { Value::Bool(b) => Some(*b), _ => None })
}

fn op_pair(op: &[(String, Value)], key: &str) -> [f64; 2] {
    let Some(Value::Arr(items)) = op.iter().find(|(k, _)| k == key).map(|(_, v)| v) else { return [0.0, 0.0] };
    let num = |i: usize| items.get(i).and_then(Value::as_f64).unwrap_or(0.0);
    [num(0), num(1)]
}

/// Canvas slot fields a model may write without "slot.".
const SLOT_FIELDS: &[(&str, &str)] = &[
    ("position", "position"),
    ("pos", "position"),
    ("size", "size"),
    ("anchors", "anchors"),
    ("anchor", "anchors"),
    ("alignment", "alignment"),
    ("autosize", "autoSize"),
    ("zorder", "z"),
    ("z", "z"),
];

/// What small models write wrongly, made right before it reaches the editor
/// (found on the real editor: "position|slot.size|…" copied from the
/// instructions, "position" without "slot.", a Border's "BackgroundColor"):
/// one property per operation, slot fields under "slot.", the property each
/// widget really has. Operations that cannot be made right are left out.
pub fn clean_widget_ops(ops: Vec<Vec<(String, Value)>>, class_of: &dyn Fn(&str) -> Option<String>, parent_class_of: &dyn Fn(&str) -> Option<String>) -> Vec<Vec<(String, Value)>> {
    let mut made: Vec<(String, String)> = Vec::new();
    let mut made_in: Vec<(String, String)> = Vec::new();
    let mut out: Vec<Vec<(String, Value)>> = Vec::new();
    for op in ops {
        if op_str(&op, "op").as_deref() == Some("add") {
            if let (Some(name), Some(class)) = (op_str(&op, "name"), op_str(&op, "class")) {
                made.push((name.clone(), class.clone()));
                if let Some(parent) = op_str(&op, "parent") {
                    made_in.push((name, parent));
                }
            }
            out.push(op);
            continue;
        }
        if op_str(&op, "op").as_deref() == Some("style") {
            let widget = op_str(&op, "widget").unwrap_or_default();
            let cls = made.iter().find(|(n, _)| *n == widget).map(|(_, c)| c.clone()).or_else(|| class_of(&widget)).unwrap_or_default();
            let parent = made_in.iter().find(|(n, _)| *n == widget).map(|(_, p)| p.clone()).and_then(|p| made.iter().find(|(n, _)| *n == p).map(|(_, c)| c.clone()).or_else(|| class_of(&p))).or_else(|| parent_class_of(&widget));
            let parent_cls = parent.as_deref().unwrap_or("");
            let in_canvas = parent_cls.contains("CanvasPanel");
            for (property, value) in expand_style(&op, &cls, in_canvas, parent_cls) {
                out.push(vec![
                    ("op".to_string(), Value::text("set")),
                    ("widget".to_string(), Value::text(widget.clone())),
                    ("property".to_string(), Value::text(property)),
                    ("value".to_string(), value),
                ]);
            }
            continue;
        }
        if op_str(&op, "op").as_deref() != Some("set") || op_str(&op, "property").is_none() {
            out.push(op);
            continue;
        }
        let mut prop = op_str(&op, "property").unwrap_or_default().trim().to_string();
        if prop.contains('|') {
            continue;
        }
        let bare = prop.strip_prefix("slot.").unwrap_or(&prop).to_string();
        let field = SLOT_FIELDS.iter().find(|(name, _)| *name == bare.to_lowercase()).map(|(_, field)| *field);
        if let Some(field) = field {
            prop = format!("slot.{field}");
        } else if prop.eq_ignore_ascii_case("fontsize") {
            prop = "fontSize".to_string();
        }
        let widget = op_str(&op, "widget").unwrap_or_default();
        let cls = made.iter().find(|(n, _)| *n == widget).map(|(_, c)| c.clone()).or_else(|| class_of(&widget)).unwrap_or_default();
        if cls.contains("Border") && matches!(prop.as_str(), "BackgroundColor" | "Color" | "ColorAndOpacity") {
            prop = "BrushColor".to_string();
        }
        if cls.contains("TextBlock") && matches!(prop.as_str(), "Color" | "TextColor") {
            prop = "ColorAndOpacity".to_string();
        }
        let mut value = op.iter().find(|(k, _)| k == "value").map(|(_, v)| v.clone()).unwrap_or(Value::Null);
        if cls.contains("TextBlock") && prop == "ColorAndOpacity" && value.as_str().is_some_and(|s| s.starts_with("(R=")) {
            value = Value::text(format!("(SpecifiedColor={},ColorUseRule=UseColor_Specified)", value.as_str().unwrap()));
        }
        if cls.contains("Image") && matches!(prop.as_str(), "Color" | "BrushColor") {
            prop = "ColorAndOpacity".to_string();
        }
        let mut cleaned = op.clone();
        if let Some(entry) = cleaned.iter_mut().find(|(k, _)| k == "property") {
            entry.1 = Value::text(prop);
        }
        if let Some(entry) = cleaned.iter_mut().find(|(k, _)| k == "value") {
            entry.1 = value;
        }
        out.push(cleaned);
    }
    out
}

/// Reads the model's answer: the operations and its note.
pub fn parse_ops(text: &str) -> Result<(Vec<Vec<(String, Value)>>, String), String> {
    let cleaned = text.replace("<think>", "").replace("</think>", "");
    let cleaned = cleaned.replace("```json", "").replace("```", "");
    let Some(start) = cleaned.find('{') else { return Err("The model did not answer with changes. Try again, or with a larger model.".to_string()) };
    let mut end = cleaned.rfind('}').unwrap_or(0);
    while end > start {
        if let Some(value) = Value::parse(&cleaned[start..=end]) {
            if let Some(Value::Arr(ops)) = value.get("ops") {
                let ops: Vec<Vec<(String, Value)>> = ops.iter().filter_map(|op| match op {
                    Value::Obj(members) if members.iter().any(|(k, v)| k == "op" && v.as_str().is_some()) => Some(members.clone()),
                    _ => None,
                }).collect();
                let note = value.get("note").and_then(Value::as_str).unwrap_or("").to_string();
                return Ok((ops, note));
            }
        }
        end = cleaned[..end].rfind('}').unwrap_or(0);
    }
    Err("The model did not answer with changes. Try again, or with a larger model.".to_string())
}

/// The bridge the editor answers through: one request, one reply.
pub trait Bridge {
    /// One request to the editor; `timeout_ms` bounds it.
    fn request(&self, method: &str, params: Value, timeout_ms: u64) -> Result<Value, String>;
}

/// The result of [`edit_widget`].
pub struct EditWidgetResult {
    pub ops: Vec<Vec<(String, Value)>>,
    pub note: String,
    pub applied: bool,
    pub result: Option<Value>,
    pub compile: Option<Value>,
}

/// Applies a request to a widget tree: the model answers with operations, they are cleaned, and the bridge applies them.
pub fn edit_widget<B: Bridge>(b: &B, path: &str, request: &str, selected: Option<&str>, turn: &dyn Fn(&[(String, String)]) -> Result<String, String>) -> Result<EditWidgetResult, String> {
    let tree = b.request("widget", Value::Obj(vec![("path".into(), Value::text(path))]), 30_000).ok();
    let root = tree.as_ref().and_then(|t| t.get("root")).and_then(|r| match r {
        Value::Obj(members) => Some(node_from_value(members)),
        _ => None,
    });
    let messages = widget_prompt(root.as_ref(), request, selected);
    let answer = turn(&messages)?;
    let (ops, note) = parse_ops(&answer)?;
    let mut classes: Vec<(String, String)> = Vec::new();
    let mut parents: Vec<(String, String)> = Vec::new();
    if let Some(root) = &root {
        collect_classes(root, &mut classes, &mut parents);
    }
    let cleaned = clean_widget_ops(ops, &|n| classes.iter().find(|(name, _)| *name == n).map(|(_, c)| c.clone()), &|n| parents.iter().find(|(name, _)| *name == n).map(|(_, c)| c.clone()));
    if cleaned.is_empty() {
        return Ok(EditWidgetResult { ops: cleaned, note: if note.is_empty() { "Nothing to change.".to_string() } else { note }, applied: false, result: None, compile: None });
    }
    let result = b.request("widget_apply", Value::Obj(vec![("path".into(), Value::text(path)), ("ops".into(), Value::Arr(cleaned.iter().map(|op| Value::Obj(op.clone())).collect()))]), 30_000)?;
    let compile = b.request("compile", Value::Obj(vec![("path".into(), Value::text(path))]), 30_000).ok();
    Ok(EditWidgetResult { ops: cleaned, note, applied: true, result: Some(result), compile })
}

fn node_from_value(members: &[(String, Value)]) -> WidgetNode {
    let mut node = WidgetNode::new(
        members.iter().find(|(k, _)| k == "name").and_then(|(_, v)| v.as_str()).unwrap_or(""),
        members.iter().find(|(k, _)| k == "class").and_then(|(_, v)| v.as_str()).unwrap_or(""),
    );
    if let Some(Value::Obj(props)) = members.iter().find(|(k, _)| k == "props").map(|(_, v)| v) {
        node.props = props.clone();
    }
    if let Some(Value::Obj(slot)) = members.iter().find(|(k, _)| k == "slot").map(|(_, v)| v) {
        node.slot = slot.clone();
    }
    if let Some(Value::Arr(children)) = members.iter().find(|(k, _)| k == "children").map(|(_, v)| v) {
        node.children = children.iter().filter_map(|c| match c {
            Value::Obj(members) => Some(node_from_value(members)),
            _ => None,
        }).collect();
    }
    node
}

fn collect_classes(w: &WidgetNode, classes: &mut Vec<(String, String)>, parents: &mut Vec<(String, String)>) {
    classes.push((w.name.clone(), w.class.clone()));
    for child in &w.children {
        parents.push((child.name.clone(), w.class.clone()));
        collect_classes(child, classes, parents);
    }
}

#[cfg(test)]
mod t {
    use super::*;

    fn node(name: &str, class: &str) -> WidgetNode {
        WidgetNode::new(name, class)
    }

    #[test]
    fn a_widget_blueprints_tree_reads_as_a_short_outline() {
        let mut root = node("Root", "CanvasPanel");
        root.props.push(("Visibility".into(), Value::text("Visible")));
        let mut child = node("Title", "TextBlock");
        child.props.push(("Text".into(), Value::text("\"Hi\"")));
        child.props.push(("fontSize".into(), Value::number(48.0)));
        child.slot.push(("x".into(), Value::number(10.0)));
        child.slot.push(("y".into(), Value::number(20.0)));
        child.slot.push(("w".into(), Value::number(300.0)));
        child.slot.push(("h".into(), Value::number(60.0)));
        child.slot.push(("autoSize".into(), Value::Bool(false)));
        root.children.push(child);
        assert_eq!(widget_outline(Some(&root)), "Root: CanvasPanel\n  Title: TextBlock @(10,20) size(300,60) {Text=\"Hi\" fontSize=48}");
        assert_eq!(widget_outline(None), "(empty: no root widget yet)");
    }

    #[test]
    fn linear_color_names_and_hex() {
        assert_eq!(linear_color(&Value::text("red")), Some("(R=1.0000,G=0.0063,B=0.0063,A=1)".to_string()));
        assert_eq!(linear_color(&Value::text("#FF0000")), Some("(R=1.0000,G=0.0000,B=0.0000,A=1)".to_string()));
        assert_eq!(linear_color(&Value::text("(R=0.5,G=0.5,B=0.5,A=1)")), Some("(R=0.5,G=0.5,B=0.5,A=1)".to_string()));
        assert_eq!(linear_color(&Value::text("nope")), None);
    }

    #[test]
    fn expand_style_places_a_top_widget() {
        let op = vec![
            ("op".into(), Value::text("style")),
            ("widget".into(), Value::text("TitleText")),
            ("text".into(), Value::text("MY GAME")),
            ("fontSize".into(), Value::number(96.0)),
            ("color".into(), Value::text("orange")),
            ("place".into(), Value::text("top")),
            ("size".into(), Value::Arr(vec![Value::number(900.0), Value::number(140.0)])),
            ("offset".into(), Value::Arr(vec![Value::number(0.0), Value::number(120.0)])),
        ];
        let out = expand_style(&op, "TextBlock", true, "");
        let v = |p: &str| out.iter().find(|(k, _)| k == p).and_then(|(_, v)| v.as_str().map(str::to_string));
        assert_eq!(v("slot.anchors").as_deref(), Some("0.5,0,0.5,0"));
        assert_eq!(v("slot.alignment").as_deref(), Some("0.5,0"));
        assert_eq!(v("slot.position").as_deref(), Some("0,120"));
        assert_eq!(v("slot.size").as_deref(), Some("900,140"));
        assert_eq!(v("Text").as_deref(), Some("MY GAME"));
        assert_eq!(v("fontSize").as_deref(), Some("96"));
    }

    #[test]
    fn clean_widget_ops_expands_styles() {
        let ops = vec![
            vec![("op".into(), Value::text("style")), ("widget".into(), Value::text("Label")), ("text".into(), Value::text("START"))],
            vec![("op".into(), Value::text("style")), ("widget".into(), Value::text("Side")), ("text".into(), Value::text("X")), ("align".into(), Value::text("left"))],
        ];
        let flat: Vec<Vec<(String, Value)>> = ops;
        let cleaned = clean_widget_ops(flat, &|name| match name { "Label" => Some("TextBlock".into()), "Side" => Some("TextBlock".into()), _ => None }, &|name| match name { "Label" => Some("Button".into()), "Side" => Some("Button".into()), _ => None });
        let v = |w: &str, p: &str| cleaned.iter().find(|op| op_str(op, "widget").as_deref() == Some(w) && op_str(op, "property").as_deref() == Some(p)).and_then(|op| op_str(op, "value"));
        assert_eq!(v("Label", "slot.HorizontalAlignment").as_deref(), Some("HAlign_Center"));
        assert_eq!(v("Side", "slot.HorizontalAlignment").as_deref(), Some("HAlign_Left"));
    }

    #[test]
    fn clean_widget_ops_makes_small_model_ops_right() {
        let ops = vec![
            vec![("op".into(), Value::text("add")), ("class".into(), Value::text("Border")), ("parent".into(), Value::text("Root")), ("name".into(), Value::text("Box"))],
            vec![("op".into(), Value::text("set")), ("widget".into(), Value::text("Title")), ("property".into(), Value::text("position|slot.size|slot.anchors")), ("value".into(), Value::text("1,2"))],
            vec![("op".into(), Value::text("set")), ("widget".into(), Value::text("Title")), ("property".into(), Value::text("position")), ("value".into(), Value::text("0,100"))],
            vec![("op".into(), Value::text("set")), ("widget".into(), Value::text("Title")), ("property".into(), Value::text("Size")), ("value".into(), Value::text("900,120"))],
            vec![("op".into(), Value::text("set")), ("widget".into(), Value::text("Title")), ("property".into(), Value::text("Color")), ("value".into(), Value::text("(R=1,G=0,B=0,A=1)"))],
            vec![("op".into(), Value::text("set")), ("widget".into(), Value::text("Box")), ("property".into(), Value::text("BackgroundColor")), ("value".into(), Value::text("(R=0,G=0,B=1,A=1)"))],
            vec![("op".into(), Value::text("set")), ("widget".into(), Value::text("Title")), ("property".into(), Value::text("FontSize")), ("value".into(), Value::text("64"))],
        ];
        let cleaned = clean_widget_ops(ops, &|n| match n { "Title" => Some("TextBlock".into()), _ => None }, &|_| None);
        assert_eq!(cleaned.len(), 6, "the copied list of choices is left out");
        let prop = |i: usize| op_str(&cleaned[i], "property").unwrap();
        assert_eq!(prop(1), "slot.position");
        assert_eq!(prop(2), "slot.size");
        assert_eq!(prop(3), "ColorAndOpacity");
        assert!(op_str(&cleaned[3], "value").unwrap().starts_with("(SpecifiedColor=(R=1"));
        assert_eq!(prop(4), "BrushColor");
        assert_eq!(prop(5), "fontSize");
    }

    #[test]
    fn expand_style_fill_and_bottom_right() {
        let fill = vec![("op".into(), Value::text("style")), ("widget".into(), Value::text("Start")), ("background".into(), Value::text("blue")), ("place".into(), Value::text("fill"))];
        let out = expand_style(&fill, "Button", true, "");
        let v = |p: &str| out.iter().find(|(k, _)| k == p).and_then(|(_, v)| v.as_str().map(str::to_string));
        assert_eq!(v("slot.anchors").as_deref(), Some("0,0,1,1"));
        assert_eq!(v("slot.position").as_deref(), Some("0,0"));
        assert_eq!(v("slot.size").as_deref(), Some("0,0"));
        assert!(v("BackgroundColor").is_some_and(|s| s.starts_with("(R=")));

        let bottom = vec![("op".into(), Value::text("style")), ("widget".into(), Value::text("Start")), ("place".into(), Value::text("bottom-right")), ("offset".into(), Value::Arr(vec![Value::number(40.0), Value::number(40.0)]))];
        let out = expand_style(&bottom, "Button", true, "");
        let v = |p: &str| out.iter().find(|(k, _)| k == p).and_then(|(_, v)| v.as_str().map(str::to_string));
        assert_eq!(v("slot.position").as_deref(), Some("-40,-40"), "offsets go inward from the bottom-right");
    }

    #[test]
    fn edit_widget_fetches_the_tree_first() {
        struct FakeBridge;
        impl Bridge for FakeBridge {
            fn request(&self, method: &str, _params: Value, _timeout_ms: u64) -> Result<Value, String> {
                match method {
                    "widget" => Ok(Value::Obj(vec![("root".into(), Value::Obj(vec![
                        ("name".into(), Value::text("Root")),
                        ("class".into(), Value::text("CanvasPanel")),
                        ("children".into(), Value::Arr(vec![Value::Obj(vec![
                            ("name".into(), Value::text("Title")),
                            ("class".into(), Value::text("TextBlock")),
                        ])])),
                    ]))])),
                    "widget_apply" => Ok(Value::Obj(vec![("results".into(), Value::Arr(vec![])), ("failed".into(), Value::number(0.0))])),
                    "compile" => Ok(Value::Obj(vec![("ok".into(), Value::Bool(true)), ("messages".into(), Value::Arr(vec![]))])),
                    _ => Err("unexpected".into()),
                }
            }
        }
        let seen = std::cell::RefCell::new(String::new());
        let result = edit_widget(&FakeBridge, "BP_Widget.uasset", "make the title red", None, &|messages| {
            seen.borrow_mut().push_str(&messages[1].1);
            Ok(r#"{"ops":[{"op":"style","widget":"Title","text":"HI"}],"note":"done"}"#.to_string())
        }).unwrap();
        assert!(seen.borrow().contains("Title: TextBlock"), "prompt should carry the fetched tree");
        assert!(result.applied);
        assert_eq!(result.note, "done");
        assert!(result.ops.iter().any(|op| op_str(op, "property").as_deref() == Some("Text")), "style should expand with the tree's class");
    }

    #[test]
    fn parse_ops_reads_the_answer() {
        let (ops, note) = parse_ops("```json\n{\"ops\":[{\"op\":\"set\",\"widget\":\"A\",\"property\":\"Text\",\"value\":\"Hi\"}],\"note\":\"done\"}\n```").unwrap();
        assert_eq!(ops.len(), 1);
        assert_eq!(note, "done");
        assert!(parse_ops("no json here").is_err());
    }
}
