/**
 * `@kesher/agent` — the agent behind every KesherAI conversation: a
 * tool-calling loop ({@link AgentSession}), file and terminal tools for
 * code conversations ({@link CODE_TOOLS}), permission modes and the
 * system prompt. Read `session.ts` first.
 *
 * @packageDocumentation
 */
export { AgentSession, lineDelta, type AgentSessionOptions, type SessionCarry, type SessionHooks, type RunFiles, type UndoStore, type RunUndo, type RunUndone, type RunUndoer, type ExternalAgent, type ExternalIO, type ContextView, type ModelTurn, type TeamMember, type GateTurn, gateView, GATE_MAX_STEPS, STOP_GRACE_MS, STOP_LEFT_BEHIND_NOTE, PLAN_NOTE, languageNote } from "./session.js";
export type { DelegatedItem, DelegatedLink, DelegatedStart, TurnDelegate } from "./delegated-turn.js";
export { CODE_TOOLS, ASK_USER_TOOL, askUserSpec, makeDiff, truncate, type AgentTool, type FastSearch, type FastCodeIntel, type GateInfo, type GateResult, type ToolContext, type ToolOutput } from "./tools.js";
export { DEDUPED_MARK, HAIKU_5_5_TOKENS, MASKED_MARK, OBSERVATION_MASK_M, compactProjection, dedupeToolCalls, isHaiku55, maskLine, maskObservations, PRUNED_TASK_LINE, projectProviderHistory, projectionTokens, pruneTaskBoundary, restoreCheckpoint, type Checkpoint, type Compaction, type DedupeResult, type MaskResult, type Projection, type ProjectionOptions, type TaskPruneResult } from "./projection.js";
export { EffortCalibrator, calibratedTurn, effortTurn, verifyTurn, type CalibratedOptions, type EffortTurnOptions, type TurnResult, type Verdict } from "./effort.js";
export { decide, dangerReason, deleteOutside, policyFileAsk, POLICY_REASON, type PermissionVerdict } from "./permissions.js";
export { splitCompound, commandWords, isPolicyPath, policyWriteTarget } from "./command-parse.js";
export { ApprovalNonces, APPROVAL_TTL_MS, SUMMARY_MAX, approvalSummary, classifyCommand, classifyField, classifyFileChange, sensitiveField, type FormField, type NonceResult, type RiskLevel, type RiskVerdict } from "./desktop-risk.js";
export { modelReviewer, parseReview, reviewPrompt, REVIEW_SYSTEM, type Reviewer, type ReviewRequest, type ReviewVerdict } from "./reviewer.js";
export { isNetworkPath, leadsToNetwork } from "./network-path.js";
export { resolveInWorkspace, displayPath, globToRegExp, IGNORED_DIRS } from "./workspace.js";
export { PathRules, loadPathRules, parseRule, RULE_DIRS, type PathRule } from "./path-rules.js";
export { readAcpProjectContext, type AcpProjectContext, type AcpServerOptions, type AcpSkillSummary } from "./acp-server.js";
export { buildSystemPrompt, readProjectGuide, readProjectGuideChecked, splitPrompt, CHAT_CONTEXT_MARK, type PromptOptions } from "./prompt.js";
export * from "./system-tools.js";
export { guardedLookup, pinnedFetch } from "./pinned-fetch.js";
export { assertPublicUrl, fetchPublic, MAX_REDIRECTS, hexMapped, privateAddress, privateHostName, sendPublic, type Lookup, type Send } from "./public-url.js";
export * from "./search-query.js";
export * from "./answer-links.js";
export { checkBackends, lastBackendCheck, searchCooldowns, SearchFailedError, setSearchEngine, setSearchKeys, type BackendCheck, type SearchEngineChoice, type SearchKeys } from "./web-search.js";
export { REQUEST_ACCESS_TOOL, requestAccessSpec } from "./tools.js";
export { resolveForTool } from "./workspace.js";
export { buildExecutableTool } from "./build.js";
export * from "./context.js";
export * from "./debate.js";
export { DEFAULT_TOOL_CAP, TOOL_OUTPUT_TOOL } from "./budget.js";
export { DISTILL_MIN_CHARS, RESTORE_TOOL, distillTotals, type DistillAsk, type DistillTotals } from "./distill.js";

export { optionalImport, setOptionalLoader, type OptionalLoader } from "./optional.js";
export { documentText, formatPages, readDocumentTool, type DocumentText } from "./documents.js";
export { csvRows, docxHtml, openZip, pptxSlides, sheetText, xlsxSheets, type Sheet } from "./office.js";
export { bare, clearCodeIntelCache, codeIntelCacheSize, codeMap, indexProject, listAssets, symbolsOf, symbolsWithLines, type AssetEntry, type Indexed } from "./code-intel.js";
export { AGENT_GIT_IDENTITY, runShell, spawnShell, killTree, trackGroup, OWN_GROUP, sshArgs, sshTarget, type ShellResult, type ShellDetach } from "./shell.js";
export { OUTPUT_FILTER_LEVELS, filterTerminalOutput, isOutputFilterLevel, type FilteredOutput, type OutputFilterLevel } from "./output-filter.js";
export * from "./role-report.js";
export * from "./fanout.js";
