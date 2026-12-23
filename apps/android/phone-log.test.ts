import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

/** The phone log (www/phone-log.js): kept short, and no personal data in it (Roee 14.12). */
type Log = { add: (tag: string, msg: string) => string; lines: () => string[]; text: () => string };
function load(): Log {
  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(new URL("./www/phone-log.js", import.meta.url), "utf8"), sandbox);
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
  return (sandbox.kesherPhoneLogFactory as { create: (s: unknown, now: () => number) => Log }).create(store, () => Date.UTC(2026, 11, 14, 21, 0, 0));
}

test("phone log: keeps the last 400 lines", () => {
  const log = load();
  for (let i = 0; i < 450; i++) log.add("nano", `line ${i}`);
  assert.equal(log.lines().length, 400);
  assert.match(log.lines()[0], /\[nano\] line 50$/);
});

test("phone log: personal data is taken out of each line", () => {
  const log = load();
  const line = log.add("chat", "failed http://10.0.0.2:7420/api/phone/log?token=abc a@b.co Bearer xyz123 +972501234567 key=sk-1234567890abcd");
  assert.doesNotMatch(line, /abc|a@b\.co|xyz123|501234567|sk-1234/);
  assert.match(line, /^12-14 21:00:00 \[chat\] failed http:\/\/10\.0\.0\.2:7420\/api\/phone\/log\?<query>/);
});

test("phone log: keys without a name next to them, and keys inside JSON, are taken out too", () => {
  const log = load();
  const google = "AI" + "za" + "SyD-1234567890abcdefghijklmnopqrstu";
  const line = log.add("chat", `failed ${google} and {"apiKey":"short-secret-1"} and sk-proj-abcdefgh12345`);
  assert.doesNotMatch(line, /1234567890abc|short-secret|abcdefgh12345/);
});
