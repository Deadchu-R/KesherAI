---
paths:
  - "**/*.ts"
  - "**/*.tsx"
---
# TypeScript rules

- Every public function gets a TSDoc comment (what it does, its parameters).
- Tests are `node:test` + `node:assert/strict` in `*.test.ts` next to the code (not vitest).
