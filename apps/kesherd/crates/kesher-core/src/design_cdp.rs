//! The design doc's boards rendered with the app's own Chromium over CDP (SD5.6), as a library: the same selectors,
//! scripts, commands and texts as packages/core/src/design-cdp.ts, which stays the one in use: change both together.
//! Nothing calls it yet. The tab, the clock, the network and the browser pane are behind small traits.
//! `tests/design_cdp.rs` replays a fixture that the TypeScript writes (packages/core/src/design-cdp.identity.test.ts).

use kesher_base::js;
use kesher_base::json::Value;

use crate::js_coerce;
use crate::websocket::base64;

/// Page-side finder: `(alternatives) => Element | null`. Alternatives are merged in document order.
pub const FIND_JS: &str = r##"(alts) => {
  const norm = (s) => String(s).replace(/\s+/g, " ").trim().toLowerCase();
  const shown = (e) => { const r = e.getBoundingClientRect(); const st = e.ownerDocument.defaultView.getComputedStyle(e); return r.width > 0 && r.height > 0 && st.visibility !== "hidden"; };
  const run = (parts) => {
    let roots = [document];
    for (const p of parts) {
      if (p.kind === "frame") roots = roots.map((e) => e.contentDocument).filter(Boolean);
      else if (p.kind === "nth") { const i = p.n < 0 ? roots.length + p.n : p.n; roots = roots[i] ? [roots[i]] : []; }
      else {
        const found = [];
        for (const r of roots) {
          if (p.kind === "css") {
            // :has-text("x") -> a mark on the elements before it that contain x (case-insensitive), then a plain query.
            let css = p.css; const marked = []; let n = 0;
            for (let m; (m = /:has-text\(("[^"]*"|'[^']*')\)/.exec(css)); n++) {
              const text = m[1].slice(1, -1); const attr = "data-kq" + n;
              for (const e of r.querySelectorAll(css.slice(0, m.index) || "*")) if (norm(e.textContent).includes(norm(text))) { e.setAttribute(attr, ""); marked.push([e, attr]); }
              css = css.slice(0, m.index) + "[" + attr + "]" + css.slice(m.index + m[0].length);
            }
            try { for (const e of r.querySelectorAll(css)) if (!p.visible || shown(e)) found.push(e); }
            finally { for (const [e, attr] of marked) e.removeAttribute(attr); }
          } else {
            const want = norm(p.text);
            const hit = (e) => (p.exact ? norm(e.textContent) === want : norm(e.textContent).includes(want));
            for (const e of r.querySelectorAll("*")) if (hit(e) && ![...e.children].some(hit)) found.push(e);
          }
        }
        roots = [...new Set(found)];
      }
    }
    return roots;
  };
  const all = [...new Set(alts.flatMap(run))].filter((e) => e.nodeType === 1);
  all.sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & 4 ? -1 : 1));
  return all[0] || null;
}"##;

/// Page-side: the element's centre in the top page's pixels (frames' offsets added), after scrolling it into view.
const CENTRE: &str = r##"el.scrollIntoView({ block: "nearest", inline: "nearest" });
  const r = el.getBoundingClientRect(); let x = r.left + r.width / 2, y = r.top + r.height / 2;
  for (let w = el.ownerDocument.defaultView; w && w.frameElement; w = w.parent) { const f = w.frameElement.getBoundingClientRect(); x += f.left; y += f.top; }
  return { x, y, w: r.width, h: r.height };"##;

const STILL_STYLE: &str = r##"*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; scroll-behavior: auto !important; }"##;

const SOCKET_1: &str = r##"(() => {
  const Real = window.WebSocket; const re = new RegExp("##;
const SOCKET_2: &str = r##", "##;
const SOCKET_3: &str = r##"); const msgs = "##;
const SOCKET_4: &str = r##";
  class Fake extends EventTarget {
    constructor(url) { super(); this.url = String(url); this.readyState = 0; this.binaryType = "blob"; this.protocol = ""; this.extensions = ""; this.bufferedAmount = 0;
      setTimeout(() => { this.readyState = 1; this._e(new Event("open")); for (const m of msgs) { let d = m; if (typeof m !== "string") { const b = Uint8Array.from(atob(m.b64), (c) => c.charCodeAt(0)); d = this.binaryType === "blob" ? new Blob([b]) : b.buffer; } this._e(new MessageEvent("message", { data: d })); } }, 0); }
    _e(ev) { const h = this["on" + ev.type]; if (typeof h === "function") h.call(this, ev); this.dispatchEvent(ev); }
    send() {} close() { this.readyState = 3; this._e(new Event("close")); }
  }
  window.WebSocket = new Proxy(Real, { construct(t, a, nt) { return re.test(String(a[0])) ? new Fake(a[0]) : Reflect.construct(t, a, nt); } });
})()"##;

const FILL_1: &str = r##"el.focus(); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const set = Object.getOwnPropertyDescriptor(proto, "value")?.set; if (set) set.call(el, "##;
const FILL_2: &str = r##"); else el.value = "##;
const FILL_3: &str = r##";
      el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true;"##;

/// Page-side: the element's box in page pixels, for its picture.
const BOX: &str = r##"el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };"##;

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

fn num(x: f64) -> Value {
    Value::number(x)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// An object without the members that are `undefined`.
fn defined(members: Vec<(&str, Option<Value>)>) -> Value {
    object(members.into_iter().filter_map(|(k, v)| Some((k, v?))).collect())
}

/// `o[key]` when it is neither `undefined` nor `null` (what `??` keeps).
fn given<'a>(o: &'a Value, key: &str) -> Option<&'a Value> {
    o.get(key).filter(|v| **v != Value::Null)
}

/// JavaScript's "truthy".
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => v.as_f64().is_some_and(|x| x != 0.0),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// A number inside a template string.
fn js_number(x: f64) -> String {
    if x.is_nan() {
        "NaN".into()
    } else if x.is_infinite() {
        if x > 0.0 { "Infinity".into() } else { "-Infinity".into() }
    } else {
        Value::number(x).write()
    }
}

/// `Buffer.from(text, "base64")`: other characters are passed over, and `=` ends the text.
fn from_base64(data: &str) -> Vec<u8> {
    let (mut out, mut bits, mut have) = (Vec::new(), 0u32, 0u32);
    for b in data.bytes().take_while(|b| *b != b'=') {
        let digit = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        bits = (bits << 6 | u32::from(digit)) & 0xffff;
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
        }
    }
    out
}

/// One step of a Playwright selector (`a >> nth=1 >> b`), as the page-side finder reads it.
#[derive(Debug, Clone, PartialEq)]
pub enum SelectorPart {
    /// A css compound chain, maybe filtered to what shows.
    Css {
        /// The css, `:has-text` still in it.
        css: String,
        /// Whether `:visible` ended it.
        visible: bool,
    },
    /// `text=...`.
    Text {
        /// The wanted text.
        text: String,
        /// Whether it was quoted.
        exact: bool,
    },
    /// `nth=N`.
    Nth(f64),
    /// `internal:control=enter-frame`.
    Frame,
}

impl SelectorPart {
    /// The part as the TypeScript's object.
    pub fn to_value(&self) -> Value {
        match self {
            SelectorPart::Css { css, visible } => object(vec![("kind", text("css")), ("css", text(css)), ("visible", Value::Bool(*visible))]),
            SelectorPart::Text { text: t, exact } => object(vec![("kind", text("text")), ("text", text(t)), ("exact", Value::Bool(*exact))]),
            SelectorPart::Nth(n) => object(vec![("kind", text("nth")), ("n", num(*n))]),
            SelectorPart::Frame => object(vec![("kind", text("frame"))]),
        }
    }
}

/// Splits at top-level separators (not inside quotes, brackets or parentheses).
fn top_level(s: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let (mut depth, mut quote, mut cur) = (0i64, None, String::new());
    for c in s.chars() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
        } else if c == '"' || c == '\'' {
            quote = Some(c);
        } else if c == '(' || c == '[' {
            depth += 1;
        } else if c == ')' || c == ']' {
            depth -= 1;
        } else if c == sep && depth == 0 {
            out.push(std::mem::take(&mut cur));
            continue;
        }
        cur.push(c);
    }
    out.push(cur);
    out
}

/// `s.split(/\s>>\s/)`.
fn steps(s: &str) -> Vec<String> {
    let chars: Vec<char> = s.chars().collect();
    let (mut out, mut from, mut at) = (Vec::new(), 0, 0);
    while at + 3 < chars.len() {
        if js::js_space(chars[at]) && chars[at + 1] == '>' && chars[at + 2] == '>' && js::js_space(chars[at + 3]) {
            out.push(chars[from..at].iter().collect());
            at += 4;
            from = at;
        } else {
            at += 1;
        }
    }
    out.push(chars[from..].iter().collect());
    out
}

/// The quoted or bare argument of `text=...`.
fn unquote(v: &str) -> SelectorPart {
    let t = js::trim(v);
    let quoted = ['"', '\''].into_iter().find_map(|q| t.strip_prefix(q)?.strip_suffix(q));
    SelectorPart::Text { text: quoted.unwrap_or(t).to_string(), exact: quoted.is_some() }
}

/// The number of `/^nth=(-?\d+)$/`.
fn nth(p: &str) -> Option<f64> {
    let n = p.strip_prefix("nth=")?;
    let digits = n.strip_prefix('-').unwrap_or(n);
    (!digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())).then(|| n.parse().ok())?
}

/// Reads a Playwright selector the way design scenarios write it: the alternatives of a comma list, each a chain of
/// parts.
///
/// # Errors
/// For `:visible` in the middle of a compound: the TypeScript's text, which names the selector.
pub fn parse_selector(selector: &str) -> Result<Vec<Vec<SelectorPart>>, String> {
    let part = |raw: String| {
        let p = js::trim(&raw);
        if p == "internal:control=enter-frame" {
            return Ok(SelectorPart::Frame);
        }
        if let Some(n) = nth(p) {
            return Ok(SelectorPart::Nth(n));
        }
        if let Some(v) = p.strip_prefix("text=") {
            return Ok(unquote(v));
        }
        let css = p.strip_suffix(":visible");
        let visible = css.is_some();
        let css = css.unwrap_or(p);
        if css.contains(":visible") {
            return Err(format!("Selector not supported by the app's own renderer: {selector}"));
        }
        Ok(SelectorPart::Css { css: if css.is_empty() { "*".into() } else { css.into() }, visible })
    };
    top_level(selector, ',').into_iter().map(|alt| steps(&alt).into_iter().map(part).collect()).collect()
}

/// A page-side expression that finds the selector's element and runs `body` (using `el`), or gives null when none.
fn probe(selector: &str, body: &str) -> Result<String, String> {
    let parts = parse_selector(selector)?;
    let alts = Value::Arr(parts.iter().map(|alt| Value::Arr(alt.iter().map(SelectorPart::to_value).collect())).collect());
    Ok(format!("(() => {{ const el = ({FIND_JS})({}); if (!el) return null; {body} }})()", alts.write()))
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Token {
    /// `**`: `.*`.
    Any,
    /// `*`: `[^/]*`.
    Segment,
    /// `?`: `.`.
    One,
    /// One UTF-16 unit.
    Unit(u16),
}

/// A Playwright URL glob (`**` crosses slashes, `*` does not, `?` is one character), matched over UTF-16 units as the
/// TypeScript's expression without flags does.
#[derive(Debug, Clone, PartialEq)]
pub struct Glob {
    source: String,
    tokens: Vec<Token>,
}

/// What `.` matches without the `s` flag.
fn dot(unit: u16) -> bool {
    !matches!(unit, 0x0a | 0x0d | 0x2028 | 0x2029)
}

/// `globToRegExp(glob)`.
pub fn glob_to_reg_exp(glob: &str) -> Glob {
    let (mut source, mut tokens) = (String::from("^"), Vec::new());
    let mut chars = glob.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' if chars.next_if_eq(&'*').is_some() => {
                // Copied: before a `/` the TypeScript ends up adding `.*` twice, and the `/` stays required.
                let times = if chars.peek() == Some(&'/') { 2 } else { 1 };
                for _ in 0..times {
                    source.push_str(".*");
                    tokens.push(Token::Any);
                }
            }
            '*' => {
                source.push_str("[^/]*");
                tokens.push(Token::Segment);
            }
            '?' => {
                source.push('.');
                tokens.push(Token::One);
            }
            _ => {
                if ".+^${}()|[]\\".contains(c) {
                    source.push('\\');
                }
                source.push(c);
                tokens.extend(c.encode_utf16(&mut [0; 2]).iter().map(|u| Token::Unit(*u)));
            }
        }
    }
    source.push('$');
    Glob { source, tokens }
}

impl Glob {
    /// The text the TypeScript makes the expression from (`.source` there writes `/` as `\/`).
    pub fn source(&self) -> &str {
        &self.source
    }

    /// Whether the whole URL matches.
    pub fn test(&self, url: &str) -> bool {
        let units: Vec<u16> = url.encode_utf16().collect();
        // `at[i]`: the tokens so far can end after `i` units.
        let mut at = vec![false; units.len() + 1];
        at[0] = true;
        for token in &self.tokens {
            let mut next = vec![false; units.len() + 1];
            for i in 0..=units.len() {
                let before = i.checked_sub(1).map(|p| units[p]);
                next[i] = match *token {
                    Token::Any => at[i] || before.is_some_and(|u| next[i - 1] && dot(u)),
                    Token::Segment => at[i] || before.is_some_and(|u| next[i - 1] && u != u16::from(b'/')),
                    Token::One => before.is_some_and(|u| at[i - 1] && dot(u)),
                    Token::Unit(want) => before.is_some_and(|u| at[i - 1] && u == want),
                };
            }
            at = next;
        }
        at[units.len()]
    }
}

/// A message a mocked socket sends.
#[derive(Debug, Clone, PartialEq)]
pub enum SocketMessage {
    /// A text frame.
    Text(String),
    /// A binary frame.
    Binary(Vec<u8>),
}

/// Page-side: replaces matching WebSocket connections with a fake that opens and sends the board's messages. `messages`
/// is the TypeScript's array: strings and `{ b64 }` objects.
pub fn fake_socket_script(source: &str, flags: &str, messages: &[Value]) -> String {
    let messages = Value::Arr(messages.to_vec()).write();
    [SOCKET_1, &text(source).write(), SOCKET_2, &text(flags).write(), SOCKET_3, &messages, SOCKET_4].concat()
}

/// Page-side: a frozen clock: `new Date()` and `Date.now()` give `ms`.
pub fn fixed_time_script(ms: f64) -> String {
    format!(
        "(() => {{ const T = {}; const R = Date; class D extends R {{ constructor(...a) {{ if (a.length) super(...a); else super(T); }} static now() {{ return T; }} }} window.Date = D; }})()",
        js_number(ms)
    )
}

/// An event that was asked for before the command that causes it.
pub trait EventWait {
    /// Waits for the event; false when `timeout_ms` passed first.
    fn wait(self: Box<Self>, timeout_ms: f64) -> bool;
}

/// A tab's CDP connection. Events that pause a request are handed to [`CdpRenderPage::event`] by whoever reads them.
pub trait Transport {
    /// Sends a command and gives its result.
    fn send(&self, method: &str, params: Value) -> Result<Value, String>;
    /// Starts listening for the next event of this name.
    fn expect_event(&self, method: &str) -> Box<dyn EventWait + '_>;
    /// Runs a capture while the tab is painted.
    fn painted(&self, shoot: &dyn Fn() -> Result<Value, String>) -> Result<Value, String> {
        shoot()
    }
}

/// Time, as the renderer reads and spends it.
pub trait Clock {
    /// `Date.now()`.
    fn now_ms(&self) -> f64;
    /// Waits.
    fn sleep_ms(&self, ms: f64);
}

/// The real request behind a mock's `fetch` (the render's own local server).
pub trait Web {
    /// The answer's body.
    fn fetch(&self, url: &str, method: &str) -> Result<String, String>;
}

/// What a mock answers with.
#[derive(Debug, Default, Clone)]
pub struct Fulfill {
    /// `json`: sent as `application/json` in place of `body` and `content_type`.
    pub json: Option<Value>,
    /// `body`.
    pub body: Option<Vec<u8>>,
    /// `contentType`.
    pub content_type: Option<Value>,
    /// `status`.
    pub status: Option<Value>,
}

/// A mock's handler.
pub type Handler = Box<dyn Fn(&Route<'_>) -> Result<(), String>>;

/// One paused request, as a handler sees it.
pub struct Route<'a> {
    transport: &'a dyn Transport,
    web: &'a dyn Web,
    id: &'a str,
    url: &'a str,
    method: &'a str,
    rest: &'a [&'a Handler],
}

/// Asks the first handler; with none left the request goes on to the network.
fn ask(route: Route<'_>) -> Result<(), String> {
    match route.rest.split_first() {
        Some((handler, rest)) => handler(&Route { rest, ..route }),
        None => route.transport.send("Fetch.continueRequest", object(vec![("requestId", text(route.id))])).map(drop),
    }
}

impl Route<'_> {
    /// `request().method()`.
    pub fn method(&self) -> &str {
        self.method
    }

    /// Answers the request from the mock.
    pub fn fulfill(&self, o: Fulfill) -> Result<(), String> {
        let (raw, kind) = match &o.json {
            Some(json) => (json.write().into_bytes(), "application/json".to_string()),
            None => (o.body.unwrap_or_default(), o.content_type.filter(|v| *v != Value::Null).map_or_else(|| "text/plain".into(), |v| js_coerce::string(&v))),
        };
        let status = o.status.filter(|v| *v != Value::Null).map_or(200.0, |v| js_coerce::number(&v));
        let header = |name: &str, value: &str| object(vec![("name", text(name)), ("value", text(value))]);
        let params = object(vec![
            ("requestId", text(self.id)),
            ("responseCode", num(status)),
            ("responseHeaders", Value::Arr(vec![header("content-type", &kind), header("access-control-allow-origin", "*")])),
            ("body", text(base64(&raw))),
        ]);
        self.transport.send("Fetch.fulfillRequest", params).map(drop)
    }

    /// Hands the request to the next mock.
    pub fn fallback(&self) -> Result<(), String> {
        ask(Route { ..*self })
    }

    /// Fails the request (`code` is `failed` when not given).
    pub fn abort(&self, code: Option<&str>) -> Result<(), String> {
        let reason = match code.unwrap_or("failed").to_lowercase().as_str() {
            "internetdisconnected" => "InternetDisconnected",
            "connectionrefused" => "ConnectionRefused",
            _ => "Failed",
        };
        self.transport.send("Fetch.failRequest", object(vec![("requestId", text(self.id)), ("errorReason", text(reason))])).map(drop)
    }

    /// The real answer's JSON, so a mock can change a part of it.
    pub fn fetch_json(&self) -> Result<Value, String> {
        let body = self.web.fetch(self.url, self.method)?;
        Value::parse(&body).map(js_coerce::as_parsed).ok_or_else(|| "The answer is not JSON".to_string())
    }
}

/// The options of an element's action.
#[derive(Debug, Default, Clone, Copy)]
pub struct Action {
    /// `timeout`, 30 000 ms when not given.
    pub timeout: Option<f64>,
    /// `force`: a click on an element that does not show.
    pub force: bool,
}

/// One element of the page, found by a scenario selector (the first match, looked up again for each action).
pub struct CdpLocator<'p, 'a> {
    page: &'p CdpRenderPage<'a>,
    sel: String,
}

impl CdpLocator<'_, '_> {
    /// Waits until the element exists (and shows).
    fn need(&self, timeout: Option<f64>, visible: bool) -> Result<Value, String> {
        let timeout = timeout.unwrap_or(30_000.0);
        let until = self.page.clock.now_ms() + timeout;
        let shows = |r: &Value, key: &str| r.get(key).is_some_and(|v| js_coerce::number(v) > 0.0);
        loop {
            let r = self.page.evaluate(&probe(&self.sel, CENTRE)?)?;
            if let Some(r) = r.filter(truthy) {
                if !visible || (shows(&r, "w") && shows(&r, "h")) {
                    return Ok(r);
                }
            }
            if self.page.clock.now_ms() > until {
                return Err(format!("Timeout {} ms waiting for {}", js_number(timeout), self.sel));
            }
            self.page.clock.sleep_ms(100.0);
        }
    }

    /// Waits for the element.
    pub fn wait_for(&self, o: Action) -> Result<(), String> {
        self.need(o.timeout, true).map(drop)
    }

    /// Clicks its centre.
    pub fn click(&self, o: Action) -> Result<(), String> {
        let r = self.need(o.timeout, !o.force)?;
        self.page.mouse(r.get("x"), r.get("y"), true)
    }

    /// Moves the mouse to its centre.
    pub fn hover(&self, o: Action) -> Result<(), String> {
        let r = self.need(o.timeout, true)?;
        self.page.mouse(r.get("x"), r.get("y"), false)
    }

    /// Sets its value, with the input and change events.
    pub fn fill(&self, v: &str, o: Action) -> Result<(), String> {
        self.need(o.timeout, true)?;
        let v = text(v).write();
        self.page.evaluate(&probe(&self.sel, &[FILL_1, &v, FILL_2, &v, FILL_3].concat())?).map(drop)
    }

    /// Chooses the option with this value.
    pub fn select_option(&self, v: &str, o: Action) -> Result<(), String> {
        self.fill(v, o)
    }

    /// Scrolls to it.
    pub fn scroll_into_view_if_needed(&self, o: Action) -> Result<(), String> {
        self.need(o.timeout, false).map(drop)
    }

    /// Runs the function (its source text) on the element.
    pub fn evaluate(&self, function: &str) -> Result<(), String> {
        self.page.evaluate(&probe(&self.sel, &format!("const __name = (f) => f; ({function})(el); return true;"))?).map(drop)
    }

    /// A picture of the element.
    pub fn screenshot(&self, o: &Value) -> Result<Vec<u8>, String> {
        let r = self.page.evaluate(&probe(&self.sel, BOX)?)?;
        let Some(Value::Obj(mut clip)) = r.filter(truthy) else {
            return Err(format!("No element for {}", self.sel));
        };
        match clip.iter_mut().find(|(k, _)| k == "scale") {
            Some(had) => had.1 = num(1.0),
            None => clip.push(("scale".into(), num(1.0))),
        }
        self.page.capture(o, Some(Value::Obj(clip)))
    }
}

/// What a context sets on its page.
#[derive(Debug, Clone)]
pub struct Setup {
    /// The viewport's width.
    pub width: Value,
    /// The viewport's height.
    pub height: Value,
    /// The device scale factor.
    pub scale: f64,
    /// A phone's layout.
    pub mobile: bool,
    /// Touch.
    pub touch: bool,
    /// The language.
    pub locale: String,
}

/// The part of Playwright's page API the design render uses, over CDP.
pub struct CdpRenderPage<'a> {
    transport: &'a dyn Transport,
    clock: &'a dyn Clock,
    web: &'a dyn Web,
    routes: Vec<(Glob, Handler)>,
    fetching: bool,
    disposed: bool,
}

impl<'a> CdpRenderPage<'a> {
    /// A page on the tab's connection.
    pub fn new(transport: &'a dyn Transport, clock: &'a dyn Clock, web: &'a dyn Web) -> Self {
        CdpRenderPage { transport, clock, web, routes: Vec::new(), fetching: false, disposed: false }
    }

    fn send(&self, method: &str, params: Vec<(&str, Value)>) -> Result<Value, String> {
        self.transport.send(method, object(params))
    }

    /// Sets the size, touch and language of the context.
    pub fn setup(&self, o: &Setup) -> Result<(), String> {
        self.send("Page.enable", vec![])?;
        self.send("Runtime.enable", vec![])?;
        let metrics = vec![("width", o.width.clone()), ("height", o.height.clone()), ("deviceScaleFactor", num(o.scale)), ("mobile", Value::Bool(o.mobile))];
        self.send("Emulation.setDeviceMetricsOverride", metrics)?;
        if o.touch {
            self.send("Emulation.setTouchEmulationEnabled", vec![("enabled", Value::Bool(true)), ("maxTouchPoints", num(5.0))])?;
        }
        // Some Chromiums refuse a second override of the locale: the page script below still says it.
        let _ = self.send("Emulation.setLocaleOverride", vec![("locale", text(&o.locale))]);
        let locale = text(&o.locale).write();
        self.add_init_script(&format!(
            r#"Object.defineProperty(navigator, "language", {{ get: () => {locale} }}); Object.defineProperty(navigator, "languages", {{ get: () => [{locale}] }});"#
        ))
    }

    /// Stops answering the tab's events.
    pub fn dispose(&mut self) {
        self.disposed = true;
    }

    /// Mocks the requests whose URL matches the glob (the last added is asked first).
    pub fn route(&mut self, url: &str, handler: Handler) -> Result<(), String> {
        self.routes.push((glob_to_reg_exp(url), handler));
        if !self.fetching {
            self.fetching = true;
            self.send("Fetch.enable", vec![("patterns", Value::Arr(vec![object(vec![("urlPattern", text("*"))])]))])?;
        }
        Ok(())
    }

    /// One event of the tab: a paused request goes through the mocks.
    pub fn event(&self, method: &str, params: &Value) {
        if self.disposed || method != "Fetch.requestPaused" {
            return;
        }
        let id = params.get("requestId").map_or_else(|| "undefined".into(), js_coerce::string);
        let Some(request) = params.get("request") else { return };
        let member = |key: &str| request.get(key).and_then(Value::as_str).unwrap_or_default();
        let (url, method) = (member("url"), member("method"));
        let matching: Vec<&Handler> = self.routes.iter().rev().filter(|(glob, _)| glob.test(url)).map(|(_, h)| h).collect();
        let route = Route { transport: self.transport, web: self.web, id: &id, url, method, rest: &matching };
        if ask(route).is_err() {
            // The page closed or the request is already answered: nothing left to do for it.
            let _ = self.send("Fetch.continueRequest", vec![("requestId", text(&id))]);
        }
    }

    /// Adds a script that runs in every new page before its own scripts.
    pub fn add_init_script(&self, source: &str) -> Result<(), String> {
        self.send("Page.addScriptToEvaluateOnNewDocument", vec![("source", text(format!("{{ const __name = (f) => f; {source} }}")))]).map(drop)
    }

    /// The same for a function (its source text) called with `arg`.
    pub fn add_init_function(&self, function: &str, arg: Option<&Value>) -> Result<(), String> {
        let arg = arg.map_or_else(|| "undefined".into(), Value::write);
        self.add_init_script(&format!("({function})({arg})"))
    }

    /// `clock.setFixedTime`.
    pub fn set_fixed_time(&self, ms: f64) -> Result<(), String> {
        self.add_init_script(&fixed_time_script(ms))
    }

    /// Runs an expression in the page and gives its value; `None` is `undefined`.
    pub fn evaluate(&self, expression: &str) -> Result<Option<Value>, String> {
        let params = vec![("expression", text(expression)), ("awaitPromise", Value::Bool(true)), ("returnByValue", Value::Bool(true))];
        let r = self.send("Runtime.evaluate", params)?;
        if let Some(details) = r.get("exceptionDetails").filter(|v| truthy(v)) {
            let said = details.get("exception").and_then(|e| given(e, "description")).or_else(|| given(details, "text"));
            return Err(said.map_or_else(|| "The page script failed".into(), js_coerce::string));
        }
        Ok(r.get("result").and_then(|v| v.get("value")).cloned())
    }

    /// Mocks the sockets whose URL matches the expression (the `RegExp`'s `source` and `flags`): what
    /// the handler sends now is replayed.
    pub fn route_web_socket(&self, source: &str, flags: &str, handler: impl FnOnce(&mut Vec<SocketMessage>)) -> Result<(), String> {
        let mut sent = Vec::new();
        handler(&mut sent);
        let messages: Vec<Value> = sent
            .into_iter()
            .map(|m| match m {
                SocketMessage::Text(t) => Value::Str(t),
                SocketMessage::Binary(b) => object(vec![("b64", text(base64(&b)))]),
            })
            .collect();
        self.add_init_script(&fake_socket_script(source, flags, &messages))
    }

    /// Opens an address and waits for the page to load.
    pub fn goto(&self, url: &str, timeout: Option<f64>) -> Result<(), String> {
        let loaded = self.transport.expect_event("Page.loadEventFired");
        let r = self.send("Page.navigate", vec![("url", text(url))])?;
        if let Some(error) = r.get("errorText").filter(|v| truthy(v)) {
            return Err(format!("{} at {url}", js_coerce::string(error)));
        }
        let timeout = timeout.unwrap_or(30_000.0);
        if loaded.wait(timeout) {
            Ok(())
        } else {
            Err(format!("Timeout {} ms opening {url}", js_number(timeout)))
        }
    }

    /// Waits the given time.
    pub fn wait_for_timeout(&self, ms: f64) {
        self.clock.sleep_ms(ms);
    }

    /// An element by scenario selector (`locator(sel).first()`).
    pub fn locator(&self, sel: &str) -> CdpLocator<'_, 'a> {
        CdpLocator { page: self, sel: sel.to_string() }
    }

    /// A mouse move, and a click when asked, at a point of the page.
    pub fn mouse(&self, x: Option<&Value>, y: Option<&Value>, click: bool) -> Result<(), String> {
        let event = |kind: &str, pressed: bool| {
            let button = |v: Value| pressed.then_some(v);
            let params = defined(vec![("type", Some(text(kind))), ("x", x.cloned()), ("y", y.cloned()), ("button", button(text("left"))), ("clickCount", button(num(1.0)))]);
            self.transport.send("Input.dispatchMouseEvent", params).map(drop)
        };
        event("mouseMoved", false)?;
        if click {
            event("mousePressed", true)?;
            event("mouseReleased", true)?;
        }
        Ok(())
    }

    /// A still picture of the page.
    pub fn screenshot(&self, o: &Value) -> Result<Vec<u8>, String> {
        self.capture(o, None)
    }

    /// A picture of the page (or of `clip`): still, PNG or WebP (`type`, `fullPage`).
    pub fn capture(&self, o: &Value, clip: Option<Value>) -> Result<Vec<u8>, String> {
        let webp = o.get("type").and_then(Value::as_str) == Some("webp");
        let style = text(STILL_STYLE).write();
        self.evaluate(&format!(
            r#"(() => {{ if (!document.getElementById("kesher-still")) {{ const s = document.createElement("style"); s.id = "kesher-still"; s.textContent = {style}; document.head.append(s); }} }})()"#
        ))?;
        let mut area = clip;
        if area.is_none() && o.get("fullPage").is_some_and(truthy) {
            let m = self.send("Page.getLayoutMetrics", vec![])?;
            if let Some(c) = given(&m, "cssContentSize").or_else(|| given(&m, "contentSize")).filter(|v| truthy(v)) {
                area = Some(defined(vec![("x", Some(num(0.0))), ("y", Some(num(0.0))), ("width", c.get("width").cloned()), ("height", c.get("height").cloned()), ("scale", Some(num(1.0)))]));
            }
        }
        let params = defined(vec![
            ("format", Some(text(if webp { "webp" } else { "png" }))),
            ("quality", webp.then(|| num(85.0))),
            ("captureBeyondViewport", area.is_some().then_some(Value::Bool(true))),
        ]);
        // `clip` comes before `captureBeyondViewport`.
        let params = match (params, area) {
            (Value::Obj(mut members), Some(area)) => {
                members.insert(members.len() - 1, ("clip".into(), area));
                Value::Obj(members)
            }
            (params, _) => params,
        };
        let shot = self.transport.painted(&|| self.transport.send("Page.captureScreenshot", params.clone()))?;
        shot.get("data").and_then(Value::as_str).map(from_base64).ok_or_else(|| "The picture has no data".to_string())
    }
}

/// A tab the renderer may use.
pub trait Tab {
    /// Its CDP connection.
    fn transport(&self) -> &dyn Transport;
    /// Closes it.
    fn close(&self) -> Result<(), String>;
}

/// Where the renderer gets tabs from.
pub trait Tabs {
    /// A new private tab.
    fn open(&self) -> Result<Box<dyn Tab + '_>, String>;
}

/// A context: one tab with its own size and language.
pub struct CdpContext<'a> {
    tab: Box<dyn Tab + 'a>,
    clock: &'a dyn Clock,
    web: &'a dyn Web,
    setup: Setup,
}

impl CdpContext<'_> {
    /// The context's page, set up. It is dropped before the context closes, which ends its listening.
    pub fn new_page(&self) -> Result<CdpRenderPage<'_>, String> {
        let page = CdpRenderPage::new(self.tab.transport(), self.clock, self.web);
        page.setup(&self.setup)?;
        Ok(page)
    }

    /// Closes the tab; a tab that is already gone is no error.
    pub fn close(self) {
        let _ = self.tab.close();
    }
}

/// The renderer's browser: each context is a fresh pane tab.
pub struct CdpRenderBrowser<'a> {
    tabs: &'a dyn Tabs,
    clock: &'a dyn Clock,
    web: &'a dyn Web,
}

impl<'a> CdpRenderBrowser<'a> {
    /// Can take WebP pictures.
    pub const WEBP: bool = true;

    /// A browser on these tabs.
    pub fn new(tabs: &'a dyn Tabs, clock: &'a dyn Clock, web: &'a dyn Web) -> Self {
        CdpRenderBrowser { tabs, clock, web }
    }

    /// A new context from Playwright's options.
    pub fn new_context(&self, o: &Value) -> Result<CdpContext<'a>, String> {
        let tab = self.tabs.open()?;
        let size = |key: &str, other: f64| given(o, "viewport").and_then(|v| given(v, key)).cloned().unwrap_or_else(|| num(other));
        let is = |key: &str| o.get(key) == Some(&Value::Bool(true));
        let setup = Setup {
            width: size("width", 1280.0),
            height: size("height", 800.0),
            scale: given(o, "deviceScaleFactor").map_or(1.0, js_coerce::number),
            mobile: is("isMobile"),
            touch: is("hasTouch"),
            locale: given(o, "locale").map_or_else(|| "en-US".into(), js_coerce::string),
        };
        Ok(CdpContext { tab, clock: self.clock, web: self.web, setup })
    }

    /// Nothing to close: the tabs close with their contexts.
    pub fn close(&self) {}
}

/// What [`pane_tabs`] needs of the browser bridge.
pub trait PaneLink {
    /// Whether there is a browser pane.
    fn has_pane(&self) -> bool;
    /// Asks the pane for an action.
    fn pane_call(&self, action: &str, args: Value) -> Result<Value, String>;
    /// The tab's CDP connection, once its debugger is attached.
    fn pane_cdp(&self, tab_id: &Value) -> Option<Box<dyn Transport + '_>>;
}

/// Tabs of the desktop app's browser pane.
pub struct PaneTabs<'a> {
    link: &'a dyn PaneLink,
    clock: &'a dyn Clock,
    wait: f64,
}

/// The pane's tabs, or `None` without a pane. `wait` is how long to wait for a tab's debugger (5000 ms when not given).
pub fn pane_tabs<'a>(link: &'a dyn PaneLink, clock: &'a dyn Clock, wait: Option<f64>) -> Option<PaneTabs<'a>> {
    link.has_pane().then(|| PaneTabs { link, clock, wait: wait.unwrap_or(5000.0) })
}

struct PaneTab<'a> {
    link: &'a dyn PaneLink,
    id: Value,
    cdp: Box<dyn Transport + 'a>,
}

fn close_pane(link: &dyn PaneLink, id: &Value) -> Result<(), String> {
    link.pane_call("pane-close", object(vec![("id", id.clone())])).map(drop)
}

impl Tab for PaneTab<'_> {
    fn transport(&self) -> &dyn Transport {
        self.cdp.as_ref()
    }
    fn close(&self) -> Result<(), String> {
        close_pane(self.link, &self.id)
    }
}

impl Tabs for PaneTabs<'_> {
    fn open(&self) -> Result<Box<dyn Tab + '_>, String> {
        let id = self.link.pane_call("pane-new", object(vec![("private", Value::Bool(true))]))?;
        let until = self.clock.now_ms() + self.wait;
        loop {
            if let Some(cdp) = self.link.pane_cdp(&id) {
                return Ok(Box::new(PaneTab { link: self.link, id, cdp }));
            }
            if self.clock.now_ms() > until {
                let _ = close_pane(self.link, &id);
                return Err("The app's browser tab did not start (no debugger).".into());
            }
            self.clock.sleep_ms(50.0);
        }
    }
}
