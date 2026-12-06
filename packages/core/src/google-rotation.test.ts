import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { GoogleDrive, type GoogleConfig, type GoogleEndpoints } from "./google.js";

/** A token endpoint that rotates: every refresh answers a new refresh token and counts the old ones it saw. */
async function rotatingGoogle(opts: { rotate?: boolean } = {}) {
  const seen: string[] = [];
  let n = 0;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const form = new URLSearchParams(raw);
    seen.push(form.get("refresh_token") ?? "");
    await new Promise((r) => setTimeout(r, 20));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ access_token: `at${++n}`, expires_in: 3600, ...(opts.rotate === false ? {} : { refresh_token: `rt${n + 1}` }) }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const endpoints: GoogleEndpoints = { auth: "http://x/auth", token: `http://127.0.0.1:${port}/token`, revoke: `http://127.0.0.1:${port}/revoke`, api: "http://x/api", upload: "http://x/up" };
  return { seen, endpoints, close: () => server.close() };
}

test("google: a rotated refresh token replaces the old one and is saved before the access token is used", async () => {
  const g = await rotatingGoogle();
  try {
    const config: GoogleConfig = { clientId: "c", refreshToken: "rt1" };
    const saved: Array<string | undefined> = [];
    const drive = new GoogleDrive(config, async () => void saved.push(config.refreshToken), g.endpoints);
    assert.equal(await drive.accessToken(), "at1");
    assert.equal(config.refreshToken, "rt2");
    assert.deepEqual(saved, ["rt2"]);
    // The next refresh sends the NEW token, never the old one again.
    assert.equal(await drive.accessToken({ refresh: true }), "at2");
    assert.deepEqual(g.seen, ["rt1", "rt2"]);
    assert.equal(config.refreshToken, "rt3");
  } finally {
    g.close();
  }
});

test("google: callers that arrive during a refresh share it (the old token is sent once)", async () => {
  const g = await rotatingGoogle();
  try {
    const config: GoogleConfig = { clientId: "c", refreshToken: "rt1" };
    const drive = new GoogleDrive(config, async () => undefined, g.endpoints);
    const all = await Promise.all([drive.accessToken(), drive.accessToken(), drive.accessToken()]);
    assert.deepEqual(all, ["at1", "at1", "at1"]);
    assert.deepEqual(g.seen, ["rt1"]);
  } finally {
    g.close();
  }
});

test("google: no new refresh token means no save; a failed save keeps the new token and tries again", async () => {
  const still = await rotatingGoogle({ rotate: false });
  try {
    let saves = 0;
    const config: GoogleConfig = { clientId: "c", refreshToken: "rt1" };
    const drive = new GoogleDrive(config, async () => void saves++, still.endpoints);
    await drive.accessToken();
    assert.equal(saves, 0);
    assert.equal(config.refreshToken, "rt1");
  } finally {
    still.close();
  }
  const g = await rotatingGoogle();
  try {
    const config: GoogleConfig = { clientId: "c", refreshToken: "rt1" };
    let fail = true;
    const attempts: Array<string | undefined> = [];
    const drive = new GoogleDrive(config, async () => {
      attempts.push(config.refreshToken);
      if (fail) throw new Error("disk full");
    }, g.endpoints);
    // The save fails: the call still works, and the new token is kept in memory (the old one may be dead).
    assert.equal(await drive.accessToken(), "at1");
    assert.equal(config.refreshToken, "rt2");
    fail = false;
    await drive.accessToken({ refresh: true });
    assert.deepEqual(attempts, ["rt2", "rt3"], "the save is tried again at the next refresh, with the newest token");
  } finally {
    g.close();
  }
});

test("google: signing out while Google is answering does not bring the sign-in back", async () => {
  const g = await rotatingGoogle();
  try {
    const config: GoogleConfig = { clientId: "c", refreshToken: "rt1" };
    const drive = new GoogleDrive(config, async () => undefined, g.endpoints);
    const outcome = drive.accessToken().then(() => undefined, (e: Error) => e.message);
    await drive.disconnect();
    assert.match((await outcome) ?? "", /Not connected/);
    assert.equal(config.refreshToken, undefined);
  } finally {
    g.close();
  }
});
