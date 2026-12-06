import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * Source guards for the phone app's connect page (www/index.html) and the on-device model plugin. Neither has a
 * JVM or browser test setup, so these check the wiring that must not come back out.
 */
const html = readFileSync(new URL("./www/index.html", import.meta.url), "utf8");
const plugin = readFileSync(new URL("./plugins/llm/android/src/main/java/dev/kesherai/llm/OnDeviceModelPlugin.java", import.meta.url), "utf8");

test("a kesherai://connect link that launches the app shows the confirm card and never connects by itself", () => {
  assert.match(html, /if \(launch && globalThis\.kesherLink\) return askToConnect\(launch\);/);
  assert.doesNotMatch(html, /connect\(launch\)/, "the launch link is connected without the confirm card");
  assert.doesNotMatch(html, /const saved = launch/, "the launch link is put in the address box and saved as if trusted");
});

test("every deep-link path goes through the confirm card, only the card's Connect button switches", () => {
  const uses = html.match(/connectDeepLink\(/g) ?? [];
  // the definition, the card's Connect button and the QR scan (the person's own act of pointing the camera)
  assert.equal(uses.length, 3);
  assert.match(html, /btn\(t\("connect"\), \(\) => \{ veil\.remove\(\); connectDeepLink\(d\); \}\)/);
  assert.match(html, /appUrlOpen[\s\S]{0,200}askToConnect\(d\)/);
});

test("the on-device model plugin caps the prompt before the model gets it", () => {
  assert.match(plugin, /MAX_PROMPT_CHARS = 9000/);
  assert.match(plugin, /prompt = capPrompt\(prompt\)/);
  assert.match(plugin, /nano\(\)\.generate\(capped,/);
});
