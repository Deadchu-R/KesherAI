/**
 * KesherAI's tools for other AI apps (WORK_LIST item 00): the registry-driven exposure. Nothing here lists a tool by
 * hand: it reads KesherAI's own tool list (`catalog`, the chat's tools), puts each tool into an area by name
 * (packages/shared tool-exposure.ts) and lets an MCP client list, describe, call and poll them. So a tool added to the
 * app tomorrow is reachable the same day.
 *
 * Safety, in the order a call meets it:
 * 1. The master switch (`allowed`: "Claude connector may read and run"). Off: every call is refused.
 * 2. The area's switch (Settings > Connector; areas that change files start off), the tool's own switch there and the
 *    never-exposed list.
 * 3. The arguments are checked against the tool's own schema.
 * 4. A tool that is not read-only (risk write or exec, or one that asks first) waits for the owner's yes in KesherAI
 *    (the page, the chat card, or the phone), never for the caller's own: the call becomes a job in `awaiting_approval`.
 *    "Allow this tool for N minutes" lets a chain of calls run, like the chat card's "Allow for a while".
 * 5. Text that comes back has the home folder and user name hidden, secrets removed, and is cut.
 *
 * A call that finishes within the wait answers at once; a longer one answers with a job id the client polls. Models stay
 * closed by default: the exposure loads nothing, a tool loads what it needs at its first use. Jobs are also kept in a file (`file`),
 * so a client can still ask about one after a restart. A restart never runs anything: a job that was running ends as
 * failed, and one that was waiting for the owner's yes ends as expired.
 */
import type { AgentTool } from "@kesher/agent";
import { ALWAYS_ASK_EXPOSED, EXPOSURE_AREAS, EXPOSURE_LIMITS, areaIsOn, checkToolArgs, exposureAreaOf, jobEnded, type ExposedToolInfo, type ExposureCall, type ExposureJobView, type ExposureLogLine, type ExposureStatus } from "@kesher/shared";
import { randomUUID } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { redactLeaks } from "@kesher/shared";
import { readFileSync } from "node:fs";
import { writeJsonAtomic } from "./safe-json.js";

/**
 * Hides this computer's home folder, user name and any secret in text that leaves for another app.
 *
 * @param s - The text.
 * @returns The text without them.
 */
export function hideLocalDetails(s: string): string {
  let ctx: { home?: string; username?: string } = {};
  try {
    ctx = { home: homedir(), username: userInfo().username };
  } catch {
    /* the system will not tell: secrets are still removed */
  }
  return redactLeaks(s, ctx).text;
}

/** What the exposure reads and does. */
export interface ExposureDeps {
  /** KesherAI's tools right now (the chat's list); read at every call, so new tools appear without a restart. */
  catalog: () => readonly AgentTool[];
  /** The saved area switches (`mcpServer.areas`). */
  switches: () => Readonly<Record<string, boolean>>;
  /** Single tools switched off (`mcpServer.offTools`). */
  off?: () => readonly string[];
  /** The master switch: "Claude connector may read and run". */
  allowed: () => boolean;
  /** Hides personal data in text that leaves (home folder, user name, secrets); default: unchanged. */
  scrub?: (s: string) => string;
  now?: () => number;
  /** Makes a job id (tests fix it). */
  id?: () => string;
  /** One line to the app's log. */
  log?: (line: string) => void;
  /** Where jobs are kept over a restart (views only, never a grant); left out: memory only. */
  file?: string;
}

/** A job inside: its public view and what is needed to run or stop it. */
interface Entry {
  view: ExposureJobView;
  /** Missing for a job read back from the file: it has ended and can never run. */
  tool?: AgentTool;
  args?: Record<string, unknown>;
  abort: AbortController;
  /** Resolves when the run ends (any way). */
  ended?: Promise<void>;
}

const oneLine = (s: string, max: number): string => s.replace(/[\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Whether a call must wait for the owner's yes: the tool changes things (write, exec) or asks first for this input.
 *
 * @param tool - The tool.
 * @param args - The call's arguments.
 */
export function needsOwnerYes(tool: AgentTool, args: Record<string, unknown>): boolean {
  if (ALWAYS_ASK_EXPOSED.test(tool.spec.name)) return true;
  return tool.risk === "write" || tool.risk === "exec" || !!tool.gate || !!tool.askFirst?.(args);
}

/** The registry-driven exposure of KesherAI's tools to MCP clients. */
export class ToolExposure {
  private readonly jobs = new Map<string, Entry>();
  private readonly grants = new Map<string, number>();
  private readonly lines: ExposureLogLine[] = [];
  private readonly now: () => number;
  private readonly scrub: (s: string) => string;

  /** @param deps - What it reads and does. */
  constructor(private readonly deps: ExposureDeps) {
    this.now = deps.now ?? Date.now;
    this.scrub = deps.scrub ?? ((s) => s);
    this.restore();
  }

  private saving: Promise<void> = Promise.resolve();

  /** Reads the jobs of the run before; one that had not ended is ended now, and nothing is started. */
  private restore(): void {
    let saved: unknown;
    try {
      saved = this.deps.file ? JSON.parse(readFileSync(this.deps.file, "utf8")) : undefined;
    } catch {
      return; // no file yet, or one that cannot be read: start empty
    }
    if (!Array.isArray(saved)) return;
    for (const v of saved as ExposureJobView[]) {
      if (!v || typeof v.jobId !== "string" || typeof v.tool !== "string" || typeof v.area !== "string" || typeof v.state !== "string" || typeof v.startedAt !== "number") continue;
      const view = { ...v };
      if (!jobEnded(view.state)) {
        const waiting = view.state === "awaiting_approval";
        view.state = waiting ? "expired" : "failed";
        view.error = waiting ? "KesherAI restarted before the owner answered. Call the tool again." : "KesherAI restarted while it ran; part of it may have been done.";
        view.endedAt = this.now();
      }
      this.jobs.set(view.jobId, { view, abort: new AbortController() });
    }
  }

  /** Writes the jobs to the file, one write after another. */
  private save(): void {
    const file = this.deps.file;
    if (!file) return;
    this.saving = this.saving.then(() => writeJsonAtomic(file, [...this.jobs.values()].map((e) => e.view))).catch((err) => this.deps.log?.(`Connector jobs not saved: ${(err as Error).message}`));
  }

  /** Resolves when the writes asked for so far are on disk. */
  flush(): Promise<void> {
    return this.saving;
  }

  /** The exposed tools: those in an area that is on (and the master switch), by name. */
  private exposed(): Array<{ tool: AgentTool; area: string }> {
    if (!this.deps.allowed()) return [];
    const saved = this.deps.switches();
    const seen = new Set<string>(this.deps.off?.());
    const out: Array<{ tool: AgentTool; area: string }> = [];
    for (const tool of this.deps.catalog()) {
      const area = exposureAreaOf(tool.spec.name);
      if (!area || seen.has(tool.spec.name) || !areaIsOn(area, saved)) continue;
      seen.add(tool.spec.name);
      out.push({ tool, area });
    }
    return out;
  }

  /**
   * The areas as a client discovers them: id, what it is for, whether it is on, and how many tools it has now.
   *
   * @returns One entry per area (an area that is off lists no tools).
   */
  areas(): Array<{ id: string; about: string; on: boolean; tools: number }> {
    const saved = this.deps.switches();
    const on = this.deps.allowed();
    const count = new Map<string, number>();
    for (const { area } of this.exposed()) count.set(area, (count.get(area) ?? 0) + 1);
    return EXPOSURE_AREAS.map((a) => ({ id: a.id, about: a.about, on: on && areaIsOn(a.id, saved), tools: count.get(a.id) ?? 0 }));
  }

  /**
   * The exposed tools, one line each; with `name` also that tool's schema.
   *
   * @param f - `area` and `query` filter (query: a word in the name or description); `name` picks one and adds its schema.
   */
  list(f: { area?: string; query?: string; name?: string } = {}): ExposedToolInfo[] {
    const q = (f.query ?? "").trim().toLowerCase().slice(0, 60);
    return this.exposed()
      .filter(({ tool, area }) => (!f.area || area === f.area) && (!f.name || tool.spec.name === f.name) && (!q || `${tool.spec.name} ${tool.spec.description}`.toLowerCase().includes(q)))
      .map(({ tool, area }) => {
        const first = /^.*?[.!?](?=\s|$)/s.exec(tool.spec.description)?.[0] ?? tool.spec.description;
        return {
          name: tool.spec.name,
          area,
          description: oneLine(this.scrub(f.name ? tool.spec.description : first), f.name ? 1200 : 160),
          ...(f.name ? { inputSchema: tool.spec.inputSchema as Record<string, unknown> } : {}),
          risk: tool.risk,
          needsApproval: needsOwnerYes(tool, {}),
        };
      });
  }

  /**
   * Calls one tool by name.
   *
   * @param name - The tool.
   * @param args - Its arguments (checked against its schema).
   * @param o - `waitMs`: how long to wait for a quick tool before answering with the job (default 20 s; the hub's line uses less).
   * @returns The job (state `done` for a quick tool) or the reason it was refused.
   */
  async call(name: string, args: unknown, o: { waitMs?: number } = {}): Promise<ExposureCall> {
    this.prune();
    const refuse = (error: string, area = "-"): ExposureCall => {
      this.note(name, area, "refused", error);
      return { ok: false, error };
    };
    if (!this.deps.allowed()) return refuse("KesherAI does not let connected apps in: on the PC, turn on Settings > Kesher Cloud > Claude connector may read and run.");
    const area = exposureAreaOf(name);
    const found = this.deps.catalog().find((t) => t.spec.name === name);
    if (!area || !found) return refuse(`No tool "${name.slice(0, 60)}" is open to connected apps. Call kesher_tools to see the tools.`);
    if (!areaIsOn(area, this.deps.switches())) return refuse(`The "${area}" area is off. The owner can turn it on in KesherAI: Settings > Connector.`, area);
    const fault = checkToolArgs(found.spec.inputSchema as Record<string, unknown>, args ?? {});
    if (fault) return refuse(`${name}: ${fault} Call kesher_tools with name "${name}" to see the schema.`, area);
    if (this.deps.off?.().includes(name)) return refuse(`The owner switched "${name}" off in KesherAI: Settings > Connector.`, area);
    const a = (args ?? {}) as Record<string, unknown>;
    const entry: Entry = { tool: found, args: a, abort: new AbortController(), view: { jobId: this.deps.id?.() ?? `xj-${randomUUID().slice(0, 12)}`, tool: name, area, state: "running", startedAt: this.now(), argsPreview: oneLine(this.scrub(JSON.stringify(a)), 160) } };
    const granted = !ALWAYS_ASK_EXPOSED.test(name) && (this.grants.get(name) ?? 0) > this.now();
    if (needsOwnerYes(found, a) && !granted) {
      if ([...this.jobs.values()].filter((e) => e.view.state === "awaiting_approval").length >= EXPOSURE_LIMITS.pending) return refuse("Too many calls are waiting for the owner's yes. Ask the owner to answer them in KesherAI: Settings > Connector.", area);
      entry.view.state = "awaiting_approval";
      entry.view.preview = await this.previewOf(found, a);
      this.jobs.set(entry.view.jobId, entry);
      this.note(name, area, "approval");
      return { ok: true, job: { ...entry.view } };
    }
    this.jobs.set(entry.view.jobId, entry);
    this.start(entry);
    this.save();
    const wait = Math.max(0, Math.min(o.waitMs ?? EXPOSURE_LIMITS.waitMs, EXPOSURE_LIMITS.waitSecondsMax * 1000));
    // A plain timer (not unref'd): a quick tool's wait must never let the process exit with the call pending (tests have no other handle).
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([entry.ended, new Promise<void>((r) => { timer = setTimeout(r, wait); })]);
    if (timer) clearTimeout(timer);
    return { ok: true, job: { ...entry.view } };
  }

  /** The tool's own preview of a call (a diff, a command), cut and scrubbed; its arguments when it has none. */
  private async previewOf(tool: AgentTool, args: Record<string, unknown>): Promise<string> {
    try {
      const p = await tool.preview?.(args, { signal: new AbortController().signal, recordChange: () => undefined });
      if (p) return this.scrub(p).slice(0, 1500);
    } catch {
      /* fall back to the arguments */
    }
    return this.scrub(JSON.stringify(args, null, 1)).slice(0, 1500);
  }

  /** Runs a job's tool and records how it ended. */
  private start(e: Entry): void {
    e.view.state = "running";
    e.ended = (async () => {
      try {
        const r = await e.tool!.run(e.args!, { signal: e.abort.signal, recordChange: () => undefined, lastUser: "" });
        if (e.view.state !== "running") return;
        const text = this.scrub(r.output ?? "");
        e.view.text = text.length > EXPOSURE_LIMITS.outputChars ? `${text.slice(0, EXPOSURE_LIMITS.outputChars)}\n... [${text.length - EXPOSURE_LIMITS.outputChars} characters cut]` : text;
        const ids = [...(r.assetIds ?? []), ...(r.videoIds ?? []), ...(r.audioIds ?? [])].filter((x) => typeof x === "string").slice(0, 20);
        if (ids.length) e.view.assetIds = ids;
        e.view.state = "done";
        this.note(e.view.tool, e.view.area, "ok");
      } catch (err) {
        if (e.view.state !== "running") return;
        e.view.error = oneLine(this.scrub((err as Error).message || "It did not work."), 300);
        e.view.state = "failed";
        this.note(e.view.tool, e.view.area, "failed", e.view.error);
      } finally {
        e.view.endedAt = this.now();
      }
    })();
  }

  /**
   * A job's state (for `kesher_job`).
   *
   * @param id - The job id a call returned.
   * @returns The job, or undefined when it is unknown or forgotten.
   */
  job(id: string): ExposureJobView | undefined {
    this.prune();
    const e = this.jobs.get(id);
    return e ? { ...e.view } : undefined;
  }

  /**
   * Stops a job: a waiting one is cancelled, a running one is aborted (its tool sees the abort signal).
   *
   * @param id - The job id.
   * @returns The job after, or undefined when unknown.
   */
  cancel(id: string): ExposureJobView | undefined {
    const e = this.jobs.get(id);
    if (!e) return undefined;
    if (!jobEnded(e.view.state)) {
      e.view.state = "cancelled";
      e.view.endedAt = this.now();
      e.abort.abort();
      this.note(e.view.tool, e.view.area, "denied", "cancelled by the caller");
    }
    return { ...e.view };
  }

  /**
   * A card for a change of KesherAI's own that is not in any tool area (usage-stop.ts): it always waits for the owner,
   * with no "allow for a while". An equal call already waiting is kept; an older different one of that tool is withdrawn.
   *
   * @param tool - What runs when the owner allows it.
   * @param args - Its arguments.
   * @param preview - What the card says.
   * @returns The waiting job, or undefined when too many calls already wait.
   */
  askOwner(tool: AgentTool, args: Record<string, unknown>, preview: string): ExposureJobView | undefined {
    this.prune();
    const name = tool.spec.name;
    const argsPreview = oneLine(this.scrub(JSON.stringify(args)), 160);
    const same = [...this.jobs.values()].find((e) => e.view.state === "awaiting_approval" && e.view.tool === name && e.view.argsPreview === argsPreview);
    if (same) return { ...same.view };
    this.withdraw(name);
    if ([...this.jobs.values()].filter((e) => e.view.state === "awaiting_approval").length >= EXPOSURE_LIMITS.pending) return undefined;
    const view: ExposureJobView = { jobId: this.deps.id?.() ?? `xj-${randomUUID().slice(0, 12)}`, tool: name, area: "settings", state: "awaiting_approval", startedAt: this.now(), argsPreview, preview };
    this.jobs.set(view.jobId, { view, tool, args, abort: new AbortController() });
    this.note(name, view.area, "approval");
    return { ...view };
  }

  /** Cancels the calls of one tool that still wait for the owner. */
  withdraw(name: string): void {
    for (const [id, e] of this.jobs) if (e.view.tool === name && e.view.state === "awaiting_approval") this.cancel(id);
  }

  /**
   * The owner's answer to a call waiting for approval (only KesherAI's own page or card calls this, never an MCP client).
   *
   * @param id - The job id.
   * @param decision - `allow` runs it; `deny` ends it.
   * @param minutes - With `allow`: also let this tool run without asking for this long (at most 60).
   * @returns The job after, or undefined when it is no longer waiting.
   */
  decide(id: string, decision: "allow" | "deny", minutes?: number): ExposureJobView | undefined {
    this.prune();
    const e = this.jobs.get(id);
    if (!e || e.view.state !== "awaiting_approval") return undefined;
    if (decision === "deny") {
      e.view.state = "denied";
      e.view.error = "The owner said no.";
      e.view.endedAt = this.now();
      this.note(e.view.tool, e.view.area, "denied", "the owner said no");
      return { ...e.view };
    }
    if (minutes && minutes > 0 && e.view.area !== "settings" && !ALWAYS_ASK_EXPOSED.test(e.view.tool)) this.grants.set(e.view.tool, this.now() + Math.min(Math.floor(minutes), EXPOSURE_LIMITS.grantMaxMinutes) * 60_000);
    this.start(e);
    this.save();
    return { ...e.view };
  }

  /** What Settings > Connector shows: switches, calls waiting, the latest jobs and the action log. */
  status(): ExposureStatus {
    this.prune();
    const saved = this.deps.switches();
    const off = new Set(this.deps.off?.());
    const byArea = new Map<string, Set<string>>();
    for (const t of this.deps.catalog()) {
      const area = exposureAreaOf(t.spec.name);
      if (area) byArea.set(area, (byArea.get(area) ?? new Set()).add(t.spec.name));
    }
    const views = [...this.jobs.values()].map((e) => ({ ...e.view })).sort((a, b) => b.startedAt - a.startedAt);
    return {
      connectorOn: this.deps.allowed(),
      areas: EXPOSURE_AREAS.map((a) => ({ id: a.id, on: areaIsOn(a.id, saved), defaultOn: !a.changesFiles, changesFiles: a.changesFiles, tools: byArea.get(a.id)?.size ?? 0, names: [...(byArea.get(a.id) ?? [])].sort().map((name) => ({ name, on: !off.has(name) })) })),
      pending: views.filter((v) => v.state === "awaiting_approval").reverse(),
      recent: views.filter((v) => v.state !== "awaiting_approval").slice(0, 10),
      log: this.lines.slice(-20).reverse(),
    };
  }

  /** Forgets old jobs, expires calls the owner did not answer in time, drops ended grants. */
  private prune(): void {
    const t = this.now();
    for (const [id, e] of this.jobs) {
      if (e.view.state === "awaiting_approval" && t - e.view.startedAt > EXPOSURE_LIMITS.pendingTtlMs) {
        e.view.state = "expired";
        e.view.error = "Nobody answered in time.";
        e.view.endedAt = t;
        this.note(e.view.tool, e.view.area, "denied", "not answered in time");
      } else if (jobEnded(e.view.state) && t - (e.view.endedAt ?? e.view.startedAt) > EXPOSURE_LIMITS.jobTtlMs) this.jobs.delete(id);
    }
    // Over the cap: the oldest ended jobs go first.
    const ended = [...this.jobs.entries()].filter(([, e]) => jobEnded(e.view.state)).sort((a, b) => a[1].view.startedAt - b[1].view.startedAt);
    for (let i = 0; this.jobs.size > EXPOSURE_LIMITS.jobs && i < ended.length; i++) this.jobs.delete(ended[i]![0]);
    for (const [name, until] of this.grants) if (until <= t) this.grants.delete(name);
  }

  /** Adds a line to the action log (and the app's log). */
  private note(tool: string, area: string, result: ExposureLogLine["result"], note?: string): void {
    this.lines.push({ at: this.now(), tool, area, result, ...(note ? { note: oneLine(note, 120) } : {}) });
    if (this.lines.length > EXPOSURE_LIMITS.log) this.lines.splice(0, this.lines.length - EXPOSURE_LIMITS.log);
    this.save();
    this.deps.log?.(`Connector tool ${tool} (${area}) -> ${result}${note ? `: ${oneLine(note, 80)}` : ""}`);
  }
}
