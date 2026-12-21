import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildKesherdTypes } from "./gen-kesherd-types.mjs";

const repo = join(fileURLToPath(import.meta.url), "..", "..");
const spec = () => JSON.parse(readFileSync(join(repo, "apps", "kesherd", "rpc-v1.json"), "utf8"));

test("the committed kesherd-rpc.ts is what the generator writes (CRLF or LF)", () => {
  const onDisk = readFileSync(join(repo, "packages", "shared", "src", "kesherd-rpc.ts"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(onDisk, buildKesherdTypes(spec()));
});

test("types, endpoint list and shape checks follow the contract", () => {
  const s = {
    rpc: "v9",
    defaultPort: 1234,
    auth: { tokenEnv: "T_ENV" },
    endpoints: [
      { id: "ping-pong", method: "GET", path: "/v9/ping", response: { ok: "boolean", n: "number" } },
      { id: "feed", method: "GET", path: "/v9/feed", events: { tick: { seq: "number" } } },
      { id: "status", type: "KesherdDaemonStatus", method: "GET", path: "/v9/status", response: { up: "number" } },
    ],
  };
  const ts = buildKesherdTypes(s);
  assert.match(ts, /export const KESHERD_RPC_VERSION = "v9";/);
  assert.match(ts, /export const KESHERD_DEFAULT_PORT = 1234;/);
  assert.match(ts, /export const KESHERD_TOKEN_ENV = "T_ENV";/);
  assert.match(ts, /export interface KesherdPingPong \{\n {2}ok: boolean;\n {2}n: number;\n\}/);
  assert.match(ts, /export interface KesherdTick \{\n {2}seq: number;\n\}/);
  assert.match(ts, /export interface KesherdFeed \{\n {2}tick: KesherdTick;\n\}/);
  assert.match(ts, /export function isKesherdPingPong\(v: unknown\): v is KesherdPingPong/);
  assert.match(ts, /export function isKesherdDaemonStatus\(v: unknown\): v is KesherdDaemonStatus/);
  assert.ok(!ts.includes("isKesherdFeed"), "no shape check for a stream");
  assert.match(ts, /\{ id: "feed", method: "GET", path: "\/v9\/feed", events: \{ tick: \{ seq: "number" \} \} \},/);
  assert.equal(buildKesherdTypes(s), ts, "deterministic");
  const long = buildKesherdTypes({ ...s, endpoints: [{ ...s.endpoints[0], doc: "word ".repeat(40).trim() }] });
  assert.ok(long.split("\n").every((l) => l.length <= 120), "doc comments wrap at 120 columns");
  assert.match(long, /\/\*\*\n \* `GET \/v9\/ping`\. word word/);
  assert.ok(ts.endsWith("}\n") && !ts.includes("\r"));
});

test("a bad contract is refused with the place it is wrong", () => {
  const base = () => ({ rpc: "v1", defaultPort: 1, auth: { tokenEnv: "X" }, endpoints: [] });
  assert.throws(() => buildKesherdTypes({}), /needs rpc/);
  assert.throws(() => buildKesherdTypes({ ...base(), endpoints: [{ id: "a", method: "GET", path: "/a", response: { x: "date" } }] }), /endpoints\[0\]\.response\.x/);
  assert.throws(() => buildKesherdTypes({ ...base(), endpoints: [{ id: "a", method: "GET", path: "/a" }] }), /exactly one/);
  const twice = { id: "a", method: "GET", path: "/a", response: { x: "string" } };
  assert.throws(() => buildKesherdTypes({ ...base(), endpoints: [twice, twice] }), /repeated id/);
});
