import { test } from "node:test";
import assert from "node:assert/strict";
import { routePhoneProvider, phoneProviderWhy, type PhoneProvider } from "./phone-provider-router.js";

const P = (id: string, kind: PhoneProvider["kind"], cost: number, o: Partial<PhoneProvider> = {}): PhoneProvider => ({ id, kind, cost, hasSecret: true, quotaLeft: true, ...o });
const base = [P("nvidia", "free-cloud", 0), P("openrouter", "free-cloud", 1), P("ghostcli", "ghostcli", 2), P("codex", "cli", 3), P("gemini", "gemini-plan", 0)];

test("pc on: prefer the pc; off: cheapest synced free cloud", () => {
  assert.equal(routePhoneProvider({ providers: base, pcOnline: true, sensitive: false }).via, "pc");
  assert.equal(routePhoneProvider({ providers: base, pcOnline: false, sensitive: false }).via, "nvidia");
});

test("quota out moves on; CLI needs the pc; ghostcli refuses sensitive; gemini research only", () => {
  const ps = [P("nvidia", "free-cloud", 0, { quotaLeft: false }), ...base.slice(1)];
  const r = routePhoneProvider({ providers: ps, pcOnline: false, sensitive: true });
  assert.equal(r.via, "openrouter");
  const why = (id: string) => r.states.find((s) => s.id === id)?.why;
  assert.equal(why("nvidia"), "quota-out");
  assert.equal(why("ghostcli"), "sensitive");
  assert.equal(why("codex"), "needs-pc");
  assert.equal(why("gemini"), "gemini-research-only");
  assert.equal(routePhoneProvider({ providers: ps, pcOnline: false, sensitive: false, research: true }).via, "gemini");
});

test("nothing available gives null and a reason in words", () => {
  const r = routePhoneProvider({ providers: [P("x", "free-cloud", 0, { hasSecret: false })], pcOnline: false, sensitive: false });
  assert.equal(r.via, null);
  assert.equal(phoneProviderWhy(r.states[0]!, "en"), "no synced key");
});
