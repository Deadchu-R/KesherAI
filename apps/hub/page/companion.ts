/**
 * Starting KesherAI from the phone while it is down: the buttons of the "KesherAI is off" card and the sealed
 * commands behind them (companion-remote.ts). A command goes to the Kesher Companion (its own paired device on the hub,
 * which polls); its short sealed answer comes back the same way and is shown on the card.
 */
import { COMPANION_ACTIONS, makeCompanionCmd, refusalSay, type CompanionAction, type CompanionResult } from "../../../packages/shared/src/companion-remote.js";
import { randomB64url, sealMessage, type HubCryptoKey } from "../../../packages/shared/src/hub-crypto.js";
import type { HubPresence, SealedEnvelope } from "../../../packages/shared/src/hub-protocol.js";
import { h, L } from "./dom.js";

/** How long the card waits for an answer before saying the Companion did not reply (it polls about once a minute). */
export const COMPANION_WAIT_MS = 150_000;

/** One command sent from this page. */
export interface CompanionTry {
  action: CompanionAction;
  at: number;
  /** Set when the answer came. */
  result?: { ok: boolean; he: string; en: string };
}

/** What the desk needs from the page's device. */
export interface CompanionHost {
  ident: () => { deviceId: string; privateKey: HubCryptoKey } | undefined;
  /** The Companion as the hub lists it. */
  peer: () => HubPresence | undefined;
  send: (env: SealedEnvelope) => Promise<unknown>;
  changed: () => void;
}

/** The commands sent and their answers (the last few, in memory). */
export class CompanionDesk {
  private tries = new Map<string, CompanionTry>();

  constructor(private readonly host: CompanionHost) {}

  /** @returns The newest command sent, with its answer when there is one. */
  last(): (CompanionTry & { id: string }) | undefined {
    const e = [...this.tries.entries()].sort((a, b) => b[1].at - a[1].at)[0];
    return e && { id: e[0], ...e[1] };
  }

  /**
   * Seals one allowed command to the Companion and sends it.
   *
   * @param action - What to do.
   * @returns Whether it was sent.
   */
  async send(action: CompanionAction): Promise<boolean> {
    const id = this.host.ident();
    const peer = this.host.peer();
    if (!id || !peer || !COMPANION_ACTIONS.includes(action)) return false;
    const cmd = makeCompanionCmd(action, randomB64url(12), Date.now());
    const env = await sealMessage({ from: id.deviceId, to: peer.id, kind: "companion_cmd" }, cmd, id.privateKey, peer.publicKey);
    await this.host.send(env);
    this.tries.set(cmd.cmdId, { action, at: Date.now() });
    for (const k of [...this.tries.keys()].slice(0, -5)) this.tries.delete(k);
    this.host.changed();
    return true;
  }

  /**
   * The Companion's answer (opened by the page, from the Companion's own device).
   *
   * @param r - The result body.
   */
  onResult(r: CompanionResult): void {
    const t = this.tries.get(r.cmdId);
    if (!t) return;
    t.result = { ok: r.ok, he: r.he, en: r.en };
    this.host.changed();
  }
}

const LABEL: Record<CompanionAction, [string, string]> = {
  "companion-open": ["▶ הפעל את KesherAI", "▶ Start KesherAI"],
  "companion-repair": ["🛠 תקן", "🛠 Repair"],
  "companion-restart": ["↻ הפעל מחדש", "↻ Restart"],
  "companion-update": ["⬆ עדכן", "⬆ Update"],
  "companion-stop": ["⏹ סגור", "⏹ Close"],
};

/**
 * The "KesherAI is off — start it" card: shown when no PC is on and the Companion is known. The main button starts
 * KesherAI; repair and update sit beside it. Words are short and wrap inside the card (390 px).
 *
 * @param desk - The page's desk.
 * @param peer - The Companion as listed (undefined: no card).
 * @param connected - Whether this page is connected to the hub (buttons are off otherwise).
 * @returns The card, or null.
 */
export function companionCard(desk: CompanionDesk, peer: HubPresence | undefined, connected: boolean): HTMLElement | null {
  if (!peer) return null;
  const t = desk.last();
  const waiting = !!t && !t.result && Date.now() - t.at < COMPANION_WAIT_MS;
  const silent = !!t && !t.result && !waiting;
  const sentence = !peer.online
    ? L("ה-Companion במחשב לא מגיב (המחשב כבוי או ללא רשת). הפקודה תחכה כמה דקות.", "The Companion on the PC is not answering (the PC is off or offline). A command waits a few minutes.")
    : L("ה-Companion במחשב מחובר ויכול להפעיל את KesherAI.", "The Companion on the PC is connected and can start KesherAI.");
  const btn = (a: CompanionAction, cls: string) => h("button", { type: "button", class: `btn sm-btn ${cls}`, disabled: !connected || waiting, onclick: () => void desk.send(a) }, L(LABEL[a][0], LABEL[a][1]));
  return h(
    "section",
    { class: "card pad stack comp-card", role: "status", "aria-live": "polite" },
    h("b", { class: "wrapl" }, L("KesherAI כבוי — להפעיל?", "KesherAI is off — start it")),
    h("span", { class: "mut sm wrapl" }, sentence),
    h("div", { class: "row wrap" }, btn("companion-open", "pri"), btn("companion-repair", ""), btn("companion-update", "")),
    waiting ? h("span", { class: "sm wrapl" }, L("נשלח. ממתין לתשובה מהמחשב…", "Sent. Waiting for the PC to answer…")) : null,
    silent ? h("span", { class: "sm why wrapl" }, L("אין תשובה עדיין. הפקודה תקפה כמה דקות; נסו שוב אם המחשב דלוק.", "No answer yet. The command stays valid a few minutes; try again if the PC is on.")) : null,
    t?.result ? h("span", { class: `sm wrapl ${t.result.ok ? "" : "why"}` }, L(t.result.he || refusalSay("bad").he, t.result.en || refusalSay("bad").en)) : null,
  );
}
