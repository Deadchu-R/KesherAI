import assert from "node:assert/strict";
import { test } from "node:test";
import { chromeUserAgent } from "./user-agent.js";

test("chromeUserAgent: drops Electron and the app's tokens, keeps the real Chrome version", () => {
  const plain = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.205 Safari/537.36";
  assert.equal(chromeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) kesher/0.6.1 Chrome/134.0.6998.205 Electron/35.1.0 Safari/537.36"), plain);
  assert.equal(chromeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @kesher/desktop/0.6.1 Chrome/134.0.6998.205 Electron/35.1.0 Safari/537.36"), plain);
  assert.equal(chromeUserAgent(plain), plain);
});
