import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { cleanPhoneLog, phoneLogRoutes } from "./phone-log.js";

test("phone log: personal data is taken out", () => {
  const out = cleanPhoneLog(
    "mail a.b@example.com\nGET http://192.168.1.5:7420/api/x?token=abc123 Bearer qwertyuiop\n" +
      "C:\\Users\\someone\\x /home/someone/y key=sk-abcdefghijklmnop call +972 50 123 4567\n" +
      "ZmFrZWJhc2U2NGZha2ViYXNlNjRmYWtlYmFzZTY0ZmFrZQ==\nNano: error 7 at 362 ms",
  );
  assert.doesNotMatch(out, /example\.com|abc123|qwertyuiop|someone|abcdefghijklmnop|123 4567|ZmFrZWJh/);
  assert.match(out, /<email>/);
  assert.match(out, /Nano: error 7 at 362 ms/);
});

test("phone log: kept logs are listed with their first line and read back as JSON", async () => {
  const root = await mkdtemp(join(tmpdir(), "phone-log-"));
  const app = Fastify();
  await phoneLogRoutes(app, { paths: { root } } as Parameters<typeof phoneLogRoutes>[1]);
  try {
    const sent = await app.inject({ method: "POST", url: "/api/phone/log", payload: { text: "Nano: error 7", app: "0.6.1", device: "Pixel" } });
    const { name } = sent.json() as { name: string };
    const list = (await app.inject({ url: "/api/phone/logs" })).json() as { logs: Array<{ name: string; head: string }> };
    assert.equal(list.logs[0]?.name, name);
    assert.match(list.logs[0]!.head, /^app 0\.6\.1 · Pixel · received /);
    const read = (await app.inject({ url: `/api/phone/logs/${name}?as=json` })).json() as { text: string };
    assert.match(read.text, /Nano: error 7/);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
