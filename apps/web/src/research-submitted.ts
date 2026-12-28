/**
 * The clear "submitted" state of a research card (Roee, 9.12): once Gemini's report came back through
 * `kesher_submit_research` (or was read from the chat) the card says so, with how many tasks the report put on the
 * task board, instead of only a "Done" chip. Pure, so it is tested without the page.
 */

/** The fields of a prompt that decide the state. */
export interface SubmittedItem {
  status: string;
  file?: string;
  /** The inbox tasks the saved report made. */
  tasks?: ReadonlyArray<unknown>;
  /** The tasks only the owner can do. */
  needsRoee?: ReadonlyArray<unknown>;
}

/**
 * The line a done research shows: "Submitted: report saved, N tasks on the board".
 *
 * @param p - The prompt.
 * @param he - true for Hebrew.
 * @returns The text, or undefined while the report has not arrived.
 */
export function submittedLine(p: SubmittedItem, he: boolean): string | undefined {
  if (p.status !== "done") return undefined;
  const n = p.tasks?.length ?? 0;
  const o = p.needsRoee?.length ?? 0;
  const report = p.file ? (he ? "הדוח נשמר" : "report saved") : he ? "התקבל" : "received";
  const onBoard = n ? (he ? `${n} משימות בלוח` : `${n} task${n === 1 ? "" : "s"} on the board`) : he ? "אין משימות חדשות" : "no new tasks";
  const own = o ? (he ? ` · ${o} מחכות לך` : ` · ${o} waiting for you`) : "";
  return `${he ? "הוגש" : "Submitted"}: ${report} · ${onBoard}${own}`;
}

/** The research board's hint for the two Deep Research steps (the same rule the step 2 prompt carries). */
export function deepStepsHint(he: boolean): string {
  return he
    ? "שלב 1 בצ'אט חדש עם Deep Research, בלי המחבר · שלב 2 בצ'אט רגיל של Gemini עם המחבר, לא בצ'אט ה-Deep Research"
    : "Step 1 in a new chat with Deep Research, without the connector · step 2 in a regular Gemini chat with the connector, not the Deep Research chat";
}
