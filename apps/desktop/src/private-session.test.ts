import assert from "node:assert/strict";
import { test } from "node:test";
import { PrivateSessions, isPrivatePartition, isThirdParty, privatePartition, privateUrl, siteOf } from "./private-session.js";

test("private partitions are in memory only and fresh each time", () => {
  const a = privatePartition();
  const b = privatePartition();
  assert.match(a, /^kesher-private-[0-9a-f]{16}$/);
  assert.ok(!a.startsWith("persist:"));
  assert.notEqual(a, b);
  assert.equal(privatePartition("0123456789abcdef"), "kesher-private-0123456789abcdef");
  assert.throws(() => privatePartition("../x"));
  assert.ok(isPrivatePartition(a));
  for (const p of [undefined, "", "persist:kesher-browser", "persist:kesher-private-0123456789abcdef", "kesher-private-x"]) assert.equal(isPrivatePartition(p), false);
});

test("only http(s) pages open privately", () => {
  assert.equal(privateUrl("https://www.aviasales.com/search/TLV0103ROM1"), "https://www.aviasales.com/search/TLV0103ROM1");
  assert.equal(privateUrl("http://example.com"), "http://example.com/");
  for (const bad of ["file:///C:/x", "javascript:alert(1)", "data:text/html,hi", "about:blank", "ftp://x.com", "https://user:pw@x.com", "not a url", 5, undefined, `https://x.com/${"a".repeat(4000)}`]) {
    assert.equal(privateUrl(bad), undefined, String(bad).slice(0, 40));
  }
});

test("sites and third-party requests", () => {
  assert.equal(siteOf("www.aviasales.com"), "aviasales.com");
  assert.equal(siteOf("panopto.tau.ac.il"), "tau.ac.il");
  assert.equal(siteOf("example.com."), "example.com");
  assert.equal(siteOf("127.0.0.1"), "127.0.0.1");
  assert.equal(isThirdParty("https://static.aviasales.com/a.js", "https://www.aviasales.com/search"), false);
  assert.equal(isThirdParty("https://tracker.ads.net/p.gif", "https://www.aviasales.com/search"), true);
  assert.equal(isThirdParty("https://x.com/", ""), false);
  assert.equal(isThirdParty("https://x.com/", "about:blank"), false);
});

test("a private session is released with its last tab", () => {
  const s = new PrivateSessions();
  const p = privatePartition("00000000000000aa");
  s.add(p);
  s.add(p);
  assert.equal(s.release(p), false);
  assert.deepEqual(s.open(), [p]);
  assert.equal(s.release(p), true);
  assert.deepEqual(s.open(), []);
  assert.equal(s.release(p), false);
  assert.throws(() => s.add("persist:kesher-browser"));
});
