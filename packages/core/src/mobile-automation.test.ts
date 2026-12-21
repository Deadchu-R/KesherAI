import { test } from "node:test";
import assert from "node:assert/strict";
import { detectMobileHandoff, guardMobileStep, isDeniedApp, normalizeMobileConfig } from "./mobile-automation.js";

const cfg = normalizeMobileConfig({ appDenylist: ["com.example.secret"], maxSteps: 3 });

test("mobile: denylist matches exact names and .* prefixes, user entries are added", () => {
  assert.equal(isDeniedApp("com.example.secret", cfg.appDenylist), true);
  assert.equal(isDeniedApp("com.bitwarden.vault", cfg.appDenylist), true);
  assert.equal(isDeniedApp("com.android.chrome", cfg.appDenylist), false);
  assert.equal(normalizeMobileConfig({ maxSteps: 9999 }).maxSteps, 500);
  assert.equal(normalizeMobileConfig("junk").maxSteps, 25);
});

test("mobile: a simulated login screen halts and shows a foreground prompt", () => {
  const d = guardMobileStep({ app: "com.android.chrome", title: "Sign in", labels: ["Email"] }, 0, cfg);
  assert.equal(d.action, "halt");
  assert.equal(d.halt, "login");
  assert.equal(d.prompt?.kind, "handoff");
  assert.equal(guardMobileStep({ app: "com.shop", hasPasswordField: true }, 0, cfg).halt, "login");
});

test("mobile: a simulated payment screen halts (English and Hebrew)", () => {
  assert.equal(guardMobileStep({ app: "com.shop", labels: ["Card number", "CVV"] }, 1, cfg).halt, "payment");
  const he = guardMobileStep({ app: "com.shop", title: "תשלום" }, 1, cfg);
  assert.equal(he.halt, "payment");
  assert.equal(he.prompt?.kind, "handoff");
});

test("mobile: denied app and step cap halt; a normal screen runs", () => {
  assert.equal(guardMobileStep({ app: "com.paypal.android.p2pmobile" }, 0, cfg).halt, "denied-app");
  assert.equal(guardMobileStep({ app: "com.android.chrome", title: "News" }, 3, cfg).halt, "step-cap");
  assert.equal(guardMobileStep({ app: "com.android.chrome", title: "News" }, 2, cfg).action, "run");
  assert.equal(detectMobileHandoff({ app: "x", title: "Weather" }), undefined);
});
