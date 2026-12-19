import { test } from "node:test";
import assert from "node:assert/strict";
import { isSecretField, MAGIC_TAB_DEBOUNCE_MS, MagicTabController, nextWord, type MagicTabOptions, type MagicTabRequest } from "./magic-tab.js";

/** A fake clock: timers run only when the test calls `tick`. */
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (h: unknown) => {
      timers.delete(h as number);
    },
    tick(ms: number) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
    pending: () => timers.size,
  };
}

/** A completion function whose answers the test resolves by hand, in any order. */
function manualComplete() {
  const calls: { req: MagicTabRequest; resolve: (s: string) => void }[] = [];
  const complete = (req: MagicTabRequest) => new Promise<string>((resolve) => calls.push({ req, resolve }));
  return { calls, complete };
}

/** Lets awaited promises settle. */
const flush = () => new Promise<void>((r) => setImmediate(r));

function setup(extra: Partial<MagicTabOptions> = {}) {
  const clock = fakeTimers();
  const api = manualComplete();
  const shown: (string | null)[] = [];
  const c = new MagicTabController({
    complete: api.complete,
    onSuggestion: (s) => shown.push(s),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...extra,
  });
  return { c, clock, api, shown };
}

test("debounce: no request before 220 ms of quiet, one request after", () => {
  const { c, clock, api } = setup();
  assert.equal(MAGIC_TAB_DEBOUNCE_MS, 220);
  c.input("Hel");
  clock.tick(100);
  c.input("Hell");
  clock.tick(219);
  assert.equal(api.calls.length, 0);
  clock.tick(1);
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].req.text, "Hell");
  assert.equal(clock.pending(), 0);
});

test("stale completion never overwrites a newer keystroke", async () => {
  const { c, clock, api } = setup();
  c.input("Hello");
  clock.tick(220);
  const first = api.calls[0];
  c.input("Hello w"); // newer keystroke while the first request is in flight
  assert.equal(first.req.signal.aborted, true);
  first.resolve(" world from the past");
  await flush();
  assert.equal(c.suggestion, null);
  clock.tick(220);
  const second = api.calls[1];
  assert.ok(second.req.epoch > first.req.epoch);
  second.resolve("orld");
  await flush();
  assert.equal(c.suggestion, "orld");
});

test("an out-of-order answer that arrives after the newer one is dropped", async () => {
  const { c, clock, api } = setup();
  c.input("a");
  clock.tick(220);
  c.input("ab");
  clock.tick(220);
  api.calls[1].resolve("c new");
  await flush();
  api.calls[0].resolve("z old");
  await flush();
  assert.equal(c.suggestion, "c new");
});

test("password and secret fields never request or emit suggestions", async () => {
  const fields = [
    { type: "password" },
    { type: "PASSWORD" },
    { autocomplete: "current-password" },
    { autocomplete: "one-time-code" },
    { autocomplete: "cc-number" },
    { name: "api_key" },
    { id: "githubToken" },
    { name: "client-secret" },
    { secret: true },
  ];
  for (const field of fields) {
    const { c, clock, api, shown } = setup();
    c.input("hunter", field);
    clock.tick(1000);
    await flush();
    assert.equal(api.calls.length, 0, JSON.stringify(field));
    assert.deepEqual(shown, [], JSON.stringify(field));
    assert.equal(c.suggestion, null);
  }
  assert.equal(isSecretField({ type: "text", name: "message" }), false);
  assert.equal(isSecretField({ type: "email", autocomplete: "email" }), false);
});

test("a field that turns secret while a request is in flight shows nothing", async () => {
  const { c, clock, api } = setup();
  c.input("abc", { type: "text" });
  clock.tick(220);
  c.input("abc", { type: "password" });
  api.calls[0].resolve("def");
  await flush();
  assert.equal(c.suggestion, null);
});

test("Tab accepts a word at a time by default, then the rest; full mode takes all", async () => {
  const { c, clock, api } = setup();
  c.input("Dear");
  clock.tick(220);
  api.calls[0].resolve(" team, thanks");
  await flush();
  assert.deepEqual(c.key("Tab"), { handled: true, insert: " team," });
  assert.equal(c.suggestion, " thanks");
  assert.deepEqual(c.key("Tab", { full: true }), { handled: true, insert: " thanks" });
  assert.equal(c.suggestion, null);
  assert.deepEqual(c.key("Tab"), { handled: false, insert: "" });

  const s = setup({ tabAccepts: "full" });
  s.c.input("Dear");
  s.clock.tick(220);
  s.api.calls[0].resolve(" team, thanks");
  await flush();
  assert.deepEqual(s.c.key("Tab"), { handled: true, insert: " team, thanks" });
  assert.deepEqual(s.c.key("Tab", { shiftKey: true }), { handled: false, insert: "" });
});

test("Esc dismisses; a late answer after Esc is dropped", async () => {
  const { c, clock, api } = setup();
  c.input("Hi");
  clock.tick(220);
  api.calls[0].resolve(" there");
  await flush();
  assert.deepEqual(c.key("Escape"), { handled: true, insert: "" });
  assert.equal(c.suggestion, null);
  assert.deepEqual(c.key("Escape"), { handled: false, insert: "" });

  c.input("Hi t");
  clock.tick(220);
  c.key("Escape"); // nothing shown yet, but the request in flight must die
  c.dismiss();
  api.calls[1].resolve("here");
  await flush();
  assert.equal(c.suggestion, null);
});

test("typing the ghost text keeps it; diverging dismisses it", async () => {
  const { c, clock, api } = setup();
  c.input("Good");
  clock.tick(220);
  api.calls[0].resolve(" morning");
  await flush();
  c.input("Good m");
  assert.equal(c.suggestion, "orning");
  c.input("Good mx");
  assert.equal(c.suggestion, null);
});

test("nextWord keeps the leading space and punctuation", () => {
  assert.equal(nextWord(" team, thanks"), " team,");
  assert.equal(nextWord("word"), "word");
  assert.equal(nextWord("  "), "  ");
});
