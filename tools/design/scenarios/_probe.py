import json
d = json.load(open('tools/design/scenarios/provider-usage.json', encoding='utf-8'))
out = []
out.append('TOP KEYS: ' + str(list(d.keys())))
out.append('GROUP: ' + str(d.get('group')))
out.append('NOW: ' + str(d.get('now')))
out.append('MOCKS: ' + str(len(d.get('mocks', []))))
for m in d.get('mocks', []):
    out.append('MOCK: ' + json.dumps(m, ensure_ascii=False)[:500])
out.append('BOARDS: ' + str(len(d.get('boards', []))))
for b in d.get('boards', []):
    out.append('BOARD: ' + json.dumps(b, ensure_ascii=False)[:1200])
    out.append('---')
open('tools/design/scenarios/_probe.txt', 'w', encoding='utf-8').write('\n'.join(out))
print('written')
