import { test } from "node:test";
import assert from "node:assert/strict";
import { signatureBadge } from "./mcpb-signature-view.js";

test("signature badge: every status has words in both languages, unknown shows nothing", () => {
  assert.equal(signatureBadge(undefined), undefined);
  for (const status of ["signed", "self-signed", "untrusted", "invalid", "unsigned"] as const) {
    const b = signatureBadge({ status, publisher: "Acme", issuer: "Root CA" })!;
    assert.ok(b.he && b.en && b.whyHe && b.whyEn, status);
  }
  assert.equal(signatureBadge({ status: "signed", publisher: "Acme", issuer: "Root CA" })!.tone, "good");
  assert.match(signatureBadge({ status: "signed", publisher: "Acme", issuer: "Root CA" })!.whyEn, /Acme.*Root CA/);
  assert.equal(signatureBadge({ status: "invalid" })!.tone, "bad");
  assert.equal(signatureBadge({ status: "unsigned" })!.tone, "warn");
});
