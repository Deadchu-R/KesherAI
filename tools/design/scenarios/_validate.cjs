const { execFileSync } = require('child_process');
const fs = require('fs');
const src = `
import * as m from './packages/core/src/design-scenarios.ts';
import { readFileSync } from 'fs';
const j = JSON.parse(readFileSync('tools/design/scenarios/lead-surface.json','utf8'));
console.log('exports:', Object.keys(m).join(','));
const name = Object.keys(m).find(k => /scenario/i.test(k) && m[k] && m[k].safeParse);
if (!name) { console.log('no scenario schema export found'); process.exit(0); }
const r = m[name].safeParse(j);
if (!r.success) { for (const e of r.error.issues.slice(0, 12)) console.log('ERR', e.path.join('.'), e.message); process.exit(1); }
console.log('SCHEMA OK, boards:', r.data.boards.length);
for (const b of r.data.boards) console.log(b.id, 'he', b.title.length, 'en', (b.titleEn || '').length, JSON.stringify(b.viewports), b.locale, b.replaces || '');
`;
fs.writeFileSync('tools/design/scenarios/_validate.mts', src);
try {
  const out = execFileSync('node', ['--conditions=source', '--import', 'tsx', 'tools/design/scenarios/_validate.mts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  console.log(out);
} catch (e) {
  console.log((e.stdout || '') + (e.stderr || ''));
  process.exit(1);
} finally {
  fs.unlinkSync('tools/design/scenarios/_validate.mts');
}
