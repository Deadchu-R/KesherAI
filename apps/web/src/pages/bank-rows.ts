import type { BankItem } from "./BankPage";

/**
 * Filters the full media bank and applies its chosen sort order before rendering a batch.
 *
 * @param items - All files in the bank.
 * @param query - Search text for the name, prompt or chat title.
 * @param kind - File kind, or an empty string for all kinds.
 * @param age - Minimum age in days, or zero for any age.
 * @param order - Newest first (server order) or largest first.
 */
export function filterBankRows(items: readonly BankItem[], query: string, kind: BankItem["kind"] | "", age: number, order: "new" | "big"): BankItem[] {
  const words = query.trim().toLowerCase();
  const before = age ? Date.now() - age * 86_400_000 : Infinity;
  const list = items.filter((i) => (!kind || i.kind === kind) && (!age || Date.parse(i.createdAt) < before) && (!words || `${i.name} ${i.prompt ?? ""} ${i.chat?.title ?? ""}`.toLowerCase().includes(words)));
  return order === "big" ? list.sort((a, b) => b.size - a.size) : list;
}

/**
 * Groups adjacent rendered cards while keeping their order and group identity.
 *
 * @param rows - Cards in the current batch window.
 * @param groupOf - Day label or duplicate group for a card.
 */
export function groupBankRows<T, G>(rows: readonly T[], groupOf: (row: T) => G): Array<[G, T[]]> {
  const groups: Array<[G, T[]]> = [];
  for (const row of rows) {
    const group = groupOf(row);
    const last = groups.at(-1);
    if (last && last[0] === group) last[1].push(row);
    else groups.push([group, [row]]);
  }
  return groups;
}
