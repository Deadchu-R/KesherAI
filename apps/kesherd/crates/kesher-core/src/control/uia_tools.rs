//! The tools over the UI Automation worker (`computer-uia-tools.ts`): windows, a window's controls, acting on a control,
//! waiting, holding keys, the other mouse actions and the clipboard. Each runs behind the gates of [`super::actions`].

use super::actions::{number_of, number_or, obj, output, rect_of, round, say, shown, str_value, text_of, Computer, Extra};
use crate::computer_safety::{app_content, is_nav_key, keys_to_vk, uia_verdict, Action, Element, Target, Verdict, CLIPBOARD_ASK_READ, CLIPBOARD_ASK_WRITE};
use crate::js_coerce;
use crate::websocket::base64;
use kesher_base::js;
use kesher_base::json::Value;

/// `${object.key}` with another word when it is missing or null.
fn or(v: &Value, key: &str, other: &str) -> String {
    match v.get(key) {
        None | Some(Value::Null) => other.to_string(),
        Some(v) => js_coerce::string(v),
    }
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(v @ Value::Num(_)) => js_coerce::number(v) != 0.0,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn describe_node(n: &Value) -> String {
    let kind = text_of(n, "type");
    let kind = if kind.is_empty() { "element".to_string() } else { kind.to_lowercase() };
    let name = text_of(n, "name");
    if name.is_empty() {
        kind
    } else {
        format!("{kind} \"{}\"", js::head(&name, 80))
    }
}

fn describe_window(w: &Value) -> String {
    let (app, title) = (text_of(w, "app"), text_of(w, "title"));
    let app = if app.is_empty() { "an app".to_string() } else { app };
    if title.is_empty() {
        app
    } else {
        format!("{app} (\"{}\")", js::head(&title, 80))
    }
}

/// One control's line; `at` maps a desktop point into the last picture. A password field's value is never shown.
fn node_line(n: &Value, depth: f64, at: impl Fn(f64, f64) -> Option<(f64, f64)>) -> String {
    let name = text_of(n, "name");
    let named = if name.is_empty() { String::new() } else { format!(" \"{name}\"") };
    let mut bits = vec![format!("{} {}{named}", text_of(n, "ref"), text_of(n, "type"))];
    let password = truthy(n.get("password"));
    if truthy(n.get("id")) {
        bits.push(format!("id={}", text_of(n, "id")));
    }
    if password {
        bits.push("(password field)".into());
    } else if n.get("value").is_some_and(|v| v.as_str() != Some("")) {
        bits.push(format!("value=\"{}\"", shown(n, "value")));
    }
    if truthy(n.get("toggle")) {
        bits.push(format!("toggle={}", text_of(n, "toggle")));
    }
    if truthy(n.get("expand")) && text_of(n, "expand") != "LeafNode" {
        bits.push(format!("expand={}", text_of(n, "expand")));
    }
    if truthy(n.get("selected")) {
        bits.push("selected".into());
    }
    if n.get("enabled") == Some(&Value::Bool(false)) {
        bits.push("disabled".into());
    }
    if truthy(n.get("offscreen")) {
        bits.push("hidden".into());
    }
    let acts: Vec<&str> = list(n, "patterns")
        .iter()
        .filter_map(|p| match p.as_str()? {
            "Invoke" => Some("invoke"),
            "Toggle" => Some("toggle"),
            "SelectionItem" => Some("select"),
            "ExpandCollapse" => Some("expand/collapse"),
            "Value" if !truthy(n.get("readonly")) && !password => Some("set_value"),
            _ => None,
        })
        .collect();
    if !acts.is_empty() {
        bits.push(format!("[{}]", acts.join(", ")));
    }
    if let Some((x, y)) = rect_of(n).and_then(|r| at(r.x + r.width / 2.0, r.y + r.height / 2.0)) {
        bits.push(format!("@{},{}", say(round(x)), say(round(y))));
    }
    format!("{}{}", "  ".repeat(depth.clamp(0.0, 15.0) as usize), bits.join(" "))
}

/// The verdict on an action on a control of a window.
fn on_control(action: Action, node: &Value, window: &Value) -> Verdict {
    let (app, title, name) = (text_of(window, "app"), text_of(window, "title"), text_of(node, "name"));
    let element = Element { name: Some(&name), password: truthy(node.get("password")) };
    uia_verdict(action, &Target { app: &app, title: &title, element: Some(element), keys: None })
}

impl Computer {
    fn call(&mut self, chat: &str, op: &str, args: Vec<(&str, Value)>, timeout_ms: Option<u64>) -> Result<Value, String> {
        let mut all = vec![("scope", str_value(js::head(chat, 64)))];
        all.extend(args);
        let uia = self.uia.as_mut().ok_or_else(|| "UI Automation is not available on this computer.".to_string())?;
        uia.call(op, obj(all), timeout_ms)
    }

    fn logged(&mut self, chat: &str, action: &str, app: &str, op: &str, args: Vec<(&str, Value)>, timeout_ms: Option<u64>) -> Result<Value, String> {
        let done = self.call(chat, op, args, timeout_ms);
        self.record(chat, action, app, done.is_ok(), done.as_ref().err().cloned());
        done
    }

    /// The window may be acted on and is in an allowed app.
    fn may(&self, chat: &str, verdict: Verdict, app: &str) -> Result<(), String> {
        if let Verdict::Never(why) = verdict {
            return Err(why);
        }
        if !self.allows(chat, app) {
            let app = if app.is_empty() { "This app" } else { app };
            return Err(format!("{app} is not allowed yet: call computer_use_app for it first."));
        }
        Ok(())
    }

    fn by_ref(&self, chat: &str, input: &Value) -> Option<&(Value, Value)> {
        self.refs.get(chat)?.get(js::trim(&text_of(input, "ref")))
    }

    fn ref_of(&self, chat: &str, input: &Value) -> Result<(Value, Value), String> {
        self.by_ref(chat, input)
            .cloned()
            .ok_or_else(|| format!("Ref \"{}\" is unknown or expired: call computer_tree, then use a ref from it.", text_of(input, "ref")))
    }

    fn window_of(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        let handle = number_of(input, "window");
        if !(handle.fract() == 0.0 && handle > 0.0 && handle <= 9_007_199_254_740_991.0) {
            return Err("Give the window's number from computer_windows.".into());
        }
        let all = self.call(chat, "windows", Vec::new(), None)?;
        list(&all, "windows")
            .iter()
            .find(|w| number_of(w, "handle") == handle)
            .cloned()
            .ok_or_else(|| format!("There is no window {} now: call computer_windows again.", say(handle)))
    }

    pub(super) fn uia_ask_first(&self, chat: &str, tool: &str, input: &Value) -> Option<String> {
        self.uia.as_ref()?;
        let verdict = match tool {
            "computer_invoke" | "computer_set_value" => {
                let action = if tool == "computer_invoke" { Action::Invoke } else { Action::SetValue };
                let (node, window) = self.by_ref(chat, input)?;
                on_control(action, node, window)
            }
            "computer_hold_key" => {
                let fg = self.front.get(chat);
                let keys = text_of(input, "keys");
                let target = Target { app: fg.map_or("", |f| &f.app), title: fg.map_or("", |f| &f.title), element: None, keys: Some(&keys) };
                uia_verdict(Action::Key, &target)
            }
            "computer_clipboard_read" => return Some(CLIPBOARD_ASK_READ.into()),
            "computer_clipboard_write" => return Some(CLIPBOARD_ASK_WRITE.into()),
            _ => return None,
        };
        match verdict {
            Verdict::Ask(why) => Some(why),
            _ => None,
        }
    }

    pub(super) fn uia_preview(&self, chat: &str, tool: &str, input: &Value) -> Option<Result<String, String>> {
        self.uia.as_ref()?;
        let cut = |text: &str, max: usize| format!("{}{}", js::head(text, max), if js::len(text) > max { "…" } else { "" });
        Some(match tool {
            "computer_invoke" => self.ref_of(chat, input).map(|(n, w)| {
                format!("{} {} (ref {}) in {}.", or(input, "action", "invoke"), describe_node(&n), text_of(&n, "ref"), describe_window(&w))
            }),
            "computer_set_value" => self.ref_of(chat, input).map(|(n, w)| {
                format!("Set {} (ref {}) in {} to:\n{}", describe_node(&n), text_of(&n, "ref"), describe_window(&w), cut(&text_of(input, "value"), 300))
            }),
            "computer_move_window" => Ok(format!("Move window {} to monitor {}.", shown(input, "window"), shown(input, "monitor"))),
            "computer_hold_key" => {
                let app = self.front.get(chat).map(|f| f.app.as_str()).filter(|a| !a.is_empty()).unwrap_or("the app in front");
                Ok(format!("Hold {} for {} s in {app}.", shown(input, "keys"), say(number_or(input, "seconds", 1.0))))
            }
            "computer_clipboard_read" => Ok("Read what is copied on this computer (the clipboard).".into()),
            "computer_clipboard_write" => Ok(format!("Copy this text to the clipboard (it replaces what is copied now):\n{}", cut(&text_of(input, "text"), 500))),
            _ => return None,
        })
    }

    pub(super) fn run_uia(&mut self, chat: &str, tool: &str, input: &Value) -> Result<Value, String> {
        if self.uia.is_none() {
            return Err(format!("Unknown tool \"{tool}\"."));
        }
        match tool {
            "computer_windows" => self.windows(chat),
            "computer_tree" => self.tree(chat, input),
            "computer_invoke" => self.invoke(chat, input),
            "computer_set_value" => self.set_value(chat, input),
            "computer_focus_window" => {
                self.gate(chat)?;
                let w = self.window_of(chat, input)?;
                let (app, title) = (text_of(&w, "app"), text_of(&w, "title"));
                self.may(chat, uia_verdict(Action::Focus, &Target { app: &app, title: &title, ..Target::default() }), &app)?;
                self.gate(chat)?;
                let what = format!("brought {} to the front", describe_window(&w));
                let handle = w.get("handle").cloned().unwrap_or(Value::Null);
                let out = self.logged(chat, &what, &app, "focus", vec![("window", handle)], None)?;
                let w = describe_window(&w);
                Ok(output(if truthy(out.get("front")) {
                    format!("{w} is in front.")
                } else {
                    format!("Windows did not let {w} come to the front; ask the user to click it, or use computer_open_app.")
                }))
            }
            "computer_move_window" => self.move_window(chat, input),
            "computer_wait" => self.wait(chat, input),
            "computer_hold_key" => self.hold_key(chat, input),
            "computer_cursor_position" => {
                self.gate(chat)?;
                let p = self.call(chat, "cursor", Vec::new(), None)?;
                let (x, y) = (number_of(&p, "x"), number_of(&p, "y"));
                Ok(output(match self.to_shot(chat, x, y) {
                    Some((x, y)) => format!("The pointer is at {},{} in screenshot pixels.", say(round(x)), say(round(y))),
                    None => format!("The pointer is at {},{} on the desktop; take a screenshot to map it.", say(x), say(y)),
                }))
            }
            "computer_mouse" => self.mouse(chat, input),
            "computer_clipboard_read" => {
                self.gate(chat)?;
                let r = self.logged(chat, "read the clipboard", "", "clipboardGet", Vec::new(), None)?;
                let text = text_of(&r, "text");
                let body = if text.is_empty() {
                    "(empty)".to_string()
                } else if js::len(&text) > 20_000 {
                    format!("{}\n… ({} more characters)", js::head(&text, 20_000), js::len(&text) - 20_000)
                } else {
                    text
                };
                Ok(output(app_content("clipboard", &body)))
            }
            "computer_clipboard_write" => {
                self.gate(chat)?;
                let text = text_of(input, "text");
                if text.is_empty() {
                    return Err("Give the text.".into());
                }
                let length = js::len(&text);
                if length > 100_000 {
                    return Err("The text is longer than 100,000 characters.".into());
                }
                self.logged(chat, &format!("copied {length} characters to the clipboard"), "", "clipboardSet", vec![("text", str_value(text))], None)?;
                Ok(output(format!("Copied {length} characters to the clipboard.")))
            }
            _ => Err(format!("Unknown tool \"{tool}\".")),
        }
    }

    fn windows(&mut self, chat: &str) -> Result<Value, String> {
        self.gate(chat)?;
        let all = self.call(chat, "windows", Vec::new(), None)?;
        let lines: Vec<String> = list(&all, "windows")
            .iter()
            .map(|w| {
                let front = if truthy(w.get("front")) { " (in front)" } else { "" };
                let small = if truthy(w.get("minimized")) { " (minimized)" } else { "" };
                format!("{} {} \"{}\" monitor {}{front}{small}", shown(w, "handle"), text_of(w, "app"), text_of(w, "title"), or(w, "monitor", "?"))
            })
            .collect();
        let monitors: Vec<String> = list(&all, "monitors")
            .iter()
            .map(|m| {
                let b = list(m, "bounds");
                let n = |i: usize| b.get(i).map_or_else(|| "undefined".to_string(), js_coerce::string);
                let main = if truthy(m.get("primary")) { " (main)" } else { "" };
                format!("Monitor {}{main}: {}×{} at {},{}", shown(m, "index"), n(2), n(3), n(0), n(1))
            })
            .collect();
        self.record(chat, "listed windows", "", true, None);
        let windows = if lines.is_empty() { "(none)".to_string() } else { lines.join("\n") };
        Ok(output(app_content("window list", &format!("{}\n\nWindows:\n{windows}", monitors.join("\n")))))
    }

    fn tree(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        self.gate(chat)?;
        let depth = number_or(input, "depth", 8.0).clamp(1.0, 15.0);
        let max = number_or(input, "max", 200.0).clamp(10.0, 400.0);
        let mut args = Vec::new();
        if input.get("window").is_some() {
            args.push(("window", Value::number(number_of(input, "window"))));
        }
        args.extend([("depth", Value::number(depth)), ("max", Value::number(max))]);
        let r = self.call(chat, "tree", args, Some(25_000))?;
        let window = r.get("window").cloned().ok_or_else(|| "The window could not be read.".to_string())?;
        let (app, title) = (text_of(&window, "app"), text_of(&window, "title"));
        self.may(chat, uia_verdict(Action::Read, &Target { app: &app, title: &title, ..Target::default() }), &app)?;
        let mut nodes: Vec<Value> = list(&r, "nodes").to_vec();
        let refs = self.refs.entry(chat.to_string()).or_default();
        refs.clear();
        for n in &mut nodes {
            if truthy(n.get("password")) {
                if let Value::Obj(fields) = n {
                    fields.retain(|(k, _)| k != "value");
                }
            }
            refs.insert(text_of(n, "ref"), (n.clone(), window.clone()));
        }
        let front = if truthy(window.get("front")) { ", in front" } else { "" };
        let more = if truthy(r.get("truncated")) { " (cut: ask for a deeper part with a smaller window, or more max)" } else { "" };
        let head = format!(
            "Window {} {} on monitor {}{front}. {} controls{more}:",
            shown(&window, "handle"),
            describe_window(&window),
            or(&window, "monitor", "?"),
            nodes.len()
        );
        let body: Vec<String> = nodes.iter().map(|n| node_line(n, number_of(n, "depth"), |x, y| self.to_shot(chat, x, y))).collect();
        self.record(chat, format!("read the controls of {}", describe_window(&window)), &app, true, None);
        let mut picture = None;
        if input.get("picture") == Some(&Value::Bool(true)) && self.screen.has(Extra::Zoom) {
            if let Some(r) = rect_of(&window).filter(|r| r.width > 8.0 && r.height > 8.0) {
                picture = self.screen.zoom(r.x, r.y, r.width, r.height, 1280.0).ok();
            }
        }
        let mut out = vec![("output", str_value(app_content(&describe_window(&window), &format!("{head}\n{}", body.join("\n")))))];
        if let Some((png, _, _)) = picture {
            out.push(("images", Value::Arr(vec![obj(vec![("mimeType", str_value("image/png")), ("data", str_value(base64(&png)))])])));
        }
        Ok(obj(out))
    }

    fn invoke(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        self.gate(chat)?;
        let (node, window) = self.ref_of(chat, input)?;
        let action = or(input, "action", "invoke");
        if !["invoke", "toggle", "select", "expand", "collapse", "focus"].contains(&action.as_str()) {
            return Err(format!("Unknown action \"{action}\"."));
        }
        let app = text_of(&window, "app");
        self.may(chat, on_control(Action::Invoke, &node, &window), &app)?;
        let what = format!("{action} {}", describe_node(&node));
        let args = vec![("ref", node.get("ref").cloned().unwrap_or(Value::Null)), ("action", str_value(&*action))];
        let out = self.logged(chat, &what, &app, "act", args, None)?;
        let mut now = String::new();
        if let Some(new @ Value::Obj(fields)) = out.get("node") {
            let mut fields = fields.clone();
            fields.retain(|(k, _)| k != "depth");
            if let Some(depth) = node.get("depth") {
                fields.push(("depth".into(), depth.clone()));
            }
            self.refs.entry(chat.to_string()).or_default().insert(text_of(new, "ref"), (Value::Obj(fields), window.clone()));
            now = format!(" Now: {}", node_line(new, 0.0, |_, _| None));
        }
        Ok(output(format!("Done: {what} in {}.{now} Check with computer_tree or a screenshot.", describe_window(&window))))
    }

    fn set_value(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        self.gate(chat)?;
        let (node, window) = self.ref_of(chat, input)?;
        let value = text_of(input, "value");
        if js::len(&value) > 20_000 {
            return Err("The value is longer than 20,000 characters.".into());
        }
        let app = text_of(&window, "app");
        self.may(chat, on_control(Action::SetValue, &node, &window), &app)?;
        let what = format!("set {} ({} characters)", describe_node(&node), js::len(&value));
        let args = vec![("ref", node.get("ref").cloned().unwrap_or(Value::Null)), ("value", str_value(value))];
        self.logged(chat, &what, &app, "setValue", args, None)?;
        Ok(output(format!("Done: {what} in {}.", describe_window(&window))))
    }

    fn move_window(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        self.gate(chat)?;
        let w = self.window_of(chat, input)?;
        let (app, title) = (text_of(&w, "app"), text_of(&w, "title"));
        self.may(chat, uia_verdict(Action::Move, &Target { app: &app, title: &title, ..Target::default() }), &app)?;
        let monitor = number_of(input, "monitor").trunc();
        if !(1.0..=16.0).contains(&monitor) {
            return Err("Give the monitor's number (1, 2…).".into());
        }
        let mut args = vec![("window", w.get("handle").cloned().unwrap_or(Value::Null)), ("monitor", Value::number(monitor))];
        for key in ["x", "y", "width", "height"] {
            let n = number_of(input, key);
            if n.is_finite() {
                args.push((key, Value::number(n.trunc())));
            }
        }
        self.gate(chat)?;
        let what = format!("moved {} to monitor {}", describe_window(&w), say(monitor));
        let out = self.logged(chat, &what, &app, "move", args, None)?;
        let rect = list(&out, "rect");
        let n = |i: usize| rect.get(i).map_or_else(|| "undefined".to_string(), js_coerce::string);
        Ok(output(format!(
            "{} is on monitor {} at {},{}, {}×{}. Take a new screenshot before clicking.",
            describe_window(&w),
            shown(&out, "monitor"),
            n(0),
            n(1),
            n(2),
            n(3)
        )))
    }

    fn wait(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        self.gate(chat)?;
        let (name, title) = (text_of(input, "name"), text_of(input, "window_title"));
        let (name, title) = (js::trim(&name), js::trim(&title));
        if name.is_empty() && title.is_empty() {
            let s = number_or(input, "seconds", 1.0).clamp(0.1, 10.0);
            self.clock.sleep((s * 1000.0) as u64);
            self.gate(chat)?;
            return Ok(output(format!("Waited {} s.", say(s))));
        }
        let timeout = number_or(input, "timeout", 10.0).clamp(0.5, 30.0) * 1000.0;
        let gone = input.get("gone") == Some(&Value::Bool(true));
        let mut args = Vec::new();
        if title.is_empty() {
            args.push(("name", str_value(name)));
            if truthy(input.get("type")) {
                args.push(("type", str_value(text_of(input, "type"))));
            }
        } else {
            args.push(("windowTitle", str_value(title)));
        }
        if input.get("window").is_some() {
            args.push(("window", Value::number(number_of(input, "window"))));
        }
        args.extend([("gone", Value::Bool(gone)), ("timeoutMs", Value::number(timeout))]);
        let r = self.call(chat, "wait", args, Some(timeout as u64 + 5000))?;
        let what = if title.is_empty() { format!("\"{name}\"") } else { format!("window \"{title}\"") };
        let met = truthy(r.get("met"));
        let went = truthy(input.get("gone"));
        let found_in = r.get("window").map(|w| text_of(w, "app")).unwrap_or_default();
        let note = format!("waited for {what}{}: {}", if went { " to go" } else { "" }, if met { "yes" } else { "timed out" });
        self.record(chat, note, &found_in, true, None);
        if !met {
            let state = if went { "is still there" } else { "did not appear" };
            return Ok(output(format!("Not met within {} s: {what} {state}.", say(timeout / 1000.0))));
        }
        let (Some(node @ Value::Obj(_)), Some(window @ Value::Obj(_))) = (r.get("node"), r.get("window")) else {
            return Ok(output(format!("Done: {what} is gone.")));
        };
        let (app, title) = (text_of(window, "app"), text_of(window, "title"));
        if matches!(uia_verdict(Action::Read, &Target { app: &app, title: &title, ..Target::default() }), Verdict::Never(_)) {
            return Ok(output(format!("{what} appeared, in a window KesherAI never reads.")));
        }
        if !self.allows(chat, &app) {
            return Ok(output(format!("{what} appeared in {}, which is not allowed yet (computer_use_app).", describe_window(window))));
        }
        self.refs.entry(chat.to_string()).or_default().insert(text_of(node, "ref"), (node.clone(), window.clone()));
        let mut node = node.clone();
        if truthy(node.get("password")) {
            if let Value::Obj(fields) = &mut node {
                fields.retain(|(k, _)| k != "value");
            }
        }
        let line = node_line(&node, 0.0, |x, y| self.to_shot(chat, x, y));
        let text = format!("Appeared: {line} in window {} {}.", shown(window, "handle"), describe_window(window));
        Ok(output(app_content(&describe_window(window), &text)))
    }

    fn hold_key(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        let asked = text_of(input, "keys");
        let keys = js::trim(&asked);
        let vks = keys_to_vk(keys)?;
        let ms = round(number_or(input, "seconds", 1.0).clamp(0.05, 10.0) * 1000.0);
        let typing = !keys.split('+').all(|k| is_nav_key(js::trim(k)));
        let fg = self.check(chat, typing)?;
        if let Verdict::Never(why) = uia_verdict(Action::Key, &Target { app: &fg.app, title: &fg.title, element: None, keys: Some(keys) }) {
            return Err(why);
        }
        let vks = vks
            .iter()
            .map(|k| {
                let mut key = vec![("vk", Value::number(f64::from(k.vk)))];
                if k.ext {
                    key.push(("ext", Value::Bool(true)));
                }
                obj(key)
            })
            .collect();
        let seconds = say(ms / 1000.0);
        let args = vec![("keys", Value::Arr(vks)), ("ms", Value::number(ms))];
        self.logged(chat, &format!("held {keys} for {seconds} s"), &fg.app, "holdKey", args, Some(ms as u64 + 5000))?;
        Ok(output(format!("Held {keys} for {seconds} s in {}.", fg.app)))
    }

    fn mouse(&mut self, chat: &str, input: &Value) -> Result<Value, String> {
        let action = text_of(input, "action");
        let kind = match action.as_str() {
            "middle_click" => "middle",
            "triple_click" => "triple",
            "down" => "down",
            "up" => "up",
            _ => return Err(format!("Unknown mouse action \"{action}\".")),
        };
        let (x, y) = self.to_screen(chat, input, "x", "y")?;
        let fg = self.check(chat, kind == "down" || kind == "up")?;
        if let Verdict::Never(why) = uia_verdict(Action::Mouse, &Target { app: &fg.app, title: &fg.title, ..Target::default() }) {
            return Err(why);
        }
        let what = format!("{} at {},{}", action.replacen('_', " ", 1), shown(input, "x"), shown(input, "y"));
        let args = vec![("kind", str_value(kind)), ("x", Value::number(round(x))), ("y", Value::number(round(y)))];
        self.logged(chat, &what, &fg.app, "mouse", args, None)?;
        Ok(output(format!("Done: {what} in {}. Take a screenshot to see the result.", fg.app)))
    }
}
