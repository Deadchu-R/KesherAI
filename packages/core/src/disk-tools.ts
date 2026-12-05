/**
 * The chat's disk tools (WORK_LIST "PC Health as a full disk manager"): `disk_browse` and `disk_recommend` let the model
 * read the whole-drive index (disk-index.ts) and the recommendations (disk-rules.ts) to answer "what filled my drive?".
 *
 * Read only, on purpose: neither tool deletes, moves or cleans anything. A fix is always the person's tap on the Health
 * page (its disk manager card opens in the chat from the result, also on the phone), where anything not `safe` asks for
 * a confirmation and goes to the 7-day quarantine with undo (disk-fix.ts).
 *
 * Privacy: the home folder is written as `~` in what the model reads (the Windows user name is in it), and `~` given
 * back by the model is turned into the home folder again.
 */
import type { AgentTool } from "@kesher/agent";
import { browse, type DiskIndex } from "./disk-index.js";
import { recommend, riskOf, type DiskEnv, type RuleSource } from "./disk-rules.js";
import type { Growth } from "./disk-snapshots.js";

/** The one line the model gets when the tools are offered. */
export const DISK_NOTE =
  "Disk: disk_browse reads the drive index (any folder, largest first, with its risk: safe / check / never) and disk_recommend lists what can be freed. They only read. You never delete or clean anything yourself: tell the person what you suggest and ask them to confirm it on the Health page's disk manager (it opens in the chat), where anything not 'safe' asks again and can be undone for 7 days.";

/** Where the result opens in the chat: the Health page, whose disk manager does the fixes (page-surface.ts reads this line). */
const SEES_IT = "The user sees it at #/health";

/** What the tools read. */
export interface DiskToolDeps {
  /** The cached whole-drive index, `undefined` before the first scan. */
  index: (drive?: string) => Promise<DiskIndex | undefined>;
  /** Imported rule lists (disk-import-rules.ts), tried after the built-in rules. */
  extra?: () => Promise<RuleSource | undefined>;
  /** The places of this computer. */
  env: DiskEnv;
  /** The fastest growing folders of the last week (disk-snapshots.ts), when there are two scans to compare. */
  growth?: () => Promise<Growth | undefined>;
  /** The time now (tests give their own). */
  now?: () => number;
}

/**
 * Bytes in short words.
 *
 * @param b - Bytes.
 * @returns "12.3 GB", "640 MB" or "12 KB".
 */
export function sizeWords(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  return `${Math.max(0, Math.round(b / 1024))} KB`;
}

/**
 * A path as the model sees it: the home folder becomes `~`.
 *
 * @param p - A full path.
 * @param e - The places of this computer.
 */
export function hideHome(p: string, e: DiskEnv): string {
  const home = e.home.replace(/[\\/]+$/, "");
  if (!home) return p;
  const same = e.plat === "win32" ? p.toLowerCase().startsWith(home.toLowerCase()) : p.startsWith(home);
  const next = p.charAt(home.length);
  return same && (next === "" || next === "\\" || next === "/") ? `~${p.slice(home.length)}` : p;
}

/**
 * A path the model gave, with `~` turned back into the home folder.
 *
 * @param p - The model's path (may start with `~`).
 * @param e - The places of this computer.
 */
export function showHome(p: string, e: DiskEnv): string {
  return p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? e.home.replace(/[\\/]+$/, "") + p.slice(1) : p;
}

/** How many lines a result lists at most (the model's context is small on the local model). */
const MAX_LINES = 25;

/**
 * The tools.
 *
 * @param d - Where the index comes from and the places of this computer.
 * @returns `disk_browse` and `disk_recommend` (both read only).
 */
export function diskTools(d: DiskToolDeps): AgentTool[] {
  const noIndex = `The drive has not been indexed yet: ask the person to tap "Scan the drive" on the Health page (it opens in the chat). ${SEES_IT}`;
  return [
    {
      risk: "read",
      spec: {
        name: "disk_browse",
        description: "Lists one folder of the drive index, largest first: each folder or large file with its size, share and risk (safe / check / never; never = protected). Instant (reads the saved index, no new scan). Read only.",
        inputSchema: { type: "object", properties: { path: { type: "string", description: "A folder (\"~\" is the home folder); empty for the whole drive." }, drive: { type: "string", description: "Another drive's root (for example D:\\); empty for the system drive." } } },
      },
      async run(input) {
        const idx = await d.index(typeof input.drive === "string" ? input.drive : undefined);
        if (!idx) return { output: noIndex };
        const raw = typeof input.path === "string" ? input.path.trim() : "";
        const b = browse(idx, raw ? showHome(raw, d.env) : undefined, d.env);
        if (!b) return { output: `That folder is not in the index (too small to keep, or outside ${hideHome(idx.root, d.env)}). Browse its parent instead.` };
        const now = d.now?.() ?? Date.now();
        const lines = b.entries.slice(0, MAX_LINES).map((x) => {
          const pct = `${Math.round(x.share * 100)}%`;
          if (x.kind === "other") return `- (small items together) ${sizeWords(x.bytes)} ${pct}, ${x.files ?? 0} files`;
          const r = riskOf(x.path, x.kind, d.env, x.modified ? (now - x.modified) / 86_400_000 : undefined);
          return `- ${x.kind === "dir" ? "[dir] " : ""}${hideHome(x.path, d.env)} ${sizeWords(x.bytes)} ${pct}${x.files ? `, ${x.files} files` : ""}, risk ${r.risk}${r.ruleId ? ` (${r.ruleId})` : ""}`;
        });
        const head = `${hideHome(b.path, d.env)}: ${sizeWords(b.bytes)}, ${b.files} files (index of ${idx.at}${idx.partial ? ", partial" : ""}).`;
        const more = b.entries.length > MAX_LINES ? [`…and ${b.entries.length - MAX_LINES} more.`] : [];
        return { output: [head, ...lines, ...more, SEES_IT].join("\n") };
      },
    },
    {
      risk: "read",
      spec: {
        name: "disk_recommend",
        description: "Lists what can be freed on the drive (caches, temp, old installers, build leftovers), safest and largest first, with the risk, whether it needs admin, and the total, plus the folders growing fastest this week. Read only: the person confirms any fix on the Health page.",
        inputSchema: { type: "object", properties: { drive: { type: "string", description: "Another drive's root (for example D:\\); empty for the system drive." } } },
      },
      async run(input) {
        const idx = await d.index(typeof input.drive === "string" ? input.drive : undefined);
        if (!idx) return { output: noIndex };
        const recs = recommend(idx, d.env, d.now?.() ?? Date.now(), undefined, await d.extra?.().catch(() => undefined));
        const g = await d.growth?.().catch(() => undefined);
        const grew = g?.items.length ? [`Growing fastest since ${new Date(g.from.at).toISOString().slice(0, 10)}:`, ...g.items.slice(0, 5).map((x) => `- ${hideHome(x.path, d.env)} +${sizeWords(x.grew)} (now ${sizeWords(x.bytes)})${x.isNew ? ", new" : ""}`)] : [];
        if (!recs.length) return { output: [`Nothing known to free (index of ${idx.at}).`, ...grew, SEES_IT].join("\n") };
        const total = (r: string) => recs.filter((x) => x.risk === r && x.action !== "advice").reduce((t, x) => t + x.bytes, 0);
        const lines = recs.slice(0, MAX_LINES).map((r) => `- ${hideHome(r.path, d.env)} ${sizeWords(r.bytes)}, risk ${r.risk}, ${r.action}${r.admin ? ", needs admin" : ""}: ${r.en}`);
        const more = recs.length > MAX_LINES ? [`…and ${recs.length - MAX_LINES} more.`] : [];
        const head = `Can be freed: ${sizeWords(total("safe"))} safe, ${sizeWords(total("check"))} to check (index of ${idx.at}).`;
        return { output: [head, ...lines, ...more, ...grew, "Nothing was changed. Ask the person to confirm on the Health page's disk manager.", SEES_IT].join("\n") };
      },
    },
  ];
}
