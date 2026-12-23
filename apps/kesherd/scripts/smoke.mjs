/**
 * A smoke test of a built kesherd (K-G8): starts it on a free loopback port with a made-up token and data folder, asks
 * a few things, stops it. Exit code 0 when all is well.
 *
 * Run: `node apps/kesherd/scripts/smoke.mjs <path to the kesherd program>`
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import console from "node:console";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";

const binary = process.argv[2];
if (!binary) {
  console.error("usage: node smoke.mjs <path to kesherd>");
  process.exit(2);
}

const freePort = () =>
  new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

const ask = (port, path, headers) =>
  new Promise((done, fail) => {
    const request = get({ host: "127.0.0.1", port, path, headers, timeout: 5000 }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => done({ status: response.statusCode, body }));
    });
    request.on("timeout", () => request.destroy(new Error(`no answer from ${path}`)));
    request.on("error", fail);
  });

const token = randomBytes(24).toString("hex");
const data = mkdtempSync(join(tmpdir(), "kesherd-smoke-"));
const port = await freePort();
const child = spawn(resolve(binary), ["--port", String(port), "--data-dir", data], {
  env: { ...process.env, KESHERD_TOKEN: token },
  stdio: ["ignore", "ignore", "inherit"],
});
let ended;
child.on("error", (error) => (ended = error.message));
child.on("exit", (code) => (ended = `it exited with code ${code}`));

const failed = [];
const check = (name, ok) => {
  console.log(`${ok ? "ok" : "FAIL"}  ${name}`);
  if (!ok) failed.push(name);
};

try {
  const auth = { authorization: `Bearer ${token}` };
  let health;
  for (let tries = 0; tries < 50 && !health && !ended; tries++) {
    health = await ask(port, "/v1/health", auth).catch(() => sleep(100).then(() => undefined));
  }
  if (ended) throw new Error(`kesherd did not start: ${ended}`);
  check("health answers 200", health?.status === 200);
  const spec = JSON.parse(readFileSync(fileURLToPath(new URL("../rpc-v1.json", import.meta.url)), "utf8"));
  const version = await ask(port, "/v1/version", auth);
  check("version answers 200 with the contract's rpc", version.status === 200 && JSON.parse(version.body).rpc === spec.rpc);
  const status = await ask(port, "/v1/status", auth);
  check("status answers 200", status.status === 200);
  check("no token is refused (401)", (await ask(port, "/v1/health", {})).status === 401);
  check("a web page is refused (403)", (await ask(port, "/v1/health", { ...auth, origin: "http://example.invalid" })).status === 403);
  check("an unknown path is 404", (await ask(port, "/v1/nothing", auth)).status === 404);
} catch (error) {
  check(error.message, false);
} finally {
  if (!ended) {
    const gone = new Promise((done) => child.once("exit", done));
    child.kill();
    await gone;
  }
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed.length ? 1 : 0);
