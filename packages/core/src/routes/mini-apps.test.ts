import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { miniAppRoutes } from "./mini-apps.js";
import type { KesherServices } from "../services.js";

const manifest = (over: Record<string, unknown> = {}) => ({
  schema: 1,
  id: "notes",
  name: "Notes",
  permission: "sandboxed",
  pages: [{ id: "main", title: "Main", entry: "pages/main.html" }],
  ...over,
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "kesher-miniapps-"));
  const app = Fastify();
  await miniAppRoutes(app, { paths: { root } } as unknown as KesherServices);
  return { app, root, done: async () => (await app.close(), await rm(root, { recursive: true, force: true })) };
}

test("install, a quiet update applies, a permission-raising one waits for approval, rollback, uninstall", async () => {
  const { app, root, done } = await setup();
  try {
    let r = await app.inject({ method: "POST", url: "/api/mini-apps", payload: { manifest: manifest() } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().app.currentVersion, 1);

    r = await app.inject({ method: "POST", url: "/api/mini-apps/notes/versions", payload: { manifest: manifest({ name: "Notes 2" }) } });
    assert.equal(r.json().applied, true);
    assert.equal(r.json().app.currentVersion, 2);

    r = await app.inject({ method: "POST", url: "/api/mini-apps/notes/versions", payload: { manifest: manifest({ name: "Notes 3", permission: "network" }) } });
    assert.equal(r.json().applied, false);
    assert.deepEqual(r.json().changes, [{ scope: "app", from: "sandboxed", to: "network" }]);
    assert.equal(r.json().app.currentVersion, 2);
    assert.equal(r.json().app.pending.version, 3);

    r = await app.inject({ method: "POST", url: "/api/mini-apps/notes/use", payload: { version: 3 } });
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().code, "approve");
    r = await app.inject({ method: "POST", url: "/api/mini-apps/notes/use", payload: { version: 3, approve: true } });
    assert.equal(r.json().app.currentVersion, 3);
    assert.equal(r.json().app.pending, undefined);

    // Rollback to a lower tier needs no approval.
    r = await app.inject({ method: "POST", url: "/api/mini-apps/notes/use", payload: { version: 1 } });
    assert.equal(r.json().app.currentVersion, 1);
    r = await app.inject({ method: "GET", url: "/api/mini-apps/notes/versions" });
    assert.equal(r.json().versions.length, 3);

    r = await app.inject({ method: "POST", url: "/api/mini-apps/notes/versions", payload: { manifest: manifest({ id: "other" }) } });
    assert.equal(r.statusCode, 400);

    await mkdir(join(root, "mini-apps", "notes"), { recursive: true });
    r = await app.inject({ method: "DELETE", url: "/api/mini-apps/notes" });
    assert.equal(r.json().removed, true);
    assert.equal(existsSync(join(root, "mini-apps", "notes")), false);
    r = await app.inject({ method: "GET", url: "/api/mini-apps" });
    assert.deepEqual(r.json().apps, []);
  } finally {
    await done();
  }
});

test("a page is served offline and sandboxed; unknown pages are refused", async () => {
  const { app, root, done } = await setup();
  try {
    await app.inject({ method: "POST", url: "/api/mini-apps", payload: { manifest: manifest() } });
    let r = await app.inject({ method: "GET", url: "/api/mini-apps/notes/pages/main" });
    assert.equal(r.statusCode, 404);
    await mkdir(join(root, "mini-apps", "notes", "pages"), { recursive: true });
    await writeFile(join(root, "mini-apps", "notes", "pages", "main.html"), "<p>hi</p>");
    r = await app.inject({ method: "GET", url: "/api/mini-apps/notes/pages/main" });
    assert.equal(r.statusCode, 200);
    assert.equal(r.body, "<p>hi</p>");
    const csp = String(r.headers["content-security-policy"]);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /sandbox allow-scripts/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    r = await app.inject({ method: "GET", url: "/api/mini-apps/notes/pages/other" });
    assert.equal(r.statusCode, 404);
  } finally {
    await done();
  }
});
