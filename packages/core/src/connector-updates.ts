/**
 * The Claude connector's `kesher_updates` on the PC: the version, whether a newer one is out, and the Updates page's
 * own two buttons ("Install when the computer is free", "Stop everything and update now"). It calls the server's own
 * update routes (routes/library.ts, routes/parts-update.ts), so the connector, the Updates page, the phone and the
 * tray all go through the same checks: the drain before an install, the record of what ran, the update guard.
 *
 * Modelled on Home Assistant's update entity and its MCP server's `ha_manage_updates` (installed and latest version,
 * in progress, a short summary; install restarts, so it is checked again afterwards): docs/RESEARCH_LOG.md, 11.12.
 */
import { CONNECTOR_UPDATE_LIMITS, estimateBuild, updateWaitText, type ConnectorUpdate, type ConnectorUpdateAction, type UpdateWaits } from "@kesher/shared";
import { compareVersions } from "@kesher/shared/update-helpers";

/** One call to the server's own routes (localCall bound to the port; a fake in tests). */
export type RouteCall = <T>(method: "GET" | "POST", path: string, body?: unknown) => Promise<{ status: number; json: T }>;

/** What `GET /api/updates` answers (core updates.ts `UpdateCheck`), or its 503 error. */
interface CheckJson {
  version?: string;
  install?: "git" | "package";
  newCommits?: Array<{ subject?: string }>;
  latestVersion?: string;
  building?: string;
  error?: string;
}

/** What `GET /api/updates/progress` answers (updates.ts `UpdateProgress`). */
interface ProgressJson {
  running?: boolean;
  step?: string;
  error?: string;
  restartRequired?: boolean;
}

/** The part of `GET /api/updates/ready` used here. */
interface ReadyJson {
  whenFree?: boolean;
  waits?: UpdateWaits;
}

/** How long the GitHub check may take before the answer goes out without it (the connector's fast lane answers "busy" at 5 s). */
export const CHECK_WAIT_MS = 3_500;

/**
 * Turns the routes' answers into the connector's update facts.
 *
 * @param c - `GET /api/updates` (or only `version`/`install` from `GET /api/version` when the check failed).
 * @param p - `GET /api/updates/progress`.
 * @param r - `GET /api/updates/ready`.
 * @param checkError - Why the check gave no answer.
 * @returns The facts (`installed` is "0.0.0" when even the version was missing).
 */
export function updateFactsOf(c: CheckJson, p: ProgressJson, r: ReadyJson, checkError?: string): ConnectorUpdate {
  const installed = c.version ?? "0.0.0";
  const latest = c.latestVersion;
  const newer = !!latest && (c.newCommits?.length ?? 0) > 0 && compareVersions(latest, installed) > 0;
  const waits = r.waits;
  const L = CONNECTOR_UPDATE_LIMITS;
  return {
    installed,
    source: c.install === "git" ? "git" : "package",
    ...(latest ? { latest } : {}),
    newer,
    ...(c.building && !newer ? { building: c.building } : {}),
    notes: newer ? (c.newCommits ?? []).map((x) => (x.subject ?? "").trim()).filter(Boolean).slice(0, L.notes) : [],
    installing: p.running === true,
    ...(p.running && p.step ? { step: p.step } : {}),
    ...(p.error ? { error: p.error } : {}),
    ...(p.restartRequired ? { restartRequired: true } : {}),
    whenFree: r.whenFree === true,
    holding: waits?.holding ?? 0,
    canForce: waits?.canForce === true,
    waits: (waits?.items ?? []).filter((i) => i.holds).slice(0, L.waits).map((i) => updateWaitText(i, false)),
    ...(checkError ? { checkError } : {}),
  };
}

/** When each version was first seen "building" (ms), and how long past builds took (first seen until its installer was ready). */
const buildSeen = new Map<string, number>();
const buildMs: number[] = [];

/** Forgets the measured builds (tests). */
export function resetBuildHistory(): void {
  buildSeen.clear();
  buildMs.length = 0;
}

/**
 * Adds the build's estimate (minutes to go, ready-at time) while a version is `building`, from the durations of the
 * builds seen finish on this PC; records a build's duration when a version that was building is now installable.
 */
export function withBuildEta(u: ConnectorUpdate, now: number): ConnectorUpdate {
  if (u.latest && u.newer) {
    const began = buildSeen.get(u.latest);
    if (began !== undefined) {
      buildMs.push(now - began);
      if (buildMs.length > 20) buildMs.shift();
      buildSeen.delete(u.latest);
    }
  }
  if (!u.building || u.newer) return u;
  const began = buildSeen.get(u.building) ?? now;
  buildSeen.set(u.building, began);
  const e = estimateBuild(began, buildMs, now);
  return { ...u, buildEstMinutes: e.estMinutes, buildReadyAt: e.readyAt };
}

/**
 * The connector desk's `updates` (hub-connector.ts `ConnectorDeps.updates`).
 *
 * @param call - Calls the server's own routes.
 * @param waitMs - How long the GitHub check may take (tests pass a short one).
 * @returns `view` and `act`.
 */
export function connectorUpdates(call: RouteCall, waitMs = CHECK_WAIT_MS): { view(): Promise<ConnectorUpdate>; act(action: ConnectorUpdateAction, confirm: boolean): Promise<{ ok: boolean; text: string; update?: ConnectorUpdate }> } {
  const view = async (): Promise<ConnectorUpdate> => {
    const slow = Symbol("slow");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<typeof slow>((res) => {
      timer = setTimeout(() => res(slow), waitMs);
      timer.unref?.();
    });
    const checking = call<CheckJson>("GET", "/api/updates").catch((e: Error) => ({ status: 0, json: { error: e.message } as CheckJson }));
    const [got, p, r] = await Promise.all([Promise.race([checking, late]).finally(() => timer && clearTimeout(timer)), call<ProgressJson>("GET", "/api/updates/progress").catch(() => ({ status: 0, json: {} })), call<ReadyJson>("GET", "/api/updates/ready").catch(() => ({ status: 0, json: {} }))]);
    let c: CheckJson = got === slow ? {} : got.json;
    let checkError = got === slow ? "The check is still asking GitHub; ask again in a minute." : got.status >= 400 || !got.json.version ? (got.json.error ?? "The check did not answer.") : undefined;
    if (!c.version) {
      // The version is always known even when GitHub is not.
      const v = await call<CheckJson>("GET", "/api/version").catch(() => ({ status: 0, json: {} as CheckJson }));
      c = { version: v.json.version, install: v.json.install };
      checkError ??= "The check did not answer.";
    }
    const facts = updateFactsOf(c, p.json, r.json, checkError?.slice(0, 240));
    return withBuildEta(facts, Date.now());
  };
  return {
    view,
    async act(action, confirm) {
      const before = await view();
      if (before.installing) return { ok: false, text: "An update is already installing.", update: before };
      if (action === "when-free") {
        const r = await call<{ whenFree?: boolean; error?: string }>("POST", "/api/updates/when-free", { on: true });
        if (r.status >= 400) return { ok: false, text: r.json.error ?? "The PC did not turn it on." };
        const after = await view();
        const text = !after.newer
          ? "Install when free is on. Nothing newer is out now; the next version installs by itself once the PC is free."
          : after.holding
            ? `Install when free is on: ${after.latest} installs by itself once the ${after.holding} running thing${after.holding === 1 ? " ends" : "s end"} (new work waits meanwhile).`
            : `Install when free is on: nothing runs, so ${after.latest} installs within a few minutes and KesherAI restarts.`;
        return { ok: true, text, update: after };
      }
      if (!confirm) return { ok: false, text: "Stopping everything and updating now needs confirm: true. Show the owner what runs first (action check).", update: before };
      if (!before.newer) return { ok: false, text: before.building ? `${before.building} is still being built for this PC; nothing to install yet.` : "Nothing newer to install.", update: before };
      const r = await call<{ ok?: boolean; error?: string }>("POST", "/api/updates/stop-and-update");
      if (r.status >= 400) return { ok: false, text: r.json.error ?? "The PC did not start the update.", update: before };
      return {
        ok: true,
        text: `Updating to ${before.latest} now${before.holding ? `: ${before.holding} running thing${before.holding === 1 ? " was" : "s were"} stopped and written down; "Continue what was running" brings them back after the restart` : ""}. KesherAI restarts and is offline for a few minutes; check again afterwards.`,
        update: { ...before, installing: true },
      };
    },
  };
}
