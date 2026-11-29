import assert from "node:assert/strict";
import { test } from "node:test";
import { browserChoice, webUrl } from "./open-in-browser";

const bridge = { call: async () => true, privateTabs: true };

test("private only in the desktop app's own browser, never claimed on the phone", () => {
  assert.equal(browserChoice({ remote: false, bridge }), "private");
  assert.equal(browserChoice({ remote: true, bridge }), "plain"); // Remote: the pane is on the PC, not here.
  assert.equal(browserChoice({ remote: true }), "plain"); // The phone.
  assert.equal(browserChoice({ remote: false }), "plain"); // A plain browser on the PC.
  assert.equal(browserChoice({ remote: false, bridge: { call: bridge.call } }), "plain"); // An app without private tabs.
});

test("only http(s) addresses open", () => {
  assert.equal(webUrl("https://www.aviasales.com/search/TLV0103ROM1"), "https://www.aviasales.com/search/TLV0103ROM1");
  for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "", "  ", "https://a:b@x.com", 1, null]) assert.equal(webUrl(bad), undefined, String(bad));
});
