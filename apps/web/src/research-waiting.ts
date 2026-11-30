/**
 * The Research entry (sidebar, Tools): the task inbox's Research view and the count of research prompts waiting to be sent
 * to Gemini, for its badge. One shared poll of `GET /api/gemini-reader/waiting` (a cheap count) every minute while
 * something shows the badge; works the same from the phone (remote) as on the computer.
 */
import { useEffect, useState } from "react";
import { api } from "./api";

/** The task inbox opened on its Research view (App.tsx routes it; TaskInboxPage picks the view from the address). */
export const RESEARCH_HREF = "#/task-inbox?research";

let count = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<(n: number) => void>();

function poll(): void {
  void api<{ waiting: number }>("/api/gemini-reader/waiting").then(
    (r) => {
      count = Math.max(0, Number(r.waiting) || 0);
      for (const l of listeners) l(count);
    },
    () => undefined,
  );
}

/** Asks for the count again now (after a prompt was made, copied or sent). */
export function refreshResearchWaiting(): void {
  poll();
}

/** @returns How many research prompts wait to be sent to Gemini (0 when none or unknown). */
export function useResearchWaiting(): number {
  const [n, setN] = useState(count);
  useEffect(() => {
    listeners.add(setN);
    if (!timer) {
      poll();
      timer = setInterval(poll, 60_000);
    }
    return () => {
      listeners.delete(setN);
      if (!listeners.size && timer) {
        clearInterval(timer);
        timer = undefined;
      }
    };
  }, []);
  return n;
}
