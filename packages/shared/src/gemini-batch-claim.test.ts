import assert from "node:assert/strict";
import { test } from "node:test";
import { BATCH_CLAIM, batchClaimAck, batchClaimPhase, batchClaimSteps, batchDoneAck, parseBatchClaim } from "./gemini-batch-claim.js";
import { parseConnectorQuery } from "./hub-connector.js";

test("parseBatchClaim: keys, copy and plan are checked; duplicates fold; unknown fields are refused", () => {
  assert.deepEqual(parseBatchClaim({ ids: ["design:t1", "design:t1", "research:12"], copy: "m4k2-1", plan: " a\u0007b " }), { ok: true, value: { ids: ["design:t1", "research:12"], copy: "m4k2-1", plan: "a b" } });
  assert.equal(parseBatchClaim({ ids: [] }).ok, false);
  assert.equal(parseBatchClaim({ ids: ["nope"] }).ok, false);
  assert.equal(parseBatchClaim({ ids: ["design:t1"], copy: "Bad Copy" }).ok, false);
  assert.equal(parseBatchClaim({ ids: Array.from({ length: BATCH_CLAIM.maxIds + 1 }, (_, i) => `design:t${i}`) }).ok, false);
  assert.equal(parseBatchClaim({ ids: ["design:t1"], extra: 1 }).ok, false);
  const long = parseBatchClaim({ ids: ["code:c1"], plan: "x".repeat(5000) });
  assert.equal(long.ok && long.value.plan?.length, BATCH_CLAIM.planChars);
});

test("phase: copied waits for a claim, then is offered again; claimed and old marks are in progress", () => {
  const at = "2026-12-06T10:00:00.000Z";
  const t = Date.parse(at);
  assert.equal(batchClaimPhase({ at, copied: true }, t + 60_000), "unconfirmed");
  assert.equal(batchClaimPhase({ at, copied: true }, t + 31 * 60_000), "stale");
  assert.equal(batchClaimPhase({ at, copied: true, claimedAt: at }, t + 99 * 60_000), "claimed");
  assert.equal(batchClaimPhase({ at }, t + 99 * 60_000), "claimed", "a mark from before the handshake");
});

test("acks: the claim says what is yours and what to skip; done says how many matched", () => {
  const c = batchClaimAck({ accepted: ["design:t1"], taken: ["design:t2"], unknown: ["code:c9"] });
  assert.match(c, /1 accepted, 2 rejected/);
  assert.match(c, /Accepted \(yours now, do these\): design:t1\./);
  assert.match(c, /another copy \(skip them\): design:t2/);
  assert.match(c, /not offered now.*code:c9/);
  assert.match(batchClaimAck({ accepted: [], taken: ["design:t2"], unknown: [] }), /do none of these/);
  const d = batchDoneAck({ matched: ["design:t1"], already: ["design:t3"], unmatched: ["design:t9"] });
  assert.match(d, /2 matched, 1 unmatched/);
  assert.match(d, /Already marked done before: design:t3/);
});

test("steps: choose, claim and wait, do, done; a fallback line without tools", () => {
  const s = batchClaimSteps("abc-1", ["design:t1", "research:12"]);
  assert.match(s, /copy id abc-1; task keys: design:t1, research:12/);
  assert.match(s, /up to 2/);
  assert.ok(s.indexOf("kesher_batch_claim") < s.indexOf("kesher_batch_done"));
  assert.match(s, /Taking: <keys>/);
});

test("connector query: batch-claim and batch-done pass the checks; plan only on a claim", () => {
  const q = parseConnectorQuery({ queryId: "q1", op: "batch-claim", ids: ["design:t1"], copy: "a-1", plan: "p" });
  assert.deepEqual(q && { ids: q.ids, copy: q.copy, plan: q.plan }, { ids: ["design:t1"], copy: "a-1", plan: "p" });
  const d = parseConnectorQuery({ queryId: "q2", op: "batch-done", ids: ["design:t1"], plan: "dropped" });
  assert.equal(d?.plan, undefined);
  assert.equal(parseConnectorQuery({ queryId: "q3", op: "batch-claim", ids: ["bad"] }), null);
});

test("by: a provider id is checked, kept only when not Gemini; done says what another claimer owns", () => {
  const ok = parseBatchClaim({ ids: ["design:t1"], copy: "a-1", by: "opencode" });
  assert.deepEqual(ok.ok && ok.value.by, "opencode");
  assert.equal(parseBatchClaim({ ids: ["design:t1"], by: "gemini" }).ok && (parseBatchClaim({ ids: ["design:t1"], by: "gemini" }) as { value: { by?: string } }).value.by, undefined);
  assert.equal(parseBatchClaim({ ids: ["design:t1"], by: "Bad Id" }).ok, false);
  assert.match(batchDoneAck({ matched: [], already: [], unmatched: [], mismatched: ["design:t1"] }), /Refused, claimed by another copy or provider.*design:t1/);
});
