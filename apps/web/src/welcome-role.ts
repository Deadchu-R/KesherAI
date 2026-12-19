/**
 * The welcome's roles and its open event (split from Welcome.tsx: the start screen needs the roles at once, the
 * welcome itself loads as its own chunk; first-paint JS, cat 10).
 */
import { useEffect, useState } from "react";
import { ROLES, type RoleDefinition } from "@kesher/shared";
import { api } from "./api";

/** What /api/onboarding says. */
export interface Onboarding { done: boolean; role?: string; show: boolean; google: { configured: boolean; connected: boolean }; remote: { enabled: boolean } }

/** Opens the welcome again (Settings → "Show the welcome again"). */
export function openWelcome(): void {
  dispatchEvent(new Event("kesher-welcome"));
}

/** Told when the welcome saves new roles, so the start screen and All tools follow at once. */
export const ROLE_EVENT = "kesher-role";

/**
 * The roles picked in the welcome (comma-separated ids, as stored on the computer), kept fresh when the welcome
 * saves new ones. Works on the phone too: the roles live on the computer.
 *
 * @returns The stored value, or undefined until known / when none was picked.
 */
export function useRoleIds(): string | undefined {
  const [role, setRole] = useState<string | undefined>();
  useEffect(() => {
    const load = () => void api<Onboarding>("/api/onboarding").then((o) => setRole(o.role), () => undefined);
    load();
    addEventListener(ROLE_EVENT, load);
    return () => removeEventListener(ROLE_EVENT, load);
  }, []);
  return role;
}

/**
 * The picked roles as one role whose ideas are the starter prompts of all of them, mixed (four in all).
 *
 * @param ids - Role ids.
 * @returns The mixed role, or undefined when none is known.
 */
export function mixRoles(ids: string[]): RoleDefinition | undefined {
  const picked = ROLES.filter((r) => ids.includes(r.id));
  if (picked.length <= 1) return picked[0];
  const mix = (k: "en" | "he") => picked.flatMap((r) => r.ideas[k].slice(0, Math.ceil(4 / picked.length))).slice(0, 4);
  return { ...picked[0]!, ideas: { en: mix("en"), he: mix("he") } };
}

/** The roles picked in the welcome, for the start screen's ideas (their ideas mixed). */
export function useRole(): RoleDefinition | undefined {
  return mixRoles((useRoleIds() ?? "").split(","));
}
