import { test } from "node:test";
import assert from "node:assert/strict";
import { routePhone, type PhoneProvider } from "./phone-provider-router.js";

const base = (o: Partial<PhoneProvider> & { id: string }): PhoneProvider => ({ kind: "free-cloud", cost: 0, sealed: true, synced: true, ...o });
const list = [
  base({ id: "openrouter-free" }),
  base({ id: "mistral", cost: 1 }),
  base({ id: "ghostcli", kind: "cli", cost: 2, refusesSensitive: true }),
  base({ id: "gemini-key", kind: "gemini-key" }),
  base({ id: "gemini", kind: "gemini-plan" }),
  base({ id: "nvidia", sealed: false }),
];

test("phone router: the PC is preferred when it is on", () => {
  assert.equal(routePhone({ pcOnline: true, text: "hello", providers: list }).path, "pc");
});

test("phone router: PC off, a synced free cloud answers; the cheapest first; reasons are listed", () => {
  const r = routePhone({ pcOnline: false, text: "what is a haiku", providers: list });
  assert.deepEqual([r.path, r.provider], ["phone", "openrouter-free"]);
  const why = (id: string) => r.status.find((s) => s.id === id)!.reason;
  assert.match(why("ghostcli"), /needs a machine/);
  assert.match(why("gemini-key"), /never an API key/);
  assert.match(why("nvidia"), /not stored encrypted/);
});

test("phone router: research goes to the Gemini plan only; a sensitive text never reaches GhostCLI", () => {
  assert.equal(routePhone({ pcOnline: false, text: "who won", research: true, providers: list }).provider, "gemini");
  const g = [base({ id: "ghostcli", kind: "cli", hubRunner: true, refusesSensitive: true })];
  assert.equal(routePhone({ pcOnline: false, text: "rotate the api key and password", providers: g }).path, "none");
  assert.equal(routePhone({ pcOnline: false, text: "a haiku", providers: g }).provider, "ghostcli");
});
