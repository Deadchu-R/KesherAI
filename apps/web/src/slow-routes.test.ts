import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanRoute, formatSlowMs, parseSlowRoutes, SLOW_ROUTES_MAX } from "./slow-routes";

test("cleanRoute: drops query and hash, masks bare numeric ids", () => {
  assert.equal(cleanRoute("GET /api/chats/42?x=1#top"), "GET /api/chats/:id");
  assert.equal(cleanRoute("POST /api/task-inbox/:id/run"), "POST /api/task-inbox/:id/run");
  assert.equal(cleanRoute("GET /api/x"), "GET /api/x");
});

test("parseSlowRoutes: nothing slow shows nothing", () => {
  assert.deepEqual(parseSlowRoutes(null), []);
  assert.deepEqual(parseSlowRoutes("nope"), []);
  assert.deepEqual(parseSlowRoutes([]), []);
  assert.deepEqual(parseSlowRoutes([{ route: "GET /a", count: 0, slowestMs: 900 }]), []);
});

test("parseSlowRoutes: slowest first, cleaned, capped", () => {
  const rows = parseSlowRoutes([
    { route: "GET /api/a/7?x=1", count: 2, slowestMs: 900 },
    { route: "POST /api/b", count: 5, slowestMs: 3000 },
    { route: "GET /api/c", count: 1, slowestMs: 1500 },
  ]);
  assert.deepEqual(rows.map((r) => r.route), ["POST /api/b", "GET /api/c", "GET /api/a/:id"]);
  assert.equal(rows[0]?.count, 5);
  assert.equal(rows[0]?.slowestMs, 3000);
  const many = Array.from({ length: SLOW_ROUTES_MAX + 3 }, (_, i) => ({ route: `GET /api/r${i}`, count: 1, slowestMs: 1000 + i }));
  assert.equal(parseSlowRoutes(many).length, SLOW_ROUTES_MAX);
});

test("formatSlowMs: seconds at a second or more, ms below", () => {
  assert.equal(formatSlowMs(900, true), "900 מ״ש");
  assert.equal(formatSlowMs(900, false), "900 ms");
  assert.equal(formatSlowMs(1500, true), "1.5 שניות");
  assert.equal(formatSlowMs(2000, false), "2 s");
});
