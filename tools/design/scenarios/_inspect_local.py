import json, re

p = 'tools/design/scenarios/disk-win-tools.json'
src = open(p, encoding='utf-8').read()
d = json.loads(src)  # validates + shows file is complete to the last brace
lines = []
boards = d['boards']
lines.append('boards: %d' % len(boards))
# 1. chat viewport on every board
for i, b in enumerate(boards):
    vp = b.get('viewports', [])
    lines.append('board %d %s viewports=%s locale=%s' % (i, b['id'], vp, b.get('locale')))
# 2. title limits: he <= 129, en <= 147
for b in boards:
    he, en = b.get('title', ''), b.get('titleEn', '')
    flag = 'OK'
    if len(he) > 129 or len(en) > 147:
        flag = 'OVER LIMIT'
    lines.append('%s he=%d en=%d %s' % (b['id'], len(he), len(en), flag))
# 3. routes used
routes = sorted({b.get('route', '') for b in boards})
lines.append('routes: %s' % routes)
locales = sorted({b.get('locale', '') for b in boards})
lines.append('locales: %s' % locales)
# 4. last chars of file (truncation check)
lines.append('file ends with: %r' % src[-40:])
# 5. step selectors vs code classes
code = open('apps/web/src/DiskWinTools.tsx', encoding='utf-8').read()
sels = set()
for b in boards:
    for st in b.get('steps', []):
        for k in ('wait', 'click', 'top', 'fill'):
            if isinstance(st.get(k), str):
                sels.add(st[k])
lines.append('selectors used:')
for s in sorted(sels):
    cls = re.findall(r'\.([A-Za-z0-9_-]+)', s)
    found = {c: (c in code) for c in cls}
    lines.append('  %s -> %s' % (s, found))
open('tools/design/scenarios/_out.txt', 'w', encoding='utf-8').write('\n'.join(lines))
print('WROTE', len(lines))
