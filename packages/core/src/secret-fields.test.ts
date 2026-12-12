import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { isCardLabel, keyAllowedInSecretField, secretFieldOf, secretFieldRefusal, type FieldFacts, type SecretFieldKind } from "./secret-fields.js";

/** Fields and what they are: by type, autocomplete, then the name/id/aria-label/placeholder/label heuristics. */
const CASES: Array<[FieldFacts, SecretFieldKind | undefined]> = [
  [{ tag: "input", attrs: { type: "password", name: "x" } }, "password"],
  [{ tag: "INPUT", attrs: { type: "PASSWORD" } }, "password"],
  [{ tag: "input", attrs: { type: "text", autocomplete: "current-password" } }, "password"],
  [{ tag: "input", attrs: { autocomplete: "section-login new-password" } }, "password"],
  [{ tag: "input", attrs: { autocomplete: "one-time-code", inputmode: "numeric" } }, "otp"],
  [{ tag: "input", attrs: { autocomplete: "cc-number" } }, "card"],
  [{ tag: "input", attrs: { autocomplete: "billing cc-csc" } }, "card"],
  [{ tag: "input", attrs: { autocomplete: "cc-exp" } }, "card"],
  [{ tag: "select", attrs: { autocomplete: "cc-exp-month" } }, "card"],
  [{ tag: "input", attrs: { name: "cardNumber" } }, "card"],
  [{ tag: "input", attrs: { id: "billing_cc_number" } }, "card"],
  [{ tag: "input", attrs: { "aria-label": "Security code (CVV)" } }, "card"],
  [{ tag: "input", attrs: { placeholder: "CVC" } }, "card"],
  [{ tag: "input", attrs: { name: "exp_month" } }, "card"],
  [{ tag: "input", attrs: { placeholder: "MM / YY" } }, "card"],
  [{ tag: "input", attrs: { "aria-label": "מספר כרטיס" } }, "card"],
  [{ tag: "input", attrs: {}, label: "Credit card" }, "card"],
  [{ tag: "input", attrs: { name: "user_pwd" } }, "password"],
  [{ tag: "input", attrs: { "aria-label": "סיסמה" } }, "password"],
  [{ tag: "input", attrs: { name: "otp" } }, "otp"],
  [{ tag: "div", attrs: { contenteditable: "true", "aria-label": "Card number" } }, "card"],
  // Ordinary fields and non-fields.
  [{ tag: "input", attrs: { type: "email", name: "email", autocomplete: "email" } }, undefined],
  [{ tag: "input", attrs: { name: "cc-name", autocomplete: "cc-name" } }, undefined],
  [{ tag: "input", attrs: { name: "account_number" } }, undefined],
  [{ tag: "input", attrs: { type: "submit", name: "password_submit" } }, undefined],
  [{ tag: "input", attrs: { type: "checkbox", "aria-label": "Remember password" } }, undefined],
  [{ tag: "button", attrs: { "aria-label": "Card number help" } }, undefined],
  [{ tag: "a", attrs: {}, label: "Forgot password?" }, undefined],
  [{ tag: "input", attrs: { name: "footprint" } }, undefined],
];

test("secret fields: passwords, codes and card fields are found by type, autocomplete and their words", () => {
  for (const [facts, kind] of CASES) assert.equal(secretFieldOf(facts), kind, JSON.stringify(facts));
  // A snapshot line without a tag: only the words count.
  assert.equal(secretFieldOf({ label: 'textbox "Card number"' }), "card");
  assert.equal(secretFieldOf({ label: 'textbox "Search"' }), undefined);
});

test("secret fields: card labels, allowed keys and the refusal", () => {
  assert.equal(isCardLabel('textbox "Card number"'), true);
  assert.equal(isCardLabel('field (text) "CVC"'), true);
  assert.equal(isCardLabel('textbox "Name on card"'), false);
  assert.equal(isCardLabel(undefined), false);
  for (const k of ["Tab", "Shift+Tab", "Escape", "Enter", "ArrowDown"]) assert.equal(keyAllowedInSecretField(k), true, k);
  for (const k of ["a", "4", "Space", "Backspace", "Delete", "Control+v", "Meta+c", "Control+a", "Alt+Tab"]) assert.equal(keyAllowedInSecretField(k), false, k);
  assert.match(secretFieldRefusal("card", "write"), /^Refused: this is a payment-card field.*never types into/);
  assert.match(secretFieldRefusal("password", "read"), /^Refused: this is a password field.*never reads/);
});

// apps/browser-extension/page.js keeps its own copy of the rules (it runs inside pages): run it with fake elements.
const PAGE_JS = readFileSync(fileURLToPath(new URL("../../../apps/browser-extension/page.js", import.meta.url)), "utf8");

/** A fake element with attributes, a value and labels. */
function fakeEl(f: FieldFacts, value = "4111 1111 1111 1111") {
  const attrs: Record<string, string> = Object.fromEntries(Object.entries(f.attrs ?? {}).filter(([, v]) => v !== undefined)) as Record<string, string>;
  return {
    tagName: (f.tag ?? "input").toUpperCase(),
    getAttribute: (n: string) => (n in attrs ? attrs[n] : null),
    setAttribute: (n: string, v: string) => void (attrs[n] = v),
    labels: f.label ? [{ textContent: f.label }] : [],
    getBoundingClientRect: () => ({ width: 100, height: 20 }),
    innerText: "",
    value,
    focus: () => undefined,
    dispatchEvent: () => true,
  };
}

/** page.js in a sandbox whose document holds the given elements. */
function pageWith(els: Array<ReturnType<typeof fakeEl>>) {
  const typed: string[] = [];
  const ctx = vm.createContext({
    document: { querySelectorAll: () => els, querySelector: () => els[0], title: "Pay", body: { innerText: "Checkout" } },
    getComputedStyle: () => ({ visibility: "visible", display: "block" }),
    window: { getSelection: () => "" },
    location: { href: "https://shop.test/pay" },
    Event: class {},
    KeyboardEvent: class {},
    HTMLInputElement: { prototype: {} },
    HTMLTextAreaElement: { prototype: {} },
  });
  // A property setter on the fake prototype: page.js calls its descriptor's set.
  Object.defineProperty(ctx.HTMLInputElement.prototype, "value", { set: (v: string) => void typed.push(v), configurable: true });
  vm.runInContext(PAGE_JS, ctx);
  return { ctx, typed };
}

test("secret fields: page.js agrees with secret-fields.ts, refuses typing and hides the values it reads", () => {
  for (const [facts, kind] of CASES) {
    if (!facts.tag || facts.tag.toLowerCase() === "a" || facts.tag.toLowerCase() === "button") continue;
    const el = fakeEl(facts);
    const { ctx, typed } = pageWith([el]);
    const r = vm.runInContext("typeRef(1, 'hello', false)", ctx) as true | { error: string };
    if (kind) {
      assert.equal(typeof r === "object" && /^Refused: this is/.test(r.error), true, `${JSON.stringify(facts)} should be refused`);
      assert.deepEqual(typed, []);
      const read = vm.runInContext("readPage()", ctx) as { elements: string[] };
      assert.doesNotMatch(read.elements.join("\n"), /4111/, JSON.stringify(facts));
      assert.match(read.elements[0]!, /\(hidden\)"$/);
    } else assert.equal(r, true, `${JSON.stringify(facts)} should be typed into`);
  }
  // A card field's read label still says it is a card field, so browser_type refuses it by label too.
  const { ctx } = pageWith([fakeEl({ tag: "input", attrs: { autocomplete: "cc-number", type: "text" } })]);
  const read = vm.runInContext("readPage()", ctx) as { elements: string[] };
  assert.equal(isCardLabel(read.elements[0]!.replace(/^\d+:\s*/, "")), true);
});
