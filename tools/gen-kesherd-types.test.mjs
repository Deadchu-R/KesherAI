import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildKesherdSpec, buildKesherdTypes } from "./gen-kesherd-types.mjs";

const repo = join(fileURLToPath(import.meta.url), "..", "..");
const spec = () => JSON.parse(readFileSync(join(repo, "apps", "kesherd", "rpc-v1.json"), "utf8"));

test("the committed kesherd-rpc.ts is what the generator writes (CRLF or LF)", () => {
  const onDisk = readFileSync(join(repo, "packages", "shared", "src", "kesherd-rpc.ts"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(onDisk, buildKesherdTypes(spec()));
});

test("the committed rpc-v1.json is what spec/ assembles to", () => {
  const onDisk = readFileSync(join(repo, "apps", "kesherd", "rpc-v1.json"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(onDisk, buildKesherdSpec(join(repo, "apps", "kesherd", "spec")));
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

test("a query string, and a list of objects in an answer", () => {
  const base = { rpc: "v1", defaultPort: 1, auth: { tokenEnv: "X" } };
  const find = { id: "find", method: "GET", path: "/find", query: { q: "string" }, response: { hits: [{ path: "string", line: "number" }] } };
  const ts = buildKesherdTypes({ ...base, endpoints: [find] });
  assert.match(ts, /export interface KesherdFindQuery \{\n {2}q: string;\n\}/);
  assert.match(ts, /export interface KesherdFind \{\n {2}hits: Array<\{ path: string; line: number \}>;\n\}/);
  assert.match(ts, /query: \{ q: "string" \}, response: \{ hits: \[\{ path: "string", line: "number" \}\] \} \},/);
  const nested = buildKesherdTypes({ ...base, endpoints: [{ ...find, response: { hits: [{ spans: [{ at: "number" }] }] } }] });
  assert.match(nested, /hits: Array<\{ spans: Array<\{ at: number \}> \}>;/);
  const bad = (change) => () => buildKesherdTypes({ ...base, endpoints: [{ ...find, ...change }] });
  assert.throws(bad({ response: { hits: [] } }), /endpoints\[0\]\.response\.hits/);
  assert.throws(bad({ response: { hits: [{ at: "date" }] } }), /endpoints\[0\]\.response\.hits\[0\]\.at/);
  assert.throws(bad({ query: { q: [{ a: "string" }] } }), /endpoints\[0\]\.query\.q/);
});

test("a WebSocket: calls, messages, and events shared with another stream", () => {
  const base = { rpc: "v1", defaultPort: 1, auth: { tokenEnv: "X" } };
  const feed = { id: "feed", method: "GET", path: "/feed", events: { tick: { seq: "number" } } };
  const socket = { id: "socket", method: "GET", path: "/socket", calls: { ping: "pong" }, events: { tick: { seq: "number" }, pong: { id: "number" } } };
  const ts = buildKesherdTypes({ ...base, endpoints: [feed, socket] });
  assert.equal(ts.split("export interface KesherdTick {").length, 2, "one interface for the shared event");
  assert.match(ts, /export interface KesherdSocket \{\n {2}tick: KesherdTick;\n {2}pong: KesherdPong;\n\}/);
  assert.match(ts, /export type KesherdSocketMessage = /);
  assert.match(ts, /export interface KesherdSocketCall \{\n {2}call: "ping";\n {2}id: number;\n\}/);
  assert.match(ts, /calls: \{ ping: "pong" \}/);
  assert.throws(() => buildKesherdTypes({ ...base, endpoints: [feed, { ...socket, events: { ...socket.events, tick: { at: "number" } } }] }), /endpoints\[1\]\.events\.tick/);
  assert.throws(() => buildKesherdTypes({ ...base, endpoints: [{ ...socket, calls: { ping: "nope" } }] }), /endpoints\[0\]\.calls\.ping/);
});
