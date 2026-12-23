/** The plain text one snapshot may hold (to fit the sealed size limit). */
export const HUB_TIME_CHARS = 10_000;
const tenth = (n) => Math.round(n * 10) / 10;
/** Equal items next to each other become one entry; with `all`, equal items anywhere (the order then matters less). */
function group(items, all) {
    const out = [];
    const seen = new Map();
    let last = "";
    for (const i of items) {
        const g = [i.category, i.provider, tenth(i.minutes), tenth(i.minutes90 ?? i.minutes), (i.running ? 1 : 0) + (i.noTask ? 2 : 0), 1, i.id.slice(0, 24)];
        const key = g.slice(0, 5).join("|");
        const same = all ? seen.get(key) : key === last ? out.at(-1) : undefined;
        if (same)
            same[5]++;
        else {
            out.push(g);
            seen.set(key, g);
        }
        last = key;
    }
    return out;
}
/**
 * The snapshot to send; over {@link HUB_TIME_CHARS} it groups the items harder, then leaves the planner data out.
 *
 * @param rollup - Every category's time.
 * @param plan - What a deadline is planned from.
 */
export function packTimeLeft(rollup, plan) {
    if (plan) {
        const { items, ...rest } = plan;
        for (const all of [false, true]) {
            const snap = { rollup, plan: { ...rest, groups: group(items, all) } };
            if (JSON.stringify(snap).length <= HUB_TIME_CHARS)
                return snap;
        }
    }
    return { rollup };
}
/** The planner's data back from a snapshot. */
export function unpackPlan(p) {
    const { groups, ...rest } = p;
    const items = groups.flatMap(([category, provider, minutes, minutes90, flags, count, id], n) => Array.from({ length: Math.min(count, 2000) }, (_, k) => ({ id: count === 1 ? id : `${n}.${k}`, category, provider, minutes, minutes90, ...(flags & 1 ? { running: true } : {}), ...(flags & 2 ? { noTask: true } : {}) })));
    return { ...rest, items };
}
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const isRow = (x) => isObj(x) && typeof x.category === "string" && isObj(x.items) && ["estMinutes", "highMinutes", "tasks", "taskMinutes", "itemMinutes", "waiting", "variance", "p90Sum", "open"].every((k) => typeof x[k] === "number");
/** A received snapshot with the shape the page draws, or null. */
export function cleanTimeLeft(rollup, plan) {
    if (!isObj(rollup) || !Array.isArray(rollup.categories) || !rollup.categories.every(isRow) || !isRow(rollup.total))
        return null;
    const ok = isObj(plan) && isObj(plan.lanes) && Array.isArray(plan.groups) && plan.groups.every((g) => Array.isArray(g) && typeof g[0] === "string" && typeof g[1] === "string" && typeof g[2] === "number" && typeof g[5] === "number");
    return { rollup: rollup, ...(ok ? { plan: plan } : {}) };
}
