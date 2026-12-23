import json
d = json.load(open('tools/design/scenarios/cache-chip.json', encoding='utf-8'))
print('TOP:', list(d.keys()))
for k, v in d.items():
    if k != 'boards':
        print(k, type(v).__name__, ascii(v)[:200])
print('NBOARDS', len(d['boards']))
b = d['boards'][0]
print('BOARD KEYS:', list(b.keys()))
for k, v in b.items():
    if k != 'html':
        print(k, '=', ascii(v)[:300])
print('HTMLLEN', len(b.get('html', '')))
print('HTML HEAD:', ascii(b.get('html', '')[:800]))
