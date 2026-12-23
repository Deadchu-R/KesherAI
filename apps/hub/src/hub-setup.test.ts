import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
import type { HubEnvBindings } from "./cf.js";
import { missingHubSettings, parseHubSetup } from "../../../packages/shared/src/hub-setup.js";

const config = async (env: Partial<HubEnvBindings>) => {
  const r = await worker.fetch(new Request("https://hub.example/api/config"), env as HubEnvBindings);
  return (await r.json()) as { setup?: unknown };
};

test("GET /api/config says which required settings are set, never a value: none, some, all", async () => {
  assert.deepEqual((await config({})).setup, { allowedEmail: false, googleClientId: false });
  assert.deepEqual((await config({ GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com", ALLOWED_EMAIL: "  " })).setup, { allowedEmail: false, googleClientId: true });
  const all = await config({ GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com", ALLOWED_EMAIL: "owner@example.com", HUB_TOKEN_SECRET: "s".repeat(40), CLAUDE_FIRE_TOKEN: "secret-token" });
  assert.deepEqual(all.setup, { allowedEmail: true, googleClientId: true });
  assert.doesNotMatch(JSON.stringify(all), /owner@example\.com|secret-token|ssss/);
});

test("the setup flags: an older hub's answer is unknown, and the missing names are listed", () => {
  assert.equal(parseHubSetup(undefined), undefined);
  assert.equal(parseHubSetup({ allowedEmail: "yes", googleClientId: true }), undefined);
  assert.deepEqual(missingHubSettings({ allowedEmail: false, googleClientId: false }), ["GOOGLE_CLIENT_ID", "ALLOWED_EMAIL"]);
  assert.deepEqual(missingHubSettings({ allowedEmail: true, googleClientId: true }), []);
});
