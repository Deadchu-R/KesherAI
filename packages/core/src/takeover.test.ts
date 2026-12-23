import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { classifyDesktopTakeover, classifyTakeover, isFinalButton, isFinalTitle, isSensitiveTitle, isThisComputer, takeoverResult, watchMovedOn, controlName, controlProbe } from "./takeover.js";
import { decideControl, type PolicyCall, type PolicySettings } from "./control-policy.js";

test("takeover: a sign-in page pauses before any input, by host, path or a password field", () => {
  assert.equal(classifyTakeover({ tool: "browser_type", url: "https://accounts.google.com/v3/signin/identifier", target: 'textbox "Email" (ref e3)' })?.kind, "login");
  assert.equal(classifyTakeover({ tool: "browser_click", url: "https://shop.example/login", target: 'button "Next" (ref e4)' })?.kind, "login");
  assert.equal(classifyTakeover({ tool: "browser_type", url: "https://forum.example/thread/1", target: 'textbox "Password" (ref e9)' })?.kind, "login");
});

test("takeover: a checkout or payment page, or a card field, pauses", () => {
  assert.equal(classifyTakeover({ tool: "browser_type", url: "https://shop.example/checkout/address", target: 'textbox "Street" (ref e2)' })?.kind, "payment");
  assert.equal(classifyTakeover({ tool: "browser_click", url: "https://www.paypal.com/myaccount/transfer", target: 'button "Next"' })?.kind, "payment");
  assert.equal(classifyTakeover({ tool: "browser_type", url: "https://shop.example/p/1", target: 'textbox "Card number" (ref e5)' })?.kind, "payment");
});

test("takeover: a form's final button pauses (English and Hebrew); other buttons do not", () => {
  assert.equal(classifyTakeover({ tool: "browser_click", url: "https://shop.example/cart", target: 'button "Place order" (ref e7)' })?.kind, "submit");
  assert.equal(classifyTakeover({ tool: "browser_click", url: "https://app.example/settings", target: 'button "Delete account"' })?.kind, "submit");
  assert.equal(classifyTakeover({ tool: "browser_click", url: "https://forms.example/f/1", target: 'button "Submit"' })?.kind, "submit");
  assert.equal(classifyTakeover({ tool: "browser_click", url: "https://shop.co.il/cart", target: 'button "לתשלום"' })?.kind, "submit");
  assert.equal(isFinalButton('link "Pay"'), false, "a link is not a form's button");
  assert.equal(isFinalButton('button "Add to cart"'), false);
  assert.equal(isFinalButton('button "Search"'), false);
});

test("takeover: a normal search box, reading, opening and local pages never pause", () => {
  assert.equal(classifyTakeover({ tool: "browser_type", url: "https://www.google.com/", target: 'combobox "Search" (ref e1)' }), undefined);
  assert.equal(classifyTakeover({ tool: "browser_click", url: "https://news.example/", target: 'link "World"' }), undefined);
  assert.equal(classifyTakeover({ tool: "browser_snapshot", url: "https://shop.example/checkout" }), undefined);
  assert.equal(classifyTakeover({ tool: "browser_open", url: "https://accounts.google.com/" }), undefined);
  assert.equal(classifyTakeover({ tool: "browser_click", url: "http://localhost:5173/login", target: 'button "Sign in"' }), undefined);
});

test("takeover: decideControl returns takeover before typing, in every mode and over Always", () => {
  const s: PolicySettings = { mode: "skip", helperMode: "manual", skipAllowed: true, skipActs: true, js: "local", sensitive: [], blocked: [], helperAlways: true };
  const call: PolicyCall = { kind: "browser", tool: "browser_click", action: "act", site: "shop.example", url: "https://shop.example/cart", target: 'button "Pay now"', always: true, taskSites: [] };
  const d = decideControl(call, s);
  assert.equal(d.action, "takeover");
  assert.equal(d.takeover, "submit");
  assert.equal(d.noAlways, true);
  assert.equal(decideControl({ ...call, target: 'button "Add to cart"' }, s).action, "allow");
  assert.equal(decideControl({ ...call, action: "read", tool: "browser_snapshot" }, s).action, "allow");
});

test("takeover: the model's result says the command did not run, and what to do after each answer", () => {
  const d = { kind: "payment" as const, reason: "shop.example is a payment or checkout page." };
  assert.match(takeoverResult(d, "continue"), /did not run[\s\S]*read the page again/);
  assert.match(takeoverResult(d, "(timed out)"), /10 minutes/);
  assert.match(takeoverResult(d, "cancel"), /chose not to/);
  assert.match(takeoverResult(d, undefined), /Stop the browser work/);
});

test("desktop take-over: typing in a sign-in or payment window, a password or card field, or a final button pauses", () => {
  assert.equal(classifyDesktopTakeover({ tool: "computer_type", app: "Notepad", window: "Sign in to your account" })?.kind, "login");
  assert.equal(classifyDesktopTakeover({ tool: "computer_type", app: "Bank", window: "התחברות - סיסמה" })?.kind, "login");
  assert.equal(classifyDesktopTakeover({ tool: "computer_key", app: "Shop", window: "Payment details" })?.kind, "payment");
  assert.equal(classifyDesktopTakeover({ tool: "computer_type", app: "App", window: "Form", target: 'Edit "Card number"' })?.kind, "payment");
  assert.equal(classifyDesktopTakeover({ tool: "computer_type", app: "App", window: "Form", target: 'Edit "Password"' })?.kind, "login");
  const pay = classifyDesktopTakeover({ tool: "computer_click", app: "Shop", window: "Cart", target: 'Button "Place order"' });
  assert.equal(pay?.kind, "submit");
  assert.equal(pay?.desktop, true);
  assert.equal(classifyDesktopTakeover({ tool: "computer_click", app: "Shop", window: "Cart", target: 'Button "אשר ושלם"' })?.kind, "submit");
});

test("desktop take-over: normal steps never pause", () => {
  assert.equal(classifyDesktopTakeover({ tool: "computer_type", app: "Notepad", window: "notes.txt - Notepad", target: 'Edit "Text"' }), undefined);
  assert.equal(classifyDesktopTakeover({ tool: "computer_screenshot", window: "Sign in" }), undefined);
  assert.equal(classifyDesktopTakeover({ tool: "computer_click", app: "App", window: "Sign in", target: 'Button "Cancel"' }), undefined);
  assert.equal(isSensitiveTitle("Report.docx - Word"), false);
  assert.equal(isSensitiveTitle("Checkout"), true);
});

test("desktop take-over: decideControl returns takeover for computer calls, never for Tab or arrows", () => {
  const s: PolicySettings = { mode: "skip", helperMode: "manual", skipAllowed: true, js: "ask", sensitive: [], blocked: [], helperAlways: false };
  const call: PolicyCall = { kind: "computer", tool: "computer_type", action: "act", app: "Bank", window: "Sign in", always: true, taskSites: [] };
  const d = decideControl(call, s);
  assert.equal(d.action, "takeover");
  assert.equal(d.takeover, "login");
  assert.notEqual(decideControl({ ...call, tool: "computer_key", keys: "tab" }, s).action, "takeover");
  assert.match(takeoverResult({ kind: "login", reason: "r", desktop: true }, "continue"), /computer_screenshot/);
  assert.match(takeoverResult({ kind: "login", reason: "r", desktop: true }, undefined), /Stop the computer work/);
  assert.match(takeoverResult({ kind: "login", reason: "r" }, "continue:auto"), /moved on by itself/);
});

test("desktop take-over: computer_batch pauses on a sensitive window title and not on a normal one", () => {
  const s: PolicySettings = { mode: "skip", helperMode: "manual", skipAllowed: true, js: "ask", sensitive: [], blocked: [], helperAlways: false };
  const call: PolicyCall = { kind: "computer", tool: "computer_batch", action: "act", app: "Bank", window: "Payment - Bank", always: true, taskSites: [] };
  assert.equal(decideControl(call, s).takeover, "payment");
  assert.equal(decideControl({ ...call, window: "התחברות" }, s).takeover, "login");
  assert.notEqual(decideControl({ ...call, window: "notes.txt - Notepad" }, s).action, "takeover");
});

test("desktop take-over: a batch in a final-step window (confirm, delete, buy) pauses; ordinary windows and single tools do not", () => {
  const s: PolicySettings = { mode: "skip", helperMode: "manual", skipAllowed: true, js: "ask", sensitive: [], blocked: [], helperAlways: false };
  const call: PolicyCall = { kind: "computer", tool: "computer_batch", action: "act", app: "Shop", window: "Confirm Delete", always: true, taskSites: [] };
  assert.equal(decideControl(call, s).takeover, "submit");
  assert.equal(decideControl({ ...call, window: "מחיקת קובץ" }, s).takeover, "submit");
  for (const w of ["notes.txt - Notepad", "Untitled - Paint", "Design review"]) assert.notEqual(decideControl({ ...call, window: w }, s).action, "takeover", w);
  assert.equal(isFinalTitle("Confirm Save As"), true);
  assert.equal(isFinalTitle("Deleted items - Mail"), false);
});

test("take-over auto-continue: resolves when the page or window moves away from the sensitive place; stops when answered", async () => {
  let now = "https://accounts.example/login?x=1";
  const peek = async () => now;
  const sensitive = (u: string) => /login/.test(u);
  const ac = new AbortController();
  const p = watchMovedOn(peek, "https://accounts.example/login", sensitive, ac.signal, 5);
  await new Promise((r) => setTimeout(r, 20));
  now = "https://accounts.example/login?x=2";
  await new Promise((r) => setTimeout(r, 20));
  now = "https://app.example/home";
  assert.equal(await p, true);
  const ac2 = new AbortController();
  const q = watchMovedOn(async () => "Sign in", "Sign in", isSensitiveTitle, ac2.signal, 5);
  setTimeout(() => ac2.abort(), 20);
  assert.equal(await q, false);
});

test("take-over auto-continue: a final button that is gone ends the wait on the same page; one missed read or a button never seen does not", async () => {
  const run = async (reads: Array<boolean | undefined>, now: string | undefined = "https://shop.example/cart") => {
    const ac = new AbortController();
    let i = 0;
    const p = watchMovedOn(async () => now, "https://shop.example/cart", (u) => /checkout/.test(u), ac.signal, 1, async () => {
      if (i >= reads.length) ac.abort();
      return reads[i++];
    });
    return p;
  };
  assert.equal(await run([true, false, false]), true);
  assert.equal(await run([true, false, true, false, true]), false, "one missing read is a redraw");
  assert.equal(await run([true, false, undefined, false]), false, "an unreadable page is not a missing button");
  assert.equal(await run([false, false, false]), false, "a button this read cannot see proves nothing");
  assert.equal(await run([true, false, false, false], "https://shop.example/checkout"), false, "still a payment page");
  assert.equal(await run([true, false, false], undefined), true, "the user is in another app");
});

test("controlName and controlProbe: the button's words, passed as data", () => {
  assert.equal(controlName('button "Place order" (ref e7)'), "Place order");
  assert.equal(controlName("element 7"), undefined);
  const js = controlProbe('x"); alert(1); ("');
  assert.ok(js.endsWith('("x\\"); alert(1); (\\"")'), "the name stays inside its string");
  const button = { matches: () => true, getClientRects: () => [1], getAttribute: () => null, innerText: " Place\n  order ", tagName: "BUTTON", title: "" };
  const page = (readyState: string, list: unknown[]) => ({ document: { readyState, querySelectorAll: () => list } });
  assert.equal(runInNewContext(controlProbe("Place order"), page("complete", [button])), true);
  assert.equal(runInNewContext(controlProbe("Place order"), page("complete", [{ ...button, getClientRects: () => [] }])), false, "hidden");
  assert.equal(runInNewContext(controlProbe("Place order"), page("loading", [])), null);
});

test("desktop take-over: a final button pressed by ref or by the mouse pauses like a click; opening a menu or a list row does not", () => {
  const at = (tool: string, target: string, verb?: string) => classifyDesktopTakeover({ tool, app: "Shop", window: "Cart", target, ...(verb ? { verb } : {}) })?.kind;
  assert.equal(at("computer_invoke", 'Button "Place order"'), "submit");
  assert.equal(at("computer_invoke", 'MenuItem "מחק"', "invoke"), "submit");
  assert.equal(at("computer_mouse", 'Button "Pay now"', "down"), "submit");
  assert.equal(at("computer_mouse", 'Button "Pay now"', "middle_click"), undefined);
  assert.equal(at("computer_invoke", 'MenuItem "Delete"', "expand"), undefined);
  assert.equal(at("computer_invoke", 'Button "Delete"', "focus"), undefined);
  assert.equal(at("computer_click", 'ListItem "Delete.txt"'), undefined, "a file's row is not a button");
  assert.equal(at("computer_click", 'Button "Show password"'), undefined, "a button is not a field");
  assert.equal(at("computer_click", 'MenuItem "Pin to taskbar"'), undefined);
  assert.equal(at("computer_click", 'Edit "Password"'), "login");
  assert.equal(at("computer_set_value", 'Edit "Card number"'), "payment");
  assert.equal(classifyDesktopTakeover({ tool: "computer_set_value", app: "Bank", window: "Payment", target: 'Edit "Name"' })?.kind, "payment");
  assert.equal(classifyDesktopTakeover({ tool: "computer_hold_key", app: "Bank", window: "Sign in" })?.kind, "login");
});

test("take-over: another device's .local name is not this computer", () => {
  assert.equal(isThisComputer("desk.local", "Desk"), true);
  assert.equal(isThisComputer("desk.local", "desk.local"), true, "macOS gives the name with .local");
  assert.equal(isThisComputer("nas.local", "desk"), false);
  assert.equal(isThisComputer("127.0.0.1", "desk") && isThisComputer("app.localhost", "desk"), true);
  assert.equal(classifyTakeover({ tool: "browser_click", url: "http://some-other-nas.local/files", target: 'button "Delete"' })?.kind, "submit");
  assert.equal(classifyTakeover({ tool: "browser_type", url: "http://some-other-router.local/login", target: 'textbox "Name"' })?.kind, "login");
});

test("take-over: a domain that only starts with 127. is not this computer", () => {
  assert.equal(isThisComputer("127.attacker.example", "desk"), false);
  assert.equal(isThisComputer("127.0.0.1.attacker.example", "desk"), false);
  assert.equal(isThisComputer("127.1.2.3", "desk"), true);
  assert.equal(classifyTakeover({ tool: "browser_click", url: "http://127.attacker.example/checkout", target: 'button "Pay now"' })?.kind, "payment");
});

test("take-over: Enter or Space in a confirm or delete window is the user's press, not the agent's", () => {
  const s: PolicySettings = { mode: "skip", helperMode: "manual", skipAllowed: true, js: "ask", sensitive: [], blocked: [], helperAlways: false };
  for (const keys of ["enter", "Return", "space", "ctrl+enter"]) {
    const call: PolicyCall = { kind: "computer", tool: "computer_key", action: "act", app: "Files", window: "Confirm Delete", keys, always: true, taskSites: [] };
    assert.equal(decideControl(call, s).action, "takeover", keys);
  }
  assert.equal(classifyDesktopTakeover({ tool: "computer_key", app: "Editor", window: "notes.txt", keys: "enter" }), undefined);
  assert.equal(classifyDesktopTakeover({ tool: "computer_key", app: "Files", window: "Confirm Delete", keys: "ctrl+c" }), undefined);
});

test("take-over: typing a line break or a space, and the keypad Enter, press a confirm window's button too", () => {
  const s: PolicySettings = { mode: "skip", helperMode: "manual", skipAllowed: true, js: "ask", sensitive: [], blocked: [], helperAlways: false };
  const base = { kind: "computer", action: "act", app: "Files", window: "Confirm Delete", always: true, taskSites: [] } as const;
  for (const text of ["\n", " ", "yes\r\n"]) assert.equal(decideControl({ ...base, tool: "computer_type", text }, s).action, "takeover", JSON.stringify(text));
  for (const keys of ["KP_Enter", "ctrl+KP_Enter"]) assert.equal(decideControl({ ...base, tool: "computer_key", keys }, s).action, "takeover", keys);
  assert.equal(decideControl({ ...base, tool: "computer_type", text: "report 2026" }, s).action, "allow");
  assert.equal(decideControl({ ...base, window: "notes.txt", tool: "computer_type", text: "a\nb" }, s).action, "allow");
});
