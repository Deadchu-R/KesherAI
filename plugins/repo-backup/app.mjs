// Repo backups: a KesherAI side app (no build step, no Docker, nothing from the core) that backs up Git repos on a
// schedule, in the spirit of GitSave (github.com/TimWitzdam/GitSave, Apache-2.0).
//
// Per repo, under the target folder: `<name>/mirror.git` (git clone --mirror, then `git remote update --prune`) and
// `<name>/snapshots/<name>-<time>.bundle` (git bundle --all of the mirror; the newest `keep` are kept). A bundle is one
// file and restores with `git clone <bundle> <folder>`; "check restore" does exactly that in a temp folder and runs
// git fsck. Settings and history live in the plugin's own data folder. Tokens are stored there encrypted (AES-256-GCM,
// key file beside them), never in git: they reach git only as an HTTP header in its environment for one command.
/* global process, setInterval, clearInterval, Buffer */
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Defaults for a new setup. */
export const DEFAULTS = { everyHours: 24, keep: 7, paused: false, target: "", repos: [] };

/**
 * A folder-safe name for a repo: from the given name or the last part of its URL.
 * @param {string} name
 * @param {string} url
 * @returns {string}
 */
export function slugOf(name, url) {
  const base = (name || url.replace(/[\\/]+$/, "").split(/[\\/:]/).pop() || "repo").replace(/\.git$/i, "");
  return base.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "repo";
}

/**
 * The snapshot files to delete so only the newest `keep` remain (names sort by time).
 * @param {string[]} files
 * @param {number} keep
 * @returns {string[]}
 */
export function toPrune(files, keep) {
  const sorted = files.filter((f) => f.endsWith(".bundle")).sort();
  return sorted.slice(0, Math.max(0, sorted.length - Math.max(1, keep)));
}

/**
 * Whether a scheduled run is due.
 * @param {{ everyHours: number, paused: boolean }} cfg
 * @param {number | undefined} lastAt
 * @param {number} now
 * @returns {boolean}
 */
export function isDue(cfg, lastAt, now) {
  if (cfg.paused || !(cfg.everyHours > 0)) return false;
  return lastAt === undefined || now - lastAt >= cfg.everyHours * 3600_000;
}

/** @param {Date} d @returns {string} `YYYYMMDD-HHMMSS` in UTC. */
function stamp(d) {
  return d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

/**
 * Runs git and resolves with its output; rejects with the end of its error output.
 * @param {string[]} args
 * @param {{ cwd?: string, token?: string, signal?: AbortSignal }} [o]
 * @returns {Promise<string>}
 */
export function git(args, o = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  if (o.token) {
    // One-shot config through the environment: the token is never written to the mirror's config or the URL.
    const basic = Buffer.from(`x-access-token:${o.token}`).toString("base64");
    Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}` });
  }
  return new Promise((resolve, reject) => {
    const p = spawn("git", args, { cwd: o.cwd, env, windowsHide: true, signal: o.signal });
    let out = "";
    let err = "";
    p.stdout.on("data", (b) => { out += b; });
    p.stderr.on("data", (b) => { err += b; });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`git ${args[0]}: ${err.trim().slice(-400) || `exit ${code}`}`))));
  });
}

/**
 * Backs up one repo: refreshes its mirror, writes a snapshot bundle and keeps the newest `keep`.
 * @param {{ slug: string, url: string }} repo
 * @param {{ target: string, keep: number, token?: string, signal?: AbortSignal, now?: Date }} o
 * @returns {Promise<{ file: string, bytes: number, pruned: string[] }>}
 */
export async function backupRepo(repo, o) {
  const dir = join(o.target, repo.slug);
  const mirror = join(dir, "mirror.git");
  const snaps = join(dir, "snapshots");
  await mkdir(snaps, { recursive: true });
  if (existsSync(join(mirror, "HEAD"))) await git(["remote", "update", "--prune"], { cwd: mirror, token: o.token, signal: o.signal });
  else await git(["clone", "--mirror", "--quiet", repo.url, mirror], { token: o.token, signal: o.signal });
  const file = join(snaps, `${repo.slug}-${stamp(o.now ?? new Date())}.bundle`);
  await git(["bundle", "create", "--quiet", file, "--all"], { cwd: mirror, signal: o.signal });
  const pruned = toPrune(await readdir(snaps), o.keep);
  for (const f of pruned) await rm(join(snaps, f), { force: true });
  return { file, bytes: (await stat(file)).size, pruned };
}

/**
 * Proves a snapshot restores: verifies the bundle, clones it into a temp folder, runs git fsck, then removes the folder.
 * @param {string} file
 * @param {string} tmpRoot
 * @returns {Promise<{ refs: number, commit: string }>}
 */
export async function checkRestore(file, tmpRoot) {
  const tmp = join(tmpRoot, `restore-${Date.now()}`);
  try {
    await git(["clone", "--quiet", "--no-checkout", file, tmp]);
    await git(["fsck", "--no-dangling"], { cwd: tmp });
    const refs = (await git(["for-each-ref", "--format=%(refname)"], { cwd: tmp })).split("\n").filter(Boolean).length;
    const commit = (await git(["log", "-1", "--format=%h %s", "--all"], { cwd: tmp })).trim();
    return { refs, commit };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * Encrypted token box in a folder: one random key file, tokens as AES-256-GCM `iv.tag.data` (base64).
 * @param {string} dir
 */
export function tokenBox(dir) {
  const keyFile = join(dir, "token.key");
  const boxFile = join(dir, "tokens.json");
  async function key() {
    if (!existsSync(keyFile)) {
      await writeFile(keyFile, randomBytes(32));
      await chmod(keyFile, 0o600).catch(() => {});
    }
    return readFile(keyFile);
  }
  async function all() {
    return existsSync(boxFile) ? JSON.parse(await readFile(boxFile, "utf8")) : {};
  }
  return {
    /** @param {string} id @param {string} token Empty removes it. */
    async set(id, token) {
      const box = await all();
      if (!token) delete box[id];
      else {
        const iv = randomBytes(12);
        const c = createCipheriv("aes-256-gcm", await key(), iv);
        const data = Buffer.concat([c.update(token, "utf8"), c.final()]);
        box[id] = [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
      }
      await writeFile(boxFile, JSON.stringify(box));
    },
    /** @param {string} id @returns {Promise<string | undefined>} */
    async get(id) {
      const v = (await all())[id];
      if (!v) return undefined;
      const [iv, tag, data] = v.split(".").map((s) => Buffer.from(s, "base64"));
      const d = createDecipheriv("aes-256-gcm", await key(), iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(data), d.final()]).toString("utf8");
    },
    /** @returns {Promise<string[]>} Ids that have a token. */
    async ids() {
      return Object.keys(await all());
    },
  };
}

/** The default target: a backups folder on E: when there is one (heavy folders live there), else the data folder. */
function defaultTarget(dataDir) {
  return process.platform === "win32" && existsSync("E:\\") ? "E:\\KesherAI\\repo-backups" : join(dataDir, "backups");
}

let timer;

export default {
  /** @param {any} ctx The plugin context (docs/PLUGINS.md). */
  async activate(ctx) {
    const cfgFile = join(ctx.dataDir, "config.json");
    const histFile = join(ctx.dataDir, "history.json");
    const tokens = tokenBox(ctx.dataDir);
    const running = new Set();
    const readJson = async (f, d) => (existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : d);
    const config = async () => {
      const c = { ...DEFAULTS, ...(await readJson(cfgFile, {})) };
      return { ...c, target: c.target || defaultTarget(ctx.dataDir) };
    };
    const history = () => readJson(histFile, []);
    const lastAt = (hist, id) => hist.find((h) => h.repo === id && h.kind === "backup")?.at;
    const findRepo = async (id) => {
      const r = (await config()).repos.find((x) => x.id === id);
      if (!r) throw new Error(`No repo "${id}". Add it on the Repo backups page first.`);
      return r;
    };
    const record = async (entry) => {
      const hist = await history();
      hist.unshift({ at: Date.now(), ...entry });
      await writeFile(histFile, JSON.stringify(hist.slice(0, 300)));
    };

    const runOne = async (repo, signal) => {
      if (running.has(repo.id)) return { repo: repo.id, ok: false, error: "already running" };
      running.add(repo.id);
      const t0 = Date.now();
      try {
        const c = await config();
        const r = await backupRepo({ slug: repo.id, url: repo.url }, { target: c.target, keep: c.keep, token: await tokens.get(repo.id), signal });
        const e = { repo: repo.id, kind: "backup", ok: true, file: r.file, bytes: r.bytes, pruned: r.pruned.length, ms: Date.now() - t0 };
        await record(e);
        return e;
      } catch (err) {
        const e = { repo: repo.id, kind: "backup", ok: false, error: String(err.message ?? err), ms: Date.now() - t0 };
        await record(e);
        ctx.log.warn(`backup of ${repo.id} failed: ${e.error}`);
        return e;
      } finally {
        running.delete(repo.id);
      }
    };

    const status = async () => {
      const c = await config();
      const hist = await history();
      const withToken = await tokens.ids();
      const repos = await Promise.all(c.repos.map(async (r) => {
        const snaps = join(c.target, r.id, "snapshots");
        const files = existsSync(snaps) ? (await readdir(snaps)).filter((f) => f.endsWith(".bundle")).sort().reverse() : [];
        const last = hist.find((h) => h.repo === r.id && h.kind === "backup");
        const at = lastAt(hist, r.id);
        return { ...r, hasToken: withToken.includes(r.id), running: running.has(r.id), snapshots: files, last, nextAt: c.paused || r.paused ? null : at === undefined ? Date.now() : at + c.everyHours * 3600_000 };
      }));
      return { everyHours: c.everyHours, keep: c.keep, paused: c.paused, target: c.target, repos, history: hist.slice(0, 40) };
    };

    ctx.registerTool({
      name: "repo_backup_status",
      description: "Repo backups side app: the repos it backs up on a schedule, their snapshots, next run and recent history.",
      inputSchema: { type: "object", properties: {} },
      run: status,
    });
    ctx.registerTool({
      name: "repo_backup_save",
      description: "Repo backups: change settings (everyHours, keep, target folder, paused), add or update a repo ({name, url, paused}) or remove one (remove: id).",
      inputSchema: {
        type: "object",
        properties: {
          everyHours: { type: "number", minimum: 0 },
          keep: { type: "integer", minimum: 1, maximum: 100 },
          target: { type: "string" },
          paused: { type: "boolean" },
          repo: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, url: { type: "string" }, paused: { type: "boolean" } } },
          remove: { type: "string" },
        },
      },
      async run(input) {
        const c = { ...DEFAULTS, ...(await readJson(cfgFile, {})) };
        if (typeof input.everyHours === "number" && input.everyHours >= 0) c.everyHours = input.everyHours;
        if (Number.isInteger(input.keep) && input.keep >= 1) c.keep = Math.min(100, input.keep);
        if (typeof input.target === "string") c.target = input.target.trim();
        if (typeof input.paused === "boolean") c.paused = input.paused;
        if (input.repo) {
          const old = input.repo.id ? c.repos.find((r) => r.id === input.repo.id) : undefined;
          if (old) Object.assign(old, Object.fromEntries(Object.entries(input.repo).filter(([k, v]) => k !== "id" && v !== undefined)));
          else {
            const url = String(input.repo.url ?? "").trim();
            if (!url) throw new Error("A repo needs a URL or a local folder.");
            if (/^https?:\/\/[^/]*@/.test(url)) throw new Error("Leave the token out of the URL; add it in the token box (it is stored encrypted).");
            let id = slugOf(String(input.repo.name ?? ""), url);
            while (c.repos.some((r) => r.id === id)) id += "-2";
            c.repos.push({ id, name: String(input.repo.name || id), url, paused: Boolean(input.repo.paused) });
          }
        }
        if (input.remove) {
          c.repos = c.repos.filter((r) => r.id !== input.remove);
          await tokens.set(input.remove, "");
        }
        await writeFile(cfgFile, JSON.stringify(c, null, 1));
        return status();
      },
    });
    ctx.registerTool({
      name: "repo_backup_run",
      description: "Repo backups: back up one repo now (repo: its id), or every repo that is not paused when repo is left out.",
      inputSchema: { type: "object", properties: { repo: { type: "string" } } },
      async run(input, signal) {
        const c = await config();
        const list = input.repo ? [await findRepo(input.repo)] : c.repos.filter((r) => !r.paused);
        const results = [];
        for (const r of list) results.push(await runOne(r, signal));
        return results;
      },
    });
    ctx.registerTool({
      name: "repo_backup_check_restore",
      description: "Repo backups: prove a snapshot restores (clone it into a temp folder and run git fsck). Uses the newest snapshot unless file is given.",
      inputSchema: { type: "object", properties: { repo: { type: "string" }, file: { type: "string" } }, required: ["repo"] },
      async run(input) {
        const c = await config();
        const r = await findRepo(input.repo);
        const snaps = join(c.target, r.id, "snapshots");
        const files = existsSync(snaps) ? (await readdir(snaps)).filter((f) => f.endsWith(".bundle")).sort() : [];
        const name = input.file ? String(input.file).split(/[\\/]/).pop() : files.at(-1);
        if (!name || !files.includes(name)) throw new Error("No snapshot to check yet: back it up first.");
        const file = join(snaps, name);
        try {
          const v = await checkRestore(file, ctx.dataDir);
          await record({ repo: r.id, kind: "restore-check", ok: true, file, refs: v.refs, commit: v.commit });
          return { ok: true, file, ...v, restore: `git clone "${file}" <folder>` };
        } catch (err) {
          await record({ repo: r.id, kind: "restore-check", ok: false, file, error: String(err.message ?? err) });
          throw err;
        }
      },
    });
    ctx.registerTool({
      name: "repo_backup_set_token",
      description: "Repo backups: store (encrypted, on this computer only) or clear the access token for a private repo. Only the user sets this, from the Repo backups page.",
      inputSchema: { type: "object", properties: { repo: { type: "string" }, token: { type: "string" } }, required: ["repo"] },
      async run(input) {
        await findRepo(input.repo);
        await tokens.set(input.repo, String(input.token ?? "").trim());
        return { ok: true, hasToken: Boolean(input.token) };
      },
    });

    // The schedule: once a minute, back up every repo whose time has come (one at a time).
    let busy = false;
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const c = await config();
        const hist = await history();
        for (const r of c.repos) if (!r.paused && isDue(c, lastAt(hist, r.id), Date.now())) await runOne(r);
      } catch (err) {
        ctx.log.error(`schedule: ${err.message ?? err}`);
      } finally {
        busy = false;
      }
    }, 60_000);
    ctx.log.info("repo-backup is active");
  },
  deactivate() {
    clearInterval(timer);
  },
};
