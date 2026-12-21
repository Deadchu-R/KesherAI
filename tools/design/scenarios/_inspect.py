import json, sys
sys.stdout.reconfigure(encoding='utf-8')
d = json.load(open('tools/design/scenarios/control-approval.json', encoding='utf-8'))
print('group:', d['group'], 'now:', d['now'], 'mocks:', len(d['mocks']), 'boards:', len(d['boards']))
for b in d['boards']:
    print('---', b['id'], '|', b['locale'], '|', b.get('viewports'), '| route:', b.get('route'), '| height:', b.get('height'))
    print('  title:', b.get('title'))
    print('  titleEn:', b.get('titleEn'))
    print('  keys:', sorted(b.keys()))
    print('  mocks:', len(b.get('mocks', [])))
    for m in b.get('mocks', [])[:6]:
        print('   ', m.get('url'), '->', str(m.get('json'))[:120])
