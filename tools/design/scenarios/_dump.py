import json
parts = []
parts.append('=== NextEdit.tsx ===')
parts.append(open('apps/web/src/ide/NextEdit.tsx', encoding='utf-8').read())
css = open('apps/web/src/styles.css', encoding='utf-8').read()
i = css.find('.next-edit')
parts.append('=== CSS from .next-edit ===')
parts.append(css[i:i + 4500] if i >= 0 else 'NOT FOUND')
d = json.load(open('tools/design/scenarios/next-edit-sheet-phone.json', encoding='utf-8'))
parts.append('=== next-edit-sheet-phone.json structure ===')
parts.append('GROUP=' + repr(d.get('group')) + ' TARGET=' + repr(d.get('target')))
for j, m in enumerate(d['mocks']):
    parts.append('MOCK %d url=%r method=%r keys=%r' % (j, m.get('url'), m.get('method'), list(m.keys())))
    parts.append('--- mock %d body ---' % j)
    parts.append(m.get('body', '')[:6000])
parts.append('BOARDS')
for b in d['boards']:
    parts.append(repr(b))
open('tools/design/scenarios/_dump.txt', 'w', encoding='utf-8').write('\n'.join(parts))
print('ok')
