import { test } from "node:test";
import assert from "node:assert/strict";
import { blockedField, looksLikeCard, loopbackAuth, routeUiAction } from "./webmcp-bridge.js";

const ok = { remoteAddress: "127.0.0.1", host: "127.0.0.1:7420", key: "k3y-value" };

test("loopbackAuth: only 127.0.0.1, a local Host, no web origin, the right key", () => {
  assert.equal(loopbackAuth(ok, "k3y-value"), undefined);
  assert.equal(loopbackAuth({ ...ok, remoteAddress: "::1", origin: "chrome-extension://abc" }, "k3y-value"), undefined);
  assert.equal(loopbackAuth({ ...ok, remoteAddress: "192.168.1.5" }, "k3y-value"), "not-local");
  assert.equal(loopbackAuth({ ...ok, host: "evil.example:7420" }, "k3y-value"), "bad-host", "DNS rebinding");
  assert.equal(loopbackAuth({ ...ok, origin: "https://evil.example" }, "k3y-value"), "bad-origin");
  assert.equal(loopbackAuth({ ...ok, key: "wrong-val" }, "k3y-value"), "wrong-key");
  assert.equal(loopbackAuth({ ...ok, key: "" }, ""), "wrong-key", "no key set refuses everyone");
});

test("looksLikeCard: Luhn-valid 13-19 digits", () => {
  assert.equal(looksLikeCard("4111 1111 1111 1111"), true);
  assert.equal(looksLikeCard("4111-1111-1111-1112"), false);
  assert.equal(looksLikeCard("12345"), false);
});

test("blockedField: password and card fields are blocked", () => {
  assert.equal(blockedField({ type: "password" }), "password");
  assert.equal(blockedField({ autocomplete: "one-time-code" }), "password");
  assert.equal(blockedField({ name: "user_pin" }), "password");
  assert.equal(blockedField({ label: "סיסמה" }), "password");
  assert.equal(blockedField({ label: 'textbox "Your passphrase"' }), "password", "browser_type's own check (secretFieldKind)");
  assert.equal(blockedField({ autocomplete: "cc-number" }), "card");
  assert.equal(blockedField({ name: "cvv" }), "card");
  assert.equal(blockedField({ label: "Expiry date" }), "card");
  assert.equal(blockedField({ type: "text", name: "note", value: "4111111111111111" }), "card");
  assert.equal(blockedField({ type: "email", name: "email", autocomplete: "email" }), undefined);
  assert.equal(blockedField({ type: "search", name: "q", value: "flights to rome" }), undefined);
});

test("routeUiAction: WebMCP when the page offers the tool, else the bridge; secrets blocked on both paths", () => {
  const page = [{ name: "add_to_cart", description: "Adds an item" }, { name: "pay_with_card", description: "Pays with a credit card number" }];
  assert.deepEqual(routeUiAction({ source: "extension", action: "add_to_cart", args: { id: "7" } }, page), { via: "webmcp", tool: page[0] });
  assert.deepEqual(routeUiAction({ source: "browser", action: "type", args: { text: "hello" } }, []), { via: "bridge" });
  assert.equal(routeUiAction({ source: "browser", action: "type", args: { text: "x" }, field: { type: "password" } }, []).via, "blocked");
  assert.equal(routeUiAction({ source: "extension", action: "type", args: { text: "4111 1111 1111 1111" } }, []).via, "blocked");
  assert.equal(routeUiAction({ source: "extension", action: "add_to_cart", args: { password: "hunter2" } }, page).via, "blocked");
  assert.equal(routeUiAction({ source: "extension", action: "pay_with_card", args: {} }, page).via, "blocked");
});
