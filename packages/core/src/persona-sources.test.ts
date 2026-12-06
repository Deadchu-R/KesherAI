import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSources } from "./personas.js";

test("persona sources: only http(s) links, titled, no repeats, at most 8", () => {
  const r = cleanSources([
    { title: " Guide ", url: "https://example.com/a" },
    { title: "again", url: "https://example.com/a" },
    { title: "bad", url: "javascript:alert(1)" },
    { title: "file", url: "file:///etc/passwd" },
    { url: "http://example.org/x" },
    { title: 5, url: 7 },
    "nope",
    null,
  ]);
  assert.deepEqual(r, [
    { title: "Guide", url: "https://example.com/a" },
    { title: "example.org", url: "http://example.org/x" },
  ]);
  const many = Array.from({ length: 20 }, (_, i) => ({ title: `t${i}`, url: `https://e.com/${i}` }));
  assert.equal(cleanSources(many).length, 8);
  assert.deepEqual(cleanSources("x"), []);
});
