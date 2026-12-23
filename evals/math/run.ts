/**
 * The math harness (packages/core/src/math-evals.ts): asks one model the problems in this folder and prints PASS / FAIL
 * per problem, then correct answers, tokens and seconds. From the repo root:
 *   node --conditions=source --import tsx evals/math/run.ts --model <model id> [--base http://127.0.0.1:8080/v1]
 */
import { mathEvalsMain } from "../../packages/core/src/math-evals.js";

process.exitCode = await mathEvalsMain(process.argv.slice(2));
