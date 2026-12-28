/**
 * The task list on a phone or from away: the whole list is large (every task there ever was), so the first reading a
 * screen waits for is one short page of the newest tasks. The whole list follows.
 */
import { isRemote } from "./api";
import { INBOX_SUMMARY_PATH } from "./inbox-delta";

/** How many tasks the first page holds. */
export const FIRST_SCREEN_TASKS = 40;

/** The newest tasks as one page of the summary list. */
export const INBOX_FIRST_PATH = `${INBOX_SUMMARY_PATH}&limit=${FIRST_SCREEN_TASKS}&offset=0`;

/** A phone screen, or a page opened from away (where every byte crosses the relay). */
export function farAway(): boolean {
  return isRemote() || (typeof matchMedia === "function" && matchMedia("(max-width: 700px)").matches);
}
