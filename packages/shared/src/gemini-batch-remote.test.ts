import assert from "node:assert/strict";
import { test } from "node:test";
import { BATCH_REMOTE, connectorPrompt, docParts, isSecurityItem, linkPrompt, parseBatchGet, parseBatchMode } from "./gemini-batch-remote.js";

const utf8 = (s: string) => new TextEncoder().encode(s).length;

test("parseBatchGet: a copy id or a link id (not both, not neither), part 1 by default and within the range", () => {
  assert.deepEqual(parseBatchGet({ copy: "m4k2x1-1" }), { ok: true, value: { copy: "m4k2x1-1", part: 1 } });
  assert.deepEqual(parseBatchGet({ link: "A".repeat(22), part: 3 }), { ok: true, value: { link: "A".repeat(22), part: 3 } });
  for (const bad of [{}, { copy: "x" }, { copy: "a-1", link: "A".repeat(22) }, { link: "short" }, { copy: "a-1", part: 0 }, { copy: "a-1", part: 1.5 }, { copy: "a-1", part: BATCH_REMOTE.maxParts + 1 }, { copy: "a-1", part: "2" }]) assert.equal(parseBatchGet(bad).ok, false, JSON.stringify(bad));
});

test("parseBatchMode: only the three modes", () => {
  assert.equal(parseBatchMode("link"), "link");
  assert.equal(parseBatchMode("LINK"), undefined);
  assert.equal(parseBatchMode(undefined), undefined);
});

test("docParts: every part within the byte size, at line ends, joined back exactly; Hebrew and a long line too", () => {
  const text = Array.from({ length: 400 }, (_, i) => `שורה ${i}: ${"עיצוב ".repeat(i % 7)}line ${i}`).join("\n") + `\n${"x".repeat(20_000)}\n😀${"ש".repeat(5000)}`;
  const parts = docParts(text, 4000);
  assert.equal(parts.join(""), text);
  assert.ok(parts.length > 5);
  for (const p of parts) assert.ok(utf8(p) <= 4000, `${utf8(p)}`);
  assert.ok(parts.slice(0, 2).every((p) => p.endsWith("\n")), "cut at line ends where it can");
  assert.ok(parts.every((p) => !/^[\udc00-\udfff]/.test(p)), "never inside a character");
  assert.deepEqual(docParts(""), [""]);
  assert.deepEqual(docParts("short"), ["short"]);
});

test("isSecurityItem: security words in the title or brief (English and Hebrew); ordinary screens are not", () => {
  assert.equal(isSecurityItem({ title: "Fix XSS in the chat", prompt: "" }), true);
  assert.equal(isSecurityItem({ title: "Settings", prompt: "Store the API key encrypted" }), true);
  assert.equal(isSecurityItem({ title: "מסך אבטחה", prompt: "" }), true);
  assert.equal(isSecurityItem({ title: "Token line under answers", prompt: "Show the tokens each answer used" }), false, "usage tokens are not security");
  assert.equal(isSecurityItem({ title: "עיצוב: מסך הבריאות", prompt: "A new look for the health page" }), false);
});

test("prompts: short, name the copy, its keys, the tools and the parts or the link; say what to do without them", () => {
  const c = connectorPrompt("ab12-1", ["design:t1", "code:c2"], 3);
  assert.ok(c.length < 800, `${c.length}`);
  assert.match(c, /copy ab12-1: 2 tasks \(design:t1, code:c2\)/);
  assert.match(c, /kesher_batch_get with copy "ab12-1" and part 1, then parts 2 to 3/);
  assert.match(c, /kesher_batch_claim first/);
  assert.match(c, /No KesherAI connector here/);
  assert.doesNotMatch(connectorPrompt("ab12-1", ["design:t1"], 1), /part 1|1 tasks/);
  const l = linkPrompt("https://hub.example/gb/AAAAAAAAAAAAAAAAAAAAAA", "ab12-2", ["design:t3"]);
  assert.match(l, /https:\/\/hub\.example\/gb\/A{22}/);
  assert.match(l, /Cannot open the KesherAI link/);
  assert.ok(l.length < 800);
});
