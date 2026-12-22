import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { KESHERD_DEFAULT_PORT, KESHERD_ENDPOINTS, KESHERD_RPC_VERSION, KESHERD_TOKEN_ENV, isKesherdDaemonStatus, isKesherdFolderSearch, isKesherdGitState, isKesherdHealth, isKesherdSessionsUsage, isKesherdVersion, isKesherdWorktrees } from "./kesherd-rpc.js";

interface Spec {
  rpc: string;
  defaultPort: number;
  auth: { scheme: string; tokenEnv: string };
  endpoints: Array<{ id: string; method: string; path: string; query?: Record<string, string>; response?: Record<string, unknown>; events?: Record<string, Record<string, string>>; calls?: Record<string, string> }>;
}

const spec = JSON.parse(readFileSync(new URL("../../../apps/kesherd/rpc-v1.json", import.meta.url), "utf8")) as Spec;

test("the TS contract and apps/kesherd/rpc-v1.json agree", () => {
  assert.equal(spec.rpc, KESHERD_RPC_VERSION);
  assert.equal(spec.defaultPort, KESHERD_DEFAULT_PORT);
  assert.equal(spec.auth.scheme, "Bearer");
  assert.equal(spec.auth.tokenEnv, KESHERD_TOKEN_ENV);
  const pick = (list: Spec["endpoints"]) => list.map(({ id, method, path, query, response, events, calls }) => ({ id, method, path, query, response, events, calls }));
  assert.deepEqual(pick(spec.endpoints), pick(KESHERD_ENDPOINTS as Spec["endpoints"]));
  for (const e of spec.endpoints) assert.ok(e.path.startsWith(`/${KESHERD_RPC_VERSION}/`), e.path);
});

test("the generated shape checks (/v1/version, /v1/health, /v1/status, /v1/folder-search, /v1/worktrees, /v1/git-state, /v1/sessions-usage)", () => {
  const session = { project: "-p", tokens: 1, cacheRead: 0, entrypoint: "", cwd: "" };
  assert.equal(isKesherdSessionsUsage({ capped: false, sessions: [session] }), true);
  assert.equal(isKesherdSessionsUsage({ capped: false, sessions: [{ ...session, tokens: "1" }] }), false);
  assert.equal(isKesherdSessionsUsage({ sessions: [] }), false);
  assert.equal(isKesherdVersion({ name: "kesherd", version: "0.1.0", rpc: "v1", os: "windows", arch: "x86_64" }), true);
  assert.equal(isKesherdVersion({ name: "kesherd", version: 1 }), false);
  assert.equal(isKesherdVersion(null), false);
  assert.equal(isKesherdHealth({ ok: true, service: "kesherd", rpc: "v1" }), true);
  assert.equal(isKesherdHealth({ ok: "yes", service: "kesherd", rpc: "v1" }), false);
  assert.equal(isKesherdDaemonStatus({ ok: true, uptimeSecs: 12, restarts: 0, launcher: "idle" }), true);
  assert.equal(isKesherdDaemonStatus({ ok: true, uptimeSecs: "12", restarts: 0, launcher: "idle" }), false);
  assert.equal(isKesherdFolderSearch({ hits: [] }), true);
  assert.equal(isKesherdFolderSearch({ hits: [{ path: "a.ts", line: 1, text: "foo" }] }), true);
  assert.equal(isKesherdFolderSearch({ hits: [{ path: "a.ts", line: "1", text: "foo" }] }), false);
  assert.equal(isKesherdFolderSearch({ hits: [null] }), false);
  assert.equal(isKesherdFolderSearch({ hits: {} }), false);
  const state = { status: "## main", numstat: "", remote: "", head: "", untracked: [{ path: "a", added: 1 }] };
  assert.equal(isKesherdGitState(state), true);
  assert.equal(isKesherdGitState({ ...state, untracked: [{ path: "a" }] }), false);
  assert.equal(isKesherdGitState({ ...state, status: undefined }), false);
  const worktree = { path: "/w/a", head: "abc", branch: "", locked: false, gone: false, changed: -1 };
  assert.equal(isKesherdWorktrees({ worktrees: [worktree] }), true);
  assert.equal(isKesherdWorktrees({ worktrees: [{ ...worktree, changed: "0" }] }), false);
  assert.equal(isKesherdWorktrees({ worktrees: [{ ...worktree, locked: undefined }] }), false);
});
