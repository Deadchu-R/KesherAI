//! Ordered results from the TypeScript design assistant and status tools.

use kesher_base::json::Value;
use kesher_core::design_assistant::*;
use std::{cmp::Ordering, sync::atomic::AtomicBool};

const FIXTURE: &str = include_str!("fixtures/design_assistant.jsonl");

fn object(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(key, value)| ((*key).into(), value.clone())).collect())
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap()
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().unwrap()
}

fn items(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected array") };
    items
}

fn strings(value: &Value) -> Vec<String> {
    items(value).iter().map(|value| value.as_str().unwrap().into()).collect()
}

fn pages(value: &Value) -> Vec<MenuPage> {
    items(value).iter().map(|page| MenuPage {
        href: text(page, "href").into(),
        label: text(page, "label").into(),
    }).collect()
}

fn index(value: &Value) -> usize {
    value.as_f64().unwrap() as usize
}

fn tool_spec(tool: &DesignTool<'_>) -> Value {
    object(&[("risk", Value::text(tool.risk)), ("spec", tool.spec.clone())])
}

#[derive(Default)]
struct Menu {
    pins: Option<Vec<String>>,
    shortcuts: Vec<Value>,
}

impl Menu {
    fn pins_json(&self) -> Value {
        self.pins.as_ref().map_or(Value::Null, |pins| Value::Arr(pins.iter().map(Value::text).collect()))
    }
}

impl MenuStore for Menu {
    fn pins(&self) -> Option<Vec<String>> { self.pins.clone() }
    fn set_pins(&mut self, pins: Vec<String>) -> Result<(), String> {
        self.pins = Some(pins);
        Ok(())
    }
    fn shortcuts(&self) -> Vec<Value> { self.shortcuts.clone() }
    fn set_shortcuts(&mut self, shortcuts: Vec<Value>) -> Result<(), String> {
        self.shortcuts = shortcuts;
        Ok(())
    }
}

struct ShortcutServices;

impl ShortcutHost for ShortcutServices {
    fn is_http_url(&self, href: &str) -> bool {
        href == "https://sample.invalid"
    }
    fn site_icon(&mut self, _: &str) -> Result<Option<String>, String> {
        panic!("this fixture never fetches an icon")
    }
    fn uuid(&mut self) -> String { "generated".into() }
}

struct Canvas<'a>(&'a Value);
impl CanvasStore for Canvas<'_> {
    fn list(&self) -> Result<Value, String> { Ok(self.0.clone()) }
}

struct Publish<'a>(&'a Value);
impl PublishStore for Publish<'_> {
    fn publish_status(&self) -> Result<Value, String> {
        Ok(field(self.0, "status").clone())
    }
    fn retry_drive(&self) -> Result<(Value, Value), String> {
        if text(self.0, "mode") == "refused" {
            Err(text(self.0, "refusal").into())
        } else {
            Ok((field(self.0, "run").clone(), field(self.0, "view").clone()))
        }
    }
}

fn menu_case(input: &Value) -> Value {
    let mut menu = Menu {
        pins: input.get("pins").filter(|pins| **pins != Value::Null).map(strings),
        shortcuts: items(field(input, "initial")).to_vec(),
    };
    let result = menu_tool(&mut menu, &pages(field(input, "pages")), &strings(field(input, "fallback")), &mut ShortcutServices)
        .run(field(input, "args"))
        .unwrap_or_else(|message| object(&[("thrown", Value::text(message))]));
    object(&[("result", result), ("pins", menu.pins_json()), ("shortcuts", Value::Arr(menu.shortcuts.clone()))])
}

struct Session<'a> {
    input: &'a Value,
    step: usize,
    prompt: String,
}

impl DesignerSession for Session<'_> {
    fn send(&mut self, config: DesignerConfig<'_>, request: &str, tools: &[DesignTool<'_>]) {
        assert_eq!(config.id, "design-generated");
        assert_eq!(config.model_id, "m");
        assert_eq!(config.mode, "auto");
        assert_eq!(config.max_steps, 6);
        let context = self.input.get("contextTokens").map_or(12_000, |v| index(v) as u32);
        assert_eq!(config.context_tokens, context);
        assert_eq!(request, self.input.get("text").and_then(Value::as_str).unwrap_or(""));
        if self.input.get("pages").is_some() {
            assert_eq!(tools.len(), 1);
            assert_eq!(text(&tools[0].spec, "name"), "change_menu");
        }
        self.prompt = config.system_prompt;
    }
    fn next_event(&mut self, _: &AtomicBool, tools: &mut [DesignTool<'_>]) -> Option<DesignerEvent> {
        let step = self.step;
        self.step += 1;
        let Some(answer) = self.input.get("answer").and_then(Value::as_str) else {
            return Some(DesignerEvent::Idle);
        };
        let call = field(self.input, "hebrew") == &Value::Bool(false);
        Some(match (step, call) {
            (0, true) => {
                tools[0].run(field(self.input, "args")).unwrap();
                DesignerEvent::ToolCall("change_menu".into())
            }
            (1, true) | (0, false) => DesignerEvent::Assistant(answer.into()),
            _ => DesignerEvent::Idle,
        })
    }
    fn answer(&mut self, _: &str, _: &str) { panic!("unexpected question") }
    fn deny(&mut self, _: &str, _: &str) { panic!("unexpected approval request") }
}

fn designer(input: &Value, prompt_only: bool) -> Value {
    let mut session = Session { input, step: 0, prompt: String::new() };
    let mut menu = Menu { shortcuts: input.get("initial").map_or_else(Vec::new, |v| items(v).to_vec()), ..Menu::default() };
    let pages = input.get("pages").map_or_else(Vec::new, pages);
    let mut host = ShortcutServices;
    let mut tools = vec![menu_tool(&mut menu, &pages, &[], &mut host)];
    let result = run_designer(DesignerOptions {
        text: input.get("text").and_then(Value::as_str).unwrap_or(""),
        model_id: "m",
        state: text(input, "state"),
        hebrew: field(input, "hebrew") == &Value::Bool(true),
        context_tokens: input.get("contextTokens").map(|v| index(v) as u32),
        stop: &AtomicBool::new(false),
    }, &mut tools, &mut session, || "generated".into());
    drop(tools);
    if prompt_only {
        Value::text(session.prompt)
    } else {
        object(&[("result", result), ("pins", menu.pins_json())])
    }
}

fn compare_fixture_names(a: &str, b: &str) -> Ordering {
    a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| b.cmp(a))
}

#[test]
fn design_assistant_matches_typescript() {
    assert!(!FIXTURE.is_empty());
    for (line_number, line) in FIXTURE.lines().enumerate() {
        assert!(line.encode_utf16().count() <= 2000);
        let case = Value::parse(line).expect("fixture json");
        let input = field(&case, "input");
        let name = text(&case, "fn");
        let actual = match name {
            "canvas_kind" => Value::text(DESIGN_CANVAS_KIND),
            "publish_kind" => Value::text(DESIGN_PUBLISH_KIND),
            "canvas_text" => Value::text(design_canvas_text(input, &compare_fixture_names)),
            "drive_text" => Value::text(drive_text(input)),
            "publish_text" => Value::text(design_publish_text(input)),
            "canvas_spec" => tool_spec(&design_canvas_tools(|| None, || 0.0, compare_fixture_names)[0]),
            "canvas_tool" => {
                let store = Canvas(field(input, "list"));
                let ready = field(input, "ready") == &Value::Bool(true);
                let mut tools = design_canvas_tools(|| ready.then_some(&store as &dyn CanvasStore), || field(input, "at").as_f64().unwrap(), compare_fixture_names);
                tools[0].run(&Value::Null).unwrap()
            }
            "publish_spec" => tool_spec(&design_publish_tools(|| None, || 0.0)[index(input)]),
            "publish_tool" => {
                let store = Publish(input);
                let get_store = || (text(input, "mode") != "missing").then_some(&store as &dyn PublishStore);
                let mut tools = design_publish_tools(get_store, || field(input, "at").as_f64().unwrap());
                tools[index(field(input, "index"))].run(&Value::Null).unwrap()
            }
            "menu_spec" => tool_spec(&menu_tool(&mut Menu::default(), &pages(input), &[], &mut ShortcutServices)),
            "menu_tool" => menu_case(input),
            "designer" | "designer_prompt" => designer(input, name == "designer_prompt"),
            _ => panic!("unknown case {name}"),
        };
        assert_eq!(actual.write(), field(&case, "out").write(), "{name}, fixture line {}", line_number + 1);
    }
}
