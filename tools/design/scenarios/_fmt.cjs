const fs = require('fs');
const src = fs.readFileSync('tools/design/scenarios/agent-overlay-bar.json', 'utf8');
const j = JSON.parse(src); // throws if invalid
const out = JSON.stringify(j, null, 2) + '\n';
if (out !== src) {
  fs.writeFileSync('tools/design/scenarios/agent-overlay-bar.json', out);
  console.log('normalized, bytes:', src.length, '->', out.length);
} else {
  console.log('already normalized, bytes:', src.length);
}
