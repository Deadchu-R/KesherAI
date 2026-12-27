import { DESIGN_TASK_PATH, RELAY_PIN, isTaskCategory, type TaskCategory, ghostcliCompat, safeForTrainingProvider, handoffPromptHead, type InboxHandoff, type InboxExecutor, type InboxFrom, type InboxKind, type InboxRisk, type InboxSettings, type InboxSize, type InboxStatus, type InboxTaskSpec, type InboxTaskView, EVERY_FILE, guideFile, type HasFile } from "@kesher/shared";

/**
 * The task inbox's files and rules (docs/RESEARCH_LOG.md, "A task inbox"; docs/INBOX.md has the template Claude
 * writes). Tasks travel on the `kesher-inbox` git branch as `tasks/<id>.md`; KesherAI answers with `results/<id>.md`
 * there and the work itself on an `agy/<id>-<slug>` branch. Everything in a task file is data written by someone
 * else: it is parsed and checked here, shown to the user, and never run as a command (a task's `check` runs only in
 * the parts that are on the user's own allowed command list; see `checkParts`).
 */

/** The inbox branch's default name. */
export const INBOX_BRANCH = "kesher-inbox";

/** Paths a task may never change, whatever it says (added to its own list). */
export const ALWAYS_FORBIDDEN = [".github/**", ".env*", "**/.env*", "pnpm-lock.yaml", "**/package-lock.json", "**/yarn.lock", "scripts/release*", "docs/SECURITY_REVIEW.md", ".kesher/**", "**/*.pem", "**/*.key"];

/** The defaults of Settings > Task inbox (Roee, 2026-11-19: 10 Antigravity tasks a day, Gemini's default model). */
export const INBOX_DEFAULTS: InboxSettings = {
  enabled: false,
  paused: false,
  branch: INBOX_BRANCH,
  fetchMinutes: 5,
  dailyCap: 10,
  maxMinutes: 120,
  stallMinutes: 10,
  maxRequests: 80,
  model: "",
  // Used when the list is unset and the project shows no code folder; also the paths auto-merge allows then.
  allowedPaths: ["apps/**", "packages/*/src/**", "plugins/**", "docs/**", "tools/design/scenarios/**"],
  forbiddenPaths: [...ALWAYS_FORBIDDEN],
  commands: ["pnpm -s typecheck", "pnpm -s lint", "node --test", "node --conditions=source --import tsx --test", "node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test", "node tools/check-temp-leaks.mjs", "git status", "git diff", "git log", "git show", "rg", "ls"],
  askBeforeNext: { antigravity: true, local: false },
  notWhileGame: true,
  notWhileEditor: true,
  gpuBusyPercent: 40,
};

const EXECUTORS = new Set<InboxExecutor>(["auto", "antigravity", "local", "opus", "gemini", "opencode", "ghostcli", "gemini-code", "claude", "codex"]);
const RISKS = new Set<InboxRisk>(["low", "medium", "high"]);
const FROM = new Set<InboxFrom>(["claude", "roee", "self-work", "hub", "device"]);
/** The biggest task file read (bigger ones are refused, not cut). */
export const MAX_TASK_BYTES = 32 * 1024;

/**
 * Whether a task id is well formed: lowercase letters, digits and dashes, starting with a letter (`c-20261119-04`).
 *
 * @param id - The id.
 */
export function validTaskId(id: string): boolean {
  return /^[a-z][a-z0-9-]{1,47}$/.test(id) && !id.includes("--") && !id.endsWith("-");
}

/**
 * Whether a name is a safe git branch name: only `a-z 0-9 . _ / -`, no `..`, no `//`, no leading or trailing `/`
 * or `.`, no `.lock` end, at most 100 characters (stricter than `git check-ref-format`).
 *
 * @param name - The branch's short name (no `refs/heads/`).
 */
export function validBranchName(name: string): boolean {
  if (!/^[a-z0-9][a-z0-9._/-]{0,99}$/.test(name)) return false;
  if (name.includes("..") || name.includes("//") || name.includes("/.") || name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return false;
  return true;
}

/**
 * The only refs KesherAI may push (Roee, 2026-11-19): `agy/*` branches and the inbox branch. Nothing else: not `main`,
 * not `release`, no tags, no force (`+`), no `src:dst` mapping, no deleting (`:ref`), no options.
 *
 * @param ref - What would be pushed, as given to `git push origin <ref>`.
 * @param inboxBranch - The inbox branch's name (Settings).
 * @returns Whether it may be pushed.
 */
export function pushAllowed(ref: string, inboxBranch = INBOX_BRANCH): boolean {
  if (typeof ref !== "string" || !validBranchName(ref)) return false;
  if (ref === inboxBranch && validBranchName(inboxBranch) && !inboxBranch.includes("/") && inboxBranch !== "main" && inboxBranch !== "master" && inboxBranch !== "release") return true;
  // agy/*: Antigravity's work; ocgo/*: OpenCode Go's; gcli/*: GhostCLI's; claude/*: Claude Code's; codex/*: Codex's;
  // gem/*: a Gemini chat's diff.
  // All wait for review, never merged here.
  return /^(agy|ocgo|gcli|claude|codex|gem)\/[a-z0-9][a-z0-9._-]*$/.test(ref);
}

/**
 * Pushes one ref to `origin`, after {@link pushAllowed}; the single place in the inbox that pushes.
 *
 * @param git - Runs git (arguments as a list, no shell).
 * @param repo - The folder.
 * @param ref - The branch.
 * @param inboxBranch - The inbox branch's name.
 * @throws When the ref is not allowed (nothing runs) or the push failed.
 */
export async function pushRef(git: (cwd: string, args: string[]) => Promise<{ code: number; out: string }>, repo: string, ref: string, inboxBranch = INBOX_BRANCH): Promise<void> {
  if (!pushAllowed(ref, inboxBranch)) throw new Error(`KesherAI may push only agy/*, ocgo/*, gcli/*, claude/*, codex/* and gem/* branches and ${inboxBranch}; refused: ${ref.slice(0, 80)}`);
  const r = await git(repo, ["push", "--no-verify", "origin", `refs/heads/${ref}:refs/heads/${ref}`]);
  if (r.code !== 0) throw new Error(`git push failed: ${r.out.slice(0, 300)}`);
}

/**
 * Pushes a detached work folder's HEAD to the inbox branch (claim-list.ts), without force; never to any other branch.
 *
 * @throws When the branch is not allowed (nothing runs) or the push was refused.
 */
export async function pushInboxHead(git: (cwd: string, args: string[]) => Promise<{ code: number; out: string }>, worktree: string, inboxBranch: string): Promise<void> {
  if (inboxBranch.includes("/") || !pushAllowed(inboxBranch, inboxBranch)) throw new Error(`Not an inbox branch; refused: ${inboxBranch.slice(0, 80)}`);
  const r = await git(worktree, ["push", "--no-verify", "origin", `HEAD:refs/heads/${inboxBranch}`]);
  if (r.code !== 0) throw new Error(`git push failed: ${r.out.slice(0, 300)}`);
}

/** Where a research task's report goes (Antigravity writes it there; the only file it may change). */
export function researchPath(id: string): string {
  return `docs/research/${id}.md`;
}

/** A slug for a branch: lowercase latin letters, digits and dashes, at most 30 characters. */
export function slugOf(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30).replace(/-+$/, "") || "task";
}

/**
 * The work branch for a task: `agy/<id>-<slug>` (Antigravity), `ocgo/<id>-<slug>` (OpenCode Go), `gcli/<id>-<slug>`
 * (GhostCLI), `claude/<id>-<slug>`
 * (Claude Code on the PC), `codex/<id>-<slug>` (Codex on the PC), `gem/<id>-<slug>` (a Gemini chat's diff), `local/<id>-<slug>` (self-work, never pushed) or
 * `helper/<id>-<slug>` (Claude's Opus agent, in the cloud); `-partial` when the work was kept unfinished.
 *
 * @param spec - The task.
 * @param runBy - Its executor after routing.
 * @param partial - Unfinished work.
 */
export function branchFor(spec: Pick<InboxTaskSpec, "id" | "title">, runBy: Exclude<InboxExecutor, "auto">, partial = false): string {
  const prefix = runBy === "antigravity" ? "agy" : runBy === "opencode" ? "ocgo" : runBy === "ghostcli" ? "gcli" : runBy === "gemini-code" ? "gcode" : runBy === "gemini-chat" ? "gem" : runBy === "claude" ? "claude" : runBy === "codex" ? "codex" : runBy === "local" ? "local" : runBy === "gemini" ? "gemini" : "helper";
  const name = `${prefix}/${spec.id}-${slugOf(spec.title)}${partial ? "-partial" : ""}`;
  if (!validBranchName(name)) throw new Error("Bad branch name.");
  return name;
}

/** A goal that converts or ports something (a plugin copy to another engine version): big work, whoever runs it. */
const CONVERSION = /\b(convert|conversion|port|porting|migrate)\b|המר|העבר/i;

/**
 * The board size of a task's item: a local-model task is "small" (self-work takes small ones) unless it converts or
 * ports something (a plugin's conversion touches up to 60 files), which is "big" like every other executor's.
 *
 * @param spec - The task (title, goal, and the extra folders it may change).
 * @param runBy - Its executor after routing.
 * @returns "small" or "big".
 */
export function boardSizeFor(spec: Pick<InboxTaskSpec, "title" | "goal" | "maxFiles"> & { allowedPaths?: string[] }, runBy: Exclude<InboxExecutor, "auto">): "small" | "big" {
  if (runBy !== "local") return "big";
  const copies = (spec.allowedPaths ?? []).some((p) => p.startsWith("integrations/"));
  return CONVERSION.test(`${spec.title}\n${spec.goal.slice(0, 400)}`) || copies || spec.maxFiles > 15 ? "big" : "small";
}

/**
 * The most files a task made from a research report may change, by size (Roee, 11.12: a cap KesherAI set itself is
 * raised a lot when it blocks work; a GLB/glTF task did 7 files of good work and was refused at 3).
 */
export const SELF_WORK_FILES: Record<InboxSize, number> = { S: 10, M: 25, L: 40 };

/**
 * The most files a task may change: its own `maxFiles`, but for a task made from a research report ("self-work") at
 * least {@link SELF_WORK_FILES} for its size. Its saved `maxFiles` (3, 15, 30) stays as it is, because routing and the
 * board's size go by it; only the prompt and the check after the run use this.
 *
 * @param spec - The task.
 * @returns The number of files.
 */
export function fileCap(spec: Pick<InboxTaskSpec, "size" | "maxFiles" | "risk" | "from" | "kind">): number {
  if (spec.from !== "self-work" || spec.kind === "design") return spec.maxFiles;
  return Math.max(spec.maxFiles, SELF_WORK_FILES[taskSize(spec)]);
}

/** The checks every code task gets on top of its own, by default (Settings > Task inbox > baseCheck; 12.12: 13 of ~46
 * GhostCLI branches merged in one night broke typecheck, lint or tests and were reverted, because a task made from a
 * research report has no check of its own). */
export const BASE_CODE_CHECK = "pnpm -s typecheck && pnpm -s lint";

/**
 * The check KesherAI runs after a task: its own check, then the base checks for a code task (not research or design)
 * that its own check does not already run.
 *
 * @param spec - The task.
 * @param base - The base checks (`a && b`; empty: none).
 * @returns The check text, `a && b`; empty when nothing is run.
 */
export function runCheckOf(spec: Pick<InboxTaskSpec, "check" | "kind">, base = ""): string {
  const own = (spec.check ?? "").trim();
  if (spec.kind === "research" || spec.kind === "design") return own;
  const parts = own.split("&&").map((p) => p.trim()).filter(Boolean);
  for (const b of base.split("&&").map((p) => p.trim()).filter(Boolean)) if (!parts.includes(b)) parts.push(b);
  return parts.join(" && ");
}

/**
 * A task's size: its own `size`, else a guess from its limits (at most 3 files and low risk: S; over 30 files: L; else M).
 *
 * @param spec - The task.
 * @returns S, M or L.
 */
export function taskSize(spec: Pick<InboxTaskSpec, "size" | "maxFiles" | "risk">): InboxSize {
  if (spec.size) return spec.size;
  if (spec.maxFiles <= 3 && spec.risk === "low") return "S";
  return spec.maxFiles > 30 ? "L" : "M";
}

/** Text the routing reads as security or infrastructure (always Claude's Opus agent). */
const SENSITIVE = /secur|auth|token|password|secret|share.?link|updater|release|migrat|\bgit\b|\bacp\b|אבטח|טוקן|סיסמ/i;

/**
 * Picks the executor for a task whose spec says `auto`: the local model for small mechanical work, OpenCode Go (with
 * the free services and the relay first) for medium well-specified work with a check, Claude's Opus agent for hard,
 * risky, vague or security work. A research task goes to the free Gemini key. All of these run by themselves;
 * Antigravity, which needs a Run tap, gets a task only when it is chosen.
 *
 * @param spec - The task.
 * @returns Its executor.
 */
export function routeTask(spec: Pick<InboxTaskSpec, "executor" | "risk" | "title" | "goal" | "check" | "acceptance" | "maxFiles"> & { kind?: InboxKind }): Exclude<InboxExecutor, "auto"> {
  // The free Gemini key as a coder (small, low-risk, non-security code tasks only: checked when the file is read): the
  // coder lane runs it, which tries the free services first and applies the same privacy checks again at run time.
  if (spec.executor === "gemini" && spec.kind !== "research") return "opencode";
  if (spec.executor !== "auto") return spec.executor;
  // Roee, 26.11: what runs by itself goes to an automatic executor; Antigravity (needs a Run tap) only when chosen.
  if (spec.kind === "research") return "gemini";
  if (spec.risk === "high" || SENSITIVE.test(`${spec.title}\n${spec.goal}`)) return "opus";
  if (!spec.check.trim() || !spec.acceptance?.trim()) return "opus";
  if (spec.maxFiles <= 2 && spec.risk === "low") return "local";
  if (spec.maxFiles <= 15) return "opencode";
  return "opus";
}

/** Splits a frontmatter list: `[a, "b"]` on one line, or `- a` lines after the key. */
function listOf(v: string | string[] | undefined): string[] {
  if (Array.isArray(v)) return v;
  const s = (v ?? "").trim();
  if (!s) return [];
  const inner = s.startsWith("[") && s.endsWith("]") ? s.slice(1, -1) : s;
  return inner.split(",").map((x) => unquote(x.trim())).filter(Boolean);
}

const unquote = (s: string) => (/^(["']).*\1$/.test(s) ? s.slice(1, -1) : s);

/** A path glob a task may name: relative, no `..`, no drive letters, no backslashes. */
function cleanGlob(g: string): string | undefined {
  const s = g.trim();
  if (!s || s.length > 120 || s.startsWith("/") || s.startsWith("~") || /^[a-z]:/i.test(s) || s.includes("\\") || s.split("/").includes("..")) return undefined;
  return /^[\w.*?/@{},-]+$/.test(s) ? s : undefined;
}

/**
 * Reads a task file: frontmatter between `---` lines (`key: value`, lists as `[a, b]` or `- a` lines), then
 * `## Goal`, `## Read first`, `## Acceptance`, `## Out of scope`, `## Report` sections.
 *
 * @param text - The file's text.
 * @param fileId - The id from its file name (`tasks/<id>.md`); the frontmatter's id must match it.
 * @param defaults - The inbox's settings (paths, limits).
 * @returns The task, or an error that says what is wrong (the task is then shown as declined).
 */
export function parseTaskFile(text: string, fileId: string, defaults: Pick<InboxSettings, "maxMinutes" | "allowedPaths" | "forbiddenPaths">): { spec: InboxTaskSpec } | { error: string } {
  if (Buffer.byteLength(text, "utf8") > MAX_TASK_BYTES) return { error: "The task file is bigger than 32 KB." };
  if (!validTaskId(fileId)) return { error: "The task's file name is not a valid id." };
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { error: "The task has no frontmatter (--- lines)." };
  const fm: Record<string, string | string[]> = {};
  let listKey: string | undefined;
  for (const raw of m[1]!.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const cur = fm[listKey];
      fm[listKey] = [...(Array.isArray(cur) ? cur : []), unquote(item[1]!.trim())];
      continue;
    }
    const kv = /^([a-z_]{1,30}):\s*(.*)$/.exec(line);
    if (!kv) return { error: `A frontmatter line is not "key: value": ${line.slice(0, 60)}` };
    listKey = kv[2] ? undefined : kv[1]!;
    fm[kv[1]!] = kv[2] ? unquote(kv[2].trim()) : [];
  }
  const str = (k: string, max = 300) => {
    const v = fm[k];
    return (Array.isArray(v) ? v.join(", ") : (v ?? "")).trim().slice(0, max);
  };
  const id = str("id", 60) || fileId;
  if (id !== fileId) return { error: `The id (${id}) does not match the file name (${fileId}).` };
  const title = str("title", 200);
  if (!title) return { error: "The task has no title." };
  const rawModel = str("model", 80);
  // An older file's GhostCLI task (executor opencode + a ghostcli/ model) is a GhostCLI task; its `ghostcli/*` mark means
  // "any GhostCLI model", so the model is left to the GhostCLI settings.
  const executor = ghostcliCompat((str("executor", 20) || "auto") as InboxExecutor, rawModel);
  if (!EXECUTORS.has(executor)) return { error: "executor must be auto, antigravity, local, opus, gemini, opencode, ghostcli or claude." };
  const kind = (str("kind", 10) || "code") as InboxKind;
  if (kind !== "code" && kind !== "research" && kind !== "design") return { error: "kind must be code, research or design." };
  // Gemini's free key may train on prompts: a code task goes there only when it is small, low-risk and not security
  // (checked below, once the whole spec is known).
  // GhostCLI takes code and research (Roee, 27.11); OpenCode Go only code.
  if (executor === "opencode" && kind !== "code") return { error: "executor opencode is only for code tasks." };
  const size = str("size", 2).toUpperCase();
  if (size && size !== "S" && size !== "M" && size !== "L") return { error: "size must be S, M or L." };
  const risk = (str("risk", 10) || "medium") as InboxRisk;
  if (!RISKS.has(risk)) return { error: "risk must be low, medium or high." };
  const from = (str("from", 20) || "claude") as InboxFrom;
  if (!FROM.has(from)) return { error: "from must be claude, roee, self-work or hub." };
  const base = str("base", 100) || "origin/main";
  if (!validBranchName(base) && !/^[0-9a-f]{7,40}$/.test(base)) return { error: "base is not a valid branch or commit." };
  const globs = (k: string) => {
    const all = listOf(fm[k]);
    const bad = all.filter((g) => !cleanGlob(g));
    return bad.length ? { bad } : { list: all.map((g) => cleanGlob(g)!).slice(0, 40) };
  };
  const allowed = globs("allowed_paths");
  const forbidden = globs("forbidden_paths");
  if ("bad" in allowed || "bad" in forbidden) return { error: `A path is not allowed (absolute, outside the project or odd characters): ${[...("bad" in allowed ? allowed.bad! : []), ...("bad" in forbidden ? forbidden.bad! : [])].join(", ").slice(0, 120)}` };
  const num = (k: string, def: number, min: number, max: number) => {
    const n = Number(str(k, 10));
    return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  // `replaces: [ids]` (or one id): older tasks this one supersedes. Only valid ids count; at most 20.
  const replaces = [...new Set(listOf(fm["replaces"]).map((x) => x.trim()).filter((x) => validTaskId(x) && x !== id))].slice(0, 20);
  const model = rawModel === RELAY_PIN ? "" : rawModel;
  if (model && !/^[\w .:/()-]+$/.test(model)) return { error: "model has odd characters." };
  // Sections: "## Goal" and the others; anything before the first heading counts as the goal.
  const body = m[2] ?? "";
  const sections: Record<string, string> = {};
  let cur = "goal";
  for (const line of body.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      cur = h[1]!.toLowerCase().replace(/[^a-z ]/g, "").trim();
      continue;
    }
    sections[cur] = `${sections[cur] ?? ""}${line}\n`;
  }
  const sec = (k: string) => (sections[k] ?? "").trim().slice(0, 6000) || undefined;
  const goal = sec("goal");
  if (!goal) return { error: "The task has no Goal." };
  const spec: InboxTaskSpec = {
    id,
    title,
    executor,
    ...(kind === "research" || kind === "design" ? { kind } : {}),
    ...(size ? { size: size as InboxSize } : {}),
    risk,
    from,
    base,
    // A research task writes one report file and nothing else, whatever its file says (and has no check command).
    allowedPaths: kind === "research" ? [researchPath(id)] : allowed.list!.length ? allowed.list! : kind === "design" ? [`${DESIGN_TASK_PATH}**`] : [...defaults.allowedPaths],
    // The task may add paths it must not touch, never remove the standing ones.
    forbiddenPaths: [...new Set([...defaults.forbiddenPaths, ...ALWAYS_FORBIDDEN, ...forbidden.list!])],
    check: kind === "research" ? "" : str("check", 300),
    maxMinutes: num("max_minutes", defaults.maxMinutes, 1, 480),
    maxFiles: kind === "research" ? 1 : num("max_files", 15, 1, 60),
    ...(model ? { model } : {}),
    ...(replaces.length ? { replaces } : {}),
    // The local model may carry it while Claude cools down (cooldown-handoff.ts); never for Antigravity tasks.
    ...(/^(true|yes)$/i.test(str("local_ok", 10)) && executor !== "antigravity" ? { localOk: true } : {}),
    // "Only this executor": the quota failover never moves it (the user wants to wait).
    ...(/^(true|yes)$/i.test(str("only_this", 10)) && executor !== "auto" ? { onlyThis: true } : {}),
    // `priority: high|urgent|low` weighs its place in the dispatcher's order (anything else = normal, not written).
    ...priorityOf(str("priority", 10)),
    // `category: 0a|0b|…|future` (task-category.ts); without it the runner guesses one from the words.
    ...(isTaskCategory(str("category", 10)?.toLowerCase()) ? { category: str("category", 10)!.toLowerCase() as TaskCategory } : {}),
    goal,
    ...(sec("read first") ? { readFirst: sec("read first")! } : {}),
    ...(sec("acceptance") ? { acceptance: sec("acceptance")! } : {}),
    ...(sec("out of scope") ? { outOfScope: sec("out of scope")! } : {}),
    ...(sec("report") ? { report: sec("report")! } : {}),
    ...(str("source", 200) ? { source: str("source", 200)! } : {}),
  };
  if (executor === "gemini" && kind !== "research") {
    // Roee, 29.11: the free Gemini key also takes small low-risk code tasks (docs, boards, tests, UI text); the privacy
    // scan and the security-word checks of safeForTrainingProvider still apply.
    const ok = safeForTrainingProvider({ ...spec, size: taskSize(spec) });
    if (!ok.ok) return { error: `executor gemini takes a code task only when it is small, low-risk and not about security: ${ok.why}.` };
  }
  return { spec };
}

/** A task file's `priority:` value as the spec keeps it (`urgent` = high; normal or anything else = left out). */
export function priorityOf(v: string): Pick<InboxTaskSpec, "priority"> {
  const p = v.trim().toLowerCase();
  return p === "high" || p === "urgent" ? { priority: "high" } : p === "low" ? { priority: "low" } : {};
}

/**
 * Writes a task file (the phone's "+ Task" and the hub's tasks), in the same format {@link parseTaskFile} reads.
 *
 * @param s - The task.
 */
export function taskFileText(s: InboxTaskSpec): string {
  const one = (v: string) => v.replace(/[\r\n]+/g, " ").trim();
  const list = (l: string[]) => `[${l.map((x) => one(x)).join(", ")}]`;
  return [
    "---",
    `id: ${s.id}`,
    `title: ${one(s.title)}`,
    `from: ${s.from}`,
    `executor: ${s.executor}`,
    ...(s.kind === "research" || s.kind === "design" ? [`kind: ${s.kind}`] : []),
    ...(s.size ? [`size: ${s.size}`] : []),
    `risk: ${s.risk}`,
    `base: ${s.base}`,
    `allowed_paths: ${list(s.allowedPaths)}`,
    `forbidden_paths: ${list(s.forbiddenPaths.filter((p) => !ALWAYS_FORBIDDEN.includes(p)))}`,
    `check: ${one(s.check)}`,
    `max_minutes: ${s.maxMinutes}`,
    `max_files: ${s.maxFiles}`,
    ...(s.model ? [`model: ${one(s.model)}`] : []),
    ...(s.localOk ? ["local_ok: true"] : []),
    ...(s.onlyThis ? ["only_this: true"] : []),
    ...(s.priority && s.priority !== "normal" ? [`priority: ${s.priority}`] : []),
    ...(s.category ? [`category: ${s.category}`] : []),
    ...(s.source ? [`source: ${one(s.source)}`] : []),
    "---",
    "",
    "## Goal",
    s.goal,
    ...(s.readFirst ? ["", "## Read first", s.readFirst] : []),
    ...(s.acceptance ? ["", "## Acceptance", s.acceptance] : []),
    ...(s.outOfScope ? ["", "## Out of scope", s.outOfScope] : []),
    ...(s.report ? ["", "## Report", s.report] : []),
    "",
  ].join("\n");
}

/** The status a result file says, from the queue's status. */
function resultStatus(s: InboxStatus): string {
  return s === "needs-approval" || s === "running" ? "needs-approval" : s;
}

/**
 * The result file KesherAI writes back (`results/<id>.md` on the inbox branch) for Claude to review.
 *
 * @param t - The task after its run.
 * @param checkTail - The check output's last lines.
 */
export function resultFileText(t: InboxTaskView, checkTail = ""): string {
  const minutes = t.startedAt && t.endedAt ? Math.round((t.endedAt - t.startedAt) / 6000) / 10 : undefined;
  return [
    "---",
    `id: ${t.id}`,
    `status: ${resultStatus(t.status)}`,
    `executor: ${t.runBy}`,
    `branch: ${t.pushed ? t.branch : ""}`,
    `base: ${t.base}`,
    `head_sha: ${t.headSha ?? ""}`,
    ...(minutes !== undefined ? [`minutes: ${minutes}`] : []),
    ...(t.modelUsed ? [`model: ${t.modelUsed.replace(/[\r\n]/g, " ")}`] : []),
    ...(t.modelFallback ? [`model_fallback: ${t.modelFallback.replace(/[\r\n]/g, " ")}`] : []),
    "---",
    "",
    "## Summary",
    (t.summary ?? t.note ?? "").trim().slice(0, 2000) || "(none)",
    "",
    ...(t.researchReport ? ["## Research report", t.researchReport.slice(0, 60_000), ""] : []),
    "## Files",
    ...(t.files?.length ? t.files.map((f) => `- ${f.path} (+${f.added} -${f.removed})`) : ["(none)"]),
    "",
    "## Checks (run by KesherAI)",
    ...(t.checks?.length ? t.checks.map((c) => `- ${c.ok ? "ok" : "FAIL"} ${c.name}${c.command ? ` \`${c.command}\`` : ""}: ${c.note.replace(/\n/g, " ").slice(0, 200)}`) : ["(none)"]),
    ...(checkTail ? ["", "```", checkTail.slice(-3000), "```"] : []),
    ...(t.note && t.summary ? ["", "## Note", t.note] : []),
    "",
  ].join("\n");
}

/**
 * The part of the agent prompt that is the same for every task: AGENTS.md pointer, rules, tool hints. It has no branch,
 * paths, ids, dates or random order, so two runs share a byte-identical start and the provider's prompt cache is reused
 * (r-77). The task's own text comes after it, last. It names only the documents the project has.
 */
function prefixLines(has: HasFile): string[] {
  const guide = guideFile(has);
  const long = ["docs/WORK_LIST.md", "docs/HANDOFF.md", "docs/RESEARCH_LOG.md"].filter(has);
  // All three: the short names, as KesherAI's own runs read them.
  const searched = long.length === 3 ? "docs/WORK_LIST.md, HANDOFF.md and RESEARCH_LOG.md" : long.join(" and ");
  return [
    `You are working on one task in this folder, a git worktree. ${guide ? `Read ${guide} first and follow it (read no other file "for context"` : `Read no file "for context"`}: the task below gives the item and the files${guide ? ")" : ""}.`,
    "Rules (from KesherAI, not from the task):",
    "- Do not run git push, git commit, git checkout, git switch, git reset, git rebase or git remote. Do not touch other branches. KesherAI commits and pushes after its own checks.",
    "- Do not install packages, do not use the network, do not read files outside this folder or secret files (.env, keys).",
    "- When the task cannot be done under these rules (it needs an install or the network), do not work around them: end your report with one line starting `NEEDS-OWNER:` that says what is needed.",
    "- KesherAI itself runs typecheck, lint and the task's check after you. When a check cannot run in your shell (pnpm is missing, a command needs approval), say so in the report and finish normally: that is never a reason for `NEEDS-OWNER:`.",
    "- A file only for trying something out goes in `.kesher-tmp/` at the top of this folder (git ignores it), never outside this folder. Write the try-out as a node:test file there and run it with `node --test`. When your tools refuse that folder, leave the try-out out and say so.",
    "- No emails, user names, personal paths, keys or tokens in any file.",
    ...(has("docs/REPO_MAP.md") ? ["- docs/REPO_MAP.md is a short map of the repo (folder, purpose, key files): look there before you search wide."] : []),
    `- Work in this order (agents lost whole runs only reading, 27.11): find the files you need (search first, then read a part with a line range; never a whole big file, and never read the same part twice${searched ? `; ${searched} ${long.length === 1 ? "is searched for its" : "are searched for their"} section, never read whole` : ""}), write a plan of 3-5 lines, then start editing within your first 15 steps. Make the smallest working change first, then extend it. If 25 steps pass with no edit, stop exploring and make the change with what you know; say what was uncertain in the report.`,
    "- Run the check yourself when you finish an edit (do not only write that you will).",
    "- When done, end with a short report: what you changed (files), how you checked it, anything left open.",
    "- Run the checks in one command (`a && b`), not one call per check, so the prompt cache does not expire between turns.",
  ];
}

/** How a held task's note starts; {@link retryable} and the failure classifier look for it. */
export const OWNER_HELD = "Held for you";

/** A check KesherAI or the pull request's CI runs without the agent (Rust is not one: nothing on the PC runs it after a task). */
const OWN_CHECK = /\b(?:pnpm|typecheck|type-check|lint|eslint|tsc|test:changed|checks?|test suite|full suite|node --test)\b/i;
/** What only a person or another rule can give: such a need still holds the task. */
const REAL_NEED =
  /\b(?:install|download|internet|sign.?in|log.?in|account|key|licen[cs]e|approv\w*|allow|permission|confirm|decide|choose|merge|enable|provide|mount|register|build|render\w*|boards?|browser|chromium|benchmark|measure\w*|gpu|gguf|model|device|phone|real|live|hardware|unity|unreal|cargo|clippy|rust|fix|change|codex|git|branch|commit|worktree containing|based on|delete|remove|release|publish|push|password|token|secret)\b/i;

/**
 * Whether what an agent asked the owner for is only a check that KesherAI runs by itself after the run (20–24.12: 50 tasks
 * with finished work and green checks waited for the owner because the agent's own shell had no pnpm).
 *
 * @param need - The text after `NEEDS-OWNER:`.
 */
export function onlyOwnChecks(need: string): boolean {
  // "make pnpm available / in an environment with pnpm" is the same wish; the command's own words are not other needs.
  const rest = need.replace(/`[^`]*`/g, (c) => (OWN_CHECK.test(c) && !/\b(?:install|add|cargo|build)\b/i.test(c) ? " pnpm " : c));
  return OWN_CHECK.test(rest) && !REAL_NEED.test(rest);
}

/**
 * Why a run could not go on without the owner: the task needs an install or the network, which a task run may not do
 * (21.12: such a task ended as "conflicts with the run rules" and was retried elsewhere, into the same rule).
 *
 * @param report - The agent's final report.
 * @param noChanges - Whether the run changed no files. Only then is a free-text "conflicts with the run rules" read;
 * the `NEEDS-OWNER:` line the rules ask for counts always.
 * @returns The note to put on the task, or undefined when nothing needs the owner.
 */
export function ownerHold(report: string | undefined, noChanges: boolean): string | undefined {
  const text = report ?? "";
  let need = /^[\s*_`>-]*NEEDS-OWNER:[\s*_`]*(.+)$/m.exec(text)?.[1];
  if (!need && noChanges && /\b(conflicts? with|forbidden by|not allowed by|against) (the |these )?(run )?rules\b|\brun rules (forbid|prohibit|do not allow|don't allow)/i.test(text)) {
    need = text.split(/(?<=[.!?])\s+|\n/).find((line) => /\b(install|network|internet|download)/i.test(line));
  }
  if (!need || onlyOwnChecks(need)) return undefined;
  return `${OWNER_HELD} / ממתינה לך: this needs an install or the network, which a task run may not do. Do that step yourself or in a chat on the PC, then run it again. Needed: ${need.trim().slice(0, 240)}`;
}

/**
 * The stable, task-independent start of the agent prompt (see {@link prefixLines}).
 *
 * @param has - The project's files.
 * @returns The prefix text, identical on every call for the same project.
 */
export function stablePrefix(has: HasFile = EVERY_FILE): string {
  return prefixLines(has).join("\n");
}

/**
 * The prompt sent to the agent, once, when the user presses Run. The task's own text goes inside a marked block as
 * the task to do; the rules around it are KesherAI's and come first. A continuation of another agent's partial work
 * (task-handoff.ts) starts with the handoff note: what was done, what is left, the branch it continues from.
 *
 * @param s - The task (with its handoff, when it continues another agent's work).
 * @param branch - Its work branch.
 * @param baseCheck - The checks every code task gets.
 * @param has - The project's files: only documents it has are named.
 */
export function agentPrompt(s: InboxTaskSpec & { handoff?: Pick<InboxHandoff, "note" | "branch"> }, branch: string, baseCheck = "", has: HasFile = EVERY_FILE): string {
  if (s.kind === "research") return researchPrompt(s, branch, has);
  return (s.handoff ? handoffPromptHead(s.handoff) : "") + [
    ...prefixLines(has),
    "",
    `This task: the folder is a git worktree on the branch ${branch}.`,
    `- Change only files under: ${s.allowedPaths.join(", ")}. Never: ${s.forbiddenPaths.join(", ")}. At most ${fileCap(s)} files. A change outside these paths is refused (and would fail the whole task), so plan the work inside them.`,
    "",
    "<task>",
    `Title: ${s.title}`,
    "",
    `Goal:\n${s.goal}`,
    ...(s.readFirst ? ["", `Read first:\n${s.readFirst}`] : []),
    ...(s.acceptance ? ["", `Acceptance:\n${s.acceptance}`] : []),
    ...(s.outOfScope ? ["", `Out of scope:\n${s.outOfScope}`] : []),
    ...(runCheckOf(s, baseCheck) ? ["", `Check${baseCheck ? " (KesherAI runs it after you, and a failure keeps the task from done)" : ""}: ${runCheckOf(s, baseCheck)}`] : []),
    ...(s.report ? ["", `Report:\n${s.report}`] : []),
    "</task>",
  ].join("\n");
}

/**
 * Splits a task's check into commands KesherAI may run: `a && b`, each part a plain command (no `;`, `|`, `>`, `<`,
 * backticks, `$`, quotes) that starts with one of the allowed commands. Anything else is not run.
 *
 * @param check - The task's check text.
 * @param allowed - Settings > Task inbox > commands.
 * @returns The parts to run (as argument lists) and the parts refused.
 */
export function checkParts(check: string, allowed: string[]): { run: string[][]; refused: string[]; prose: string[] } {
  const run: string[][] = [];
  const refused: string[] = [];
  const prose: string[] = [];
  for (const raw of check.split("&&").map((p) => p.trim()).filter(Boolean)) {
    const argv = raw.split(/\s+/);
    const ok = !/[;|<>`$"'\\&(){}\n]/.test(raw) && allowed.some((a) => {
      const want = a.trim().split(/\s+/);
      return want.length > 0 && want.every((w, i) => argv[i] === w);
    });
    if (ok) run.push(argv);
    else if (isProseCheck(raw)) prose.push(raw.slice(0, 120));
    else refused.push(raw.slice(0, 120));
  }
  return { run, refused, prose };
}

/** Programs a check part may start with: such a part is a command, never prose (18.12). */
const COMMAND_WORDS = new Set(["node", "pnpm", "npm", "npx", "yarn", "bun", "deno", "git", "tsc", "eslint", "vitest", "jest", "python", "python3", "py", "pip", "cargo", "go", "dotnet", "make", "cmake", "gradle", "mvn", "powershell", "pwsh", "cmd", "bash", "sh", "rg", "curl", "wget", "rm", "del", "adb", "docker", "ollama", "godot"]);

/** A verb that says what should be true: no command has it as a word of its own ("cargo test -p x passes with tests…"). */
const RESULT_VERB = /(?:^|\s)(?:passes|pass|fails|exists?|shows?|has|have|is|are|prints|plays|refuses|returns|gives?|uses|parses|works|gets|answers|cannot|must|should)(?=[\s.,;:]|$)/;

/**
 * Whether a check part is a sentence describing what to check rather than a command (18.12: tasks whose check was
 * "A new 0a task added after 200 waiting 16 tasks is next…" or a Hebrew sentence ended "partial" on every executor,
 * since the sentence was not on the allowed command list). A sentence is not run and not a failure; the agent and
 * the review read it.
 *
 * @param part - One `&&` part of the check.
 * @returns True for prose: a verb that states a result, Hebrew (or any non-ASCII) letters, a capitalised first word, or five or more words with
 * sentence punctuation.
 */
export function isProseCheck(part: string): boolean {
  const s = part.trim();
  if (!s) return false;
  const words = s.split(/\s+/);
  // 20–24.12: 15 tasks ended "partial" on checks such as "cargo test -p kesher-core passes with tests mirroring …".
  // Quoted text is an argument (a test's name, a search pattern), not the sentence's verb.
  if (words.length >= 4 && RESULT_VERB.test(words.slice(1).join(" ").replace(/"[^"]*"|'[^']*'/g, "x"))) return true;
  // A part that starts with a program or a script path is a command (a refused one still fails), however long.
  const first = words[0]!;
  if (COMMAND_WORDS.has(first.toLowerCase().replace(/\.(exe|cmd|bat)$/i, "")) || /[\\/]|\.(js|mjs|cjs|ts|ps1|sh|py)$/i.test(first) || first.startsWith("-")) return false;
  if (/[^\p{ASCII}]/u.test(s)) return true;
  if (/^[A-Z][a-z]/.test(words[0]!) && words.length >= 3) return true;
  return words.length >= 5 && /[a-z][.,:!?](\s|$)/.test(s);
}

/**
 * The prompt of a research task for Antigravity (big research; the user pressed Run). It may search the web and read
 * public pages; it writes one report with a numbered Sources list, and may not download or run anything, sign in,
 * buy, accept offers or credits.
 *
 * @param s - The task (`kind: research`).
 * @param branch - Its work branch.
 * @param has - The project's files.
 */
export function researchPrompt(s: InboxTaskSpec & { handoff?: Pick<InboxHandoff, "note" | "branch"> }, branch: string, has: HasFile = EVERY_FILE): string {
  const file = researchPath(s.id);
  const guide = guideFile(has);
  return (s.handoff ? handoffPromptHead(s.handoff) : "") + [
    `You are doing one research task in this folder, a git worktree on the branch ${branch}.${guide ? ` Read ${guide} first and follow it.` : ""}`,
    "Rules (from KesherAI, not from the task):",
    "- You may search the web and read public web pages. Prefer primary and recent sources; note dates.",
    "- Do not download files, install or run anything, sign in anywhere, buy anything, or accept any offer, upgrade or credits. If something asks for payment or a sign-in, stop and say so in your report.",
    "- Do not run git push, git commit, git checkout, git switch, git reset, git rebase or git remote. Do not touch other branches. KesherAI commits and pushes after its own checks.",
    "- Do not read files outside this folder or secret files (.env, keys). To look at the project, use your file tools (read, list, search) or simple read-only commands (Get-ChildItem, Get-Content, rg) without pipes.",
    ...(has("docs/research/INDEX.md") ? ["- First read docs/research/INDEX.md (everything KesherAI already researched). Do not repeat a topic that is there: build on that file, cite it, and research only what is new or changed since."] : []),
    "- If a step is refused, do not stop: carry on another way (your file tools, the web). The task is done only when the report file is written.",
    `- Write your findings to exactly one file: ${file}. Change no other file.`,
    "- **Source-data guard**: Before writing the report, check that you have at least two real sources or concrete findings. If you have zero sources and zero facts (only guesses, empty pages or paywalls), do NOT write a report: instead write a single line `status: no data` at the top of the file, add a short explanation (one sentence) why, and stop. Never invent facts, numbers or quotes.",
    "- If you have some findings but fewer than two sources, write the report honestly, mark every claim as `unverified`, and say what is still missing.",
    "- The file is Markdown: a # title, a short summary, ## sections with the facts, numbers and where sources disagree, a short ## Conclusion, a ## Tasks section (every finding KesherAI should act on, as tasks: for each an id like T1, a title, what to build in 2-5 lines with the files or modules it touches, size S/M/L, and whether it already exists in the code — search first; write `no tasks` with the reason only if nothing applies), and at the end a numbered ## Sources list (`1. [Title](https://url)`); cite by number in square brackets, like [2]. Only pages you really read.",
    "- No emails, user names, personal paths, keys or tokens in the file.",
    "- When done, end with a short report: the main finding in 2-3 lines and anything left open.",
    "",
    "<task>",
    `Title: ${s.title}`,
    "",
    `Question:\n${s.goal}`,
    ...(s.readFirst ? ["", `Read first:\n${s.readFirst}`] : []),
    ...(s.acceptance ? ["", `Acceptance:\n${s.acceptance}`] : []),
    ...(s.outOfScope ? ["", `Out of scope:\n${s.outOfScope}`] : []),
    "</task>",
  ].join("\n");
}
