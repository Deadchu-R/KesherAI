/**
 * The browser pane's tabs and instances, as plain state (no Electron here, so it is tested with node:test).
 *
 * - Tabs belong to the user (they opened it: the "+" button, the address bar, the phone) or to the model (its browser
 *   tools, the chat checks, the Gemini reader, KesherAI's own site helpers). The model's tabs open in the background
 *   and never take the front; the model acts only on its own tabs, never on the user's (Roee 29.11 19:37: a chat check
 *   opened its page in the tab he was driving from the phone).
 * - Each tab belongs to one browser instance: a profile with its own cookies, storage and sign-ins (two Google
 *   accounts side by side), a name and a colour. The default instance is the pane's original storage
 *   (`persist:kesher-browser`), so the sign-ins made before instances existed stay.
 * - Only the model's tabs get a debugger (CDP), and never while they are on Google's sign-in pages: Google refuses a
 *   sign-in in a tab with DevTools attached ("This browser or app may not be secure", Roee 29.11 19:41).
 */

/** Who a tab is for. */
export type TabOwner = "user" | "agent";

/** One tab's place in the pane. */
export interface TabInfo {
  id: number;
  owner: TabOwner;
  /** The browser instance (profile) the tab is in. */
  instance: string;
  /** A private tab (fresh in-memory session, cleared when it closes). */
  private?: boolean;
}

/** The most tabs the model keeps open: its oldest one closes when it opens another. */
export const MAX_AGENT_TABS = 3;
/** The most tabs the user keeps open: the oldest one that is not in front closes. */
export const MAX_USER_TABS = 20;

/** The model's answer when it names one of the user's tabs. */
export const USER_TAB_MESSAGE = "That tab is the user's own: you may not act on it. Use your own tab (browser_open opens a page in it, in the background).";

/** The tabs of one pane: their order, the one in front, and the model's current tab. */
export class TabBook {
  private tabs: TabInfo[] = [];
  /** The tab in front (0: none). Only the user's actions and the user's new tabs change it. */
  active = 0;
  /** The model's tab its commands go to when they name none (0: none yet). */
  agentCurrent = 0;
  private nextId = 1;

  /**
   * @param limits - How many tabs each owner keeps (defaults {@link MAX_AGENT_TABS}, {@link MAX_USER_TABS}).
   */
  constructor(private limits: { agent: number; user: number } = { agent: MAX_AGENT_TABS, user: MAX_USER_TABS }) {}

  /** @returns Every tab, in order. */
  all(): TabInfo[] {
    return [...this.tabs];
  }

  /** @returns The tab with this id, or undefined. */
  get(id: number): TabInfo | undefined {
    return this.tabs.find((t) => t.id === id);
  }

  /**
   * Adds a tab: a user's tab comes to the front, a model's tab opens in the background and becomes its current tab.
   *
   * @param owner - Who it is for.
   * @param instance - Its browser instance.
   * @param priv - A private tab.
   * @returns The tab, and the ids of older tabs to close (over the owner's limit).
   */
  add(owner: TabOwner, instance: string, priv = false): { tab: TabInfo; evicted: number[] } {
    const tab: TabInfo = { id: this.nextId++, owner, instance, ...(priv ? { private: true } : {}) };
    this.tabs.push(tab);
    if (owner === "user") this.active = tab.id;
    else this.agentCurrent = tab.id;
    const mine = this.tabs.filter((t) => t.owner === owner && t.id !== tab.id && t.id !== this.active);
    const over = this.tabs.filter((t) => t.owner === owner).length - this.limits[owner];
    return { tab, evicted: over > 0 ? mine.slice(0, over).map((t) => t.id) : [] };
  }

  /**
   * Removes a tab. The front goes to a neighbour (the user's tabs first); the model's current tab to its latest one.
   *
   * @param id - The tab.
   */
  remove(id: number): void {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    this.tabs.splice(i, 1);
    if (this.active === id) {
      const near = [...this.tabs.slice(0, i).reverse(), ...this.tabs.slice(i)];
      this.active = (near.find((t) => t.owner === "user") ?? near[0])?.id ?? 0;
    }
    if (this.agentCurrent === id) this.agentCurrent = this.tabs.filter((t) => t.owner === "agent").at(-1)?.id ?? 0;
  }

  /**
   * Brings a tab to the front (the user's choice; the user may also look at one of the model's tabs).
   *
   * @param id - The tab.
   */
  select(id: number): void {
    if (!this.get(id)) throw new Error(`There is no tab ${id}.`);
    this.active = id;
  }

  /**
   * The tab a model's command acts on: the one it names (only one of its own), or its current tab.
   *
   * @param tabId - The tab the command names, if any.
   * @returns The tab id, or undefined when the model has no tab yet (the caller opens one in the background).
   */
  agentTarget(tabId?: number): number | undefined {
    if (typeof tabId === "number") {
      const t = this.get(tabId);
      if (!t) throw new Error(`There is no tab ${tabId}.`);
      if (t.owner !== "agent") throw new Error(USER_TAB_MESSAGE);
      return t.id;
    }
    return this.get(this.agentCurrent) ? this.agentCurrent : undefined;
  }

  /**
   * The user's own tab of an instance: the one in front, else their latest one there. Never one of the model's.
   *
   * @param instance - The instance (any when absent).
   * @returns The tab id, or undefined (the caller opens a new one).
   */
  userTab(instance?: string): number | undefined {
    const ok = (t: TabInfo | undefined) => !!t && t.owner === "user" && !t.private && (!instance || t.instance === instance);
    const front = this.get(this.active);
    if (ok(front)) return front!.id;
    return this.tabs.filter(ok).at(-1)?.id;
  }

  /** @returns The ids of the tabs in an instance (to close them when it is deleted). */
  inInstance(instance: string): number[] {
    return this.tabs.filter((t) => t.instance === instance).map((t) => t.id);
  }
}

/** The default instance's id: the pane's original storage. */
export const DEFAULT_INSTANCE = "default";

/** The colours an instance may have (the same list as core remote-browser.ts `INSTANCE_COLORS`). */
export const INSTANCE_COLORS = ["#4f8cff", "#2fbf71", "#f5a524", "#e5484d", "#a46bf5", "#14b8a6", "#ec4899", "#8b95a5"] as const;

/** One browser instance (a profile). The default instance's empty name shows as "ראשי / Main". */
export interface BrowserInstance {
  id: string;
  name: string;
  color: string;
}

/** What is saved (browser-instances.json in the app's data folder). */
export interface InstanceData {
  list: BrowserInstance[];
  /** The instance the model's browser tools open their tabs in. */
  model: string;
  /** The instance the Gemini research reader reads in (its Google sign-in). */
  reader: string;
  /** Google sign-in compatibility (user-agent.ts `googleSignInUserAgent`); on unless the user turns it off. */
  googleCompat: boolean;
}

/** The most instances (each one is a full browser profile on the disk). */
export const MAX_INSTANCES = 12;

const ID = /^[0-9a-f]{8}$/;

/**
 * The Electron session partition of an instance.
 *
 * @param id - The instance id.
 * @returns `persist:kesher-browser` for the default instance (unchanged, so its sign-ins stay), else
 *   `persist:kesher-browser-<id>`.
 */
export function instancePartition(id: string): string {
  return id === DEFAULT_INSTANCE ? "persist:kesher-browser" : `persist:kesher-browser-${id}`;
}

/** The browser instances, their names and colours, and which one the model and the reader use. */
export class InstanceStore {
  private constructor(private data: InstanceData) {}

  /**
   * Reads the saved instances. Anything missing or wrong falls back safely: no file (before instances existed) is the
   * default instance alone, on the pane's original storage.
   *
   * @param raw - The parsed JSON of the file, or undefined.
   * @returns The store.
   */
  static load(raw: unknown): InstanceStore {
    const r = (raw && typeof raw === "object" ? raw : {}) as Partial<InstanceData>;
    const list: BrowserInstance[] = [{ id: DEFAULT_INSTANCE, name: "", color: INSTANCE_COLORS[0] }];
    for (const x of Array.isArray(r.list) ? r.list : []) {
      if (!x || typeof x !== "object") continue;
      const color = (INSTANCE_COLORS as readonly string[]).includes(x.color) ? x.color : INSTANCE_COLORS[0];
      const name = typeof x.name === "string" ? x.name.trim().slice(0, 40) : "";
      if (x.id === DEFAULT_INSTANCE) list[0] = { id: DEFAULT_INSTANCE, name, color };
      else if (typeof x.id === "string" && ID.test(x.id) && name && !list.some((y) => y.id === x.id) && list.length < MAX_INSTANCES) list.push({ id: x.id, name, color });
    }
    const known = (id: unknown) => (typeof id === "string" && list.some((x) => x.id === id) ? id : DEFAULT_INSTANCE);
    return new InstanceStore({ list, model: known(r.model), reader: known(r.reader), googleCompat: r.googleCompat !== false });
  }

  /** @returns What to save. */
  toJSON(): InstanceData {
    return { ...this.data, list: this.data.list.map((x) => ({ ...x })) };
  }

  /** @returns The instances, the default one first. */
  list(): BrowserInstance[] {
    return this.data.list.map((x) => ({ ...x }));
  }

  /** @returns Whether an instance exists. */
  has(id: string): boolean {
    return this.data.list.some((x) => x.id === id);
  }

  /** @returns The instance the model's tools (`model`) or the Gemini reader (`reader`) use. */
  usedBy(kind: "model" | "reader"): string {
    return this.data[kind];
  }

  /** @returns Whether Google sign-in compatibility is on. */
  get googleCompat(): boolean {
    return this.data.googleCompat;
  }

  /** Turns Google sign-in compatibility on or off. */
  set googleCompat(on: boolean) {
    this.data.googleCompat = on;
  }

  /**
   * Adds an instance.
   *
   * @param name - Its name (1–40 characters).
   * @param color - One of {@link INSTANCE_COLORS} (the next unused one when absent or unknown).
   * @param makeId - Makes a new id (8 hex digits; tests pass their own).
   * @returns The new instance.
   */
  add(name: string, color: string | undefined, makeId: () => string): BrowserInstance {
    const n = name.trim().slice(0, 40);
    if (!n) throw new Error("An instance needs a name.");
    if (this.data.list.length >= MAX_INSTANCES) throw new Error(`KesherAI's browser keeps at most ${MAX_INSTANCES} instances.`);
    let id = makeId();
    while (!ID.test(id) || this.has(id)) id = makeId();
    const used = new Set(this.data.list.map((x) => x.color));
    const c = color && (INSTANCE_COLORS as readonly string[]).includes(color) ? color : (INSTANCE_COLORS.find((x) => !used.has(x)) ?? INSTANCE_COLORS[0]);
    const inst = { id, name: n, color: c };
    this.data.list.push(inst);
    return { ...inst };
  }

  /**
   * Renames or recolours an instance (the default one too).
   *
   * @param id - The instance.
   * @param change - A new name and/or colour.
   */
  rename(id: string, change: { name?: string; color?: string }): void {
    const x = this.data.list.find((y) => y.id === id);
    if (!x) throw new Error("There is no such instance.");
    const name = change.name?.trim().slice(0, 40);
    if (name) x.name = name;
    if (change.color && (INSTANCE_COLORS as readonly string[]).includes(change.color)) x.color = change.color;
  }

  /**
   * Deletes an instance (never the default one). The model and the reader go back to the default one if they used it.
   *
   * @param id - The instance.
   * @returns Its partition, whose cookies, storage and cache the caller wipes.
   */
  remove(id: string): string {
    if (id === DEFAULT_INSTANCE) throw new Error("The main instance cannot be deleted.");
    if (!this.has(id)) throw new Error("There is no such instance.");
    this.data.list = this.data.list.filter((x) => x.id !== id);
    if (this.data.model === id) this.data.model = DEFAULT_INSTANCE;
    if (this.data.reader === id) this.data.reader = DEFAULT_INSTANCE;
    return instancePartition(id);
  }

  /**
   * Picks the instance the model's tools or the Gemini reader use.
   *
   * @param kind - `model` or `reader`.
   * @param id - The instance.
   */
  use(kind: "model" | "reader", id: string): void {
    if (!this.has(id)) throw new Error("There is no such instance.");
    this.data[kind] = id;
  }
}

/** Whether an address is one of Google's sign-in pages. */
export function isGoogleSignIn(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname === "accounts.google.com";
  } catch {
    return false;
  }
}

/**
 * Whether a tab may have a debugger (CDP) attached now: only the model's own tabs, and never on Google's sign-in
 * pages (Google refuses to sign in a browser with DevTools attached).
 *
 * @param owner - Who the tab is for.
 * @param url - The address it is on, or going to.
 */
export function mayAttachDebugger(owner: TabOwner, url: string): boolean {
  return owner === "agent" && !isGoogleSignIn(url);
}
