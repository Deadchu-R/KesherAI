/**
 * The app's side of the models group (MD-54): the routes whose state is the engine's, which move to kesherd together.
 * Half of them in kesherd would give two engines that do not know of each other.
 *
 * NOT registered in `RUST_FORWARDS`: kesherd mounts no route that loads a model (the model paths, engine arguments and
 * keys wait for a security review, docs/security/md53-models-owner.md), and the app itself still loads models on its
 * own (automatic loads, the side engine, the idle guard) whatever `models.owner` says.
 */
import type { RustForwardGroup, RustForwardRoute } from "../rust-forward.js";

/** A load, a test or a measurement takes minutes. */
const LONG_MS = 15 * 60_000;

const ENGINE: readonly (readonly [RustForwardRoute["method"], string, number?])[] = [
  ["GET", "/api/engines/auto-setup"],
  ["PUT", "/api/engines/auto-setup"],
  ["GET", "/api/engines/beside"],
  ["POST", "/api/engines/beside/load", LONG_MS],
  ["POST", "/api/engines/beside/stop"],
  ["GET", "/api/engines/gpu-check"],
  ["PUT", "/api/engines/gpu-split"],
  ["GET", "/api/engines/gpus"],
  ["PUT", "/api/engines/gpus"],
  ["GET", "/api/engines/llamacpp"],
  ["POST", "/api/engines/llamacpp/install"],
  ["POST", "/api/engines/llamacpp/load", LONG_MS],
  ["PUT", "/api/engines/llamacpp/settings"],
  ["POST", "/api/engines/llamacpp/stop"],
  ["GET", "/api/engines/llamacpp/update"],
  ["POST", "/api/engines/llamacpp/update"],
  ["GET", "/api/engines/load-rules"],
  ["PUT", "/api/engines/load-rules"],
  ["GET", "/api/model-router/router"],
  ["POST", "/api/model-router/router/setup"],
  ["POST", "/api/models/benchmark", LONG_MS],
  ["GET", "/api/models/calibrate"],
  ["POST", "/api/models/calibrate"],
  ["POST", "/api/models/calibrate/stop"],
  ["POST", "/api/models/fit", LONG_MS],
  ["GET", "/api/models/harness"],
  ["POST", "/api/models/harness", LONG_MS],
  ["GET", "/api/models/jobs"],
  ["GET", "/api/models/kinds"],
  ["GET", "/api/models/load-settings"],
  ["PUT", "/api/models/load-settings"],
  ["GET", "/api/models/picks"],
  ["POST", "/api/models/picks/apply"],
  ["GET", "/api/models/recommended"],
  ["POST", "/api/models/setup"],
  ["POST", "/api/models/setup/skip"],
];

/** Their handlers make no checks of their own: the server's hooks are all of them. */
export const modelsForward: RustForwardGroup = {
  id: "models",
  routes: ENGINE.map(([method, url, timeoutMs]) => ({ method, url, allow: "hooks", ...(timeoutMs ? { timeoutMs } : {}) })),
};
