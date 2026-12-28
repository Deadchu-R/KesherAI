/**
 * Golden fixtures of the browser and computer policy with its take-over rules, for tests/control_policy.rs (MC1.2).
 * Everything is made up. Control and invisible characters are written as `⟂hex;` (the test turns them back).
 */
import { readFileSync } from "node:fs";
import { actionClassOf, builtInSensitiveHosts, CONTROL_APPROVAL_MS, ControlLog, controlKindOf, decideControl, effectiveMode, hostMatches, isLocalSite, sensitiveKind, sitesInText, type PolicyCall, type PolicySettings } from "../../../packages/core/src/control-policy.js";
import { classifyDesktopTakeover, classifyTakeover, isFinalButton, isFinalTitle, isMoveKeys, isThisComputer } from "../../../packages/core/src/takeover.js";
import { writeGolden } from "../golden.mjs";

const HIDDEN = /(?![\t\n\r])[\p{Cc}\p{Cf}]|[\u2028\u2029]/gu;
const show = (s: string) => s.replace(/\p{Cs}/gu, "\uFFFD").replace(HIDDEN, (c) => `⟂${c.codePointAt(0)!.toString(16)};`);
const cases: unknown[] = [];
const add = (fn: string, i: unknown, o: unknown) => cases.push(JSON.parse(JSON.stringify({ fn, i, o: o ?? null }), (_k, v) => (typeof v === "string" ? show(v) : v)));
let seed = 17;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const maybe = <T>(key: string, a: readonly T[], of = 2): Record<string, T> => (rand(of) ? {} : { [key]: one(a) });
// Without a computer name of this machine: a `.local` host of any other name is never this computer.
const OWN = "example-pc";

add("constants", null, [builtInSensitiveHosts(), CONTROL_APPROVAL_MS]);

// Every word of every expression of takeover.ts and control-policy.ts, so a word missing on either side shows.
const source = ["takeover", "control-policy"].map((f) => readFileSync(new URL(`../../../packages/core/src/${f}.ts`, import.meta.url), "utf8")).join("\n");
const words = [...new Set([...source.matchAll(/^const [A-Z_]+ = \/(.*)\/i?;$|\[\s*"(?:bank|payment|email|account|government)", \/(.*)\/i\]/gm)].flatMap((m) => (m[1] ?? m[2]!).replace(/\\[bs][*+?]?/g, " ").replace(/\\/g, "").split(/[()|^$[\]?*+{}]+/)).filter((w) => w.trim().length > 1))];

const SPACES = [" ", "  ", "\t", "\n", "\u00a0", "\u0085", "\ufeff", "\u2028", "\u200b", ""];
const NAMES = ["Save", "Place order", "place your order", "Pay", "Pay now", "Payment", "Confirm", "Confirm and pay", "confirm deletion", "confirmed", "Delete", "Deleted", "Delete account", "Buy now", "buying", "checkout", "Submit form", "Password", "Show password", "passcode", "PIN", "Pinned", "OTP", "one-time code", "Card number", "CVV", "Expiry date", "MM / YY", "Sign in", "שלם", "לתשלום", "קוד אימות", "מספר כרטיס", "😀Pay", "card😀num", "card\rnum", "card\u2028num", "ＰＡＹ", "paſs", "\u212Ay", ...words];
const KINDS = ["button", "Button", "splitbutton", "menuitem", "hyperlink", "link", "textbox", "spinbutton", "input", "field", "Edit", "input (submit)", "input[type=submit]", "submit", "password", "heading", "list", "Text", ""];
const target = () => {
  const name = one(NAMES);
  return one([
    () => `${one(KINDS)}${one(SPACES)}"${one(SPACES)}${name}" (ref e${rand(9)})`,
    () => `${one(KINDS)} "${name}"`,
    () => `${one(KINDS)}${one(SPACES)}(${one(["text", "password"])}) "${name} ${one(NAMES)}"`,
    () => name,
    () => `${one(SPACES)}button "a\n${name}"`,
    () => `textbox ${"x".repeat(17 + rand(5))} "${name}"`,
    () => `textbox ${"😀".repeat(8 + rand(4))} "password"`,
  ])();
};
const URLS = [
  "https://shop.example.com/", "https://shop.example.com/cart", "https://shop.example.com/checkout", "https://shop.example.com/Checkout/step", "https://shop.example.com/pay.php", "https://shop.example.com/payer", "https://shop.example.com/x?/checkout", "https://shop.example.com/x#/checkout", "https://shop.example.com/a/../checkout", "https://shop.example.com/checkout/..", "https://shop.example.com/a/%2e%2e/buy", "https://shop.example.com\\billing\\x", "https://shop.example.com/order/confirm", "https://shop.example.com/place-order",
  "https://example.com/login", "https://example.com/log-in.aspx", "https://example.com/oauth2/authorize", "https://example.com/session/new", "https://example.com/authors", "https://example.com/settings/security", "https://example.com/account/password/", "https://example.com/security", "https://example.com/2fa?x", "https://login.example.com/", "https://www.accounts.example.com/x", "https://pay.example.com/", "https://www.paypal.com/x", "https://notpaypal.com/x", "https://sso.example.org:8443/",
  "http://localhost:5173/checkout", "http://LOCALHOST/login", "http://127.0.0.1/login", "http://127.1/login", "http://0x7f000001/login", "http://127.999.1.1/login", "http://2130706433/pay", "http://[::1]:3000/pay", "http://app.localhost/pay", "http://router.local/login", "http://0.0.0.0/pay", "http://localhost:99999/pay", "http://localhost:x/pay", "http://a b.localhost/pay", "http://evil.example\\@localhost/pay", "http://user@login.example.com/", "http://localhost@login.example.com/", "http:login.example.com/x", "https:///login.example.com", " \thttps://log\nin.example.com/", "https://%6cogin.example.com/", "https://ｐａｙｐａｌ。com/", "https://pay\u00adpal.com/", "https://𝐩aypal.com/", "about:blank", "chrome://settings/password", "file:///tmp/checkout", "data:text/html,/pay", "mailto:a@example.com/login", "not a url", "", "https://", "https://exa mple.com/login", "https://example..com/pay", "https://xn--bcher-kva.example/pay", "https://paypal.com./x", "http://localhost./pay", "https://דוגמה.example/login", "foo.127",
];
const HOSTS = ["shop.example.com", "example.com", "www.Example.com", "mail.google.com", "x.mail.google.com", "leumi.co.il", "evil-leumi.co.il", "onlinebanking.example", "my-bank.example", "embankment.example", "tax.gov", "gov.il", "www.gov.uk", "a.gob.es", "army.mil", "government.example", "mail.example.com", "email.example.org:25", "id.example.com", "billing.example.com", "docs.example.org", "localhost", "localhost:5173", "127.0.0.1:80", "printer.local", "router.local", "paypal.com.", "WALLA.co.il", " chase.com ", "", "שלום.example", "bank\n.example", "example.com.", "www.example.com.", "x.mail.google.com.:443", "example.com..", "localhost.", "router.local.", "pay.example.com."];

for (const t of NAMES) {
  for (const s of [t, `${one(SPACES)}${t}${one(SPACES)}`, `button "${t}"`, `textbox "${t}"`, `x${t}x`]) {
    add("words", s, [isFinalButton(s), isFinalTitle(s), isMoveKeys(s), classifyTakeover({ tool: "browser_click", url: "https://docs.example.org/", target: s })?.reason ?? null, classifyDesktopTakeover({ tool: "computer_type", window: s, text: "a" })?.reason ?? null, classifyDesktopTakeover({ tool: "computer_click", target: s })?.reason ?? null]);
  }
}
for (const url of URLS) {
  const h = one(HOSTS);
  add("url", [url, h], [classifyTakeover({ tool: "browser_click", url, target: 'link "x"' })?.kind ?? null, sensitiveKind(h, url, []) ?? null, sensitiveKind("docs.example.org", url) ?? null]);
}
for (let n = 0; n < 900; n++) {
  const i = { tool: one(["browser_click", "browser_type", "browser_eval", "browser_read", "browser_hover", "browser_press_key"]), ...maybe("url", URLS), ...(rand(4) ? { target: target() } : {}) };
  add("browser", i, classifyTakeover(i));
}
const KEYS = ["", "tab", " Tab ", "shift+tab", "enter", "ctrl+Enter", "kp_enter", "return", "space", "shift + space", "enterx", "page_down", "alt+tab", "a", "esc", "\u0085enter", "enter\n"];
const TITLES = ["", "Confirm", "Confirm delete", "confirmation", "Delete file", " Buy now", "Untitled", "Sign in", "User login", "Bank of Example", "מחק קובץ", "כניסה לחשבון", "Checkout", "\u00a0Submit", "😀 Delete"];
for (let n = 0; n < 1500; n++) {
  const i = { tool: one(["computer_click", "computer_mouse", "computer_invoke", "computer_type", "computer_set_value", "computer_key", "computer_hold_key", "computer_batch", "computer_scroll"]), ...maybe("verb", ["invoke", "expand", "focus", "up", "middle_click", ""], 3), ...maybe("app", ["notepad", "Mail", ""]), ...maybe("window", TITLES), ...(rand(2) ? { target: target() } : {}), ...maybe("keys", KEYS), ...maybe("text", ["a", " ", "   ", "a b", "x\ny", "\r", ""]) };
  add("desktop", i, classifyDesktopTakeover(i));
}

const ENTRIES = ["example.com", "*.example.com", "https://example.com/x", "http://mail.google.com", "HTTPS://example.com", "www.example.com", "example.com:80", "", "*.", "gov", "com", " leumi.co.il ", "docs.example.org/path", "example.com.", "wss://example.com/x", " Https://*.example.com ", "ftp://www.leumi.co.il:21", "localhost."];
for (const h of HOSTS) for (const e of ENTRIES) add("match", [h, e], hostMatches(h, e));
for (const h of HOSTS) add("site", h, [isLocalSite(h), sensitiveKind(h) ?? null, sensitiveKind(h, "https://x.example/checkout") ?? null, sensitiveKind(h, undefined, ["example.org"]) ?? null]);
for (const h of ["localhost", "127.0.0.1", "127.0.0", "127.0.0.0001", "[::1]", "a.localhost", "example-pc.local", "router.local", "::1", "localhost.example.com"]) add("own", h, isThisComputer(h, OWN));

const TOOLS = ["browser_open", "browser_navigate", "browser_back", "browser_click", "browser_type", "browser_eval", "browser_read", "browser_snapshot", "browser_screenshot", "computer_screenshot", "computer_click", "computer_type", "computer_key", "computer_invoke", "computer_batch", "computer_find", "run_command", "browser_dialog"];
for (const t of TOOLS) add("tool", t, [actionClassOf(t), actionClassOf(t, { url: "u" }), controlKindOf(t) ?? null]);

const settings = (): PolicySettings => ({ mode: one(["manual", "auto", "skip"]), helperMode: one(["manual", "auto"]), skipAllowed: !!rand(3), ...(rand(2) ? { skipActs: !!rand(2) } : {}), js: one(["ask", "local", "off"]), sensitive: rand(3) ? [] : ["example.org"], blocked: rand(4) ? [] : [one(HOSTS.filter(Boolean)), "*.blocked.example"], helperAlways: !rand(3) });
for (const mode of ["manual", "auto", "skip"] as const) for (const helperMode of ["manual", "auto"] as const) for (const skipAllowed of [true, false]) for (const kind of ["browser", "computer"] as const) for (const helper of [true, false]) add("mode", { mode, helperMode, skipAllowed, kind, helper }, effectiveMode({ mode, helperMode, skipAllowed }, kind, helper));
for (let n = 0; n < 3500; n++) {
  const tool = one(TOOLS.filter((t) => controlKindOf(t)));
  const c: PolicyCall = {
    kind: controlKindOf(tool)!,
    tool,
    action: actionClassOf(tool),
    ...(rand(5) ? { site: one(HOSTS) } : {}),
    ...maybe("url", URLS, 3),
    ...maybe("app", ["notepad", ""], 3),
    ...maybe("helper", ["Helper 1", ""], 4),
    always: !rand(4),
    taskSites: rand(2) ? [] : [one(HOSTS), "example.net", "b.example", "c.example"].slice(0, 1 + rand(4)),
    ...(rand(3) ? {} : { namedSites: [one(HOSTS)] }),
    ...maybe("mustAsk", ["This uploads a file.", ""], 8),
    ...(rand(8) ? {} : { plan: true }),
    ...(rand(3) ? {} : { target: target() }),
    ...maybe("window", TITLES, 4),
    ...maybe("keys", KEYS, 5),
    ...maybe("text", ["a", "x\ny"], 6),
    ...maybe("verb", ["expand", "invoke"], 8),
  } as PolicyCall;
  const s = settings();
  add("decide", { c, s }, decideControl(c, s));
}

const PIECES = ["see ", "example.com", "Example.COM/path", "https://a.b.example.org:8080/x", "http://", "localhost", "localhost:3000", "report.pdf", "main.ts", "x.html", "a.b", "a.bc", "a.bc.d1", "-x.example", "_y.example", "1.2.3.4", "e.g.", "(docs.example.net)", "\"q.example\"", "mail@example.io", "פתח example.co.il.", " ", ",", "!", "?", "'", ")", ":", ":80", "/", "\u00a0", "\u2028", "😀", "www.example.com", "abc..de.fg", ".", "-", "9"];
for (let n = 0; n < 900; n++) {
  const messages = Array.from({ length: 1 + rand(3) }, () => Array.from({ length: 1 + rand(6) }, () => one(PIECES)).join(""));
  add("sites", messages, sitesInText(messages));
}
const many = Array.from({ length: 30 }, (_, i) => `s${i}.example`).join(" ");
add("sites", [many, "t.example u.example", "v.example"], sitesInText([many, "t.example u.example", "v.example"]));

// The log: what stays after a day and after 500, and the last of one chat. Times are relative to now.
const log = new ControlLog();
const steps: unknown[] = [];
for (let n = 0; n < 520; n++) {
  const d = { ...maybe("chatId", ["c1", "c2"]), ...maybe("helper", ["h"], 5), kind: one(["browser", "computer"] as const), tool: "browser_click", ...maybe("target", ["t".repeat(250), "", "button"]), decision: one(["allow", "deny"] as const), by: one(["user", "policy"] as const), ...maybe("reason", ["r".repeat(400), ""]) };
  log.add(d);
  steps.push(d);
}
const stripped = (l: ReturnType<ControlLog["last"]>) => l.map(({ at: _at, ...d }) => d);
add("log", steps, [stripped(log.last()), stripped(log.last(3, "c1")), stripped(log.last(0, "c2")).length, stripped(log.last(1000)).length]);
writeGolden("control-policy", cases);
