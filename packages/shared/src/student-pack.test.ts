import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStudentPack, mailtoLink, MAX_PACK_CHARS, packLink, whatsappLink } from "./student-pack.js";

test("student pack: Hebrew and English each hold the steps and the public link", () => {
  for (const lang of ["he", "en"] as const) {
    const p = buildStudentPack(lang);
    assert.ok(p.message.includes(packLink()));
    assert.equal(p.steps.length, 4);
    assert.ok(p.message.length <= MAX_PACK_CHARS);
    assert.ok(!/[\\/][A-Za-z]:|\\Users\\|@[a-z0-9-]+\.[a-z]/i.test(p.message), "no personal paths or addresses");
  }
  assert.match(buildStudentPack("he").message, /[א-ת]/);
  assert.ok(!/[א-ת]/.test(buildStudentPack("en").message));
});

test("student pack: the sender's own line is cleaned and cut", () => {
  const p = buildStudentPack("en", "  Hi Dana,\u0000\n\n" + "x".repeat(500));
  const first = p.message.split("\n")[0];
  assert.ok(first.startsWith("Hi Dana,"));
  assert.ok(first.length <= 120);
  assert.ok(!p.message.includes("\u0000"));
  assert.ok(p.message.length <= MAX_PACK_CHARS);
});

test("student pack: share links encode the message and stay https or mailto", () => {
  const p = buildStudentPack("en", "a&b=c");
  assert.ok(whatsappLink(p.message).startsWith("https://wa.me/?text="));
  assert.ok(!whatsappLink(p.message).includes("a&b=c"));
  assert.ok(mailtoLink(p).startsWith("mailto:?subject="));
  assert.ok(!/\n/.test(mailtoLink(p)));
});
