/**
 * The tray's "Restart and update" asks first while work runs: it reads `GET /api/updates/waiting` (core
 * update-waits.ts) and shows the same named list as the Updates page, with "Wait" and, when safe, "Update now anyway".
 * The words come from @kesher/shared `updateWaitText`, so the tray and every screen say the same thing.
 */
import { updateWaitText, type UpdateWaits } from "@kesher/shared";

/** The message box for a list that holds the update (Electron `dialog.showMessageBox` options). */
export interface UpdateConfirmBox {
  type: "question";
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}

/**
 * The question to ask, or undefined when nothing holds the update (install at once).
 *
 * @param w - The list from the server.
 * @param he - True for Hebrew.
 * @returns The box; button 0 is always "Wait", button 1 (when present) "Update now anyway".
 */
export function updateConfirmBox(w: UpdateWaits, he: boolean): UpdateConfirmBox | undefined {
  if (!w.holding) return undefined;
  const lines = w.items.slice(0, 10).map((i) => {
    const t = updateWaitText(i, he);
    return `• ${t.what}\n   ${t.why}`;
  });
  const buttons = [he ? "חכה (יותקן כשהמחשב יתפנה)" : "Wait (installs when the computer is free)", ...(w.canForce ? [he ? "עדכן עכשיו בכל זאת" : "Update now anyway"] : [])];
  return {
    type: "question",
    title: he ? "העדכון מחכה" : "The update is waiting",
    message: he ? `העדכון מחכה ל-${w.holding} דברים שרצים עכשיו` : `The update waits for ${w.holding} thing${w.holding === 1 ? "" : "s"} running now`,
    detail: lines.join("\n"),
    buttons,
    defaultId: 0,
    cancelId: 0,
  };
}
