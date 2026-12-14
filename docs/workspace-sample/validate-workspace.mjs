#!/usr/bin/env node
/* global process, console */
// Validates a folder-stage workspace: CONTEXT.md contracts, one-way flow, no cycles.
// Usage: node docs/workspace-sample/validate-workspace.mjs <workspace-root>

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve, sep } from 'node:path';

const root = resolve(process.argv[2] || '.');

function parseContext(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const sections = { inputs: [], process: '', outputs: [], refs: [] };
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(inputs|process|outputs|refs)\s*$/i);
    if (heading) {
      current = heading[1].toLowerCase();
      continue;
    }
    if (!current) continue;
    if (current === 'process') {
      if (line.trim()) sections.process = line.trim();
      continue;
    }
    const item = line.match(/^\s*-\s+(.+)$/);
    if (item) sections[current].push(item[1].trim());
  }
  return sections;
}

function stageIndex(folderName) {
  const match = folderName.match(/^(\d+)[-_]/);
  return match ? parseInt(match[1], 10) : NaN;
}

function isInsideOrEqual(child, parent) {
  const rel = relative(parent, child);
  if (rel === '') return true;
  if (rel.startsWith('..')) return false;
  const abs = resolve(parent, rel);
  return abs === parent || abs.startsWith(parent + sep);
}

const entries = readdirSync(root)
  .map((name) => ({ name, full: join(root, name) }))
  .filter((e) => {
    try {
      return statSync(e.full).isDirectory() && !isNaN(stageIndex(e.name));
    } catch {
      return false;
    }
  })
  .sort((a, b) => stageIndex(a.name) - stageIndex(b.name));

if (entries.length === 0) {
  console.error(`No numbered stage folders found under ${root}`);
  process.exit(1);
}

const errors = [];
const stageOutputs = new Map();

for (const entry of entries) {
  const ctxPath = join(entry.full, 'CONTEXT.md');
  let ctx;
  try {
    ctx = parseContext(ctxPath);
  } catch (err) {
    errors.push(`${entry.name}: missing or unreadable CONTEXT.md (${err.message})`);
    continue;
  }

  if (!ctx.process) errors.push(`${entry.name}/CONTEXT.md: empty ## process section`);
  if (ctx.inputs.length === 0) errors.push(`${entry.name}/CONTEXT.md: no inputs declared`);
  if (ctx.outputs.length === 0) errors.push(`${entry.name}/CONTEXT.md: no outputs declared`);

  const idx = stageIndex(entry.name);
  const absStage = resolve(entry.full);

  for (const inp of ctx.inputs) {
    const absInp = normalize(resolve(absStage, inp));
    const relToRoot = relative(root, absInp);
    if (relToRoot.startsWith('..')) {
      errors.push(`${entry.name}: input "${inp}" escapes workspace root`);
      continue;
    }
    const owningStage = entries.find((s) => isInsideOrEqual(absInp, resolve(s.full)));
    if (!owningStage) {
      if (!isInsideOrEqual(absInp, absStage)) {
        errors.push(`${entry.name}: input "${inp}" does not belong to any known stage`);
      }
      continue;
    }
    const ownerIdx = stageIndex(owningStage.name);
    if (ownerIdx > idx) {
      errors.push(`${entry.name}: input "${inp}" reads from later stage ${owningStage.name}`);
    }
  }

  const outs = ctx.outputs.map((o) => normalize(resolve(absStage, o)));
  stageOutputs.set(idx, outs);

  for (const out of outs) {
    const relOut = relative(root, out);
    if (relOut.startsWith('..')) {
      errors.push(`${entry.name}: output "${relative(absStage, out)}" escapes workspace root`);
      continue;
    }
    const owningStage = entries.find((s) => isInsideOrEqual(out, resolve(s.full)));
    if (owningStage && stageIndex(owningStage.name) < idx) {
      errors.push(`${entry.name}: output writes into earlier stage ${owningStage.name}`);
    }
  }
}

const edges = new Map();
for (const entry of entries) {
  const idx = stageIndex(entry.name);
  let ctx;
  try {
    ctx = parseContext(join(entry.full, 'CONTEXT.md'));
  } catch {
    continue;
  }
  const deps = new Set();
  for (const inp of ctx.inputs) {
    const absInp = normalize(resolve(entry.full, inp));
    for (const [srcIdx, outs] of stageOutputs.entries()) {
      if (srcIdx === idx) continue;
      if (outs.some((o) => isInsideOrEqual(absInp, dirname(o)) || absInp.startsWith(o + sep) || absInp === o)) {
        deps.add(srcIdx);
      }
    }
  }
  edges.set(idx, deps);
}

function findCycle() {
  const visited = new Set();
  const stack = new Set();
  function dfs(node) {
    if (stack.has(node)) return true;
    if (visited.has(node)) return false;
    visited.add(node);
    stack.add(node);
    for (const dep of edges.get(node) || []) {
      if (dfs(dep)) return true;
    }
    stack.delete(node);
    return false;
  }
  for (const node of edges.keys()) {
    if (dfs(node)) return true;
  }
  return false;
}

if (findCycle()) errors.push('Circular dependency detected across stages');

if (errors.length > 0) {
  console.error('Workspace validation failed:');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(`Workspace OK: ${entries.length} stages validated.`);