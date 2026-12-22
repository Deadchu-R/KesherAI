import json, sys
sys.stdout.reconfigure(encoding='utf-8')
d = json.load(open('tools/design/scenarios/companion-page.json', encoding='utf-8'))
print(json.dumps(d['boards'][0], ensure_ascii=False, indent=1)[:6000])
print('---SECOND---')
print(json.dumps(d['boards'][1], ensure_ascii=False, indent=1)[:6000])
