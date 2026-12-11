import { test } from "node:test";
import assert from "node:assert/strict";
import { asleepBadge, checkConnectorUrl, connectorId, needingSignIn, scopeHint, scopesFromSignInUrl, scopesOf, signInDone, signInLine } from "./connector-sign-in";

const conn = (id: string, state: string, extra: Partial<{ enabled: boolean; transport: "stdio" | "http" }> = {}) => ({ id, name: id, enabled: true, transport: "http" as const, status: { state }, ...extra });

test("the chat card asks only about connectors that are on, online and waiting for a sign-in", () => {
  const list = [conn("a", "needs-sign-in"), conn("b", "ready"), conn("c", "needs-sign-in", { enabled: false }), conn("d", "needs-sign-in"), conn("e", "needs-sign-in", { transport: "stdio" })];
  assert.deepEqual(needingSignIn(list, new Set(["d"])).map((s) => s.id), ["a"]);
});

test("a signed-in connector that needs more access (step-up) is asked about too", () => {
  const more = { ...conn("m", "ready"), status: { state: "ready", needsScope: "tools admin" } };
  assert.deepEqual(needingSignIn([conn("b", "ready"), more], new Set()).map((s) => s.id), ["m"]);
});

test("status line: who, where, and until when, in Hebrew and English", () => {
  const now = Date.parse("2026-11-29T10:00:00Z");
  assert.equal(signInLine({ account: "Dana", issuer: "mcp.notion.com", canRefresh: true }, false, now), "Signed in as Dana · mcp.notion.com · renews by itself");
  assert.equal(signInLine({ issuer: "hub.example", canRefresh: true }, true, now), "מחובר · hub.example · מתחדש לבד");
  assert.equal(signInLine({ canRefresh: false, expiresAt: now + 30 * 60_000 }, false, now), "Signed in · valid for 30 min");
  assert.equal(signInLine({ canRefresh: false, expiresAt: now - 1 }, true, now), "מחובר · פג תוקף — התחבר שוב");
});

test("add by URL: https only (http for this computer), ids from names", () => {
  assert.deepEqual(checkConnectorUrl(" https://mcp.example.com/mcp "), { url: "https://mcp.example.com/mcp" });
  assert.deepEqual(checkConnectorUrl("http://127.0.0.1:7420/mcp"), { url: "http://127.0.0.1:7420/mcp" });
  assert.deepEqual(checkConnectorUrl("http://example.com/mcp"), { error: "insecure" });
  assert.deepEqual(checkConnectorUrl("https://u:p@example.com"), { error: "bad" });
  assert.deepEqual(checkConnectorUrl("ftp://x"), { error: "bad" });
  assert.deepEqual(checkConnectorUrl(""), { error: "empty" });
  assert.equal(connectorId("My Hub (PC)"), "my-hub-pc");
  assert.equal(connectorId("שלום"), "connector");
});

test("scope preview: scopes from the status or the sign-in address, without repeats, with plain words", () => {
  assert.deepEqual(scopesOf(" tools  admin tools "), ["tools", "admin"]);
  assert.deepEqual(scopesOf(undefined), []);
  assert.deepEqual(scopesFromSignInUrl("https://as.dev/authorize?client_id=c&scope=tools%20admin"), ["tools", "admin"]);
  assert.deepEqual(scopesFromSignInUrl("https://as.dev/authorize?client_id=c"), []);
  assert.deepEqual(scopesFromSignInUrl("not a url"), []);
  assert.equal(scopeHint("offline_access", false), "stay signed in");
  assert.equal(scopeHint("repo:read", false), "read");
  assert.equal(scopeHint("issues.write", true), "לשנות");
  assert.equal(scopeHint("admin", false), "full control");
  assert.equal(scopeHint("tools", false), undefined);
  assert.equal(scopeHint("thread", false), undefined);
});

test("signInDone: ready with no step-up left (the waiting tool call then goes on)", () => {
  assert.equal(signInDone({ state: "ready" }), true);
  assert.equal(signInDone({ state: "ready", needsScope: "admin" }), false);
  assert.equal(signInDone({ state: "needs-sign-in" }), false);
});

test("asleepBadge: only a ready packaged program that is not running gets the badge, in both languages", () => {
  assert.equal(asleepBadge({ state: "ready", asleep: true }, false)?.text, "asleep");
  assert.equal(asleepBadge({ state: "ready", asleep: true }, true)?.text, "ישן");
  assert.match(asleepBadge({ state: "ready", asleep: true }, false)!.hint, /first call/);
  assert.equal(asleepBadge({ state: "ready" }, false), undefined);
  assert.equal(asleepBadge({ state: "ready", asleep: false }, true), undefined);
  assert.equal(asleepBadge({ state: "error", asleep: true }, false), undefined);
});
