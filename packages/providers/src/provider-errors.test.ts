import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { normalizeProviderError, normalizeSseError, type ProviderFault } from "./provider-errors.js";

describe("normalizeProviderError", () => {
  test("Z.AI inner code 1302 maps to rate_limit", () => {
    const result = normalizeProviderError({
      provider: "zai",
      httpStatus: 429,
      json: { code: 1302, message: "rate limit" },
    });
    assert.equal(result.fault, "rate_limit");
    assert.equal(result.innerCode, 1302);
  });

  test("Z.AI inner code 1305 maps to rate_limit", () => {
    const result = normalizeProviderError({
      provider: "zai",
      json: { error: { code: 1305, message: "busy" } },
    });
    assert.equal(result.fault, "rate_limit");
    assert.equal(result.innerCode, 1305);
  });

  test("Z.AI inner code 1308 maps to rate_limit", () => {
    const result = normalizeProviderError({
      provider: "zai",
      json: { error_code: "1308", msg: "concurrent limit" },
    });
    assert.equal(result.fault, "rate_limit");
    assert.equal(result.innerCode, "1308");
  });

  test("Z.AI inner code 1310 maps to rate_limit", () => {
    const result = normalizeProviderError({
      provider: "zai",
      json: { err_code: 1310 },
    });
    assert.equal(result.fault, "rate_limit");
    assert.equal(result.innerCode, 1310);
  });

  test("Z.AI inner code 1113 maps to quota_exhausted", () => {
    const result = normalizeProviderError({
      provider: "zai",
      json: { code: 1113, message: "quota exhausted" },
    });
    assert.equal(result.fault, "quota_exhausted");
    assert.equal(result.innerCode, 1113);
  });

  test("OpenRouter upstream_provider_shared_pool 429 maps to upstream_overload", () => {
    const result = normalizeProviderError({
      provider: "openrouter",
      httpStatus: 429,
      body: JSON.stringify({ error: { message: "upstream_provider_shared_pool overloaded" } }),
    });
    assert.equal(result.fault, "upstream_overload");
  });

  test("OpenRouter 429 without shared pool falls back to rate_limit", () => {
    const result = normalizeProviderError({
      provider: "openrouter",
      httpStatus: 429,
      body: JSON.stringify({ error: { message: "too many requests" } }),
    });
    assert.equal(result.fault, "rate_limit");
  });

  test("Mistral 402 maps to quota_exhausted", () => {
    const result = normalizeProviderError({
      provider: "mistral",
      httpStatus: 402,
      body: JSON.stringify({ message: "billing issue" }),
    });
    assert.equal(result.fault, "quota_exhausted");
  });

  test("Mistral inner code 2314 maps to quota_exhausted", () => {
    const result = normalizeProviderError({
      provider: "mistral",
      httpStatus: 400,
      json: { code: 2314, message: "insufficient credits" },
    });
    assert.equal(result.fault, "quota_exhausted");
    assert.equal(result.innerCode, 2314);
  });

  test("generic 429 without provider hint maps to rate_limit", () => {
    const result = normalizeProviderError({ httpStatus: 429 });
    assert.equal(result.fault, "rate_limit");
  });

  test("generic 500 maps to server_error", () => {
    const result = normalizeProviderError({ httpStatus: 500 });
    assert.equal(result.fault, "server_error");
  });

  test("message-only rate limit text is detected", () => {
    const result = normalizeProviderError({ message: "Too Many Requests" });
    assert.equal(result.fault, "rate_limit");
  });
});

describe("normalizeSseError", () => {
  test("returns undefined for [DONE]", () => {
    assert.equal(normalizeSseError("[DONE]"), undefined);
  });

  test("parses SSE JSON error event", () => {
    const payload = JSON.stringify({ type: "error", error: { code: 1302, message: "rate limited" } });
    const result = normalizeSseError(payload, { provider: "zai" });
    assert.ok(result);
    assert.equal(result.fault, "rate_limit");
    assert.equal(result.innerCode, 1302);
  });

  test("parses SSE JSON with top-level error field", () => {
    const payload = JSON.stringify({ error: { message: "upstream_provider_shared_pool full" } });
    const result = normalizeSseError(payload, { provider: "openrouter", httpStatus: 429 });
    assert.ok(result);
    assert.equal(result.fault, "upstream_overload");
  });

  test("detects plain-text stream errors", () => {
    const result = normalizeSseError("error: rate limit exceeded", { provider: "zai" });
    assert.ok(result);
    assert.equal(result.fault, "rate_limit");
  });

  test("ignores non-error SSE data payloads", () => {
    const payload = JSON.stringify({ choices: [{ delta: { content: "hi" } }] });
    assert.equal(normalizeSseError(payload), undefined);
  });
});