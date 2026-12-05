import { strict as assert } from "node:assert";
import { test } from "node:test";
import { constantTimeEqual, MATCH_CHOICES, NumberMatchStore, phoneView, secureRandomBelow } from "./number-match.js";

/** A store with a fake clock. */
function make() {
  const clock = { t: 1_000_000 };
  return { clock, store: new NumberMatchStore({ now: () => clock.t }) };
}

test("a code is two digits, with three different choices that include it", () => {
  for (let i = 0; i < 200; i++) {
    const v = new NumberMatchStore().issue(`a${i}`, 1000)!;
    assert.match(v.code, /^[1-9][0-9]$/);
    assert.equal(v.choices.length, MATCH_CHOICES);
    assert.equal(new Set(v.choices).size, MATCH_CHOICES);
    assert.ok(v.choices.includes(v.code));
    assert.ok(v.choices.every((c) => /^[1-9][0-9]$/.test(c)));
  }
});

test("secureRandomBelow stays in range", () => {
  for (let i = 0; i < 500; i++) {
    const n = secureRandomBelow(90);
    assert.ok(n >= 0 && n < 90);
  }
});

test("asking again for the same ask shows the same code", () => {
  const { store } = make();
  assert.deepEqual(store.issue("x", 5000), store.issue("x", 5000));
});

test("the right number passes once, and a replay is refused", () => {
  const { store } = make();
  const v = store.issue("x", 5000)!;
  assert.equal(store.check("x", v.code), "ok");
  assert.equal(store.check("x", v.code), "used");
  assert.equal(store.issue("x", 5000), undefined);
});

test("a wrong pick spends the code (no second try)", () => {
  const { store } = make();
  const v = store.issue("x", 5000)!;
  const wrong = v.choices.find((c) => c !== v.code)!;
  assert.equal(store.check("x", wrong), "wrong");
  assert.equal(store.check("x", v.code), "used");
});

test("a code is tied to its ask id", () => {
  const { store } = make();
  const a = store.issue("a", 5000)!;
  store.issue("b", 5000);
  assert.notEqual(store.check("b", a.code === store.issue("b", 5000)!.code ? "00" : a.code), "ok");
  assert.equal(store.check("nope", a.code), "none");
});

test("a code ends with the ask's time to live", () => {
  const { store, clock } = make();
  const v = store.issue("x", 5000)!;
  clock.t += 5000;
  assert.equal(store.isOpen("x"), false);
  assert.equal(store.check("x", v.code), "expired");
});

test("ended codes are forgotten after a minute", () => {
  const { store, clock } = make();
  store.issue("x", 1000);
  clock.t += 62_000;
  store.issue("y", 1000);
  assert.equal(store.check("x", "11"), "none");
});

test("the phone's view never carries the code field", () => {
  const { store } = make();
  const p = phoneView(store.issue("x", 5000)!);
  assert.equal("code" in p, false);
  assert.equal(p.choices.length, MATCH_CHOICES);
});

test("constantTimeEqual compares by value and length", () => {
  assert.ok(constantTimeEqual("42", "42"));
  assert.ok(!constantTimeEqual("42", "43"));
  assert.ok(!constantTimeEqual("42", "420"));
  assert.ok(!constantTimeEqual("", "4"));
});

test("drop forgets an ask", () => {
  const { store } = make();
  store.issue("x", 5000);
  store.drop("x");
  assert.equal(store.check("x", "11"), "none");
});
