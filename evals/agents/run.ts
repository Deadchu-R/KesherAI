/**
 * The engine agents' reliability harness (packages/core/src/engine-agent-evals.ts): runs the jobs in this folder on one
 * model against a fake engine and prints PASS / FAIL per job with the retries. From the repo root:
 *   node --conditions=source --import tsx evals/agents/run.ts --model <model id> [--base http://127.0.0.1:8080/v1] [--agent level]
 */
import { evalsMain } from "../../packages/core/src/engine-agent-evals.js";

process.exitCode = await evalsMain(process.argv.slice(2));
