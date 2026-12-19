import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyTakeover, isFinalButton, takeoverResult } from "./takeover.js";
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
  // A ".local" name is another device on the network (mDNS), not this computer: its delete button still pauses.
  assert.equal(classifyTakeover({ tool: "browser_click", url: "http://nas-box.local/admin", target: 'button "Delete"' })?.kind, "submit");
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
