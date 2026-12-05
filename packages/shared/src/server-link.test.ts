import assert from "node:assert/strict";
import { test } from "node:test";
import { parseServerLink, serverFromDeepLink, serverLinkText } from "./server-link.js";

const reason = (x: unknown) => {
  const r = parseServerLink(x);
  return r.ok ? "ok" : r.reason;
};

test("server link: https and private-network http pass, with the host to show", () => {
  const a = parseServerLink("https://pc.tail1234.ts.net/?token=abc");
  assert.deepEqual(a.ok && [a.host, a.scheme], ["pc.tail1234.ts.net", "https"]);
  const b = parseServerLink("http://192.168.1.20:7420/?token=abc");
  assert.deepEqual(b.ok && [b.host, b.scheme], ["192.168.1.20:7420", "http"]);
  for (const ok of ["http://10.0.0.5:7420", "http://172.16.0.1", "http://172.31.255.1", "http://100.100.1.2:7420", "http://127.0.0.1:7420", "http://localhost:7420", "http://my-pc.local:7420", "http://[::1]:7420", "http://[fd12:3456::1]:7420"]) assert.equal(reason(ok), "ok", ok);
});

test("server link: dangerous schemes, user names, public http and look-alike hosts are refused", () => {
  assert.equal(reason("javascript:alert(1)"), "scheme");
  assert.equal(reason("data:text/html,<script>1</script>"), "scheme");
  assert.equal(reason("file:///etc/passwd"), "scheme");
  assert.equal(reason("ftp://192.168.1.2/"), "scheme");
  assert.equal(reason("https://good.com@evil.com/"), "userinfo");
  assert.equal(reason("https://good.com:pw@evil.com/"), "userinfo");
  assert.equal(reason("http://192.168.1.2@evil.com/"), "userinfo");
  assert.equal(reason("http://evil.com/?token=x"), "http-public");
  assert.equal(reason("http://192.168.1.5.evil.com/"), "http-public");
  assert.equal(reason("http://172.32.0.1/"), "http-public", "172.32 is outside 172.16/12");
  assert.equal(reason("http://100.128.0.1/"), "http-public", "100.128 is outside 100.64/10");
  assert.equal(reason("http://1.1.1.1/"), "http-public");
  assert.equal(reason("https://аpple.com/"), "lookalike", "Cyrillic а");
  assert.equal(reason("https://xn--pple-43d.com/"), "lookalike");
  assert.equal(reason("https://kеsher.ts.net/"), "lookalike");
});

test("server link: junk is refused", () => {
  for (const bad of [undefined, null, 5, "", "not a url", "https://", "https://a b.com/", "https://evil.com\\@good.com/", "https://x.com/\n", "h".repeat(3000)]) assert.equal(reason(bad), "bad", String(bad).slice(0, 20));
});

test("server link: only a kesherai:// link's server parameter counts, and it is checked", () => {
  const ok = serverFromDeepLink("kesherai://connect?server=" + encodeURIComponent("http://192.168.1.20:7420/?token=t"));
  assert.equal(ok.ok && ok.host, "192.168.1.20:7420");
  assert.equal(serverFromDeepLink("kesherai://connect?server=" + encodeURIComponent("http://evil.com/")).ok, false);
  assert.equal(serverFromDeepLink("kesherai://connect?server=" + encodeURIComponent("https://good.com@evil.com/")).ok, false);
  assert.equal(serverFromDeepLink("kesherai://connect").ok, false);
  assert.equal(serverFromDeepLink("https://192.168.1.2/?server=https://a.com").ok, false);
  assert.equal(serverFromDeepLink(undefined).ok, false);
});

test("server link: the card text has the host in both languages", () => {
  assert.match(serverLinkText("body", false, "pc.local:7420"), /pc\.local:7420/);
  assert.match(serverLinkText("body", true, "pc.local:7420"), /pc\.local:7420/);
  assert.notEqual(serverLinkText("connect", true), serverLinkText("connect", false));
});
