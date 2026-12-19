# Baseline benchmark (S1)

A signed baseline report of KesherAI's footprint for the Rust-migration research
(#16, "עיצוב מחדש: מעבר הדרגתי של KesherAI ל־Rust"): RAM per process, cold start,
RAG search time and bundle size, measured the same way on macOS and Windows.

## Run it

```
pnpm build:packages            # the cold-start and RAG measurements need the built packages
node docs/benchmark/baseline.mjs
```

Flags: `--runs=N` (cold starts; the median is kept, default 3), `--files=N` (documents in the
RAG base, default 40), `--queries=N` (searches per run, default 5), `--out=FILE` (default
`docs/benchmark/baseline-report.json`; `--out=false` skips the file).

What it measures, all offline (no network, no model downloads):

| Section    | What | How |
|------------|------|-----|
| `coldStart` | time from `node packages/core/dist/main.js` (the same entry the desktop imports the server from) to `GET /api/health` answering; median / min over the runs | fresh data dir per run |
| `ram`       | `serverStartupMiB`: peak working set of the server process during start-up (OS counters: PowerShell on Windows, `ps` on macOS; Node's own RSS elsewhere); `benchmarkProcessMiB`: the benchmark process after a full index + searches | sampled every 250 ms while the server starts |
| `rag`       | `indexMs` for a 40-document base, then `searchMs` median/min/max of real `Knowledge.search()` calls (BM25 prefix search; no embedding model) | synthetic corpus in a temp folder, real `packages/core` `Knowledge` |
| `bundle`    | bytes of `packages/*/dist`, `apps/web/dist`, `apps/desktop/dist` | recursive folder size |

## Signed report

The script writes `docs/benchmark/baseline-report.json` plus `baseline-report.json.sha256`:
the sha256 of the report's JSON bytes without the trailing newline (also printed in the log
line `:: KesherAI baseline report (...) sha256=…`). Verify after a run:

```
node -e "const{createHash}=require('crypto'),f=require('fs');console.log(createHash('sha256').update(f.readFileSync('docs/benchmark/baseline-report.json','utf8').trimEnd()).digest('hex'))"
```

`Get-FileHash` in PowerShell hashes the trailing newline too, so it will not match the file;
the node line above does. A report is "signed" when the checksum matches — CI re-computes it
after upload so a tampered or truncated baseline is caught.

## CI (macOS and Windows)

`.github/**` is outside this task's allowed paths, so the workflow is not in the repo yet;
add it when `.github` changes are allowed. The two jobs, identical apart from the OS name:

```yaml
# .github/workflows/baseline.yml (sketch — add when .github is editable)
name: baseline
on: workflow_dispatch
jobs:
  baseline:
    strategy:
      matrix: { os: [macos-latest, windows-latest] }
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm i -g pnpm && pnpm install --frozen-lockfile
      - run: pnpm build:packages
      - run: node docs/benchmark/baseline.mjs --runs=3
      - name: verify signature
        run: node -e "const{createHash}=require('crypto'),f=require('fs');const a=createHash('sha256').update(f.readFileSync('docs/benchmark/baseline-report.json','utf8').trimEnd()).digest('hex');const b=f.readFileSync('docs/benchmark/baseline-report.json.sha256','utf8').split(' ')[0];if(a!==b){console.error('SIGNATURE MISMATCH');process.exit(1)};console.log('SIGNATURE_OK')"
      - uses: actions/upload-artifact@v4
        with:
          name: baseline-${{ matrix.os }}
          path: |
            docs/benchmark/baseline-report.json
            docs/benchmark/baseline-report.json.sha256
```

The numbers themselves belong in `docs/RESEARCH_LOG.md` next to research item #16, so two
baselines can be diffed over time.