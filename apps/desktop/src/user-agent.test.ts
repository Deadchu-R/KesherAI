import assert from "node:assert/strict";
import { test } from "node:test";
import { automationSwitches, chromeUserAgent, cleanClientHints, googleSignInUserAgent } from "./user-agent.js";

test("chromeUserAgent: drops Electron and the app's tokens, keeps the real Chrome version", () => {
  const plain = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.205 Safari/537.36";
  assert.equal(chromeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) kesher/0.6.1 Chrome/134.0.6998.205 Electron/35.1.0 Safari/537.36"), plain);
  assert.equal(chromeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @kesher/desktop/0.6.1 Chrome/134.0.6998.205 Electron/35.1.0 Safari/537.36"), plain);
  assert.equal(chromeUserAgent(plain), plain);
});

test("googleSignInUserAgent: the same Chrome agent without its version (Ferdium's Google sign-in agent)", () => {
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.205 Safari/537.36";
  assert.equal(googleSignInUserAgent(ua), "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome Safari/537.36");
  assert.ok(!/Electron/.test(googleSignInUserAgent(chromeUserAgent(`${ua.replace(" Safari", " Electron/35.1.0 Safari")}`))));
});

test("cleanClientHints: no Electron brand in Sec-CH-UA, the real brands kept, other headers untouched", () => {
  const plain = { "sec-ch-ua": '"Chromium";v="134", "Not:A-Brand";v="24"', accept: "*/*" };
  assert.equal(cleanClientHints(plain), plain);
  const out = cleanClientHints({ "Sec-CH-UA": '"Chromium";v="134", "Electron";v="35", "Not:A-Brand";v="24"', "sec-ch-ua-full-version-list": '"Electron";v="35.1.0", "Chromium";v="134.0.6998.205"' });
  assert.equal(out["Sec-CH-UA"], '"Chromium";v="134", "Not:A-Brand";v="24"');
  assert.equal(out["sec-ch-ua-full-version-list"], '"Chromium";v="134.0.6998.205"');
  // Consistent with the user agent: the brands' Chromium version is the agent's Chrome version.
  const ua = chromeUserAgent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) kesher/0.6 Chrome/134.0.6998.205 Electron/35.1.0 Safari/537.36");
  assert.equal(/Chrome\/(\d+)/.exec(ua)?.[1], /"Chromium";v="(\d+)"/.exec(out["Sec-CH-UA"]!)?.[1]);
});

test("automationSwitches: the switches that would set navigator.webdriver are found (KesherAI starts with none)", () => {
  assert.deepEqual(automationSwitches(() => false), []);
  assert.deepEqual(automationSwitches((n) => n === "enable-automation"), ["enable-automation"]);
});
