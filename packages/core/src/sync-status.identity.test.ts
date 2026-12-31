/**
 * R196: the sign-in and sync status the two cloud routes answer from the settings, recorded for
 * apps/kesherd/crates/kesher-core/tests/sync_status.rs. `KESHER_GOLDEN_WRITE=1` writes the fixture again. Made-up only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { GoogleDrive, GOOGLE_ENDPOINTS } from "./google.js";
import { OneDrive, ONEDRIVE_ENDPOINTS } from "./onedrive.js";
import { googleRoutes } from "./routes/google.js";
import { onedriveRoutes } from "./routes/onedrive.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const SECTIONS: Array<Record<string, unknown>> = [
  {},
  { clientId: "made-up-id", refreshToken: "made-up", email: "a@example.invalid", name: "שם", picture: "p", lastSync: "2026-01-02T03:04:05.000Z", saveFolder: { id: "f", name: "F" }, services: ["gmail"] },
  { clientId: "", refreshToken: "", lastError: "Offline", pendingDeletes: ["chat/a"], email: null, services: null },
];

async function get(routes: (app: never, s: never) => Promise<void>, path: string, s: unknown): Promise<unknown> {
  const found = new Map<string, () => unknown>();
  const keep = (at: string, run: () => unknown) => found.set(at, run);
  const app = { get: keep, put: () => undefined, post: () => undefined, delete: () => undefined, patch: () => undefined };
  await routes(app as never, s as never);
  return found.get(path)!();
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const none = async () => undefined;
  for (const section of SECTIONS) {
    for (const client of ["", "project-id"]) {
      const config = { google: { ...section }, onedrive: { ...section } };
      const google = new GoogleDrive(config.google as never, none, GOOGLE_ENDPOINTS, { clientId: client, clientSecret: "" });
      const onedrive = new OneDrive(config.onedrive as never, none, ONEDRIVE_ENDPOINTS, client || undefined);
      out.push({ op: "google", in: { section, client }, out: await get(googleRoutes, "/api/google", { config, google }) });
      out.push({ op: "onedrive", in: { section, client }, out: await get(onedriveRoutes, "/api/onedrive", { config, onedrive }) });
    }
  }
  return out;
}

test("the cloud sign-in and status answers are as recorded for Rust", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("sync_status", now);
  assert.deepEqual(readGolden("sync_status").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
