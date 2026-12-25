import { useEffect, useMemo, useState } from "react";
import type { AgentEvent, HelperRunInfo } from "@kesher/shared";
import { api } from "../../api";

type HelperAgent = { name: string; description?: string; builtin?: boolean; external?: boolean };

/**
 * Loads the chat's helper runs and the agents offered by the composer's @ menu.
 * @param convId - The chat whose helpers are loaded.
 */
export function useHelperRuns(convId: string) {
  const [runs, set] = useState<HelperRunInfo[]>([]);
  const [agents, setAgents] = useState<HelperAgent[]>([]);
  useEffect(() => {
    set([]);
    let gone = false;
    api<{ runs: HelperRunInfo[]; agents?: HelperAgent[] }>(`/api/conversations/${convId}/helpers`).then(
      (r) => {
        if (gone) return;
        set(r.runs);
        setAgents(r.agents ?? []);
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [convId]);
  return { runs, set, agents };
}

/**
 * Identifies runs shown in the live helpers strip.
 * @param run - The helper run to check.
 */
export function helperIsLive(run: HelperRunInfo) {
  return run.state === "waiting" || run.state === "asking" || run.state === "running";
}

type ReadSteps = typeof import("../../StepsPanel").currentSteps;
const emptySteps: ReturnType<ReadSteps> = { steps: [], current: false };

/**
 * Reads the step count for chats with a task list so the pane can still open automatically.
 * @param events - The conversation's events, including lists saved by older versions.
 */
export function useTaskSteps(events: AgentEvent[]) {
  const [readSteps, setReadSteps] = useState<ReadSteps>();
  const needsSteps = !readSteps && events.some((e) => e.type === "todo" || (e.type === "tool_call" && e.name === "set_steps"));
  useEffect(() => {
    if (!needsSteps) return;
    let gone = false;
    void import("../../StepsPanel").then(
      ({ currentSteps }) => { if (!gone) setReadSteps(() => currentSteps); },
      () => undefined,
    );
    return () => { gone = true; };
  }, [needsSteps]);
  return useMemo(() => readSteps?.(events) ?? emptySteps, [readSteps, events]);
}
