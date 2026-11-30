import { existsSync } from "node:fs";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DataPaths, KesherConfig } from "../config.js";
import { ComponentUpdates, type PluginProject } from "../component-updates.js";
import { findGameProjects } from "../game-projects.js";
import { GODOT_BRIDGE_VERSION, type GodotBridge } from "../godot-bridge.js";
import type { HubClient } from "../hub-client.js";
import { localCall } from "../local-call.js";
import type { Notifier } from "../notify.js";
import { readPrevious } from "../update-feed.js";
import { UpdateGuard } from "../update-guard.js";
import type { Updater } from "../updates.js";
import { LINK_IN_PROJECT, linkSourceFile } from "../unity-fast.js";
import { editorOpen, runningUnity } from "../unity-running.js";
import { runProgram } from "../unreal-tools.js";

/**
 * The update guard (update-guard.ts) with KesherAI's own self-check: the server and /api/health answer, the web page
 * loads, the model list answers, and the hub link is up again (when it was before). The previous installer comes from
 * the folder update-feed.ts `keepPrevious` fills.
 *
 * @returns The guard (call `onStart()` once the server listens).
 */
export function buildUpdateGuard(p: { paths: DataPaths; config: KesherConfig; updater: Updater; hub: HubClient; notifier: Notifier; webDir?: string | undefined }): UpdateGuard {
  const call = (path: string) => localCall<Record<string, unknown>>(p.config.port, "GET", path).catch(() => ({ status: 0, json: {} }));
  return new UpdateGuard({
    file: join(p.paths.root, "update-guard.json"),
    version: async () => (await p.updater.version()).version,
    hubUp: () => p.hub.status().connected,
    probe: async (needHub) => {
      const health = await call("/api/health");
      // The page: the built index.html is served (a copy without the web build, e.g. a dev server, counts as loaded).
      const web = !p.webDir || !existsSync(join(p.webDir, "index.html")) ? true : await fetch(`http://127.0.0.1:${p.config.port}/`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.ok, () => false);
      const models = await call("/api/models");
      return { server: health.status > 0, health: health.status === 200, web, models: models.status === 200, ...(needHub ? { hub: p.hub.status().connected } : {}) };
    },
    previous: () => readPrevious(join(p.paths.root, "update-previous")),
    reinstall: (file) => p.updater.runKeptInstaller(file),
    // The one phone notification for a rollback (phoneWorthy: it needs the user to know).
    notify: (n) => p.notifier.send({ ...n, tags: ["warning"], phone: true }),
  });
}

/**
 * Whether a program whose name matches is running (Windows: tasklist; elsewhere: ps).
 *
 * @param name - The process name pattern.
 * @returns True or false, or undefined when the list could not be read (callers then wait).
 */
export async function processRunning(name: RegExp): Promise<boolean | undefined> {
  const r = process.platform === "win32" ? await runProgram("tasklist", ["/FO", "CSV", "/NH"], { timeoutMs: 15_000 }).catch(() => undefined) : await runProgram("ps", ["-eo", "comm"], { timeoutMs: 10_000 }).catch(() => undefined);
  if (!r || r.code !== 0) return undefined;
  return r.out.split(/\r?\n/).some((l) => name.test(l));
}

/**
 * The engine plugins KesherAI put into the user's projects (Unity's KesherLink.cs, the Godot addon; Unreal registers
 * itself in routes/unreal.ts, where its installer lives), for the idle-time update.
 *
 * @returns The component list.
 */
export function buildComponents(p: { config: KesherConfig; appVersion: () => string; godot: GodotBridge }): ComponentUpdates {
  const c = new ComponentUpdates();
  // Unity: KesherLink.cs has no version line, so "older" means its text differs from the bundled copy.
  c.register({
    engine: "unity",
    list: async () => {
      const src = linkSourceFile();
      if (!src) return [];
      const bundled = await readFile(src, "utf8");
      const procs = await runningUnity().catch(() => undefined);
      const latest = p.appVersion();
      const out: PluginProject[] = [];
      for (const path of p.config.unity.projects) {
        const now = await readFile(join(path, LINK_IN_PROJECT), "utf8").catch(() => undefined);
        if (now === undefined) continue;
        out.push({ engine: "unity", name: path.split(/[\\/]/).pop() ?? path, path, have: now === bundled ? latest : "older", latest, open: editorOpen(path, existsSync(join(path, "Temp", "UnityLockfile")), procs) });
      }
      return out;
    },
    update: async (list) => {
      const src = linkSourceFile();
      if (!src) return;
      const text = await readFile(src, "utf8");
      for (const x of list) {
        // Only the plain file KesherAI put there: a link would make this write land outside the project (scan 30.11).
        const target = join(x.path, LINK_IN_PROJECT);
        if (!(await lstat(target).catch(() => undefined))?.isFile()) throw new Error(`${x.name}: KesherLink.cs is not a plain file; not updated.`);
        await writeFile(target, text);
      }
    },
  });
  // Godot: the addon's plugin.cfg carries its version; any Godot editor running (or connected) waits.
  c.register({
    engine: "godot",
    list: async () => {
      const found = (await findGameProjects().catch(() => [])).filter((g) => g.kind === "godot");
      const out: PluginProject[] = [];
      let open: boolean | undefined;
      let looked = false;
      for (const g of found) {
        const cfg = await readFile(join(g.path, "addons", "kesher_bridge", "plugin.cfg"), "utf8").catch(() => undefined);
        if (cfg === undefined) continue;
        if (!looked) {
          looked = true;
          open = p.godot.status().connected ? true : await processRunning(/godot/i);
        }
        out.push({ engine: "godot", name: g.name, path: g.path, have: /^version="([^"]*)"/m.exec(cfg)?.[1] ?? "?", latest: GODOT_BRIDGE_VERSION, open });
      }
      return out;
    },
    update: async (list) => {
      for (const x of list) await p.godot.connectProject(x.path);
    },
  });
  return c;
}
