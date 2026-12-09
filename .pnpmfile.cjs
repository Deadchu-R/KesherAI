/* global module */
/**
 * ts-fsrs 6 declares `engines.node >= 24`. It is an optional dependency now (installed when the user downloads the
 * study tool), and pnpm skips an optional package whose engines do not fit the Node running the install, so CI on Node
 * 22 lost it (typecheck: "Cannot find module 'ts-fsrs'"). It runs fine on Node 22 (the study tests passed), so the
 * engines field is dropped here.
 */
function readPackage(pkg) {
  if (pkg.name === "ts-fsrs" && pkg.engines) delete pkg.engines;
  return pkg;
}
module.exports = { hooks: { readPackage } };
