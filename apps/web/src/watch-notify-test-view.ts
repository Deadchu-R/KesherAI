/**
 * The pure parts of "Send test notification" for the watch (Settings > Watch and the chat's `watch-notify-test` card):
 * the three steps' words in Hebrew and English, what to do when one fails, and the chat item for the tool's result.
 * No React and no network here, so it is tested on its own. The steps come from the computer
 * (packages/core/src/watch-notify-test.ts).
 */
import { askAnswerLine, type AskAnswerRecord } from "@kesher/shared";
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `watch_notification_test` chat tool sets. */
export const WATCH_NOTIFY_TEST_KIND = "watch-notify-test";

/** One step as the computer sends it. */
export interface TestStep {
  state: "wait" | "ok" | "fail";
  code: string;
}

/** A test as `GET /api/notifications/watch-test/:id` sends it. */
export interface TestView {
  id: string;
  sendAt: number;
  queued: TestStep;
  phone: TestStep;
  bridged: TestStep;
  done: boolean;
}

/** A word in both languages. */
export type Words = readonly [he: string, en: string];

/** What each step says, by its code; the fail codes also say what to do. */
const COPY: Record<string, Words> = {
  delayed: ["יישלח בעוד כמה שניות", "Will be sent in a few seconds"],
  queued: ["נשלחה מהמחשב", "Sent from the computer"],
  waiting: ["ממתין…", "Waiting…"],
  "send-error": ["השליחה נכשלה במחשב. בדקו את הגדרות ההתראות.", "The computer could not send it. Check the notification settings."],
  "not-sent": ["לא נשלח, אז אין מה לבדוק כאן.", "Not sent, so there is nothing to check here."],
  app: ["אפליקציית הטלפון קיבלה", "The phone app got it"],
  "ntfy-only": ["עברה רק דרך ntfy, לא דרך אפליקציית KesherAI בטלפון. פתחו את האפליקציה בטלפון כדי שתתחבר.", "It went only through ntfy, not the KesherAI phone app. Open the app on the phone so it connects."],
  "no-phone": ["אף טלפון לא הגיע: פתחו את אפליקציית KesherAI בטלפון (בבית, או דרך הקישור לאינטרנט).", "No phone was reached: open the KesherAI app on the phone (at home, or over the internet link)."],
  "no-report": ["הטלפון קיבל אבל לא דיווח. עדכנו את אפליקציית הטלפון לגרסה האחרונה.", "The phone got it but did not report. Update the phone app to the latest version."],
  "phone-permission": ["הטלפון חוסם התראות של KesherAI. הגדרות הטלפון > אפליקציות > KesherAI > התראות: להפעיל.", "The phone blocks KesherAI notifications. Phone settings > Apps > KesherAI > Notifications: turn on."],
  "channel-off": ["ערוץ \"מחכה לך\" כבוי בהגדרות הטלפון. להפעיל אותו (התראות > מחכה לך).", "The \"Waiting for you\" channel is off in the phone's settings. Turn it on (Notifications > Waiting for you)."],
  "no-watch": ["הטלפון לא רואה שעון מחובר. בדקו באפליקציית Wear OS / Galaxy Wearable שהשעון מחובר.", "The phone sees no connected watch. Check in the Wear OS / Galaxy Wearable app that the watch is connected."],
  "watch-permission": ["לאפליקציית KesherAI בשעון אין רשות להתראות. בשעון: הגדרות > אפליקציות > KesherAI > התראות: להפעיל.", "The KesherAI watch app may not show notifications. On the watch: Settings > Apps > KesherAI > Notifications: turn on."],
  card: ["נשלח לאפליקציה בשעון, ממתין שתציג אותו…", "Sent to the watch app, waiting for it to show it…"],
  "card-seen": ["השעון הציג את הכרטיס", "The watch showed the card"],
  "card-silent": ["נשלח לשעון, אבל הוא לא אישר שהציג. הרימו את השעון, ובדקו שהוא לא במצב \"נא לא להפריע\" או \"תיאטרון\".", "Sent to the watch, but it did not confirm. Raise the watch and check it is not in Do Not Disturb or theatre mode."],
  bridged: ["עבר לשעון דרך Wear OS. אם לא רואים אותו שם: נעלו את מסך הטלפון (השעון שותק כשהטלפון בשימוש).", "Passed to the watch through Wear OS. If it is not there: lock the phone screen (a watch stays quiet while the phone is in use)."],
};

/** The three step titles. */
export const STEP_TITLES: readonly [Words, Words, Words] = [
  ["1. בתור במחשב", "1. Queued on the computer"],
  ["2. הגיע לטלפון", "2. Delivered to the phone"],
  ["3. הועבר לשעון", "3. Bridged to the watch"],
];

/** One row of the card: the title, the state and the sentence. */
export interface StepRow {
  title: string;
  state: TestStep["state"];
  text: string;
}

/**
 * The words of one step.
 *
 * @param s - The step.
 * @param he - Hebrew (else English).
 * @returns The sentence for its code (a code from a newer computer shows as "Waiting…" rather than a blank).
 */
export function stepText(s: TestStep, he: boolean): string {
  const w = COPY[s.code] ?? COPY.waiting!;
  return he ? w[0] : w[1];
}

/**
 * The card's three rows.
 *
 * @param v - The test as the computer sent it.
 * @param he - Hebrew (else English).
 */
export function stepRows(v: TestView, he: boolean): StepRow[] {
  return [v.queued, v.phone, v.bridged].map((s, i) => ({ title: STEP_TITLES[i]![he ? 0 : 1], state: s.state, text: stepText(s, he) }));
}

/**
 * Whether the screen should ask again soon: a test that has steps still waiting.
 *
 * @param v - The test, or none yet.
 */
export function shouldPoll(v: TestView | undefined): boolean {
  return !!v && !v.done;
}

/**
 * A short "how long ago" (its own few lines, so this card does not load the whole logs view).
 *
 * @param t - The time (ms).
 * @param he - Hebrew.
 * @param now - The time now (ms).
 */
function ago(t: number, he: boolean, now: number): string {
  const m = Math.round(Math.max(0, now - t) / 60_000);
  if (m < 1) return he ? "עכשיו" : "just now";
  if (m < 60) return he ? `לפני ${m} דק'` : `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return he ? `לפני ${h} שע'` : `${h} h ago`;
  const d = Math.round(h / 24);
  return he ? `לפני ${d} ימים` : `${d} days ago`;
}

/** The chat tools that open this card: the test, and the list of asks answered from devices. */
const TOOLS = ["watch_notification_test", "device_answers_status"];

/** One row of "Answered from your devices": what, from where, when, and the ask's title. */
export interface AnswerRow {
  key: string;
  line: string;
  /** Device name and how long ago, e.g. "Pixel · 5 min ago". */
  meta: string;
  title: string;
  high: boolean;
  /** The tap changed nothing (answered elsewhere a moment before). */
  late: boolean;
}

/**
 * The rows of the answers list (GET /api/notifications/answers), newest first.
 *
 * @param list - The answers as the computer sent them.
 * @param he - Hebrew (else English).
 * @param now - The time now (ms).
 * @param max - How many rows at most.
 */
export function answerRows(list: AskAnswerRecord[] | undefined, he: boolean, now = Date.now(), max = 10): AnswerRow[] {
  return (list ?? []).slice(0, max).map((r, i) => ({
    key: `${r.at}-${i}`,
    line: askAnswerLine(r, he ? "he" : "en"),
    meta: [r.device, ago(r.at, he, now)].filter(Boolean).join(" · "),
    title: r.title,
    high: r.risk === "high",
    late: !r.ok,
  }));
}

/**
 * The chat item for the tool's result, or undefined when the step is not the tool, failed, or has no time.
 *
 * @param tool - The step's tool name.
 * @param ok - Whether the step worked.
 * @param extra - The step's surface data (`{ kind: "watch-notify-test", data: { at } }`).
 */
export function watchTestFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (!TOOLS.includes(tool) || !ok || extra?.surface?.kind !== WATCH_NOTIFY_TEST_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: WATCH_NOTIFY_TEST_KIND, id: `watch-notify-test-${at}`, title: tool === "device_answers_status" ? "Answered from your devices" : "Watch notification test", data: JSON.stringify({ at }) };
}
