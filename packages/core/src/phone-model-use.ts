/**
 * "When it answers" (the phone's own model, 6-NC) through the connector. The setting lives on the phone, and nothing
 * can push to it, so the computer keeps a waiting change: the phone's chat screen reports its value
 * (`POST /api/phone/model-use`) and takes the change in the answer. A change made on the phone after the request wins.
 *
 * The chat tools `phone_model_status` and `phone_model_set` are also what a connected app reaches through
 * `kesher_call` (tool-exposure.ts), where setting waits for the owner's yes.
 */
import type { AgentTool } from "@kesher/agent";
import type { PhoneModelUse } from "@kesher/shared";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeJsonAtomic } from "./safe-json.js";

/** How long a change waits for a phone; an older one is not applied. */
export const PHONE_USE_WAIT_MS = 7 * 24 * 60 * 60_000;

const USES: readonly PhoneModelUse[] = ["off", "offline", "always"];
const isUse = (v: unknown): v is PhoneModelUse => USES.includes(v as PhoneModelUse);

/** What the computer keeps. */
export interface PhoneUseState {
  /** The last change asked for. */
  wanted?: { id: string; use: PhoneModelUse; at: number; applied?: number; kept?: number };
  /** What a phone last said. */
  report?: { use: PhoneModelUse; at: number; ready: boolean };
}

/** The file in the data folder. */
const file = (root: string) => join(root, "phone-model-use.json");

/** The last change of the file under each data folder. */
const changing = new Map<string, Promise<unknown>>();

/** Runs one read-change-write of the file at a time, so a phone's report never writes over a new request. */
function inTurn<T>(root: string, change: () => Promise<T>): Promise<T> {
  const run = (changing.get(root) ?? Promise.resolve()).then(change, change);
  changing.set(root, run.catch(() => undefined));
  return run;
}

/** Reads the state; a missing or broken file is empty. */
export async function readPhoneUse(root: string): Promise<PhoneUseState> {
  try {
    const v = JSON.parse(await readFile(file(root), "utf8")) as PhoneUseState;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/**
 * Keeps a change for the phone.
 *
 * @param root - The data folder.
 * @param use - The new value.
 * @param now - The clock.
 */
export async function askPhoneUse(root: string, use: PhoneModelUse, now = Date.now()): Promise<void> {
  await inTurn(root, async () => {
    const st = await readPhoneUse(root);
    await writeJsonAtomic(file(root), { ...st, wanted: { id: randomUUID().slice(0, 12), use, at: now } });
  });
}

/**
 * A phone's report, and the change it should make now, if one waits.
 *
 * @param root - The data folder.
 * @param body - `{ use, ready?, seen?, changedAgoMs? }` (untrusted): `seen` is the last change this phone took,
 *   `changedAgoMs` how long ago its owner last changed the setting on the phone.
 * @param now - The clock.
 * @returns `wanted` when the phone should change, or undefined for a report without a valid value.
 */
export async function phoneUseReport(root: string, body: unknown, now = Date.now()): Promise<{ wanted?: { id: string; use: PhoneModelUse } } | undefined> {
  const b = (body && typeof body === "object" ? body : {}) as { use?: unknown; ready?: unknown; seen?: unknown; changedAgoMs?: unknown };
  const use = b.use;
  if (!isUse(use)) return undefined;
  return inTurn(root, async () => {
    const st = await readPhoneUse(root);
    st.report = { use, at: now, ready: b.ready === true };
    const w = st.wanted;
    let give: { id: string; use: PhoneModelUse } | undefined;
    if (w && isUse(w.use) && now - w.at <= PHONE_USE_WAIT_MS) {
      if (b.seen === w.id) w.applied ??= now;
      else if (typeof b.changedAgoMs === "number" && now - b.changedAgoMs > w.at) w.kept = now;
      else give = { id: w.id, use: w.use };
    }
    await writeJsonAtomic(file(root), st);
    return give ? { wanted: give } : {};
  });
}

const SAYS: Record<PhoneModelUse, string> = { offline: "only when the computer cannot be reached", always: "always (in the phone chat)", off: "never" };
const time = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * The state as short English text for the model.
 *
 * @param st - The state.
 * @param now - The clock.
 */
export function phoneUseText(st: PhoneUseState, now = Date.now()): string {
  const lines = [st.report ? `The phone's own model answers ${SAYS[st.report.use]} (reported ${time(st.report.at)}${st.report.ready ? "" : "; the model was not ready on that phone"}).` : "No phone has reported its setting yet: it does when its chat screen is open and reaches this computer."];
  const w = st.wanted;
  if (w && !w.applied) {
    if (w.kept) lines.push(`The asked change (${SAYS[w.use]}) was not taken: the setting was changed on the phone after it was asked.`);
    else if (now - w.at > PHONE_USE_WAIT_MS) lines.push(`The asked change (${SAYS[w.use]}) expired: no phone took it in 7 days.`);
    else lines.push(`A change to "${SAYS[w.use]}" waits: the phone takes it the next time its chat screen is open and reaches this computer.`);
  }
  return lines.join("\n");
}

/**
 * The tools.
 *
 * @param root - The data folder.
 * @returns `phone_model_status` (read) and `phone_model_set` (write).
 */
export function phoneModelUseTools(root: string): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "phone_model_status",
        description: "Says when the paired phone's own model (Gemini Nano) answers, as the phone last reported it, and whether a change waits for the phone. Read only.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        return { output: phoneUseText(await readPhoneUse(root)) };
      },
    },
    {
      risk: "write",
      spec: {
        name: "phone_model_set",
        description: "Asks the paired phone to change when its own model (Gemini Nano) answers: offline (only when the computer cannot be reached), always, or off. The phone takes it the next time its chat screen is open; it does not change at once.",
        inputSchema: { type: "object", properties: { use: { type: "string", enum: ["offline", "always", "off"] } }, required: ["use"] },
      },
      async run(input) {
        const use = (input as { use?: unknown }).use;
        if (!isUse(use)) throw new Error("use must be offline, always or off.");
        await askPhoneUse(root, use);
        return { output: phoneUseText(await readPhoneUse(root)) };
      },
    },
  ];
}
