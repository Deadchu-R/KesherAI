import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  classifyGeminiTier,
  consumeGeminiBucket,
  GEMINI_TIER_DEFAULTS,
  geminiLimitsFor,
  pickGeminiModel,
  type GeminiProjectBucket,
  type GeminiRouterDeps,
} from "./gemini-tier-router.js";

function makeBucket(): GeminiProjectBucket {
  return { rpmUsed: 0, minuteStart: 1_000_000, tpmUsed: 0, rpdUsed: 0, rpdDate: "2026-12-11" };
}

function deps(now = 1_000_000, today = "2026-12-11"): GeminiRouterDeps {
  return { now: () => now, todayUtc: () => today };
}

describe("classifyGeminiTier", () => {
  it("routes decision tasks to triage", () => {
    assert.equal(classifyGeminiTier({ isDecision: true }), "triage");
  });

  it("routes edit and code tasks to edit", () => {
    assert.equal(classifyGeminiTier({ isEdit: true }), "edit");
    assert.equal(classifyGeminiTier({ kind: "code" }), "edit");
    assert.equal(classifyGeminiTier({ kind: "edit" }), "edit");
  });

  it("routes research to triage", () => {
    assert.equal(classifyGeminiTier({ kind: "research" }), "triage");
  });

  it("routes large tasks without explicit kind to edit", () => {
    assert.equal(classifyGeminiTier({ size: "L" }), "edit");
  });

  it("defaults small untagged tasks to triage", () => {
    assert.equal(classifyGeminiTier({ size: "S" }), "triage");
    assert.equal(classifyGeminiTier({}), "triage");
  });
});

describe("pickGeminiModel", () => {
  it("picks the primary model when under limits", () => {
    const bucket = makeBucket();
    const res = pickGeminiModel(bucket, "triage", GEMINI_TIER_DEFAULTS, deps());
    assert.ok(res.ok);
    if (res.ok) {
      assert.equal(res.model, GEMINI_TIER_DEFAULTS.triage.primary);
      assert.equal(res.tier, "triage");
      assert.equal(res.isFallback, false);
    }
  });

  it("fails over to shared fallback when primary RPD is exhausted", () => {
    const bucket = makeBucket();
    const primaryLimits = geminiLimitsFor(GEMINI_TIER_DEFAULTS.edit.primary);
    bucket.rpdUsed = primaryLimits.rpd;
    const res = pickGeminiModel(bucket, "edit", GEMINI_TIER_DEFAULTS, deps());
    assert.ok(res.ok);
    if (res.ok) {
      assert.equal(res.model, GEMINI_TIER_DEFAULTS.sharedFallback[0]);
      assert.equal(res.isFallback, true);
    }
  });

  it("blocks with retryAt when every candidate is exhausted", () => {
    const bucket = makeBucket();
    // Exhaust all candidates: set rpdUsed above the highest RPD in the edit chain + shared fallback
    const allModels = [GEMINI_TIER_DEFAULTS.edit.primary, ...GEMINI_TIER_DEFAULTS.sharedFallback];
    const maxRpd = Math.max(...allModels.map((m) => geminiLimitsFor(m).rpd));
    bucket.rpdUsed = maxRpd;
    const res = pickGeminiModel(bucket, "edit", GEMINI_TIER_DEFAULTS, deps());
    assert.ok(!res.ok);
    if (!res.ok) {
      assert.match(res.reason, /exhausted/i);
      assert.ok(res.retryAt && res.retryAt > deps().now());
    }
  });

  it("rolls RPM window when a minute passes", () => {
    const bucket = makeBucket();
    const limits = geminiLimitsFor(GEMINI_TIER_DEFAULTS.triage.primary);
    bucket.rpmUsed = limits.rpm;
    // 61 seconds later → window resets
    const later = deps(bucket.minuteStart + 61_000);
    const res = pickGeminiModel(bucket, "triage", GEMINI_TIER_DEFAULTS, later);
    assert.ok(res.ok);
    if (res.ok) assert.equal(res.model, GEMINI_TIER_DEFAULTS.triage.primary);
  });

  it("rolls RPD counter on a new UTC date", () => {
    const bucket = makeBucket();
    const limits = geminiLimitsFor(GEMINI_TIER_DEFAULTS.triage.primary);
    bucket.rpdUsed = limits.rpd;
    const nextDay = deps(bucket.minuteStart, "2026-12-12");
    const res = pickGeminiModel(bucket, "triage", GEMINI_TIER_DEFAULTS, nextDay);
    assert.ok(res.ok);
    if (res.ok) assert.equal(bucket.rpdDate, "2026-12-12");
  });
});

describe("consumeGeminiBucket", () => {
  it("increments RPM, TPM and RPD counters", () => {
    const bucket = makeBucket();
    consumeGeminiBucket(bucket, 5_000, deps());
    assert.equal(bucket.rpmUsed, 1);
    assert.equal(bucket.tpmUsed, 5_000);
    assert.equal(bucket.rpdUsed, 1);
  });

  it("resets minute counters when the window rolls", () => {
    const bucket = makeBucket();
    bucket.rpmUsed = 10;
    bucket.tpmUsed = 50_000;
    consumeGeminiBucket(bucket, 1_000, deps(bucket.minuteStart + 61_000));
    assert.equal(bucket.rpmUsed, 1);
    assert.equal(bucket.tpmUsed, 1_000);
  });
});