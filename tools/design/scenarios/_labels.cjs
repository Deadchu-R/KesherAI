const fs = require('fs');
const s = fs.readFileSync('apps/web/src/i18n-he.ts', 'utf8');
for (const ln of s.split('\n')) {
  const m = ln.match(/^\s*([A-Za-z]+):\s*"([^"]*)"/);
  if (m && /Nav|nav|images|models|downloads|settings|health|companion|logs|remote|updates/.test(m[1])) {
    console.log(m[1], '=', m[2]);
  }
}
