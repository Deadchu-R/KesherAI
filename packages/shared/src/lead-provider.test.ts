import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanLeadSettings, leadBadge, leadMayHandle, LEAD_DEFAULTS, LEAD_FAILS, pickLead, type LeadCandidate } from "./lead-provider.js";

const ok = (id: LeadCandidate["id"], extra: Partial<LeadCandidate> = {}): LeadCandidate => ({ id, hasQuota: true, failStreak: 0, ready: true, ...extra });

test("the lead keeps the role while it has quota and works", () => {
  const d = pickLead(LEAD_DEFAULTS, [ok("claude"), ok("codex")], 0);
  assert.equal(d.lead, "claude");
  assert.equal(d.handedOver, false);
});

test("out of quota hands over to the next ready provider", () => {
  const d = pickLead(LEAD_DEFAULTS, [ok("claude", { hasQuota: false }), ok("codex", { ready: false }), ok("gemini")], 0);
  assert.equal(d.lead, "gemini");
  assert.equal(d.handedOver, true);
});

test("never hands over to one that keeps failing, until it cooled down", () => {
  const fail = ok("codex", { failStreak: LEAD_FAILS.maxStreak, lastFailAt: 1000 });
  const all = [ok("claude", { hasQuota: false }), fail, ok("gemini")];
  assert.equal(pickLead(LEAD_DEFAULTS, all, 2000).lead, "gemini");
  assert.equal(pickLead(LEAD_DEFAULTS, all, 1000 + LEAD_FAILS.coolMs).lead, "codex");
});

test("a failing lead moves; nobody ready or auto off tells the owner", () => {
  const failing = ok("claude", { failStreak: 3, lastFailAt: 0 });
  assert.equal(pickLead(LEAD_DEFAULTS, [failing, ok("codex")], 1).lead, "codex");
  const none = pickLead(LEAD_DEFAULTS, [failing], 1);
  assert.deepEqual([none.lead, none.needOwner], ["claude", true]);
  const manual = pickLead({ ...LEAD_DEFAULTS, auto: false }, [failing, ok("codex")], 1);
  assert.deepEqual([manual.lead, manual.needOwner], ["claude", true]);
});

test("cleanLeadSettings drops unknown ids and keeps every provider once", () => {
  const s = cleanLeadSettings({ current: "codex", order: ["x", "local", "codex", "local"] });
  assert.equal(s.current, "codex");
  assert.equal(s.order[0], "local");
  assert.equal(s.order.includes("codex"), false);
  assert.equal(new Set(s.order).size, s.order.length);
  assert.equal(s.order.length, 5);
  assert.equal(cleanLeadSettings(undefined).current, "claude");
  assert.equal(leadBadge(s), "Lead: codex");
});

test("sensitive tasks keep their restrictions whoever leads", () => {
  assert.equal(leadMayHandle("codex", true), false);
  assert.equal(leadMayHandle("local", true), true);
  assert.equal(leadMayHandle("codex", false), true);
});
