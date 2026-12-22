import json, sys
sys.stdout.reconfigure(encoding='utf-8')
d = json.load(open('tools/design/scenarios/companion-page.json', encoding='utf-8'))
print('group', d.get('group'))
print('now', d.get('now'))
for b in d.get('boards', []):
    print('BOARD', b.get('id'), '|', b.get('title'), '|', b.get('status'), '|', b.get('width'), '|', b.get('height'))
    print('  keys:', list(b.keys()))
    print('  html len:', len(b.get('html', '')))
    print('  css len:', len(b.get('css', '')))
    print('  js len:', len(b.get('js', '')))
