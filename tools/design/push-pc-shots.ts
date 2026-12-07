/**
 * Publishes board pictures rendered on the PC (`pnpm design:render`, tools/design/out/kesher/shots) to the design site
 * without a CI render (README "Pictures from the PC"):
 *   node --conditions=source --import tsx tools/design/push-pc-shots.ts [--shots <dir>] [--only Id,Id2] [--push]
 *
 * It builds one commit on top of HEAD that adds `tools/design/pc-shots/` (the PNGs and a manifest.json with each one's
 * SHA-256 and the commit they were rendered from) and points the `design-shots` branch at it. The working tree, the index
 * and the current branch are not touched (a separate index file is used). With `--push` it force-pushes that branch
 * (each push replaces the last one, so old pictures do not pile up in the repo); the "Design boards" workflow then starts
 * a run on main that lays these pictures over the site and rebuilds only the page.
 * Only files named after a board picture of the scenarios (`<id>.png`, `<id>Phone.png`) are taken.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PATHS, type ScenarioFileJson } from "./changed-boards.js";
import { expectedFiles, isPng, parseArgs, sha256 } from "./incremental.js";

/** The branch CI reads the PC's pictures from, and the folder in it. */
export const PC_BRANCH = "design-shots";
export const PC_DIR = "tools/design/pc-shots";

/**
 * The manifest for some pictures.
 * @param files File name to bytes.
 * @param commit The commit the pictures were rendered from.
 */
export function pcManifest(files: Map<string, Buffer>, commit: string, at = new Date().toISOString()): { commit: string; at: string; files: Record<string, string> } {
  return { commit, at, files: Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)).map(([n, b]) => [n, sha256(b)])) };
}

function git(repo: string, args: string[], env: NodeJS.ProcessEnv = {}, input?: Buffer | string): string {
  const r = spawnSync("git", ["-C", repo, ...args], { env: { ...process.env, ...env }, ...(input !== undefined ? { input } : {}), maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr?.toString().trim()}`);
  return r.stdout.toString().trim();
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const o = parseArgs(process.argv.slice(2));
  const repo = resolve(import.meta.dirname, "../..");
  const shots = resolve(o.shots ?? join(repo, "tools/design/out/kesher/shots"));
  if (!existsSync(shots)) throw new Error(`No pictures in ${shots}: run pnpm design:render first.`);
  const sdir = join(repo, PATHS.scenarios);
  const scenarios = await Promise.all((await readdir(sdir)).filter((f) => f.endsWith(".json")).map(async (f) => JSON.parse(await readFile(join(sdir, f), "utf8")) as ScenarioFileJson));
  const expected = expectedFiles(scenarios);
  const only = o.only ? new Set(o.only.split(",").map((s) => s.trim()).filter(Boolean)) : undefined;
  const files = new Map<string, Buffer>();
  for (const name of await readdir(shots)) {
    const id = expected.get(name);
    if (!id || (only && !only.has(id))) continue;
    const buf = await readFile(join(shots, name));
    if (isPng(buf)) files.set(name, buf);
  }
  if (!files.size) throw new Error("No board pictures to publish.");
  const head = git(repo, ["rev-parse", "HEAD"]);
  const tmp = await mkdtemp(join(tmpdir(), "kesher-pc-shots-"));
  try {
    // A private index: start from HEAD's tree, add the pictures and the manifest, write the tree.
    const env = { GIT_INDEX_FILE: join(tmp, "index") };
    git(repo, ["read-tree", "HEAD"], env);
    const add = (path: string, data: Buffer | string) => {
      const blob = git(repo, ["hash-object", "-w", "--stdin"], env, data);
      git(repo, ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], env);
    };
    for (const [name, buf] of files) add(`${PC_DIR}/${name}`, buf);
    add(`${PC_DIR}/manifest.json`, JSON.stringify(pcManifest(files, head), null, 1) + "\n");
    const tree = git(repo, ["write-tree"], env);
    const commit = git(repo, ["commit-tree", tree, "-p", head, "-m", `Design pictures from the PC (${files.size} files)`], env);
    git(repo, ["update-ref", `refs/heads/${PC_BRANCH}`, commit]);
    console.log(`${PC_BRANCH} -> ${commit.slice(0, 12)}: ${files.size} pictures`);
    if (o.push === "true") {
      git(repo, ["push", "--force", "origin", `refs/heads/${PC_BRANCH}:refs/heads/${PC_BRANCH}`]);
      console.log("pushed; the Design boards workflow publishes them in about 2 minutes");
    } else console.log(`not pushed: add --push (or git push --force origin ${PC_BRANCH})`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
