// Touch axis buttons of the 3D editor as pure logic (no three.js, no DOM): which axis the gizmo is locked to.
// A phone has no X / Y / Z keys, so three big buttons set the lock; a second tap on the same one frees it again.
// editor.js draws the buttons and hides the gizmo's other axes; the tests (packages/core/src/axis-lock.test.ts) run this file.

export const AXES = ["x", "y", "z"];

/** The lock after a tap on `axis`: that axis, or null (free) when it was already the lock or the tap is not an axis. */
export const tapAxis = (lock, axis) => (AXES.includes(axis) && axis !== lock ? axis : null);

/** Which gizmo axes show for a lock: all three when free, only the locked one otherwise. */
export const axisFlags = (lock) => ({ x: !lock || lock === "x", y: !lock || lock === "y", z: !lock || lock === "z" });

/** The lock a keyboard key sets (x / y / z, any case), or undefined for any other key. */
export const lockFromKey = (key) => { const k = String(key ?? "").toLowerCase(); return AXES.includes(k) ? k : undefined; };
