/**
 * Helpers for a plugin tool that hands the user an item to open in the chat (a surface declared in the manifest's
 * `ui.surfaces`): the chat opens an item when a tool's result names its address, `#/s/<plugin>/<surface>/<item>`.
 */

const PART = /^[a-z0-9-]{1,60}$/;
const ITEM = /^[\w-](?:[\w.-]{0,78}[\w-])?$/;

/**
 * The address of one item of a plugin surface.
 *
 * @param plugin - The plugin's id (its manifest `id`).
 * @param surface - The surface's id (an entry of `ui.surfaces`).
 * @param item - The item's id (letters, digits, `_`, `-` and `.`; at most 80 characters).
 * @returns `#/s/<plugin>/<surface>/<item>`; throws when a part could not be read back from a result.
 */
export function surfaceAddress(plugin: string, surface: string, item: string): string {
  if (!PART.test(plugin) || !PART.test(surface) || !ITEM.test(item)) throw new Error("Not a valid surface address part.");
  return `#/s/${plugin}/${surface}/${item}`;
}

/**
 * A tool's result text that also opens an item in the chat: the text, then the sentence the chat looks for.
 *
 * @example
 * ```ts
 * run: async ({ title }) => surfaceResult(`Made the note "${title}".`, "my-plugin", "note", id)
 * ```
 *
 * @param text - What the tool tells the model.
 * @param plugin - The plugin's id.
 * @param surface - The surface's id.
 * @param item - The item's id.
 * @returns The text with "The user sees it at <address>." added.
 */
export function surfaceResult(text: string, plugin: string, surface: string, item: string): string {
  return `${text.trimEnd()}\nThe user sees it at ${surfaceAddress(plugin, surface, item)}.`;
}
