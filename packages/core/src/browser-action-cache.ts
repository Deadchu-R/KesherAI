/**
 * The browser's action cache (like Stagehand's): a task that worked once on a site (a list of tool calls) is kept
 * with its changing values as `%var%` placeholders, so the same task next time replays without the model (zero
 * tokens), with new values filled in.
 *
 * - **Variables:** when a run is recorded, every value of `vars` found in a step's arguments becomes `%name%`, so a
 *   password-free form like "search for %query%" is kept once and replayed with any query. Values are never kept.
 * - **Self-healing:** refs (e12) change between snapshots, so each step keeps its element's label
 *   (`button "Send"`). On replay {@link healRef} finds the same label in a fresh snapshot and gives its new ref; a
 *   step whose element is gone returns `undefined` and the caller drops the cache entry and lets the model act.
 * - Steps that type into password, code or card fields are never cached (the tools refuse them anyway).
 */

/** One cached tool call. */
export interface CachedStep {
  /** The tool, e.g. browser_click. */
  tool: string;
  /** Its arguments, with `%var%` placeholders for the values that change. */
  args: Record<string, unknown>;
  /** The element's label from the snapshot (`button "Send"`), to find it again when its ref changed. */
  label?: string;
}

/** One cache entry: a task on a site. */
export interface CachedAction {
  site: string;
  /** The task, normalized, with `%var%` placeholders. */
  task: string;
  steps: CachedStep[];
  /** How many times it replayed without the model. */
  hits: number;
  /** When it was last recorded or replayed (ms). */
  at: number;
}

/** A label that names a secret field: such steps are never cached. */
const SECRET_LABEL = /passw|passcode|passphrase|one.?time|otp|cvv|cvc|card.?number|סיסמ/i;
/** A `%name%` placeholder. */
const VAR = /%([a-z][a-z0-9_]{0,40})%/gi;

/**
 * Puts placeholders in for the values that change: each value of `vars` (at least 2 characters) in a string becomes
 * `%name%`. Longer values first, so one value inside another is not cut.
 *
 * @param text - A task or an argument.
 * @param vars - The values by name.
 * @returns The text with placeholders.
 */
export function templatize(text: string, vars: Record<string, string>): string {
  let out = text;
  for (const [name, value] of Object.entries(vars).sort((a, b) => b[1].length - a[1].length)) {
    if (value.length >= 2) out = out.split(value).join(`%${name}%`);
  }
  return out;
}

/**
 * Fills the placeholders of a template with values.
 *
 * @param text - The template.
 * @param vars - The values by name.
 * @returns The text, or `undefined` when a placeholder has no value.
 */
export function fillVars(text: string, vars: Record<string, string>): string | undefined {
  let missing = false;
  const out = text.replace(VAR, (_m, name: string) => {
    if (vars[name] === undefined) missing = true;
    return vars[name] ?? "";
  });
  return missing ? undefined : out;
}

/** Applies `f` to every string in arguments (one level of objects and arrays deep is enough for the browser tools). */
function mapStrings(args: Record<string, unknown>, f: (s: string) => string | undefined): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  const one = (v: unknown): unknown => (typeof v === "string" ? f(v) : Array.isArray(v) ? v.map(one) : v);
  for (const [k, v] of Object.entries(args)) {
    const m = one(v);
    if (m === undefined || (Array.isArray(m) && m.includes(undefined))) return undefined;
    out[k] = m;
  }
  return out;
}

/** The key of a task: the site and the task's words, lowercase and with single spaces. */
function keyOf(site: string, task: string): string {
  return `${site.toLowerCase()}\n${task.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

/**
 * Finds an element again in a fresh snapshot by its label (`button "Send"`), as browser_snapshot prints it
 * (`- button "Send" [ref=e3]`).
 *
 * @param snapshot - The snapshot text.
 * @param label - The label kept with the step.
 * @returns The element's ref now, or `undefined` when it is gone or more than one element has that label.
 */
export function healRef(snapshot: string, label: string): string | undefined {
  const refs: string[] = [];
  for (const line of snapshot.split("\n")) {
    const m = /^\s*-\s*(.+?)\s*\[ref=(e\d+)\]/.exec(line);
    if (m && m[1] === label) refs.push(m[2]!);
  }
  return refs.length === 1 ? refs[0] : undefined;
}

/** The cache of browser tasks, by site and task. Kept in memory; {@link toJSON} and the constructor persist it. */
export class ActionCache {
  private entries = new Map<string, CachedAction>();
  private readonly max: number;

  /**
   * @param saved - Entries saved before (from {@link toJSON}).
   * @param max - The most entries kept; the oldest go first.
   */
  constructor(saved: CachedAction[] = [], max = 200) {
    this.max = max;
    for (const e of saved) this.entries.set(keyOf(e.site, e.task), e);
  }

  /**
   * Keeps a run that worked. Values in `vars` become `%name%`; a run with a secret field step is not kept.
   *
   * @param site - The site ("shop.example").
   * @param task - The user's task in words ("search for shoes").
   * @param steps - The tool calls that did it, with their elements' labels.
   * @param vars - The values that change ({ query: "shoes" }).
   * @param now - The time (ms), for tests.
   * @returns Whether it was kept.
   */
  record(site: string, task: string, steps: CachedStep[], vars: Record<string, string> = {}, now = Date.now()): boolean {
    if (!steps.length || steps.some((s) => (s.label && SECRET_LABEL.test(s.label)) || s.tool === "browser_eval" || s.tool === "browser_upload")) return false;
    const t = templatize(task, vars);
    const kept = steps.map((s) => ({ ...s, args: mapStrings(s.args, (v) => templatize(v, vars))! }));
    this.entries.set(keyOf(site, t), { site: site.toLowerCase(), task: t, steps: kept, hits: 0, at: now });
    while (this.entries.size > this.max) {
      const oldest = [...this.entries].sort((a, b) => a[1].at - b[1].at)[0]!;
      this.entries.delete(oldest[0]);
    }
    return true;
  }

  /**
   * The steps for a task, with the values filled in, ready to replay.
   *
   * @param site - The site.
   * @param task - The task as a template (`search for %query%`) or in plain words with its values (`search for shoes`).
   * @param vars - The values for its placeholders.
   * @param now - The time (ms), for tests.
   * @returns The steps, or `undefined` when nothing is cached or a value is missing.
   */
  replay(site: string, task: string, vars: Record<string, string> = {}, now = Date.now()): CachedStep[] | undefined {
    const e = this.entries.get(keyOf(site, templatize(task, vars)));
    if (!e) return undefined;
    const steps: CachedStep[] = [];
    for (const s of e.steps) {
      const args = mapStrings(s.args, (v) => fillVars(v, vars));
      if (!args) return undefined;
      steps.push({ ...s, args });
    }
    e.hits++;
    e.at = now;
    return steps;
  }

  /** Drops a task whose replay failed (its page changed too much to heal): the model does it again. */
  forget(site: string, task: string): void {
    this.entries.delete(keyOf(site, task));
  }

  /** The entries, to save. */
  toJSON(): CachedAction[] {
    return [...this.entries.values()];
  }
}
