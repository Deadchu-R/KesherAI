/**
 * Gemini chat code tasks (docs/GEMINI_MCP.md, "Code"; shared code-agents.ts): which task-inbox tasks a Gemini chat agent
 * may take with `kesher_next_code`, the prompt it gets (the task, the allowed paths, the CURRENT content of the files), and
 * the checks KesherAI makes on the diff it sends back, before anything touches a branch.
 *
 * Pure: the runner (inbox-runner.ts) gives it the tasks and reads the files from git. Nothing here reaches `main`.
 */
import { categoryOf, categoryRank, CODE_LIMITS, checkCodeDiff, codeRules, codeTitle, GEMINI_CODE_SIZES, isSecurityFile, safeForTrainingProvider, type AgentPromptItem, type CodeDiffFile, type TaskCategory } from "@kesher/shared";
import { changesVersion, matchesAny, pathAllowed, scanDiff } from "./inbox-policy.js";
import { taskSize } from "./task-inbox.js";

/** The task fields the chat queue reads. */
export interface ChatCodeTask {
  id: string;
  title: string;
  goal: string;
  kind?: string;
  status: string;
  risk: string;
  size?: string;
  allowedPaths: string[];
  forbiddenPaths: string[];
  maxFiles: number;
  check: string;
  acceptance?: string;
  outOfScope?: string;
  readFirst?: string;
  category?: TaskCategory;
  /** A chat agent's earlier try (the first diff was refused): the reason it is offered once more with. */
  chat?: { tries: number; reason?: string; agent?: string };
}

/** Task states a chat agent may take. */
const OFFERABLE = new Set(["waiting", "queued"]);

/**
 * Areas a chat agent never touches, on top of {@link safeForTrainingProvider}'s own list (auth, keys, secrets, tokens,
 * sandbox, pairing, installers, `.env`, `.github`): the hub, the Gemini and Claude connectors, OAuth, the hub's sealing and
 * encryption, and anything about private data or privacy.
 */
const PRIVATE_PATH = /(^|[/._@-])(apps\/hub|hub|connector|oauth|mcp|seal|cipher|privacy|private|leak|redact|personal|pii)([/._@-]|$)/i;

/** Words in the task's own text that keep it away from a chat agent (private data, the connector, the hub's encryption). */
const PRIVATE_WORDS = /\b(private|privacy|personal|e-?mail|connector|oauth|hub|seal(ed|ing)?|ciphers?|leaks?|redact\w*|pii)\b|פרטי|פרטיות|מייל|דוא"ל|אימייל/i;

/**
 * Whether a task may go to a Gemini chat agent: a code task that waits or is queued, risk LOW only, small (at most
 * {@link CODE_LIMITS.maxFiles} files, S or M), with a path limit that touches nothing sensitive (the same guard as
 * Gemini code, plus the hub, the connectors and privacy code), and whose text is not about security or private data.
 *
 * @param t - The task.
 * @returns `ok`, or `why` in English.
 */
export function chatCodeEligible(t: ChatCodeTask): { ok: true } | { ok: false; why: string } {
  if (t.kind && t.kind !== "code") return { ok: false, why: "only code tasks go to a chat agent" };
  if (!OFFERABLE.has(t.status)) return { ok: false, why: "the task is not waiting" };
  if (t.risk !== "low") return { ok: false, why: "only low-risk tasks go to a chat agent" };
  if (t.maxFiles > CODE_LIMITS.maxFiles) return { ok: false, why: `more than ${CODE_LIMITS.maxFiles} files` };
  const size = t.size ?? taskSize({ size: undefined, maxFiles: t.maxFiles, risk: t.risk as "low" });
  const safe = safeForTrainingProvider({ ...t, size }, GEMINI_CODE_SIZES);
  if (!safe.ok) return { ok: false, why: safe.why ?? "not safe for a chat agent" };
  const bad = t.allowedPaths.find((g) => PRIVATE_PATH.test(g));
  if (bad !== undefined) return { ok: false, why: `its paths touch the hub, a connector or private data (${bad})` };
  if (PRIVATE_WORDS.test([t.title, t.goal, t.acceptance, t.outOfScope, t.readFirst].filter(Boolean).join("\n"))) return { ok: false, why: "its text is about private data, the connector or the hub" };
  if ((t.chat?.tries ?? 0) >= 2) return { ok: false, why: "a chat agent already tried twice" };
  return { ok: true };
}

/** The files a task may touch, as the agent is shown them. */
export interface ChatCodeFiles {
  /** Files that exist now on main inside the allowed paths, sorted. */
  existing: Array<{ path: string; text: string }>;
}

/**
 * Reads the files a task may touch.
 *
 * @param t - The task (its allowed and forbidden paths).
 * @param tree - Every file on main (`git ls-tree -r --name-only`).
 * @param read - Reads one file's text on main (undefined: not readable as text).
 * @returns The files, or undefined when the agent could not see what it may change (too many, too long, not text).
 */
export async function chatCodeFiles(t: Pick<ChatCodeTask, "allowedPaths" | "forbiddenPaths">, tree: readonly string[], read: (path: string) => Promise<string | undefined>): Promise<ChatCodeFiles | undefined> {
  const paths = tree.filter((p) => pathAllowed(p, t.allowedPaths, t.forbiddenPaths)).sort();
  if (paths.length > 12) return undefined;
  const existing: ChatCodeFiles["existing"] = [];
  let total = 0;
  for (const path of paths) {
    const text = await read(path);
    if (text === undefined || text.length > CODE_LIMITS.fileChars || text.includes("\u0000")) return undefined;
    total += text.length;
    if (total > CODE_LIMITS.filesChars) return undefined;
    existing.push({ path, text });
  }
  return { existing };
}

/**
 * The task's own part of the prompt: its goal and done-when, the allowed paths, what KesherAI checks, the earlier refusal
 * (on the last try) and the current content of the files. The rules (one diff, what is refused) go once, as the outbox's
 * `codeEnding`.
 *
 * @param t - The task.
 * @param files - The files it may touch.
 * @param sha - The short commit of main the files are from.
 */
export function chatCodePrompt(t: ChatCodeTask, files: ChatCodeFiles, sha: string): string {
  const exact = t.allowedPaths.filter((g) => !/[*?[]/.test(g));
  const fileText = files.existing.map((f) => `----- FILE: ${f.path} -----\n${f.text.replace(/\r\n/g, "\n")}${f.text.endsWith("\n") ? "" : "\n"}----- END FILE -----`).join("\n");
  const newOk = exact.filter((p) => !files.existing.some((f) => f.path === p));
  return [
    `KesherAI code task ${t.id}: ${t.title}`,
    `Goal:\n${t.goal.trim().slice(0, 4000)}`,
    ...(t.acceptance?.trim() ? [`Done when:\n${t.acceptance.trim().slice(0, 2000)}`] : []),
    ...(t.outOfScope?.trim() ? [`Out of scope:\n${t.outOfScope.trim().slice(0, 1000)}`] : []),
    `Allowed paths (the diff may change only these): ${t.allowedPaths.join(", ")}`,
    `At most ${Math.min(t.maxFiles, CODE_LIMITS.maxFiles)} files.${newOk.length ? ` New files you may add: ${newOk.join(", ")}.` : ""}`,
    ...(t.check.trim() ? [`After applying your diff KesherAI runs: ${t.check.trim().slice(0, 300)}`] : []),
    ...(t.chat?.reason ? [`Your last diff for this task was refused by KesherAI: ${t.chat.reason}\nThis is the last try: send a corrected diff that fixes exactly that.`] : []),
    `The current files on main (${sha}); your diff must apply to exactly this text:`,
    fileText || "(no file exists yet inside the allowed paths: the diff adds the files it needs)",
  ].join("\n\n");
}

/** What the code queue is built from. */
export interface ChatCodeQueueInput {
  tasks: readonly ChatCodeTask[];
  /** Why nothing is offered now (the switch is off, or today's cap is reached); empty queue when set. */
  blocked?: string;
  /** The files of a task, as of the commit named by `sha` (undefined: the agent could not see them). */
  files: (t: ChatCodeTask) => Promise<ChatCodeFiles | undefined>;
  /** The short commit of main the files are from. */
  sha: string;
  /** True when the text holds something private (the outbox privacy scan): that task is held back. */
  leaks?: (text: string) => boolean;
  /** Item ids already taken in (not offered again). */
  done?: readonly string[];
  /**
   * How many more diffs today's cap allows ({@link geminiChatRoom}): the outbox never offers more, so the tasks leased
   * to chat agents plus those taken in today never pass the cap KesherAI set. Absent: only the outbox's own limit.
   */
  room?: number;
}

/**
 * The plan/schedule cap guard of Gemini chat (r-20261203-30): how many more tasks the chat agents may be offered today.
 * The tasks already held for an agent (leased, waiting for its diff) count as planned, so a day's scheduled runs never
 * take in more than the cap KesherAI itself set (Settings > Task inbox > Gemini chat). Gemini's own limits are not ours.
 *
 * @param cap - The daily cap (diffs taken in a day).
 * @param used - Diffs taken in today.
 * @returns The room left (0 or more; a held task is offered again within it).
 */
export function geminiChatRoom(cap: number, used: number): number {
  return Math.max(0, Math.floor(cap) - Math.max(0, Math.floor(used)));
}

/**
 * The code items for the outbox: eligible tasks in the dispatcher's category order, each with its prompt (a task whose
 * first diff was refused is offered once more under `<id>-r2`, carrying the reason).
 *
 * @param input - The tasks, the file reader and the privacy scan.
 * @returns At most {@link CODE_LIMITS.outboxItems} items and the shared rules (empty `codes` when nothing may be offered).
 */
export async function buildChatCodeQueue(input: ChatCodeQueueInput): Promise<{ codes: AgentPromptItem[]; ending: string }> {
  if (input.blocked || input.room === 0) return { codes: [], ending: "" };
  const done = new Set(input.done ?? []);
  // Tasks already leased to an agent go first: within the cap's room they stay offered, so a lease is never dropped.
  const order = input.tasks.filter((t) => chatCodeEligible(t).ok).map((t, i) => ({ t, i, held: t.chat?.agent ? 0 : 1, rank: categoryRank(categoryOf(t)) }));
  order.sort((a, b) => a.held - b.held || a.rank - b.rank || a.i - b.i);
  const most = Math.min(CODE_LIMITS.outboxItems, input.room ?? Number.POSITIVE_INFINITY);
  const codes: AgentPromptItem[] = [];
  for (const { t } of order) {
    if (codes.length >= most) break;
    const id = t.chat?.reason ? `${t.id}-r2` : t.id;
    if (done.has(id)) continue;
    const files = await input.files(t);
    if (!files) continue;
    const prompt = chatCodePrompt(t, files, input.sha);
    if (input.leaks?.(prompt)) continue;
    codes.push({ id, title: codeTitle(id, t.title), prompt });
  }
  return { codes, ending: codes.length ? codeRules() : "" };
}

/** A diff that passed KesherAI's own checks. */
export type ChatDiffCheck = { ok: true; diff: string; files: CodeDiffFile[] } | { ok: false; reason: string };

/**
 * KesherAI's checks of a diff before it touches anything: its shape ({@link checkCodeDiff}), only the task's allowed paths
 * (a deletion too), no security file, no `package.json` version change, and the privacy scan of the lines it adds (keys,
 * tokens, e-mail addresses, this computer's user name and paths). `git apply --check` runs after, in the task's worktree.
 *
 * @param raw - The diff the agent sent.
 * @param t - The task.
 * @param me - This computer's user name and home folder (which must never appear in an added line).
 * @returns The diff and its files, or the exact reason in words (never the found text itself).
 */
export function checkChatDiff(raw: string, t: Pick<ChatCodeTask, "allowedPaths" | "forbiddenPaths" | "maxFiles">, me: { username?: string; home?: string } = {}): ChatDiffCheck {
  const shape = checkCodeDiff(raw, Math.min(t.maxFiles, CODE_LIMITS.maxFiles));
  if (!shape.ok) return { ok: false, reason: shape.error };
  const outside = shape.files.filter((f) => !pathAllowed(f.path, t.allowedPaths, t.forbiddenPaths)).map((f) => f.path);
  if (outside.length) return { ok: false, reason: `Outside the allowed paths (${t.allowedPaths.join(", ")}): ${outside.slice(0, 5).join(", ")}. Change only the allowed paths.` };
  const deleted = shape.files.filter((f) => f.status === "delete" && !matchesAny(f.path, t.allowedPaths));
  if (deleted.length) return { ok: false, reason: `Deleting ${deleted[0]!.path} is not allowed.` };
  const sec = shape.files.filter((f) => isSecurityFile(f.path)).map((f) => f.path);
  if (sec.length) return { ok: false, reason: `A security file may not be changed by a chat agent: ${sec[0]}.` };
  if (changesVersion(shape.diff)) return { ok: false, reason: "A package.json version changed; releases are not part of a task. Leave the version alone." };
  const found = scanDiff(shape.diff, me);
  if (found.length) return { ok: false, reason: `The added lines hold something that must never be in git (${[...new Set(found.map((f) => f.kind))].slice(0, 4).join(", ")}) in ${found[0]!.file}. Remove it and send the diff again.` };
  return { ok: true, diff: shape.diff, files: shape.files };
}
