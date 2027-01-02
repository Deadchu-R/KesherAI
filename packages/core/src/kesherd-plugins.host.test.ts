import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@kesher/providers";
import { KesherConfigSchema, useSecretBox } from "./config.js";
import { PluginApprovals } from "./plugin-approvals.js";
import { appPlugins, kesherdPluginEnv, pluginKeeper, type PluginLink, type PluginOptions, type RunningPlugin } from "./kesherd-plugins.js";
import { PluginHost } from "./plugins.js";

const folder = () => mkdtemp(join(tmpdir(), "kesher-plugins-k-"));
const approval = { fingerprint: "f", permissions: ["network"] };

test("approvals are kept, dropped, and with the system's protection an unsealed file counts for nothing", async () => {
  const dir = await folder();
  const file = join(dir, "plugin-approvals.json");
  const approvals = new PluginApprovals(file);
  assert.equal(await approvals.get("a"), undefined);
  await Promise.all([approvals.set("a", approval), approvals.set("b", approval)]);
  assert.deepEqual(await approvals.get("a"), approval);
  await approvals.set("a", undefined);
  assert.equal(await approvals.get("a"), undefined);
  assert.deepEqual(await approvals.get("b"), approval);
  useSecretBox({ seal: (t) => Buffer.from(t).toString("base64"), unseal: (t) => Buffer.from(t, "base64").toString() });
  try {
    // "b" was written without the protection.
    assert.equal(await approvals.get("b"), undefined);
    // Dropping from a file that cannot be trusted drops the file.
    await approvals.set("b", undefined);
    await assert.rejects(readFile(file, "utf8"), /ENOENT/);
    await approvals.set("c", approval);
    assert.match(await readFile(file, "utf8"), /^enc:v1:/);
    assert.deepEqual(await approvals.get("c"), approval);
  } finally {
    useSecretBox(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

/** A made-up kesherd and app side of the keeper. */
function keeper(chosen = true) {
  const sent: Array<Record<string, unknown>> = [];
  const kept = new Map<string, unknown>();
  const seen: string[] = [];
  const link: PluginLink = async (command) => {
    sent.push(command);
    return command.op === "approve" ? { ok: true, ...approval } : { ok: true };
  };
  const inApp = (o: PluginOptions): RunningPlugin => ({ sandboxedFiles: false, start: async () => (seen.push(o.id), { tools: [], categories: [], factories: [] }), stop: async () => undefined });
  const made = pluginKeeper({ chosen: () => chosen, link, pluginsDir: "/data/plugins", giveBack: async () => seen.push("given back"), inApp, approvals: { get: async (id) => kept.get(id) as never, set: async (id, a) => void (a ? kept.set(id, a) : kept.delete(id)) } });
  return { made, sent, kept, seen };
}

const options = (dir: string): PluginOptions => ({ id: "made-up", dir, main: "main.js", dataDir: "/data/plugin-data/made-up", settings: {}, permissions: [], log: () => undefined });

test("only an installed plugin goes to kesherd, with the switch chosen; shipped and development ones stay", async () => {
  const k = keeper();
  await (await k.made.run(options("/app/plugins/made-up"), false)).start();
  await (await k.made.run(options("/data/plugins/made-up"), true)).start();
  await k.made.turnedOn("made-up", "/app/plugins/made-up", ["network"]);
  await (await keeper(false).made.run(options("/data/plugins/made-up"), false)).start();
  assert.equal(await k.made.release(), false);
  assert.deepEqual([k.sent, k.seen], [[], ["made-up", "made-up"]]);

  await k.made.turnedOn("made-up", "/data/plugins/made-up", ["network"]);
  await (await k.made.run(options("/data/plugins/made-up"), false)).start();
  assert.deepEqual(k.sent.map((c) => [c.op, c.approval]), [["approve", undefined], ["start", approval]]);
  await k.made.forget("made-up");
  assert.equal(k.kept.size, 0);
  assert.equal(await k.made.release(), true);
  assert.deepEqual([k.sent.at(-1)!.op, k.seen.at(-1)], ["stopAll", "given back"]);
});

test("an approval holds only what was shown and the latest decision; turning off also stops it there", async () => {
  const k = keeper();
  await k.made.turnedOn("made-up", "/data/plugins/made-up", []);
  assert.equal(k.kept.size, 0);
  const on = k.made.turnedOn("made-up", "/data/plugins/made-up", ["network"]);
  await k.made.forget("made-up");
  await on;
  assert.equal(k.kept.size, 0);
  assert.ok(k.sent.some((c) => c.op === "stop" && c.id === "made-up"));
});

test("a plugin found turned off loses its approval, however it was turned off", async () => {
  const dir = await folder();
  await install(dir, "made-up");
  const forgotten: string[] = [];
  const config = KesherConfigSchema.parse({});
  config.plugins["made-up"] = { enabled: false, settings: {} };
  const host = new PluginHost(new ProviderRegistry(), config, dir);
  host.setKeeper({ run: async () => assert.fail("off"), turnedOn: async () => undefined, forget: async (id) => void forgotten.push(id), release: async () => false });
  await host.loadAll([join(dir, "plugins")]);
  assert.deepEqual(forgotten, ["made-up"]);
  await rm(dir, { recursive: true, force: true });
});

/** A made-up installed plugin with one tool. */
async function install(dir: string, id: string): Promise<string> {
  const into = join(dir, "plugins", id);
  await mkdir(into, { recursive: true });
  await writeFile(join(into, "kesher-plugin.json"), JSON.stringify({ id, name: "Made up", version: "1.0.0", main: "main.mjs", kesher: { apiVersion: 1 } }));
  await writeFile(join(into, "main.mjs"), `export default { activate(ctx) { ctx.registerTool({ name: "say", description: "made up", inputSchema: { type: "object" }, run: async (i) => ({ output: i.word }) }); } };`);
  return into;
}

test("end to end with a built kesherd: turned on, run there, refused once changed, back in the app", { skip: !process.env.KESHERD_BIN, timeout: 120_000 }, async () => {
  const dir = await folder();
  await mkdir(join(dir, "kesherd"));
  const plugin = await install(dir, "made-up");
  const free = createServer();
  await new Promise<void>((done) => free.listen(0, "127.0.0.1", done));
  const port = (free.address() as AddressInfo).port;
  free.close();
  const token = randomBytes(24).toString("hex");
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = token;
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--data-dir", join(dir, "kesherd")], { env: { ...process.env, ...kesherdPluginEnv(dir) }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise<void>((done, fail) => (child.stdout.once("data", () => done()), child.once("error", fail)));
    const config = KesherConfigSchema.parse({});
    Object.assign(config.kesherd, { enabled: true, url: `http://127.0.0.1:${port}`, owners: { connectors: "kesherd" } });
    // The group is not ready, so kesherd names work it does not do and the app would keep it: the list is emptied here.
    const seen: string[] = [];
    const offered: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if (String(input).endsWith("/api/connectors/plugins")) seen.push(`${(JSON.parse(String(init?.body)) as { op: string }).op} ${answer.status}`);
      if (!String(input).endsWith("/api/connectors/owner") || !answer.ok) return answer;
      return new Response(JSON.stringify({ ...((await answer.json()) as object), closed: [] }));
    };
    const host = new PluginHost(new ProviderRegistry(), config, dir);
    host.setKeeper(appPlugins({ config, dataDir: dir, pluginsDir: join(dir, "plugins"), fetch: offered }));
    const say = async () => (await host.tools.get("say")!.run({ word: "made up" }, undefined as never)) as { output: string };

    // Enabled, but never turned on with kesherd holding the plugins.
    await host.loadAll([join(dir, "plugins")]);
    assert.match(host.list()[0]!.error ?? "", /not approved/);

    await host.switched("made-up", true);
    await host.reload();
    assert.equal(host.list()[0]!.status, "active", host.list()[0]!.error);
    assert.deepEqual(await say(), { output: "made up" });
    assert.deepEqual(seen.slice(-2), ["start 200", "call 200"]);

    await writeFile(join(plugin, "main.mjs"), `${await readFile(join(plugin, "main.mjs"), "utf8")}\n// changed`);
    await assert.rejects(say(), /changed/);
    await host.reload();
    assert.match(host.list()[0]!.error ?? "", /changed/);

    // Turned on again, then the switch goes off: it runs in the app.
    await host.switched("made-up", true);
    await host.reload();
    assert.equal(host.list()[0]!.status, "active", host.list()[0]!.error);
    config.kesherd.owners = { connectors: "app" };
    const sent = seen.length;
    await host.leaveKesherd();
    assert.equal(host.list()[0]!.status, "active", host.list()[0]!.error);
    // Then the reload ends each of its old handles; none is started there again.
    assert.deepEqual(seen.slice(sent), ["stopAll 200", "stop 200"]);
    await host.deactivateAll();
  } finally {
    child.kill();
    if (before === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = before;
    await rm(dir, { recursive: true, force: true });
  }
});
