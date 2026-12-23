import json
d = json.load(open('tools/design/scenarios/agent-overlay.json', encoding='utf-8'))
print('TOP:', list(d.keys()))
for k, v in d.items():
    if k != 'boards':
        print(k, '=', ascii(v)[:300])
print('NBOARDS', len(d['boards']))
b = d['boards'][0]
print('BOARD KEYS:', list(b.keys()))
for k, v in b.items():
    if k != 'html':
        print(k, '=', ascii(v)[:500])
print('HTMLLEN', len(b.get('html', '')))
print('HTML HEAD:', ascii(b.get('html', '')[:1500]))
