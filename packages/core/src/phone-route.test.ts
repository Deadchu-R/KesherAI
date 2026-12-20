import { test } from "node:test";
import assert from "node:assert/strict";
import { routePhoneQuestion } from "./phone-route.js";

test("phone route: a game sends everything to a provider, even with a loaded model", () => {
  const r = routePhoneQuestion({ game: true, cpu: { loaded: true, allowedToLoad: true }, gpu: { loaded: true }, providers: 1 });
  assert.equal(r.to, "provider");
  assert.match(r.reason, /game/);
});

test("phone route: the loaded CPU model wins over a loaded GPU model", () => {
  assert.equal(routePhoneQuestion({ game: false, cpu: { loaded: true, allowedToLoad: false }, gpu: { loaded: true }, providers: 1 }).to, "cpu");
});

test("phone route: the GPU model answers only when it is already loaded", () => {
  assert.equal(routePhoneQuestion({ game: false, cpu: { loaded: false, allowedToLoad: false }, gpu: { loaded: true }, providers: 1 }).to, "gpu");
  assert.equal(routePhoneQuestion({ game: false, gpu: { loaded: false }, providers: 1 }).to, "provider");
});

test("phone route: a CPU model that is not loaded starts only where the hours allow", () => {
  assert.equal(routePhoneQuestion({ game: false, cpu: { loaded: false, allowedToLoad: true }, providers: 0 }).to, "cpu");
  const day = routePhoneQuestion({ game: false, cpu: { loaded: false, allowedToLoad: false }, providers: 2 });
  assert.equal(day.to, "provider");
  assert.match(day.reason, /by day/);
});

test("phone route: nothing available says so", () => {
  const r = routePhoneQuestion({ game: false, providers: 0 });
  assert.equal(r.to, "none");
  assert.match(r.reason, /no provider/);
});

test("phone route: a provider whose quota is out is named in the reason", () => {
  const r = routePhoneQuestion({ game: false, providers: 1, quotaOut: ["claude"] });
  assert.equal(r.to, "provider");
  assert.match(r.reason, /quota out: claude/);
  const none = routePhoneQuestion({ game: false, providers: 0, quotaOut: ["claude", "gemini"] });
  assert.equal(none.to, "none");
  assert.match(none.reason, /quota out: claude, gemini; no provider with quota left/);
});
