'use strict';
// The page the TV serves to the paired phone. Names from the TV are only ever written as text.
const WORDS = {
  en: {
    code: 'Code shown on the TV', connect: 'Connect', apps: 'Apps', channels: 'Channels', film: 'Film',
    filmName: 'Film name (or an IMDb id such as tt0133093 for Stremio)', stremio: 'Open in Stremio',
    youtube: 'Search in YouTube', tvSearch: 'Search on the TV', unpair: 'Disconnect this phone', filter: 'Filter',
    loading: 'Loading…', sent: 'Sent to the TV', none: 'Nothing to show.',
    noChannels: 'The TV has no channels in Android’s channel list that this app may see. A tuner or IPTV app may keep its list to itself.',
    canAll: 'The TV can open things even while another app is on screen.',
    canFront: 'Android blocks opening while another app is on screen. Open Kesher TV on the TV first, or allow it there.',
    offline: 'The TV does not answer. Check that it is on and on the same network.',
    wrong_code: 'Wrong code.', locked: 'Too many tries. Wait half a minute and use the new code on the TV.',
    closed: 'A phone is already connected. On the TV press “Disconnect phone”.',
    not_paired: 'This phone is not connected. Scan the code on the TV.',
    bad_film: 'Write a film name.', background_blocked: 'Android blocked it: Kesher TV is not on the TV screen. Open it with the remote, or allow opening there.',
    no_channel_permission: 'No permission to read channels. On the TV press “Allow channel list”.',
    app_missing: 'No app on the TV can open this (is it installed?).', no_player: 'No app on the TV plays this channel.',
    unknown_item: 'Not in the TV’s list any more.', android_refused: 'Android refused:', failed: 'The TV refused the request.',
  },
  he: {
    code: 'הקוד שמוצג בטלוויזיה', connect: 'חבר', apps: 'אפליקציות', channels: 'ערוצים', film: 'סרט',
    filmName: 'שם הסרט (או מזהה IMDb כמו tt0133093 ל-Stremio)', stremio: 'פתח ב-Stremio',
    youtube: 'חפש ב-YouTube', tvSearch: 'חפש בטלוויזיה', unpair: 'נתק את הטלפון הזה', filter: 'סינון',
    loading: 'טוען…', sent: 'נשלח לטלוויזיה', none: 'אין מה להציג.',
    noChannels: 'ברשימת הערוצים של אנדרואיד אין ערוצים שהאפליקציה רשאית לראות. ייתכן שאפליקציית הטיונר או ה-IPTV שומרת את הרשימה לעצמה.',
    canAll: 'הטלוויזיה יכולה לפתוח גם כשאפליקציה אחרת על המסך.',
    canFront: 'אנדרואיד חוסם פתיחה כשאפליקציה אחרת על המסך. פתחו קודם את Kesher TV בטלוויזיה, או אפשרו זאת שם.',
    offline: 'הטלוויזיה לא עונה. בדקו שהיא דולקת ובאותה רשת.',
    wrong_code: 'קוד שגוי.', locked: 'יותר מדי ניסיונות. המתינו חצי דקה והשתמשו בקוד החדש שבטלוויזיה.',
    closed: 'כבר מחובר טלפון. בטלוויזיה לחצו „נתק טלפון”.',
    not_paired: 'הטלפון הזה לא מחובר. סרקו את הקוד שבטלוויזיה.',
    bad_film: 'כתבו שם של סרט.', background_blocked: 'אנדרואיד חסם: Kesher TV לא על מסך הטלוויזיה. פתחו אותה בשלט, או אפשרו שם פתיחה.',
    no_channel_permission: 'אין הרשאה לקרוא ערוצים. בטלוויזיה לחצו „אפשר רשימת ערוצים”.',
    app_missing: 'אין בטלוויזיה אפליקציה שפותחת את זה (האם היא מותקנת?).', no_player: 'אין בטלוויזיה אפליקציה שמנגנת את הערוץ הזה.',
    unknown_item: 'כבר לא ברשימה של הטלוויזיה.', android_refused: 'אנדרואיד סירב:', failed: 'הטלוויזיה סירבה לבקשה.',
  },
};
const $ = (id) => document.getElementById(id);
let lang = localStorage.getItem('lang') || (/^(he|iw)/.test(navigator.language) ? 'he' : 'en');
let token = localStorage.getItem('token') || '';
let tab = 'apps';
let items = [];
let statusKey = '';
let background = true;

const t = (key) => WORDS[lang][key] || WORDS[lang].failed;

function say(key, detail) {
  statusKey = key;
  $('status').textContent = key ? t(key) + (detail ? ' ' + detail : '') : '';
}

function words() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  $('lang').textContent = lang === 'he' ? 'English' : 'עברית';
  $('filter').placeholder = t('filter');
  $('filter').setAttribute('aria-label', t('filter'));
  $('access').textContent = t(background ? 'canAll' : 'canFront');
  say(statusKey);
}

async function call(method, path, fields) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: token ? { authorization: 'Bearer ' + token } : {},
      body: fields ? new URLSearchParams(fields) : method === 'POST' ? new URLSearchParams() : undefined,
    });
  } catch {
    say('offline');
    return null;
  }
  const data = await res.json().catch(() => ({ ok: false, error: 'failed' }));
  if (data.ok) return data;
  if (data.error === 'not_paired') forget();
  say(data.error, data.detail);
  return null;
}

function forget() {
  token = '';
  localStorage.removeItem('token');
  show();
}

function show() {
  $('pair').hidden = !!token;
  $('main').hidden = !token;
}

function draw() {
  const filter = $('filter').value.trim().toLowerCase();
  $('list').replaceChildren(...items.filter((i) => i.label.toLowerCase().includes(filter)).map((item) => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dir = 'auto';
    button.textContent = item.label;
    button.onclick = () => send(item.path, item.fields);
    row.append(button);
    return row;
  }));
}

async function send(path, fields) {
  say('loading');
  if (await call('POST', path, fields)) say('sent');
}

async function open(name) {
  tab = name;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-current', String(b.dataset.tab === name));
  $('film').hidden = name !== 'film';
  $('filter').hidden = name === 'film';
  items = [];
  draw();
  if (name === 'film') return say('');
  say('loading');
  const data = await call('GET', '/api/' + name);
  if (!data || tab !== name) return;
  items = name === 'apps'
    ? data.apps.map((a) => ({ label: a.name, path: '/api/open-app', fields: { id: a.id } }))
    : data.channels.map((c) => ({ label: (c.number + ' ' + c.name).trim(), path: '/api/open-channel', fields: { id: c.id } }));
  draw();
  say(items.length ? '' : name === 'channels' ? 'noChannels' : 'none');
}

async function start() {
  show();
  if (!token) return;
  const state = await call('GET', '/api/state');
  if (!state) return;
  background = state.background;
  words();
  open(tab);
}

async function pair(code) {
  const data = await call('POST', '/pair', { code });
  if (!data) {
    // An old link on a phone that is still connected keeps working.
    if (token) start();
    return;
  }
  token = data.token;
  localStorage.setItem('token', token);
  say('');
  start();
}

$('lang').onclick = () => {
  lang = lang === 'he' ? 'en' : 'he';
  localStorage.setItem('lang', lang);
  words();
};
$('pair').onsubmit = (event) => {
  event.preventDefault();
  pair($('code').value);
};
$('film').onsubmit = (event) => event.preventDefault();
for (const b of document.querySelectorAll('nav button')) b.onclick = () => open(b.dataset.tab);
for (const b of document.querySelectorAll('[data-film]')) {
  b.onclick = () => send('/api/film', { target: b.dataset.film, q: $('q').value });
}
$('filter').oninput = draw;
$('unpair').onclick = async () => {
  if (await call('POST', '/api/unpair')) forget();
};

// The QR code carries the one-time code after "#"; take it out of the address bar and history at once.
function fromLink() {
  const code = location.hash.slice(1);
  if (!code) return false;
  history.replaceState(null, '', '/');
  pair(code);
  return true;
}
window.onhashchange = () => fromLink();
words();
if (!fromLink()) start();
else show();
