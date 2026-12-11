/**
 * The "Edit" answer of approval card v2 (a browser or computer action in the chat): the owner may change the one
 * text field of the action that says what it does (the address to open, the text to type, the keys to press) before
 * allowing it. Pure, so the computer, the phone and the core agree on which field is editable and how it is cleaned.
 * The core checks the edited action again with the same policy (control-gate.ts): an edit never gets past a rule
 * that blocks it, and it never widens into "Always".
 */

/** The field each editable tool takes, by tool name. Every other tool has no Edit answer. */
const EDIT_FIELDS: Record<string, ControlEditField> = {
  browser_open: "url",
  browser_type: "text",
  browser_press_key: "key",
  computer_type: "text",
  computer_set_value: "value",
  computer_key: "keys",
  computer_clipboard_write: "text",
};

/** The input field an edit changes. */
export type ControlEditField = "url" | "text" | "value" | "keys" | "key";

/** The most characters an edited field may have (typed text and values are longer than addresses or keys). */
export const CONTROL_EDIT_MAX: Record<ControlEditField, number> = { url: 2000, text: 4000, value: 4000, keys: 100, key: 100 };

/**
 * The field of a browser or computer action the owner may edit on its card.
 *
 * @param tool - The tool's name, e.g. `browser_open`.
 * @param input - The call's input: the field must already be a string there.
 * @returns The field's name, or undefined when this action has no Edit answer.
 */
export function controlEditField(tool: string, input: Record<string, unknown>): ControlEditField | undefined {
  const f = Object.hasOwn(EDIT_FIELDS, tool) ? EDIT_FIELDS[tool] : undefined;
  return f && typeof input[f] === "string" ? f : undefined;
}

/**
 * Cleans the owner's edit of one field. Addresses and keys are one line with no spaces at the ends; typed text and
 * values keep their line breaks and tabs (typing Enter is a real need) but lose every other control character.
 *
 * @param field - Which field ({@link controlEditField}).
 * @param raw - What the owner wrote.
 * @returns The cleaned value, or undefined when it is empty, too long or (for an address or keys) not one line.
 */
export function cleanControlEdit(field: ControlEditField, raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const oneLine = field === "url" || field === "keys" || field === "key";
  const bad = (c: number) => c === 127 || (c < 32 && (oneLine || (c !== 9 && c !== 10)));
  const s = (oneLine ? raw.trim() : raw.replace(/\r\n?/g, "\n"));
  if (!s.trim() || [...s].some((c) => bad(c.charCodeAt(0)))) return undefined;
  if (field === "url" && !/^https?:\/\//i.test(s)) return undefined;
  return s.length <= CONTROL_EDIT_MAX[field] ? s : undefined;
}

/**
 * The action's input with the owner's edit in place of the field; nothing else of the call changes.
 *
 * @param tool - The tool's name.
 * @param input - The call's input as the agent asked it.
 * @param raw - The owner's new value.
 * @returns The edited input and a short line for the logs ("url: https://…"), or an error in English.
 */
export function applyControlEdit(tool: string, input: Record<string, unknown>, raw: unknown): { input: Record<string, unknown>; field: ControlEditField; summary: string } | { error: string } {
  const field = controlEditField(tool, input);
  if (!field) return { error: "This action cannot be edited." };
  const value = cleanControlEdit(field, raw);
  if (value === undefined) return { error: field === "url" ? "The address must start with http:// or https:// and be one line." : `The ${field} is empty, too long or has characters that are not allowed.` };
  if (value === input[field]) return { error: "Nothing was changed." };
  // Typed text is not written into the log as it is (it can be private): only how long it is.
  const shown = field === "text" || field === "value" ? `${value.length} characters` : value.slice(0, 200);
  return { input: { ...input, [field]: value }, field, summary: `${field}: ${shown}` };
}
