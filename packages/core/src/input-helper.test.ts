import { test } from "node:test";
import assert from "node:assert/strict";
import { HELPER_SCRIPT, InputHelper, comboCommands, comboKeys, helperLine } from "./input-helper.js";
import type { UiaTransport } from "./uia-worker.js";

/** A fake helper process: it says "ready" (or ends at once) and records the lines written to it. */
function fake(mode: "ready" | "dies") {
  const lines: string[] = [];
  let onLine: (l: string) => void = () => undefined;
  let onExit: (c: number | null, e: string) => void = () => undefined;
  let killed = false;
  const t: UiaTransport = {
    write: (l) => void lines.push(...l.split("\n").filter(Boolean)),
    onLine: (fn) => ((onLine = fn), mode === "ready" && queueMicrotask(() => onLine("ready"))),
    onExit: (fn) => ((onExit = fn), mode === "dies" && queueMicrotask(() => onExit(1, "compile error"))),
    kill: () => (killed = true),
  };
  return { t, lines, killed: () => killed };
}

test("helper lines are fixed words and whole numbers; anything else is refused or clamped", () => {
  assert.equal(helperLine({ op: "move", x: 10.6, y: -3 }), "move 11 -3");
  assert.equal(helperLine({ op: "button", button: "right", down: true }), "down r");
  assert.equal(helperLine({ op: "button", button: "left", down: false }), "up l");
  assert.equal(helperLine({ op: "wheel", delta: -999999 }), "wheel -12000");
  assert.equal(helperLine({ op: "key", vk: 0x5b, down: false }), "key 91 u");
  assert.throws(() => helperLine({ op: "move", x: NaN, y: 0 }));
  assert.throws(() => helperLine({ op: "move", x: "1; calc" as unknown as number, y: 0 }));
});

test("combos: the Windows key, arrows, letters and function keys map to virtual keys; unknown names do not", () => {
  assert.deepEqual(comboKeys("win"), [0x5b]);
  assert.deepEqual(comboKeys("Win+Left"), [0x5b, 0x25]);
  assert.deepEqual(comboKeys("ctrl+shift+t"), [0x11, 0x10, 0x54]);
  assert.deepEqual(comboKeys("alt+f4"), [0x12, 0x73]);
  assert.equal(comboKeys("win+bogus"), undefined);
  assert.equal(comboKeys(""), undefined);
  assert.deepEqual(comboCommands([0x5b, 0x25]).map(helperLine), ["key 91 d", "key 37 d", "key 37 u", "key 91 u"]);
});

test("the script reads commands from stdin and compiles its C# class once", () => {
  assert.equal((HELPER_SCRIPT.match(/Add-Type/g) ?? []).length, 1);
  for (const w of ["'move'", "'down'", "'up'", "'wheel'", "'key'", "ReadLine"]) assert.ok(HELPER_SCRIPT.includes(w), w);
});

test("InputHelper: starts once, waits for ready, keeps the order of commands", async () => {
  const f = fake("ready");
  let starts = 0;
  const h = new InputHelper(() => (starts++, f.t));
  assert.equal(await h.send({ op: "move", x: 1, y: 2 }), true);
  assert.equal(await h.send({ op: "button", button: "left", down: true }, { op: "button", button: "left", down: false }), true);
  assert.equal(starts, 1);
  assert.deepEqual(f.lines, ["move 1 2", "down l", "up l"]);
});

test("InputHelper: a helper that cannot start is given up on (the caller falls back), not retried every move", async () => {
  const f = fake("dies");
  let starts = 0;
  const h = new InputHelper(() => (starts++, f.t));
  assert.equal(await h.send({ op: "move", x: 1, y: 2 }), false);
  assert.equal(await h.send({ op: "move", x: 3, y: 4 }), false);
  assert.equal(starts, 1);
  assert.deepEqual(f.lines, []);
});
