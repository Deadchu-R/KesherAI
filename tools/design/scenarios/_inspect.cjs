const fs = require('fs');
const j = JSON.parse(fs.readFileSync('tools/design/scenarios/agent-overlay-bar.json', 'utf8'));
let bad = 0;
const ids = new Set();
for (const b of j.boards) {
  if (ids.has(b.id)) { console.log('DUP ID:', b.id); bad++; }
  ids.add(b.id);
  const he = b.title || '', en = b.titleEn || '';
  if (he.length > 160) { console.log('HE>160:', b.id, he.length); bad++; }
  if (en.length > 160) { console.log('EN>160:', b.id, en.length); bad++; }
  if (!he.trim() || !en.trim()) { console.log('MISSING TITLE LANG:', b.id); bad++; }
  if (!b.route) { console.log('NO ROUTE:', b.id); bad++; }
  const vp = b.viewports || [];
  if (!vp.includes('phone') || !vp.includes('desktop')) { console.log('VIEWPORTS:', b.id, JSON.stringify(vp)); bad++; }
  const hasBar = (b.mocks || []).some(m => String(m.url).includes('appearance'));
  if (b.id !== 'AgentOverlayBarOffDefault' && b.id !== 'AgentOverlayBarLoading' && b.id !== 'AgentOverlayBarError' && !hasBar) { console.log('NO agentBar mock:', b.id); bad++; }
}
console.log('boards:', j.boards.length, 'problems:', bad);
console.log('ids:', [...ids].join(', '));
