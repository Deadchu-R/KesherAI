/** The words of the desktop app's own notifications, in the interface's language. */

/** A notification's title and body. */
export interface NativeText {
  title: string;
  body: string;
}

/**
 * Whether to write in Hebrew: the language chosen in the interface, else the computer's.
 *
 * @param chosen - What the core knows (GET /api/ui-lang), if anything.
 * @param computer - `app.getLocale()`.
 */
export function noteInHebrew(chosen: string | null | undefined, computer: string): boolean {
  return chosen ? chosen === "he" : computer.startsWith("he");
}

/** The desktop's notifications; `name` is the product's. */
export const nativeNotes = {
  updateReady: (he: boolean, name: string, version: string | undefined, whatsNew: string | undefined): NativeText => ({
    title: he ? `${name} ${version ? `v${version} ` : ""}מוכן` : `${name} ${version ? `v${version} ` : ""}is ready`,
    body: `${whatsNew ? `${whatsNew}\n` : ""}${he ? "לחצו כדי לראות מה חדש ולעדכן." : "Click to see what's new and update."}`,
  }),
  stillRunning: (he: boolean, name: string): NativeText => ({
    title: name,
    body: he ? "ממשיך לעבוד ברקע: צ'אטים והורדות ממשיכים. יציאה מהסמל שבמגש." : "Still running in the background: chats and downloads keep going. Quit from the tray icon.",
  }),
  chatDone: (he: boolean, chat: string | undefined): NativeText => ({
    title: he ? `${chat ?? "צ'אט"}: הסתיים` : `${chat ?? "A chat"}: done`,
    body: he ? "התשובה מוכנה." : "The answer is ready.",
  }),
  chatWaiting: (he: boolean, chat: string | undefined): NativeText => ({
    title: chat ?? (he ? "צ'אט" : "A chat"),
    body: he ? "מחכה לאישור או לתשובה שלך." : "Waiting for your approval or answer.",
  }),
  downloadDone: (he: boolean, label: string | undefined): NativeText => ({ title: he ? "ההורדה הסתיימה" : "Download finished", body: label ?? "" }),
  phoneControls: (he: boolean, name: string): NativeText => ({
    title: name,
    body: he ? "הטלפון שלך שולט עכשיו במחשב הזה. אפשר לנתק מהסמל שבמגש." : "Your phone is now controlling this computer. Disconnect from the tray icon.",
  }),
};
