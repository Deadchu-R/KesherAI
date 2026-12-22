import { test } from "node:test";
import assert from "node:assert/strict";
import type { CliRun } from "./unity-cli.js";
import { injectUnityInput, inputFlags } from "./unity-input.js";

test("an input frame becomes clamped command flags; a bad one is refused in both languages", () => {
  assert.deepEqual(inputFlags({ move: [0, 2], jump: true, holdMs: 50_000 }), { flags: ["--move", "[0,1]", "--jump", "true", "--hold", "10000"] });
  assert.deepEqual(inputFlags({ interact: true }), { flags: ["--interact", "true", "--hold", "250"] });
  const bad = inputFlags({ move: [1, Number.NaN] });
  assert.ok("error" in bad && bad.error.en.includes("two numbers") && bad.error.he.length > 0);
  assert.ok("error" in inputFlags({}));
});

test("injectUnityInput talks only to the open editor and explains each refusal", async () => {
  const calls: string[][] = [];
  let answer: CliRun = { code: 0, stdout: JSON.stringify(JSON.stringify({ ok: true, playing: true })), stderr: "" };
  const unity = { activeProject: "/p", cliRaw: async (args: string[]) => (calls.push(args), answer) };
  assert.deepEqual(await injectUnityInput(unity, { move: [0, 1], holdMs: 500 }), { ok: true, playing: true });
  assert.deepEqual(calls[0]!.slice(0, 2), ["command", "kesher_inject_input"]);
  assert.ok(calls[0]!.includes("/p") && !calls[0]!.includes("run"));

  answer = { code: 0, stdout: JSON.stringify(JSON.stringify({ ok: false, playing: false })), stderr: "" };
  const notPlaying = await injectUnityInput(unity, { jump: true });
  assert.ok("error" in notPlaying && /Play/.test(notPlaying.error.en));

  answer = { code: 0, stdout: JSON.stringify(JSON.stringify({ ok: false, legacy: true })), stderr: "" };
  const legacy = await injectUnityInput(unity, { jump: true });
  assert.ok("error" in legacy && /Input System/.test(legacy.error.en));

  answer = { code: 1, stdout: "", stderr: "Unknown command kesher_inject_input" };
  const old = await injectUnityInput(unity, { jump: true });
  assert.ok("error" in old && /older/.test(old.error.en));

  const none = await injectUnityInput({ activeProject: undefined, cliRaw: unity.cliRaw }, { jump: true });
  assert.ok("error" in none && /Open a Unity project/.test(none.error.en));
  assert.equal(calls.length, 4);
});
