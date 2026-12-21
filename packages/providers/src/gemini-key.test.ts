import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGeminiKey } from "./gemini-key.js";

const KEY = "a".repeat(30);
const reply = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;

test("checkGeminiKey: empty and badly formed keys never reach the network", async () => {
  const boom = (async () => { throw new Error("called"); }) as unknown as typeof fetch;
  assert.equal((await checkGeminiKey("  ", boom)).reason, "empty");
  assert.equal((await checkGeminiKey("bad key!", boom)).reason, "format");
});

test("checkGeminiKey: good key gives advice, rejected and failing calls do not", async () => {
  const ok = await checkGeminiKey(KEY, reply(200));
  assert.ok(ok.ok && ok.advice.length > 0);
  assert.equal((await checkGeminiKey(KEY, reply(403))).reason, "rejected");
  assert.equal((await checkGeminiKey(KEY, reply(500))).reason, "network");
});
