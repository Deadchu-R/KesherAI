import { test } from "node:test";
import assert from "node:assert/strict";
import { inTailnet, parseTailnet } from "./own-tailnet.js";

test("parseTailnet: every way of typing the name gives <name>.ts.net (made-up names)", () => {
  for (const t of ["tail1234", "Tail1234.ts.net", " tail1234.ts.net. ", "my-pc.tail1234.ts.net", "https://my-pc.tail1234.ts.net:7420/x"]) assert.equal(parseTailnet(t), "tail1234.ts.net", t);
  assert.equal(parseTailnet("cat-crocodile"), "cat-crocodile.ts.net");
  assert.equal(parseTailnet(""), "");
  assert.equal(parseTailnet("   "), "");
});

test("parseTailnet: refuses what is not a tailnet name", () => {
  for (const t of ["-tail", "tail-", "tail_1", "two words", "evil.com", "tail1234.ts.net.evil.com", "a".repeat(64), "http://", "ftp://x y", "x".repeat(400)]) assert.equal(parseTailnet(t), null, t);
});

test("inTailnet: the tailnet itself and its machines only", () => {
  assert.equal(inTailnet("pc.tail1234.ts.net", "tail1234.ts.net"), true);
  assert.equal(inTailnet("tail1234.ts.net", "tail1234.ts.net"), true);
  assert.equal(inTailnet("pc.xtail1234.ts.net", "tail1234.ts.net"), false);
  assert.equal(inTailnet("pc.tail1234.ts.net", ""), false);
});
