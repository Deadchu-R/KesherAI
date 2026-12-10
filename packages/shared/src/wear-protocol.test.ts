import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  WEAR_ALLOWED_METHODS,
  WEAR_MAX_PAYLOAD_BYTES,
  WEAR_PROTOCOL_VERSION,
  decodeWearRequest,
  encodeWearMessage,
  validateWearMethod,
  validateWearPayloadSize,
  validateWearRequest,
  type WearRequest,
} from "./wear-protocol.js";

describe("wear-protocol", () => {
  const validReq: WearRequest = {
    v: WEAR_PROTOCOL_VERSION,
    id: 1,
    method: "status.get",
  };

  describe("payload bounds", () => {
    it("accepts payloads under the limit", () => {
      const v = validateWearPayloadSize(0);
      assert.equal(v.ok, true);
      const under = validateWearPayloadSize(WEAR_MAX_PAYLOAD_BYTES);
      assert.equal(under.ok, true);
    });

    it("rejects payloads over the limit", () => {
      const v = validateWearPayloadSize(WEAR_MAX_PAYLOAD_BYTES + 1);
      assert.equal(v.ok, false);
      assert.equal(v.error, "payload-too-large");
    });

    it("rejects non-finite lengths", () => {
      assert.equal(validateWearPayloadSize(NaN).ok, false);
      assert.equal(validateWearPayloadSize(-1).ok, false);
    });
  });

  describe("method allowlist", () => {
    it("accepts every listed method", () => {
      for (const m of WEAR_ALLOWED_METHODS) {
        assert.equal(validateWearMethod(m).ok, true, m);
      }
    });

    it("rejects unknown methods", () => {
      const v = validateWearMethod("admin.deleteAll");
      assert.equal(v.ok, false);
      assert.equal(v.error, "unknown-method");
    });

    it("rejects non-string methods", () => {
      assert.equal(validateWearMethod(42).ok, false);
      assert.equal(validateWearMethod(undefined).ok, false);
    });
  });

  describe("request validation", () => {
    it("accepts a well-formed request", () => {
      assert.equal(validateWearRequest(validReq).ok, true);
    });

    it("rejects wrong protocol version", () => {
      const bad = { ...validReq, v: 99 };
      const v = validateWearRequest(bad);
      assert.equal(v.ok, false);
      assert.equal(v.error, "bad-version");
    });

    it("rejects missing or non-numeric id", () => {
      assert.equal(validateWearRequest({ v: WEAR_PROTOCOL_VERSION }).ok, false);
      assert.equal(
        validateWearRequest({ v: WEAR_PROTOCOL_VERSION, id: "x", method: "status.get" }).ok,
        false,
      );
    });

    it("rejects non-object input", () => {
      assert.equal(validateWearRequest(null).ok, false);
      assert.equal(validateWearRequest("hi").ok, false);
    });
  });

  describe("round-trip encode/decode", () => {
    it("encodes then decodes a valid request unchanged", () => {
      const enc = encodeWearMessage(validReq);
      assert.equal(enc.ok, true);
      if (!enc.ok) return;
      const dec = decodeWearRequest(enc.json);
      assert.equal(dec.ok, true);
      if (!dec.ok) return;
      assert.deepEqual(dec.req, validReq);
      assert.equal(dec.bytes, enc.bytes);
    });

    it("preserves params through the round trip", () => {
      const req: WearRequest = {
        v: WEAR_PROTOCOL_VERSION,
        id: 7,
        method: "approval.respond",
        params: { id: "a-1", decision: "approve" },
      };
      const enc = encodeWearMessage(req);
      assert.equal(enc.ok, true);
      if (!enc.ok) return;
      const dec = decodeWearRequest(enc.json);
      assert.equal(dec.ok, true);
      if (!dec.ok) return;
      assert.deepEqual(dec.req, req);
    });

    it("fails decode when the encoded payload would exceed the limit", () => {
      const big: WearRequest = {
        v: WEAR_PROTOCOL_VERSION,
        id: 3,
        method: "reply.send",
        params: { text: "x".repeat(WEAR_MAX_PAYLOAD_BYTES) },
      };
      const enc = encodeWearMessage(big);
      assert.equal(enc.ok, false);
      if (enc.ok) return;
      assert.equal(enc.error, "payload-too-large");
    });
  });

  describe("malformed input", () => {
    it("rejects invalid JSON", () => {
      const dec = decodeWearRequest("{not json");
      assert.equal(dec.ok, false);
      if (dec.ok) return;
      assert.equal(dec.error, "invalid-json");
    });

    it("rejects an oversized payload before parsing", () => {
      const huge = `"${"a".repeat(WEAR_MAX_PAYLOAD_BYTES + 1)}"`;
      const dec = decodeWearRequest(huge);
      assert.equal(dec.ok, false);
      if (dec.ok) return;
      assert.equal(dec.error, "payload-too-large");
    });

    it("rejects a valid JSON object with a disallowed method", () => {
      const json = JSON.stringify({
        v: WEAR_PROTOCOL_VERSION,
        id: 2,
        method: "system.halt",
      });
      const dec = decodeWearRequest(json);
      assert.equal(dec.ok, false);
      if (dec.ok) return;
      assert.equal(dec.error, "unknown-method");
    });
  });
});