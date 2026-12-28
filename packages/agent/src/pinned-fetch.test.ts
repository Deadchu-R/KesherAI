import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { pinnedFetch } from "./pinned-fetch.js";

test("pinnedFetch: the looked-up address is the one connected to; gzip and redirects come back as sent", async (t) => {
  const server = createServer((req, res) => {
    if (req.url === "/go") return void res.writeHead(302, { location: "/there" }).end();
    res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" }).end(gzipSync(`${req.method} ${req.headers.host} ${req.headers["user-agent"]}`));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  // Only this test allows the loopback address: the name has no real record.
  const guard = { resolve: async () => ["127.0.0.1"], refused: () => false, message: "no" };
  const res = await pinnedFetch(new URL(`http://page.invalid:${port}/`), { headers: { "user-agent": "T" } }, guard);
  assert.deepEqual([res.status, res.headers.get("content-type"), await res.text()], [200, "text/plain", `GET page.invalid:${port} T`]);
  const moved = await pinnedFetch(new URL(`http://page.invalid:${port}/go`), {}, guard);
  assert.deepEqual([moved.status, moved.headers.get("location")], [302, "/there"]);
  await assert.rejects(pinnedFetch(new URL("http://a:b@page.invalid/"), {}, guard), /user name/);
});
