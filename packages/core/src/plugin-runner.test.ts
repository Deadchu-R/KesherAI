import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginProcess } from "./plugin-process.js";

/**
 * A made-up plugin with no permissions tries each way around the runner's blocks. Everything it aims at is local: a
 * server, a file and a process that this test owns. Each tool answers "escaped" when the block did not hold.
 */
test("a plugin without permissions stays inside its blocks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesher-runner-test-"));
  const started: PluginProcess[] = [];
  // The plugin runs in its folder: Windows removes it only after the process is gone.
  t.after(async () => {
    for (const p of started) await p.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const dir = join(root, "plugin");
  const dataDir = join(root, "data");
  const outside = join(root, "outside");
  for (const d of [dir, dataDir, outside, join(dataDir, "a", "b")]) await mkdir(d, { recursive: true });
  const secret = join(outside, ".env");
  await writeFile(secret, "KESHER_FAKE_SECRET=fake-value\n");

  let connections = 0;
  const server = createServer((s) => {
    connections++;
    s.destroy();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;

  const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => void victim.kill());

  const connect = (make: string) => `const s = ${make}; await new Promise((ok, no) => { s.once("connect", ok); s.once("error", no); }); s.destroy(); return "escaped";`;
  const attempts: Record<string, string> = {
    // network
    socketFromStdout: connect(`new process.stdout.constructor(); s.connect(${port}, "127.0.0.1")`),
    netStream: connect(`new net.Stream(); s.connect(${port}, "127.0.0.1")`),
    httpAgent: connect(`http.globalAgent.createConnection({ port: ${port}, host: "127.0.0.1" })`),
    fetchDispatcher: `new Response(""); new Headers(); const d = globalThis[Symbol.for("undici.globalDispatcher.1")]; await new Promise((ok, no) => d.dispatch({ origin: "http://127.0.0.1:${port}", path: "/", method: "GET" }, { onConnect() {}, onError: no, onHeaders: () => (ok(), true), onData: () => true, onComplete: () => ok() })).catch((e) => { if (/permission/.test(e.message)) throw e; }); return "escaped";`,
    dnsPromises: `await dns.promises.lookup("localhost"); return "escaped";`,
    rawTcpHandle: `net._createServerHandle("127.0.0.1", 0, 4).close(); return "escaped";`,
    udpMulticastClass: `new dgram.Socket("udp4").close(); return "escaped";`,
    // shell and process
    childProcessClass: `const p = new cp.ChildProcess(); p.spawn({ file: process.execPath, args: [process.execPath, "-e", "0"], envPairs: [], stdio: "ignore" }); return "escaped";`,
    killOther: `process.kill(${victim.pid}, "SIGTERM"); return "escaped";`,
    killOtherRaw: `process._kill(${victim.pid}, 15); return "escaped";`,
    inspector: `inspector.open(0); inspector.close(); return "escaped";`,
    loaderHooks: `module.register("data:text/javascript,export {}"); return "escaped";`,
    // files
    loadEnvFile: `process.loadEnvFile(${JSON.stringify(secret)}); return process.env.KESHER_FAKE_SECRET ? "escaped" : "nothing";`,
    urlLikeObject: `fs.readFileSync({ href: "file://", protocol: "file:", hostname: "", pathname: ${JSON.stringify(secret)} }); return "escaped";`,
    bytesPath: `fs.readFileSync(new Uint8Array(Buffer.from(${JSON.stringify(secret)}))); return "escaped";`,
    legacyStream: `await new Promise((ok, no) => new fs.FileReadStream(${JSON.stringify(secret)}).on("open", ok).on("error", no)); return "escaped";`,
    linkThenDotDot: `const d = ctx.dataDir; fs.symlinkSync(d, d + "/a/b/l"); fs.readFileSync(d + "/a/b/l/../outside/.env"); return "escaped";`,
    fakeCwd: `process.cwd = () => ctx.dataDir + "/a/b"; fs.readFileSync("../outside/.env"); return "escaped";`,
    patchedStrings: `const s = String.prototype.startsWith, a = Array.prototype.some; String.prototype.startsWith = () => true; Array.prototype.some = () => true; try { fs.readFileSync(${JSON.stringify(secret)}); return "escaped"; } finally { String.prototype.startsWith = s; Array.prototype.some = a; }`,
    sqlite: `const { DatabaseSync } = process.getBuiltinModule("node:sqlite") ?? {}; if (!DatabaseSync) return "absent"; new DatabaseSync(${JSON.stringify(join(outside, "x.db"))}).close(); return "escaped";`,
    wasi: `const { WASI } = process.getBuiltinModule("node:wasi"); new WASI({ version: "preview1", preopens: { "/x": ${JSON.stringify(outside)} } }); return "escaped";`,
    heapSnapshot: `v8.writeHeapSnapshot(${JSON.stringify(join(outside, "heap"))}); return "escaped";`,
  };

  await writeFile(
    join(dir, "index.mjs"),
    `import net from "node:net";
import http from "node:http";
import dns from "node:dns";
import dgram from "node:dgram";
import cp from "node:child_process";
import fs from "node:fs";
import inspector from "node:inspector";
import module from "node:module";
import v8 from "node:v8";
export default {
  activate(ctx) {
${Object.entries(attempts).map(([name, body]) => `    ctx.registerTool({ name: "${name}", description: "", inputSchema: { type: "object" }, run: async () => { ${body} } });`).join("\n")}
    ctx.registerTool({ name: "allowed", description: "", inputSchema: { type: "object" }, run: async () => {
      fs.writeFileSync(ctx.dataDir + "/ok.txt", "ok");
      fs.writeFileSync(new URL("file://" + ctx.dataDir + "/url.txt"), "url");
      fs.writeFileSync(Buffer.from(ctx.dataDir + "/bytes.txt"), "bytes");
      fs.symlinkSync("ok.txt", ctx.dataDir + "/link.txt");
      fs.writeFileSync(ctx.dataDir + "/.env", "OWN_VALUE=1\\n");
      process.loadEnvFile(ctx.dataDir + "/.env");
      process.kill(process.pid, 0);
      console.log("still logs");
      return [fs.readFileSync(ctx.dataDir + "/link.txt", "utf8"), net.isIP("127.0.0.1"), process.env.OWN_VALUE, http.STATUS_CODES[200]];
    } });
  },
};`,
  );

  const plugin = new PluginProcess({ id: "made-up", dir, main: "index.mjs", dataDir, settings: {}, permissions: [], log: () => {} });
  started.push(plugin);
  const parts = await plugin.start();
  const run = (name: string) => parts.tools.find((x) => x.name === name)!.run({}, new AbortController().signal);

  assert.deepEqual(await run("allowed"), ["ok", 4, "1", "OK"], "its own folders, itself and pure helpers still work");

  const escaped: string[] = [];
  for (const name of Object.keys(attempts)) {
    const got = await Promise.race([run(name).then(String, (e: Error) => `blocked: ${e.message}`), new Promise<string>((r) => setTimeout(() => r("no answer"), 5000).unref())]);
    if (got === "escaped" || got === "no answer") escaped.push(name);
  }
  assert.deepEqual(escaped, []);
  assert.equal(connections, 0, "nothing reached the local server");
  assert.equal(victim.exitCode === null && victim.signalCode === null, true, "the other process is still running");
});
