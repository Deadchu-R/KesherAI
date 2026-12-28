/**
 * A time zone as a table of offset changes, for golden cases that depend on local time: the generator sets `TZ`, records
 * the table, and `cargo test` answers offsets from it on any computer.
 */

/**
 * Sets the process's time zone and returns its offsets from 1995 to 2040.
 *
 * @param {string} name - An IANA time zone.
 * @returns {Array<[number, number]>} `[from (ms), minutes to add to UTC]`, in order.
 */
export function useZone(name) {
  process.env.TZ = name;
  const offset = (t) => 0 - new Date(t).getTimezoneOffset();
  const from = Date.UTC(1995, 0, 1);
  const table = [[from, offset(from)]];
  for (let t = from; t < Date.UTC(2040, 0, 1); t += 900_000) {
    const now = offset(t);
    if (now !== table[table.length - 1][1]) table.push([t, now]);
  }
  return table;
}
