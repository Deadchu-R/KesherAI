const fs=require('fs');
const css=JSON.parse(fs.readFileSync('tools/design/scenarios/phone-redesign.json','utf8')).boards[4].mocks[0].body.match(/<style>([\s\S]*?)<\/style>/)[1];
const extra=`
.wrap{display:grid;grid-template-columns:300px minmax(0,1fr);gap:20px;padding:20px 24px;align-items:start}
.old{opacity:.7;border:1px dashed #38383d;border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:6px}
.old .tag{align-self:flex-start}
.old .ln{background:#1f1f22;border-radius:8px;padding:8px 10px;font-size:12px;color:#94949c}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
.mem{height:8px;border-radius:4px;background:#29292d;overflow:hidden}.mem i{display:block;height:100%;background:#98a3ff}
.card .btn{min-height:40px;padding:0 12px}
@media (max-width:600px){.wrap{grid-template-columns:1fr;padding:12px}.cols{grid-template-columns:1fr}}`;
const T={he:{
 dir:'rtl',lang:'he',side:['צ׳אט','קוד','מודלים','לימודים','הגדרות'],
 old:'היום',oldLn:['טאב: מותקנים | להורדה | מומלצים','רשימה אחת ארוכה של כל המודלים','כפתורי טעינה והסרה בכל שורה','מקום פנוי וזיכרון בתחתית המסך'],
 title:'מודלים',free:'פנוי',kinds:['צ׳אט','קוד','תמונות','וידאו','מוזיקה','קול','ענן'],
 loadedH:'טעון עכשיו',memU:'זיכרון בשימוש',instH:'מותקנים',recH:'מומלצים למחשב הזה',
 unload:'פרוק',load:'טען',del:'מחק',move:'העבר לכונן…',dl:'הורד',cancel:'בטל',
 loaded:'✓ טעון',inst:'מותקן',gpu:'כרטיס מסך',ram:'זיכרון מערכת',
 recM:['מהיר ועברית טובה','מתאים לכרטיס המסך שלך'],drive:'כונן D:',downloading:'יורד 46%'},
en:{
 dir:'ltr',lang:'en',side:['Chat','Code','Models','Study','Settings'],
 old:'Today',oldLn:['Tabs: installed | to download | recommended','One long list of every model','Load and remove buttons on each row','Free space and memory at the bottom'],
 title:'Models',free:'free',kinds:['Chat','Code','Pictures','Video','Music','Voice','Online'],
 loadedH:'Loaded now',memU:'memory used',instH:'Installed',recH:'Recommended for this computer',
 unload:'Unload',load:'Load',del:'Delete',move:'Move to drive…',dl:'Download',cancel:'Cancel',
 loaded:'✓ Loaded',inst:'Installed',gpu:'GPU',ram:'System memory',
 recM:['Fast, good Hebrew','Fits your graphics card'],drive:'Drive D:',downloading:'Downloading 46%'}};
function html(l){const t=T[l];
 const side=t.side.map((s,i)=>`<span class="${i==2?'on':''}">${s}</span>`).join('');
 const seg=t.kinds.map((k,i)=>`<span class="${i==0?'on':''}">${k}</span>`).join('');
 const old=`<div class="old"><span class="pill warn tag">${t.old}</span>`+t.oldLn.map(x=>`<div class="ln">${x}</div>`).join('')+`</div>`;
 const L=(s)=>`<span class="ltr">${s}</span>`;
 const inst=(n,sz,on)=>`<div class="card ${on?'stripe good':''}"><div class="row"><b class="grow">${L(n)}</b><span class="pill ${on?'good':''}">${on?t.loaded:t.inst}</span></div><span class="m">${L(sz)} · ${t.drive}</span><div class="row acts">${on?`<span class="btn">${t.unload}</span>`:`<span class="btn p">${t.load}</span>`}<span class="btn">${t.move}</span><span class="btn d">${t.del}</span></div></div>`;
 const rec=(n,sz,m,dl)=>`<div class="card"><div class="row"><b class="grow">${L(n)}</b><span class="m">${L(sz)}</span></div><span class="m">${m}</span><div class="row acts">${dl?`<span class="pill run">${t.downloading}</span><span class="btn">${t.cancel}</span>`:`<span class="btn">${t.dl} · ${L(sz)}</span>`}</div></div>`;
 return `<!DOCTYPE html><html lang="${t.lang}" dir="${t.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}${extra}</style></head><body><div class="bd"><div class="app"><div class="side"><b>KesherAI</b>${side}</div><div class="wrap" style="flex:1;min-width:0">${old}<div class="col" style="min-width:0">
<div class="row"><h1 class="grow">${t.title}</h1><span class="pill good">${L('412 GB')} ${t.free}</span></div>
<div class="seg">${seg}</div>
<div class="card stripe"><div class="row"><h2 class="grow">${t.loadedH}</h2><span class="pill">${t.memU}: ${L('9.4 / 16 GB')}</span></div><div class="mem"><i style="width:59%"></i></div><div class="row"><span class="m">${t.gpu} ${L('9.4 / 16 GB')}</span><span class="m">${t.ram} ${L('6.1 / 32 GB')}</span></div></div>
<h3>${t.instH} · 3</h3><div class="cols">${inst('Qwen3 14B','8.6 GB',1)}${inst('Gemma 4 E4B','4.1 GB',0)}</div>${inst('Llama 3.3 8B','4.9 GB',0)}
<h3>${t.recH}</h3><div class="cols">${rec('Qwen3 8B','5.2 GB',t.recM[0],0)}${rec('Gemma 4 12B','7.4 GB',t.recM[1],1)}</div>
</div></div></div></div></body></html>`;}
const mk=(l)=>{const s=l=='en'?'-en':'';const T2=l=='en'?' (אנגלית)':'';
 return {id:'DesktopRedesignModels'+(l=='en'?'En':''),title:'מחשב מחדש: מסך המודלים, סוגים, טעון, מותקן ומומלץ, ישן ליד חדש'+T2,titleEn:'Computer redesign: models screen by kind, old next to new',route:'/design/desktop-redesign-models'+s,hub:{},locale:l,height:900,steps:[{wait:'.bd'}],mocks:[{url:'**/design/desktop-redesign-models'+s,contentType:'text/html; charset=utf-8',body:html(l)}],viewports:['desktop','phone']};};
const out={group:'מחשב · Desktop',target:'hub',now:'2026-12-25T09:00:00Z',boards:[mk('he'),mk('en')]};
fs.writeFileSync('tools/design/scenarios/desktop-redesign-models.json',JSON.stringify(out,null,1)+'\n');
console.log(out.boards.map(b=>b.title.length));
