import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { webImageRoutes, type WebImageNet } from "./web-image.js";

test("a picture is fetched over public https only, at every redirect", async (t) => {
  const names: Record<string, string[]> = { "pics.example": ["93.184.215.14"], "inside.example": ["::ffff:7f00:1"], "cast.example": ["ff02::1"], "mixed.example": ["93.184.215.14", "10.0.0.2"] };
  const asked: string[] = [];
  const png = (size = 3) => new Response(new Uint8Array(size), { headers: { "content-type": "image/png" } });
  const to = (location: string) => new Response(null, { status: 302, headers: { location } });
  const net: WebImageNet = {
    resolve: async (host) => names[host] ?? [],
    send: async (url) => {
      asked.push(url.href);
      const path = url.pathname;
      if (path === "/moved") return to("/a.png");
      if (path === "/inside") return to("https://inside.example/a.png");
      if (path === "/literal") return to("https://[::ffff:100.64.0.1]/a.png");
      if (path === "/plain") return to("http://pics.example/a.png");
      if (path === "/big") return png(10 * 1024 * 1024 + 1);
      return png();
    },
  };
  const app = Fastify();
  t.after(() => app.close());
  await webImageRoutes(app, undefined, net);
  const ask = (url: string) => app.inject(`/api/web/image?url=${encodeURIComponent(url)}`);

  for (const url of ["https://inside.example/a.png", "https://cast.example/a.png", "https://mixed.example/a.png", "https://224.0.0.1/a.png", "https://[fe90::1]/a.png", "http://pics.example/a.png"]) {
    assert.equal((await ask(url)).statusCode, 400, url);
  }
  assert.deepEqual(asked, []);

  assert.equal((await ask("https://pics.example/moved")).statusCode, 200);
  assert.deepEqual(asked, ["https://pics.example/moved", "https://pics.example/a.png"]);
  for (const path of ["inside", "literal", "plain"]) {
    asked.length = 0;
    assert.equal((await ask(`https://pics.example/${path}`)).statusCode, 502, path);
    assert.deepEqual(asked, [`https://pics.example/${path}`], path);
  }
  assert.match((await ask("https://pics.example/big")).body, /too big/);
});
