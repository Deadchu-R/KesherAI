import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { request } from "node:https";
import { createServer, type AddressInfo, type LookupAddress } from "node:net";
import { postPublic, publicLookup, type PostInit, type Resolve } from "./public-post.js";

const init = (): PostInit => ({ method: "POST", redirect: "manual", headers: { ttl: "60" }, body: new Uint8Array([1, 2, 3]), signal: AbortSignal.timeout(5000) });

const look = (resolve: Resolve, all: boolean) =>
  new Promise<string | LookupAddress[]>((done, fail) => publicLookup(resolve)("push.example", { all }, (e, found) => (e ? fail(e) : done(found))));

test("the connection's lookup answers only with public addresses", async () => {
  const pub = async () => ["93.184.216.34", "2606:4700::1111"];
  assert.equal(await look(pub, false), "93.184.216.34");
  assert.deepEqual(await look(pub, true), [{ address: "93.184.216.34", family: 4 }, { address: "2606:4700::1111", family: 6 }]);
  for (const ips of [["192.168.1.9"], ["93.184.216.34", "10.0.0.2"], ["::ffff:7f00:1"], []]) {
    for (const all of [true, false]) await assert.rejects(look(async () => ips, all), /public internet/, ips.join());
  }
  await assert.rejects(look(async () => Promise.reject(new Error("ENOTFOUND")), true), /ENOTFOUND/);
});

test("nothing connects to a private address, written or looked up", async () => {
  let connections = 0;
  const server = createServer((s) => (connections++, s.destroy()));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const local = async () => ["127.0.0.1"];
  await assert.rejects(postPublic(`https://push.example:${port}/up`, init(), local), /public internet/);
  for (const host of ["127.0.0.1", "[::ffff:7f00:1]", "[::1]"]) await assert.rejects(postPublic(`https://${host}:${port}/up`, init(), local), /public internet/, host);
  await assert.rejects(postPublic(`http://push.example:${port}/up`, init(), local), /public internet/);
  server.close();
  await once(server, "close");
  assert.equal(connections, 0);
});

test("one POST: the status comes back and a redirect is not followed", async () => {
  const sent: Array<{ url: string; options: Record<string, unknown>; body?: Uint8Array }> = [];
  const send = ((url: URL, options: Record<string, unknown>, answer: (res: unknown) => void) => {
    const call: (typeof sent)[number] = { url: url.href, options };
    sent.push(call);
    const req = Object.assign(new EventEmitter(), {
      end: (body: Uint8Array) => {
        call.body = body;
        answer({ statusCode: 307, headers: { location: "https://other.example/" }, resume: () => undefined });
      },
    });
    return req;
  }) as unknown as typeof request;
  assert.deepEqual(await postPublic("https://push.example/up", init(), async () => ["93.184.216.34"], send), { status: 307 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, "https://push.example/up");
  assert.deepEqual(sent[0]!.options.headers, { ttl: "60", "content-length": "3" });
  assert.equal(sent[0]!.options.agent, false);
  assert.equal(typeof sent[0]!.options.lookup, "function");
  assert.deepEqual(sent[0]!.body, new Uint8Array([1, 2, 3]));
});
