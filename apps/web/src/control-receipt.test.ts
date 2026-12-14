import assert from "node:assert/strict";
import { test } from "node:test";
import { buildReceipt, isWriteVerb, maskValue, riskOf, secretOfLabel } from "./control-receipt.js";

const base = { kind: "browser" as const, why: ["manual"], site: "shop.example.com" };

test("typing shows the summary, the site, the target and the text, medium risk, a write", () => {
  const r = buildReceipt({ ...base, verb: "type", target: 'textbox "Search"' }, { ref: "e7", text: "noise cancelling" }, false);
  assert.match(r.summary, /Types 16 characters into .*textbox "Search".* on .*shop\.example\.com/);
  assert.equal(r.where, "shop.example.com");
  assert.equal(r.target, 'textbox "Search"');
  assert.deepEqual(r.payload, [{ label: "Text", value: "noise cancelling", masked: false }]);
  assert.equal(r.risk, "medium");
  assert.match(r.riskText, /Medium/);
  assert.equal(r.write, true);
  assert.equal(r.secret, undefined);
  const h = buildReceipt({ ...base, verb: "type", target: 'textbox "חיפוש"' }, { text: "אוזניות" }, true);
  assert.match(h.summary, /יקליד 7 תווים/);
  assert.equal(h.payload[0]?.label, "טקסט");
  assert.match(h.riskText, /בינוני/);
});

test("a password or card field is masked, high risk, and carries the blocked note", () => {
  const p = buildReceipt({ ...base, verb: "type", target: 'textbox "Password"' }, { text: "hunter2" }, false);
  assert.equal(p.secret, "password");
  assert.equal(p.risk, "high");
  assert.equal(p.payload[0]?.masked, true);
  assert.doesNotMatch(p.payload[0]?.value ?? "", /hunter2/);
  assert.match(p.secretNote ?? "", /never types passwords/);
  const c = buildReceipt({ ...base, verb: "set value", target: 'textbox "מספר כרטיס"' }, { value: "4580 1234 5678 9012" }, true);
  assert.equal(c.secret, "card");
  assert.match(c.secretNote ?? "", /כרטיס אשראי/);
  assert.equal(c.payload[0]?.value.endsWith("9012"), true);
  assert.doesNotMatch(c.payload[0]?.value ?? "", /4580/);
  // The server's word wins over the label.
  assert.equal(buildReceipt({ ...base, verb: "type", target: 'textbox "x"', secret: "otp" }, { text: "123456" }, false).secret, "otp");
});

test("a card-length number or a key is masked even in an ordinary field", () => {
  assert.equal(maskValue("4580123456789012", false).masked, true);
  assert.equal(maskValue("sk-abcdefghijklmnopqrstu", false).masked, true);
  assert.deepEqual(maskValue("hello", false), { value: "hello", masked: false });
  assert.equal(maskValue("x".repeat(500), false).value.length, 401);
});

test("risk: opening is low, a Send click or JavaScript is high, a sensitive site is high", () => {
  assert.equal(riskOf({ ...base, verb: "open" }), "low");
  assert.equal(riskOf({ ...base, verb: "click", target: 'button "Send"' }), "high");
  assert.equal(riskOf({ ...base, verb: "click", target: 'button "שלח"' }), "high");
  assert.equal(riskOf({ ...base, verb: "click", target: 'link "Next page"' }), "medium");
  assert.equal(riskOf({ ...base, verb: "eval" }), "high");
  assert.equal(riskOf({ ...base, verb: "scroll", why: ["sensitive"] }), "high");
  assert.equal(isWriteVerb("open"), false);
  assert.equal(isWriteVerb("click"), true);
});

test("open shows the address as the payload; computer actions name the app and window", () => {
  const o = buildReceipt({ ...base, verb: "open" }, { url: "https://example.org/a" }, false);
  assert.deepEqual(o.payload, [{ label: "Address", value: "https://example.org/a", masked: false }]);
  assert.equal(o.write, false);
  const k = buildReceipt({ kind: "computer", verb: "key", app: "notepad.exe", window: "Untitled", why: ["manual"] }, { keys: "Control+s" }, false);
  assert.equal(k.where, "notepad.exe · Untitled");
  assert.deepEqual(k.payload, [{ label: "Keys", value: "Control+s", masked: false }]);
});

test("secretOfLabel reads the quoted label", () => {
  assert.equal(secretOfLabel('textbox "CVV"'), "card");
  assert.equal(secretOfLabel('textbox "סיסמה"'), "password");
  assert.equal(secretOfLabel('textbox "Verification code"'), "otp");
  assert.equal(secretOfLabel('button "Passwords help"'), "password");
  assert.equal(secretOfLabel('textbox "Name"'), undefined);
  assert.equal(secretOfLabel(undefined), undefined);
});
