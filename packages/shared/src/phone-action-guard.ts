/**
 * Phone-control action safety (research r-20261215-74).
 *
 * The phone agent plans an action on one screen snapshot and dispatches it a moment later. In between the screen
 * can change: another app comes to the front, a dialog opens, a list scrolls and a different row sits under the
 * same tap point ("action rebinding"). This module is the host-side guard around one action:
 *
 * 1. `sensitiveScreenReason` hard-blocks screens the agent must never touch: windows with FLAG_SECURE, nodes marked
 *    `accessibilityDataSensitive`, and password fields.
 * 2. `checkBeforeDispatch` re-reads the screen right before dispatch and checks the foreground package, the window
 *    id, and the target's bounds and text hash against what the plan saw.
 * 3. `runVerifyLoop` dispatches, then reads the screen again and diffs it, so success comes from the host's own UI
 *    state and not from the model saying "done".
 *
 * Pure TypeScript (no Node or browser APIs): the Android side serializes its AccessibilityService tree into
 * `PhoneScreen` and the same checks run on the phone or on the computer.
 */

/** A screen rectangle in pixels, as AccessibilityNodeInfo.getBoundsInScreen gives it. */
export interface PhoneBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** One node of the serialized accessibility tree (flat list; ids are stable within one snapshot). */
export interface PhoneUiNode {
  /** The node's id in this snapshot (view id resource name, or a path such as "0/3/1"). */
  id: string;
  /** The Android class name, for example "android.widget.EditText". */
  className?: string;
  text?: string;
  contentDescription?: string;
  bounds: PhoneBounds;
  /** AccessibilityNodeInfo.isPassword(). */
  password?: boolean;
  /** View.isAccessibilityDataSensitive() (Android 14+). */
  dataSensitive?: boolean;
  /** The input type flags of an editable field, when known (used to spot password inputs). */
  inputType?: number;
}

/** One snapshot of the phone's screen, taken by the host (the AccessibilityService), never by the model. */
export interface PhoneScreen {
  /** The foreground app's package name. */
  packageName: string;
  /** AccessibilityWindowInfo.getId() of the active window. */
  windowId: number;
  /** True when the window has FLAG_SECURE (screen capture is blocked by the app). */
  secure?: boolean;
  nodes: PhoneUiNode[];
}

/** What the plan saw for the target of one action, recorded when the action was planned. */
export interface PhoneTargetFingerprint {
  packageName: string;
  windowId: number;
  nodeId: string;
  bounds: PhoneBounds;
  /** `hashNodeText` of the node's text and content description. */
  textHash: string;
}

/** The result of a pre-dispatch check: ok, or blocked with a reason code and a readable note. */
export type PhoneGuardResult =
  | { ok: true; node: PhoneUiNode }
  | { ok: false; code: PhoneGuardCode; reason: string };

/** Why an action was blocked. */
export type PhoneGuardCode =
  | "sensitive-screen"
  | "package-changed"
  | "window-changed"
  | "target-missing"
  | "bounds-changed"
  | "text-changed";

/** Android InputType class and variations that mean a password field. */
const TYPE_MASK_CLASS = 0x0000000f;
const TYPE_MASK_VARIATION = 0x00000ff0;
const TYPE_CLASS_TEXT = 0x00000001;
const TYPE_CLASS_NUMBER = 0x00000002;
const TEXT_PASSWORD_VARIATIONS = new Set([0x00000080, 0x00000090, 0x000000e0]);
const NUMBER_VARIATION_PASSWORD = 0x00000010;

/**
 * Whether an Android input type value describes a password field (text, visible, web or number password).
 *
 * @param inputType - The InputType flags of an editable view.
 * @returns True for password input types.
 */
export function isPasswordInputType(inputType: number | undefined): boolean {
  if (typeof inputType !== "number") return false;
  const cls = inputType & TYPE_MASK_CLASS;
  const variation = inputType & TYPE_MASK_VARIATION;
  if (cls === TYPE_CLASS_TEXT) return TEXT_PASSWORD_VARIATIONS.has(variation);
  if (cls === TYPE_CLASS_NUMBER) return variation === NUMBER_VARIATION_PASSWORD;
  return false;
}

/**
 * Why a screen must not be acted on, or null when it may. Hard block: no setting turns it off.
 *
 * @param screen - The host's current snapshot.
 * @returns A readable reason (FLAG_SECURE window, data-sensitive node, password field), or null.
 */
export function sensitiveScreenReason(screen: PhoneScreen): string | null {
  if (screen.secure) return `${screen.packageName} protects this screen (FLAG_SECURE)`;
  for (const node of screen.nodes) {
    if (node.dataSensitive) return `node ${node.id} is marked accessibilityDataSensitive`;
    if (node.password || isPasswordInputType(node.inputType)) return `node ${node.id} is a password field`;
  }
  return null;
}

/**
 * A short stable hash of a node's visible text and content description (FNV-1a, 32 bit, hex). Not a secret hash:
 * it only tells whether the label under the target changed.
 *
 * @param node - The node to hash.
 * @returns Eight hex characters.
 */
export function hashNodeText(node: Pick<PhoneUiNode, "text" | "contentDescription">): string {
  const source = `${node.text ?? ""}\u0000${node.contentDescription ?? ""}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Records what the plan saw for a target node, to check again right before dispatch.
 *
 * @param screen - The snapshot the plan was made on.
 * @param nodeId - The target node's id.
 * @returns The fingerprint, or null when the node is not on that screen.
 */
export function fingerprintTarget(screen: PhoneScreen, nodeId: string): PhoneTargetFingerprint | null {
  const node = screen.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  return { packageName: screen.packageName, windowId: screen.windowId, nodeId, bounds: { ...node.bounds }, textHash: hashNodeText(node) };
}

function sameBounds(a: PhoneBounds, b: PhoneBounds, tolerancePx: number): boolean {
  return Math.abs(a.left - b.left) <= tolerancePx && Math.abs(a.top - b.top) <= tolerancePx
    && Math.abs(a.right - b.right) <= tolerancePx && Math.abs(a.bottom - b.bottom) <= tolerancePx;
}

/**
 * The action-rebinding guard: checks the host's fresh snapshot against the plan's fingerprint immediately before
 * dispatch. Order: sensitive screen, foreground package, window id, target node, bounds, text hash.
 *
 * @param fresh - A snapshot the host took just now.
 * @param target - What the plan saw (from `fingerprintTarget`).
 * @param tolerancePx - Allowed movement of each bound in pixels (default 0: exact).
 * @returns Ok with the live node, or the first reason to block.
 */
export function checkBeforeDispatch(fresh: PhoneScreen, target: PhoneTargetFingerprint, tolerancePx = 0): PhoneGuardResult {
  const sensitive = sensitiveScreenReason(fresh);
  if (sensitive) return { ok: false, code: "sensitive-screen", reason: sensitive };
  if (fresh.packageName !== target.packageName) {
    return { ok: false, code: "package-changed", reason: `foreground app is ${fresh.packageName}, planned on ${target.packageName}` };
  }
  if (fresh.windowId !== target.windowId) {
    return { ok: false, code: "window-changed", reason: `window ${fresh.windowId} is in front, planned on ${target.windowId}` };
  }
  const node = fresh.nodes.find((n) => n.id === target.nodeId);
  if (!node) return { ok: false, code: "target-missing", reason: `node ${target.nodeId} is no longer on screen` };
  if (!sameBounds(node.bounds, target.bounds, tolerancePx)) {
    return { ok: false, code: "bounds-changed", reason: `node ${target.nodeId} moved` };
  }
  if (hashNodeText(node) !== target.textHash) {
    return { ok: false, code: "text-changed", reason: `node ${target.nodeId} shows different text` };
  }
  return { ok: true, node };
}

/** What changed between two snapshots. */
export interface PhoneScreenDiff {
  packageChanged: boolean;
  windowChanged: boolean;
  added: string[];
  removed: string[];
  /** Nodes whose text, content description or bounds changed. */
  changed: string[];
  /** True when anything at all changed. */
  any: boolean;
}

/**
 * Diffs two host snapshots by node id.
 *
 * @param before - The snapshot before the action.
 * @param after - The snapshot after the action.
 * @returns The lists of added, removed and changed node ids, and whether the app or window changed.
 */
export function diffScreens(before: PhoneScreen, after: PhoneScreen): PhoneScreenDiff {
  const old = new Map(before.nodes.map((n) => [n.id, n] as const));
  const now = new Map(after.nodes.map((n) => [n.id, n] as const));
  const added = [...now.keys()].filter((id) => !old.has(id));
  const removed = [...old.keys()].filter((id) => !now.has(id));
  const changed: string[] = [];
  for (const [id, node] of now) {
    const prev = old.get(id);
    if (prev && (hashNodeText(prev) !== hashNodeText(node) || !sameBounds(prev.bounds, node.bounds, 0))) changed.push(id);
  }
  const packageChanged = before.packageName !== after.packageName;
  const windowChanged = before.windowId !== after.windowId;
  return {
    packageChanged, windowChanged, added, removed, changed,
    any: packageChanged || windowChanged || added.length > 0 || removed.length > 0 || changed.length > 0,
  };
}

/** The host side of one action: how to read the screen and how to dispatch. */
export interface PhoneVerifyHost {
  /** Takes a fresh snapshot from the AccessibilityService. */
  snapshot(): Promise<PhoneScreen>;
  /** Performs the action on the live node (tap, type, scroll...). */
  dispatch(node: PhoneUiNode): Promise<void>;
  /** Waits before the next post-action snapshot (default: a timer). */
  wait?(ms: number): Promise<void>;
}

/** Options for `runVerifyLoop`. */
export interface PhoneVerifyOptions {
  /** How many post-action snapshots to try before giving up (default 3). */
  attempts?: number;
  /** Pause before each post-action snapshot in ms (default 300). */
  settleMs?: number;
  /** Bounds tolerance for the pre-dispatch check (default 0). */
  tolerancePx?: number;
  /** The change the action should cause; default: any change at all. */
  expect?: (diff: PhoneScreenDiff, after: PhoneScreen) => boolean;
}

/** The outcome of one guarded action. */
export type PhoneVerifyResult =
  | { status: "blocked"; code: PhoneGuardCode; reason: string }
  | { status: "verified"; diff: PhoneScreenDiff; after: PhoneScreen }
  | { status: "unverified"; diff: PhoneScreenDiff; after: PhoneScreen; reason: string };

/**
 * Runs one action through the guard: fresh snapshot, rebinding and sensitive-screen check, dispatch, then up to
 * `attempts` host snapshots diffed against the pre-dispatch one until the expected change shows. A sensitive
 * screen after the action is reported as blocked so the agent stops there.
 *
 * @param host - Snapshot and dispatch functions supplied by the host.
 * @param target - The plan's fingerprint of the target node.
 * @param options - Attempts, settle time, tolerance and the expected change.
 * @returns Blocked (nothing dispatched, or a sensitive screen after), verified, or unverified with the last diff.
 */
export async function runVerifyLoop(host: PhoneVerifyHost, target: PhoneTargetFingerprint, options: PhoneVerifyOptions = {}): Promise<PhoneVerifyResult> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const settleMs = options.settleMs ?? 300;
  const expect = options.expect ?? ((diff) => diff.any);
  const wait = host.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const before = await host.snapshot();
  const guard = checkBeforeDispatch(before, target, options.tolerancePx ?? 0);
  if (!guard.ok) return { status: "blocked", code: guard.code, reason: guard.reason };
  await host.dispatch(guard.node);

  let after = before;
  let diff = diffScreens(before, before);
  for (let i = 0; i < attempts; i++) {
    await wait(settleMs);
    after = await host.snapshot();
    const sensitive = sensitiveScreenReason(after);
    if (sensitive) return { status: "blocked", code: "sensitive-screen", reason: sensitive };
    diff = diffScreens(before, after);
    if (expect(diff, after)) return { status: "verified", diff, after };
  }
  return { status: "unverified", diff, after, reason: diff.any ? "the screen changed, but not as expected" : "the screen did not change" };
}
