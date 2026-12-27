/** The "Build your own hub" wizard: its step states, and both languages (render test, no network). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: unknown }).React = React;
const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
g.location ??= { hash: "#/", href: "http://localhost/", search: "", pathname: "/" };
g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
g.sessionStorage ??= g.localStorage;
g.window ??= globalThis;
g.document ??= { documentElement: {} };

// The components import ui/Button, which imports a stylesheet node cannot load.
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { HubWizardView } = await import("./HubWizard.js");
const { HUB_STEPS, hubStepState } = await import("./hub-wizard-view.js");
const { setLocale } = await import("../i18n.js");

const noop = () => undefined;
const draw = (p: Partial<Parameters<typeof HubWizardView>[0]>) => renderToStaticMarkup(createElement(HubWizardView, { address: "", paired: false, pairedElsewhere: false, saved: false, busy: false, onAddress: noop, onCheck: noop, onSave: noop, ...p }));
const ok = (allowedEmail: boolean, googleClientId: boolean) => ({ url: "https://h.example", state: "ok" as const, setup: { allowedEmail, googleClientId } });

test("step states follow the check: nothing is called done without it", () => {
  const states = (c?: Parameters<typeof hubStepState>[1], paired = false) => HUB_STEPS.map((s) => hubStepState(s.id, c, paired));
  assert.deepEqual(states(), ["manual", "unknown", "unknown", "unknown", "unknown"]);
  assert.deepEqual(states(ok(false, true)), ["manual", "done", "done", "todo", "todo"]);
  assert.deepEqual(states(ok(true, true), true), ["manual", "done", "done", "done", "done"]);
  assert.deepEqual(states({ url: "https://h.example", state: "old" }), ["manual", "done", "unknown", "unknown", "todo"]);
  assert.deepEqual(states({ url: "https://h.example", state: "unreachable" }), ["manual", "todo", "unknown", "unknown", "todo"]);
});

for (const loc of ["he", "en"] as const) {
  test(`the wizard draws five steps with their links and no field for a key (${loc})`, () => {
    setLocale(loc);
    const html = draw({});
    assert.equal(html.match(/<li/g)?.length, 5);
    assert.equal(html.match(/<input/g)?.length, 1, "only the hub's address is asked");
    assert.doesNotMatch(html, /type="password"/);
    for (const link of ["github.com/Deadchu-R/KesherAI/fork", "dash.cloudflare.com", "console.cloud.google.com/apis/credentials", "apps/hub", "GOOGLE_CLIENT_ID", "ALLOWED_EMAIL"]) assert.ok(html.includes(link), link);
    assert.ok(html.includes(loc === "he" ? "בדוק" : "Check"));
    const found = draw({ address: "https://h.example", check: ok(true, false) });
    assert.ok(found.includes("https://h.example/#pair"));
    assert.ok(found.includes(loc === "he" ? "שמור את הכתובת" : "Save this address"));
    assert.doesNotMatch(draw({ check: ok(true, true), pairedElsewhere: true }), />(Save this address|שמור את הכתובת)</);
  });
}
