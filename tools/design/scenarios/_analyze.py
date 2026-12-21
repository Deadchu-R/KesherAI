import json, pathlib
d = json.load(open('tools/design/scenarios/task-inbox-section.json', encoding='utf-8'))
out = []
out.append('keys: ' + str(list(d.keys())))
out.append('group: ' + str(d.get('group')))
out.append('now: ' + str(d.get('now')))
out.append('mocks: ' + str(len(d.get('mocks', []))))
for b in d.get('boards', []):
    out.append('---')
    for k in ('id', 'title', 'titleEn', 'route', 'viewports', 'locale', 'height', 'steps', 'mocks'):
        if k in b:
            out.append(k + ': ' + json.dumps(b[k], ensure_ascii=False))
pathlib.Path('tools/design/scenarios/_boards_summary.txt').write_text('\n'.join(out), encoding='utf-8')
print('done')
