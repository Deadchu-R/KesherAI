/**
 * kesherd's line on the PC health page and the setting card (docs/KESHERD.md): the server's line, with who started
 * it in the reader's language ("kesherd: v0.1 (started by the app)" or "(started by hand)"). The server never sends
 * kesherd's token, so there is none to show.
 */

/** GET /api/kesherd, the part the interface uses. */
export interface KesherdView {
  enabled: boolean;
  line: string;
  startedBy?: "app" | "hand";
  /** kesherd also runs in the background: it goes on after the app closes. */
  background?: boolean;
}

/** One group of the move to Rust, as GET /api/rust-groups lists it. */
export interface RustGroupView {
  id: string;
  he: string;
  en: string;
  /** Offered to the user. */
  ready: boolean;
  /** It has a switch of its own. */
  switchable: boolean;
  /** The settings move it to the new engine. */
  on: boolean;
}

/** GET and PUT /api/rust-groups. */
export interface RustGroupsView {
  /** This page is on the computer itself, so it may change the parts. */
  local: boolean;
  groups: RustGroupView[];
  /** The last settings save did not go where the switch says (kesherd-settings-owner.ts). */
  settingsFile?: "app" | "blocked";
}

/**
 * The line to show.
 *
 * @param v - GET /api/kesherd.
 * @param L - The interface's `L(he, en)`.
 */
export function kesherdLineText(v: KesherdView, L: (he: string, en: string) => string): string {
  const base = v.line.replace(/ \(started by (the app|hand)\)$/, "");
  if (v.startedBy === "app") return `${base} ${L("(הופעל על ידי האפליקציה)", "(started by the app)")}`;
  if (v.startedBy === "hand") return `${base} ${L("(הופעל ידנית)", "(started by hand)")}`;
  return base;
}
