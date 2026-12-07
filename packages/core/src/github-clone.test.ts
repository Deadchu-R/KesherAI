import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { cleanRepoName, cloneRepo, defaultCloneParent, toRepoEntries } from "./github-clone.js";
import { GitHubAuth, type GitHubConfig } from "./github.js";
import { GcmGitHub, TOKEN_ENV, type GitRun } from "./git-credential.js";

test("cleanRepoName: plain owner/name only", () => {
  assert.equal(cleanRepoName(" octo/hello-world.git "), "octo/hello-world");
  assert.equal(cleanRepoName("Octo-1/a_b.c"), "Octo-1/a_b.c");
  for (const bad of ["octo", "octo/", "/x", "octo/..", "octo/.git", "octo/.hidden", "../x/y", "a/b/c", "https://github.com/a/b", "-a/b", "a/b c", 5, undefined, "a\\b"]) {
    assert.equal(cleanRepoName(bad), undefined, String(bad));
  }
});

test("toRepoEntries keeps good rows and the private flag", () => {
  assert.deepEqual(toRepoEntries([{ full_name: "o/a", private: true, pushed_at: "2026-12-01T00:00:00Z" }, { full_name: "bad name" }, null, { full_name: "o/b" }]), [
    { name: "o/a", private: true, pushedAt: "2026-12-01T00:00:00Z" },
    { name: "o/b", private: false },
  ]);
  assert.deepEqual(toRepoEntries({}), []);
  assert.equal(defaultCloneParent("/home/x"), join("/home/x", "Projects"));
});

test("cloneRepo: token only in git's environment, refuses a non-empty folder and relative parents", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kesher-clone-"));
  try {
    const seen: Array<{ args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const run: GitRun = async (args, opts) => {
      seen.push({ args, env: opts.env });
      return { code: 0, out: "" };
    };
    const r = await cloneRepo({ repo: "octo/app", parent, token: "gho_t", run, web: "https://example.test" });
    assert.equal(r.folder, join(parent, "app"));
    assert.deepEqual(seen[0]!.args.slice(-4), ["--quiet", "--", "https://example.test/octo/app.git", join(parent, "app")]);
    assert.equal(seen[0]!.env?.[TOKEN_ENV], "gho_t");
    assert.ok(!seen[0]!.args.join(" ").includes("gho_t"), "the token never goes on the command line");

    // GCM (no token): git asks GCM itself.
    await cloneRepo({ repo: "octo/other", parent, run });
    assert.equal(seen[1]!.env?.[TOKEN_ENV], undefined);

    await mkdir(join(parent, "taken"));
    await writeFile(join(parent, "taken", "f"), "x");
    await assert.rejects(cloneRepo({ repo: "octo/taken", parent, run }), /already exists/);
    await assert.rejects(cloneRepo({ repo: "octo/x", parent: "rel/dir", run }), /full path/);
    await assert.rejects(cloneRepo({ repo: "octo/..", parent, run }), /not a GitHub repository/);
    await assert.rejects(cloneRepo({ repo: "octo/fails", parent, run: async () => ({ code: 128, out: "fatal: repository not found" }) }), /repository not found/);
    assert.equal(seen.length, 2);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("switch account with GCM: the saved credential is rejected, then GCM's sign-in opens again", async () => {
  const srv = createServer((req, res) => {
    if (req.url === "/user") {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ login: req.headers.authorization === "Bearer gho_new" ? "other" : "octo" }));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const calls: string[] = [];
  let rejected = false;
  const run: GitRun = async (args, opts) => {
    const action = args[args.length - 1]!;
    calls.push(`${action}:${opts.env?.GCM_INTERACTIVE ?? ""}`);
    if (action === "reject") rejected = true;
    return action === "fill" ? { code: 0, out: `password=${rejected ? "gho_new" : "gho_old"}\n` } : { code: 0, out: "" };
  };
  const config: GitHubConfig = { via: "gcm", login: "octo" };
  const g = new GitHubAuth(config, async () => undefined, "Iv1.test", { web: base, api: base }, 0, new GcmGitHub(run));
  assert.equal(g.revokeUrl(), `${base}/settings/applications`, "GCM signs in as its own app");
  assert.deepEqual(await g.switchAccount(), { kind: "gcm" });
  for (let i = 0; i < 500 && g.status().pending?.state === "waiting"; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(g.status().login, "other");
  assert.deepEqual(calls.slice(0, 3), ["fill:never", "reject:never", "fill:auto"]);
  srv.closeAllConnections();
  srv.close();
});

test("revoke link: the OAuth App's own page after a code sign-in", () => {
  const g = new GitHubAuth({ token: "t" }, async () => undefined, "Iv1.abc", { web: "https://github.com", api: "x" });
  assert.equal(g.revokeUrl(), "https://github.com/settings/connections/applications/Iv1.abc");
  assert.equal(g.status().revokeUrl, "https://github.com/settings/connections/applications/Iv1.abc");
});
