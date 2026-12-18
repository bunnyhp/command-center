/* Command Center UI. Vanilla JS, no dependencies.
 * Every string from the data files (feeds, mail subjects, job titles...) is untrusted: it only ever reaches the page through
 * textContent (the h() helper), and links pass safeUrl(). There is no innerHTML anywhere; tests/test_server.py enforces that. */
(() => {
'use strict';
const WALL = new URLSearchParams(location.search).get('wall') === '1';
const NS = 'http://www.w3.org/2000/svg';
let S = {};              // last good /api/state
let netErr = '';         // last fetch failure, shown as a banner
const cache = new Map(); // card id -> render signature

/* ---------- tiny DOM helpers ---------- */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'style') v.split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) e.style.setProperty(d.slice(0, i).trim(), d.slice(i + 1).trim()); }); // CSSOM, not a style attribute: the CSP forbids inline styles
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
}
function svg(tag, attrs, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  for (const kid of kids.flat()) if (kid) e.append(kid);
  return e;
}
const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);
const link = (text, url, cls) => { const u = safeUrl(url); return u ? h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', class: cls, text }) : h('span', { class: cls, text }); };
const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const pad = (n) => String(n).padStart(2, '0');

function ageS(iso) { const t = Date.parse(iso); return isNaN(t) ? null : Math.max(0, (Date.now() - t) / 1000); }
function ago(iso) {
  const s = ageS(iso); if (s == null) return '';
  if (s < 45) return 'just now'; if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago'; return Math.round(s / 86400) + 'd ago';
}
function dur(s) { s = num(s); const d = Math.floor(s / 86400), hr = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m}m`; }
const big = (n) => num(n).toLocaleString('en-US');

/* ---------- freshness: every card says how old its data is ---------- */
function fresh(keys, maxMin) {
  let worst = null;
  for (const k of keys) {
    const f = S[k];
    if (!f) return { text: 'no data', cls: 'bad' };
    if (f.stale || f.ok === false) return { text: 'stale · ' + (ago(f.updated) || '?'), cls: 'bad', why: f.error };
    const a = ageS(f.updated); if (a != null && (worst == null || a > worst)) worst = a;
  }
  if (worst == null) return { text: '', cls: '' };
  return { text: ago(new Date(Date.now() - worst * 1000).toISOString()), cls: worst > maxMin * 60 ? 'warn' : '' };
}

/* ---------- small visual parts ---------- */
const icon = (n) => svg('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('use', { href: `/static/icons.svg#${n}` }));
const pic = (n, kind) => h('i', { class: `ic k-${kind || 'other'}` }, icon(n)); // a picture on a small tile in the colour of its kind
const appIcon = (name) => window.APP_ICONS[name.toLowerCase().replace(/[^a-z0-9]/g, '')] || 'box';
const lamp = (state) => h('i', { class: 'lamp ' + (state || ''), 'aria-hidden': 'true' }); // a small window: on = lit, half = changing, bad = broken
const empty = (t) => h('p', { class: 'empty', text: t });
const headline = (t, cls) => h('p', { class: 'headline ' + (cls || ''), text: t });
const rows = (kids, cls) => h('ul', { class: 'rows ' + (cls || '') }, kids);
const bar = (pct, cls) => h('i', { class: 'bar ' + (cls || ''), style: `--p:${clamp(num(pct), 0, 100)}%`, 'aria-hidden': 'true' });
const money = (v) => num(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const s1 = (n, one, many) => `${big(n)} ${n === 1 ? one : many || one + 's'}`;
function spark(vals) {
  const v = (vals || []).filter((x) => typeof x === 'number'); if (v.length < 2) return h('span');
  const lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 1;
  const d = v.map((y, i) => `${i ? 'L' : 'M'}${(i / (v.length - 1) * 94 + 1).toFixed(1)},${(22 - (y - lo) / r * 20).toFixed(1)}`).join('');
  return svg('svg', { class: 'spark', viewBox: '0 0 96 24', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('path', { d }));
}
/* A share as a ring with the number inside. */
const ring = (pct, label, cls) => h('div', { class: 'ring-box ' + (cls || '') }, h('div', { class: 'ring-pic' }, svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' },
  svg('circle', { cx: 50, cy: 50, r: 44 }), svg('circle', { cx: 50, cy: 50, r: 44, pathLength: 100, 'stroke-dasharray': `${clamp(num(pct), 0, 100)} 100`, class: 'part' })), h('b', { class: 'num', text: Math.round(num(pct)) + '%' })), label ? h('span', { class: 'sub', text: label }) : null);
/* A number that leads to the page that explains it. */
const tile = (n, kind, figure, label, sub, href, bad) => h(href ? 'a' : 'div', { class: 'tile', href }, pic(n, kind), h('b', { class: 'figure num' + (bad ? ' bad' : ''), text: String(figure) }), h('span', { text: label }), sub ? h('span', { class: 'sub', text: sub }) : null);
const tiles = (...t) => h('div', { class: 'tiles' }, t);

/* ---------- apps: which kind, which machine ---------- */
const KINDS = [['care', 'Run the lab', ['Core', 'Dashboards', 'Monitoring', 'Infrastructure', 'Backup']], ['net', 'Network and safety', ['Network', 'Security']], ['news', 'News and tools', ['Intel']],
  ['life', 'Home, money, documents', ['Home', 'Life', 'Documents', 'Knowledge']], ['ai', 'AI', ['AI']], ['media', 'Films, music, photos', ['Media']], ['other', 'Other', []]];
const kindOf = (s) => (KINDS.find(([, , groups]) => groups.includes(s.group)) || ['other'])[0];
function machineOf(s) { const u = safeUrl(s.url), host = u ? new URL(u).hostname.split('.')[0] : ''; return host === 'laptop' || /\(laptop\)/.test(s.name) ? 'laptop' : host === 'pi' ? 'pi' : 'server'; }
const says = (s) => (s.ok ? `${s.name} answers in ${s.ms} ms` : `${s.name} does not answer (${s.status})`);
const opens = (u) => ({ href: u, target: u && '_blank', rel: u && 'noopener noreferrer' }); // a link to another site
/* A lit window = the app answers, dark with a cross = it is down. On the wall a lowered blind means a slow answer. */
const blind = (ms) => clamp(Math.log10(Math.max(num(ms), 10) / 10) * 28, 0, 64);
const pane = (s) => h('i', { class: 'window' + (s.ok ? '' : ' bad'), style: `--blind:${s.ok && WALL ? blind(s.ms).toFixed(0) : 0}%`, 'aria-hidden': 'true' });

/* The lab as a house: three rooms with a window for each app, and Azure far away with no road between them. */
function house() {
  const all = (S.health || {}).services || [], f = S.infra || {}, node = (f.nodes || [])[0], pi = (S.network || {}).pi, l = S.lab || {}, far = (S.switch || {}).laptop, told = (S._meta || {}).guide; // the guide and its switches are only there at home, not in the demo
  const hint = 'Each lit window is an app that answers. Point at one to see its name, press it to open it', caption = h('p', { class: 'sub caption', text: hint });
  const meter = (label, v, unit) => h('li', {}, h('span', { text: label }), unit ? h('i') : bar(v, v > 90 ? 'bad' : ''), h('b', { class: 'num', text: Math.round(num(v)) + (unit || '%') }));
  const room = (id, n, title, what, guide, meters) => {
    const apps = all.filter((s) => machineOf(s) === id), up = apps.filter((s) => s.ok).length;
    return h('section', { class: 'room r-' + id }, h('header', {}, pic(n, 'life'), h('div', { class: 'grow' }, h('h3', {}, told ? h('a', { href: guide, text: title }) : title), h('p', { class: 'sub', text: what })), h('b', { class: 'num' + (up < apps.length ? ' bad' : ''), text: `${up} of ${apps.length}` })),
      h('div', { class: 'windows' }, apps.map((s) => { const u = safeUrl(s.url), say = () => { caption.textContent = `${says(s)} · ${s.group}`; }; return h(u ? 'a' : 'span', { ...opens(u), 'aria-label': says(s), onmouseenter: say, onfocus: say }, pane(s)); })),
      h('ul', { class: 'meters' }, meters));
  };
  const cloud = (id, label) => { const st = far && far.age < 30 && (far.items[id] || {}).state; /* the laptop asks Azure: when it is silent, nobody knows */ return h('li', {}, lamp(st === 'on' ? 'on' : ''), h('span', { class: 'grow', text: label }), h('span', { class: 'sub', text: st === 'on' ? 'On' : st === 'off' ? 'Off' : 'Not known' })); };
  return [h('div', { class: 'estate' + (told ? '' : ' alone'), onmouseleave: () => { caption.textContent = hint; } },
    h('div', { class: 'house' }, svg('svg', { class: 'roof', viewBox: '0 0 1000 72', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('path', { d: 'M780 6h40v50h-40z' }), svg('path', { d: 'M0 72 500 4l500 68z' })),
      h('div', { class: 'rooms' },
        room('server', 'server', 'Server', 'always on', '/guide#server', node ? [meter('Processor', node.cpu), meter('Memory', node.mem), meter('Disk', node.disk)] : null),
        room('laptop', 'laptop', 'Laptop', l.state === 'offline' ? 'is off' : 'films, photos, AI', '/guide#laptop', l.tools ? h('li', {}, h('a', { href: '?view=apps', text: 'Heavy tools on' }), h('i'), h('b', { class: 'num', text: `${num(l.running)} of ${l.tools.length}` })) : null),
        room('pi', 'circuit-board', 'Raspberry Pi', 'ad blocker, watchman', '/guide#network', pi ? [meter('Memory', pi.mem_pct), num(pi.disk_pct, null) == null ? null : meter('Disk', pi.disk_pct), meter('Heat', pi.temp_c, ' °C')] : null))),
    told ? [h('div', { class: 'road' }, h('i', { 'aria-hidden': 'true' }), h('span', { class: 'sub', text: 'No road' })),
    h('section', { class: 'azure' }, h('header', {}, pic('cloud', 'care'), h('div', {}, h('h3', {}, h('a', { href: '/guide#honeypot', text: 'Azure' })), h('p', { class: 'sub', text: 'rented, far away' }))),
      rows([cloud('azure-trap', 'Honeypot'), cloud('azure-lab', 'Docker')], 'dense'), h('a', { class: 'btn', href: '/guide#off-azure' }, icon('toggle-right'), 'Switch it'))] : null), caption];
}

/* ---------- cards ---------- */
const LOUD = /^(watchlist|ransomware|home-lab)/;
const NAMES = { '^IXIC': 'Nasdaq', '^GSPC': 'S&P 500', '^DJI': 'Dow', 'GC=F': 'Gold', 'SI=F': 'Silver', 'CL=F': 'Oil', 'BTC-USD': 'Bitcoin', 'ETH-USD': 'Ethereum' };
const FUNDS = /^(VOO|QQQM?|SPY|SCHD|SMHX?|VTI?|VFV|VEQT|QQC)(\.TO)?$/;
const SKY = [[/thunder|lightning/i, 'cloud-lightning'], [/snow|sleet|ice/i, 'cloud-snow'], [/rain|drizzle|shower/i, 'cloud-rain'], [/fog|mist|haze/i, 'cloud-fog'], [/partly|mostly|mainly/i, 'cloud-sun'], [/clear|sun/i, 'sun']];
const sky = (desc) => (SKY.find(([rx]) => rx.test(desc || '')) || [0, 'cloud'])[1];
const day = (d) => new Date(d + 'T12:00').toLocaleDateString([], { day: 'numeric', month: 'short' });
const mailRow = (m, lit) => h('li', {}, lit == null ? null : lamp(lit ? 'on' : ''), h('div', { class: 'grow wrap' }, link(m.what, m.url), h('div', { class: 'sub', text: [m.from, m.due ? '' : ago(m.date), m.genuine ? '' : 'sender not verified'].filter(Boolean).join(' · ') })),
  m.due || m.amount ? h('div', { class: 'right num' }, m.amount ? h('div', { text: '$' + money(m.amount) }) : null, m.due ? h('div', { class: 'sub', text: day(m.due) }) : null) : null);
const alertRow = (r, most) => h('li', {}, lamp(r.look ? 'bad' : ''), h('div', { class: 'grow wrap' }, `${r.machine}: ${r.means}`, h('div', { class: 'sub', text: [r.next === 'Nothing' ? '' : r.next, `${r.title} · level ${r.level}`].filter(Boolean).join(' · ') })),
  most ? h('span', { class: 'meter' }, bar(r.n / most * 100)) : null, h('span', { class: 'num sub end', text: `${big(r.n)}×` }));
const kevHits = () => ((S.kev || {}).hits || []).length, alerts = () => ((S.soc || {}).rows || []).filter((r) => r.look);

const CARDS = {
  /* Overview */
  sum: { bare: true, keys: ['health', 'kev', 'inbox', 'jobs', 'network', 'soc', 'backups'], render() {
      const hl = S.health, k = S.kev, i = S.inbox, j = S.jobs, d = (S.network || {}).dns, b = S.backups, n = kevHits(), look = alerts().length, news = j && j.items ? j.items.filter((x) => x.new).length : 0;
      return tiles(hl && hl.services ? tile('layout-grid', 'care', hl.up, `of ${hl.total} apps answer`, hl.up === hl.total ? 'Nothing is down' : `${hl.total - hl.up} down`, '?view=apps', hl.up < hl.total) : null,
        i && i.configured ? tile('mail', 'life', i.needs_n, i.needs_n === 1 ? 'mail needs you' : 'mails need you', `and ${s1(num(i.jobs_n), 'job mail')}`, '?view=mail') : null,
        S.soc ? tile('siren', 'net', look, look === 1 ? 'alert to look at' : 'alerts to look at', 'Reported by Wazuh', '?view=security', look) : null,
        k && k.rows ? tile('bug', 'news', n, n === 1 ? 'weak spot to fix' : 'weak spots to fix', 'Attackers use them now', '?view=security', n) : null,
        d ? tile('ban', 'net', Math.round(d.blocked_pct) + '%', 'of lookups blocked', 'Ads and trackers', '?view=system') : null,
        j && j.items ? tile('briefcase', 'life', news, news === 1 ? 'new job' : 'new jobs', `${big(j.count)} tracked`, '?view=mail') : null,
        b ? tile('database-backup', 'care', b.age_h == null ? 'None' : Math.round(b.age_h) + ' h', 'since the last backup', b.stale ? 'Too old' : 'Good', '?view=system', b.stale) : null);
    } },
  house: { title: 'Your lab now', icon: 'house', w: 'w12', keys: ['health', 'infra', 'network', 'lab'], also: ['switch'], max: 15, render: () => (S.health && S.health.services ? house() : empty('No health data yet')) },
  todo: { title: 'Needs you', icon: 'user-check', col: 1, keys: ['inbox'], also: ['soc', 'kev'], max: 90, render() {
      const n = kevHits(), list = [...((S.inbox || {}).needs || []).slice(0, 6).map((m) => mailRow(m, true)), ...alerts().slice(0, 2).map((r) => alertRow(r)),
        n ? h('li', {}, lamp('bad'), h('div', { class: 'grow wrap' }, h('a', { href: '?view=security', text: `${s1(n, 'weak spot')} on your own list` }), h('div', { class: 'sub', text: 'Update these products' }))) : null].filter(Boolean);
      return list.length ? rows(list) : empty('Nothing right now');
    } },
  radar: { title: 'In the news', icon: 'radar', col: 2, keys: ['radar'], max: 60, render() {
      const top = rightNow(); if (!top.length) return empty('No news yet');
      return [rows(top.map((s) => story(s))), h('a', { class: 'btn', href: '?view=radar' }, icon('radar'), 'Open the Radar')];
    } },
  brief: { title: 'Today’s brief', icon: 'coffee', w: 'w12', keys: ['brief'], max: 1560, render() {
      const b = S.brief; if (!b || !b.sections) return empty('No brief yet. It is built at 08:50');
      return [b.opener ? headline(b.opener) : null,
        h('div', { class: 'brief' }, b.sections.map((s) => h('section', {}, h('h3', { text: s.title }), h('ul', {}, (s.items || []).map((i) => h('li', { text: i })))))),
        'speechSynthesis' in window && b.tts ? h('button', { class: 'btn', type: 'button', onclick: () => { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(b.tts)); } }, icon('volume-2'), 'Read aloud') : null];
    } },
  weather: { title: 'Weather', icon: 'cloud-sun', col: 2, keys: ['weather'], max: 90, render() {
      const w = S.weather; if (!w || !w.now) return empty('No weather yet');
      const days = (w.daily || []).slice(0, 5), lo = Math.min(...days.map((d) => d.lo)), hi = Math.max(...days.map((d) => d.hi)), r = hi - lo || 1;
      return [h('div', { class: 'pair' }, h('i', { class: 'sky' }, icon(sky(w.now.desc))), h('b', { class: 'figure num', text: Math.round(w.now.temp) + '°' }), h('p', {}, w.now.desc, h('span', { class: 'sub', text: `Wind ${Math.round(w.now.wind)} mph` }))),
        rows(days.map((d) => h('li', { title: d.desc }, h('span', { class: 'day', text: new Date(d.date + 'T12:00').toLocaleDateString([], { weekday: 'short' }) }), icon(sky(d.desc)),
          h('span', { class: 'num low', text: Math.round(d.lo) + '°' }), h('i', { class: 'span', style: `--a:${(d.lo - lo) / r * 100}%;--b:${(hi - d.hi) / r * 100}%`, 'aria-hidden': 'true' }), h('span', { class: 'num', text: Math.round(d.hi) + '°' }))), 'days')];
    } },

  /* Mail and jobs */
  inbox: { title: 'Mail', icon: 'mail', w: 'w12', keys: ['inbox'], max: 90, render() {
      const i = S.inbox; if (!i || !i.configured) return empty('Not connected yet, see step 4.2');
      const ads = i.ads || {}, part = (title, n, kids, note) => (kids.length ? h('section', {}, h('h3', {}, icon(n), title), note ? h('p', { class: 'sub', text: note }) : null, rows(kids)) : null);
      return [tiles(tile('user-check', 'life', i.needs_n, i.needs_n === 1 ? 'mail needs you' : 'mails need you'), tile('briefcase', 'life', num(i.jobs_n), num(i.jobs_n) === 1 ? 'job mail waits for you' : 'job mails wait for you'),
          tile('brain', 'ai', big(i.read), 'mails read in 30 days', i.left ? `${big(i.left)} still to read` : 'By the model on your laptop'), tile('megaphone', 'media', big(ads.total), 'advertising mails', `You can stop ${big(ads.can_stop)} of them here`)),
        h('div', { class: 'mail' },
          h('div', {}, part('Needs you', 'user-check', (i.needs || []).map((m) => mailRow(m))), part('Parcels', 'package', (i.parcels || []).map((m) => mailRow(m)))),
          h('div', {}, part('Recruiters and companies', 'briefcase', (i.jobs || []).map((m) => mailRow(m, !!m.waits)), 'A lit window waits for your answer')),
          h('div', {}, part('Coming up', 'calendar', (i.coming || []).map((m) => mailRow(m))), part('Account notices. Was it you?', 'key-round', (i.security || []).map((m) => mailRow(m)))),
          h('div', {}, part('Advertising you never open', 'megaphone', (ads.rows || []).map((a) => h('li', {}, h('span', { class: 'grow', text: a.from }), h('span', { class: 'num sub', text: String(a.n) }), link('Unsubscribe', a.url, 'act'))), `30 days, ${big(ads.senders)} senders in all`)))];
    } },
  jobs: { title: 'Job radar', icon: 'briefcase', w: 'w12', keys: ['jobs'], max: 240, render() {
      const j = S.jobs; if (!j || !j.items) return empty('No jobs yet');
      const n = j.items.filter((x) => x.new).length, scored = j.items.some((x) => x.score != null);
      return [headline(n ? `${s1(n, 'new job')} today` : 'No new jobs today'), h('p', { class: 'sub lead', text: `${big(j.count)} tracked` + (scored ? '. The number is how well a job fits you, 100 is the most' : '') }),
        rows(j.items.slice(0, 12).map((x) => h('li', {}, lamp(x.new ? 'on' : ''), h('div', { class: 'grow wrap' }, link(x.title, x.url), h('div', { class: 'sub', text: `${x.company} · ${x.location}` })),
          x.score == null ? null : [h('span', { class: 'meter' }, bar(x.score)), h('span', { class: 'num score', title: 'Match score', text: String(x.score) })])), 'two')];
    } },

  /* Markets */
  markets: { title: 'Prices', icon: 'chart-candlestick', w: 'w12', keys: ['markets'], max: 1560, render() {
      const m = S.markets; if (!m || !m.quotes) return empty('No quotes yet');
      const q = m.quotes, up = q.filter((x) => x.change_pct >= 0).length, by = [...q].sort((a, b) => b.change_pct - a.change_pct), last = by[by.length - 1];
      const pct = (v) => (v >= 0 ? '+' : '') + num(v).toFixed(2) + '%', name = (x) => NAMES[x.symbol] || x.symbol.replace('.TO', ''), kind = (x) => (NAMES[x.symbol] ? 0 : FUNDS.test(x.symbol) ? 1 : 2);
      const cell = (x) => h('li', { class: 'quote', title: x.name, style: `--c:var(--${x.change_pct >= 0 ? 'good' : 'bad'});--h:${clamp(Math.abs(num(x.change_pct)) * 5, 2, 36).toFixed(0)}%` }, h('b', { text: name(x) }), h('span', { class: 'num', text: pct(x.change_pct) }), spark(x.spark), h('span', { class: 'num sub', text: money(x.price) }));
      return [last ? tiles(tile('chart-candlestick', 'care', up, `of ${q.length} go up`, `${q.length - up} go down`), tile('trending-up', 'net', pct(by[0].change_pct), name(by[0]), 'The best of your list'), tile('trending-down', 'news', pct(last.change_pct), name(last), 'The worst of your list')) : null,
        ['Indexes and metals', 'Funds', 'Shares'].map((title, n) => { const part = by.filter((x) => kind(x) === n); return part.length ? [h('h3', { class: 'part', text: title }), h('ul', { class: 'quotes' }, part.map(cell))] : null; }),
        h('p', { class: 'sub caption', text: 'The colour shows the change of the last trading day, the stronger the bigger. The line shows the last weeks. Only to look at, no advice' }),
        (m.filings || []).slice(0, 2).map((f) => h('p', { class: 'sub' }, `${f.form} `, link(`${f.company}, ${f.date}`, f.url)))];
    } },

  /* Apps */
  health: { title: 'Your apps', icon: 'layout-grid', w: 'w8', keys: ['health'], max: 10, render() {
      const hl = S.health; if (!hl || !hl.services) return empty('No health data yet');
      const down = hl.services.filter((s) => !s.ok).map((s) => s.name), place = { inner: ', server', Pi: ', Pi' };
      return [headline(down.length ? `${down.join(', ')} ${down.length > 1 ? 'are' : 'is'} down, ${hl.up} of ${hl.total} are up` : `All ${hl.total} apps are up`, down.length ? 'bad' : ''),
        KINDS.map(([id, title]) => {
          const list = hl.services.filter((s) => kindOf(s) === id); if (!list.length) return null;
          return [h('h3', { class: 'part', text: title }), h('ul', { class: 'apps' }, list.map((s) => { const u = safeUrl(s.url); return h('li', {}, h(u ? 'a' : 'span', { class: 'app', ...opens(u), 'aria-label': says(s) }, pic(appIcon(s.name), id),
            h('span', { class: 'grow' }, s.name.replace(/ \((inner|Pi|server|laptop)\)$/, (_, w) => place[w] || ''), h('span', { class: 'sub num' + (s.ok ? '' : ' bad'), text: s.ok ? `${s.ms} ms` : 'down' })))); }))];
        }), h('p', { class: 'sub caption', text: 'Press an app to open it. The number is how fast it answered' })];
    } },
  lab: { title: 'Laptop apps', icon: 'laptop', w: 'w4', keys: ['lab'], max: 10, render: renderLab },

  /* Security */
  kev: { title: 'Weak spots attackers use now', icon: 'bug', w: 'w7', keys: ['kev'], max: 1560, render() {
      const k = S.kev; if (!k || !k.rows) return empty('No list yet');
      const hits = kevHits(), step = (n, label) => h('li', {}, h('b', { class: 'figure', text: big(n) }), h('p', { text: label }));
      return [h('ol', { class: 'flow' }, step(k.total, 'holes that attackers use, in the CISA catalog'), step(k.rows.length, `of them new in ${k.days} days`), step(hits, 'of these on your own list')),
        headline(hits ? 'Update these first' : 'Nothing here touches your own list'),
        rows(k.rows.slice(0, 8).map((r) => {
          const url = /^CVE-\d{4}-\d{4,}$/.test(r.cveID) ? 'https://nvd.nist.gov/vuln/detail/' + r.cveID : null, why = (r.why || []).filter((w) => w !== 'KEV');
          return h('li', {}, h('div', { class: 'grow wrap' }, link(`${r.vendorProject} ${r.product}`, url), h('div', { class: 'sub', text: r.vulnerabilityName }),
              h('div', { class: 'sub' }, [...why.map((w) => h('span', { class: LOUD.test(w) ? 'bad' : '', text: w })), r.dueDate ? h('span', { text: 'fix by ' + r.dueDate }) : null, h('span', { class: 'num', text: r.cveID })].filter(Boolean).flatMap((e, i) => (i ? [' · ', e] : [e])))),
            h('span', { class: 'meter' }, bar(r.score, r.score >= 85 ? 'bad' : '')), h('span', { class: 'num score' + (r.score >= 85 ? ' bad' : ''), title: 'Priority, 0 to 100', text: String(r.score) }));
        })), h('p', { class: 'sub caption', text: 'The bar is the priority, 100 is the most' })];
    } },
  soc: { title: 'Security alerts', icon: 'siren', w: 'w5', keys: ['soc'], max: 1440, render() {
      const c = S.soc; if (!c || !c.rows) return empty('Nothing yet. Start Wazuh on the laptop');
      const look = alerts().length, n = c.rows.reduce((t, r) => t + r.n, 0), most = Math.max(1, ...c.rows.map((r) => r.n));
      return [headline(look ? `${s1(look, 'kind of alert needs', 'kinds of alert need')} a look` : 'Nothing needs a look', look ? 'bad' : ''),
        h('p', { class: 'sub lead' }, `${s1(n, 'alert')} in the last day, explained by the model on your laptop. `, link('Open Wazuh', c.link, 'act')),
        rows(c.rows.slice(0, 7).map((r) => alertRow(r, most)))];
    } },
  study: { title: 'Hunt of the day', icon: 'graduation-cap', w: 'w12', keys: ['study'], max: 1560, render() {
      const d = S.study; if (!d || !d.title) return empty('No hunt yet. Gemini writes one a day');
      const found = d.hits == null ? 'Runs on your own logs when Splunk is on' : d.hits ? `${s1(d.hits, 'match', 'matches')} in your own logs, 7 days. Look at them in Splunk` : 'No trace in your own logs, 7 days';
      return [headline(d.title), h('div', { class: 'halves' },
        h('div', {}, h('h3', { text: 'What happens' }), h('p', {}, d.what, ' ', link(d.cve, 'https://nvd.nist.gov/vuln/detail/' + d.cve, 'act')), h('h3', { text: 'What stops it' }), h('p', { text: d.fix })),
        h('div', {}, d.search ? [h('h3', { text: 'The search for Splunk' }), h('pre', { class: 'code', tabindex: '0', text: d.search }), h('p', { class: 'sub' + (d.hits ? ' bad' : ''), text: `${found}. ${d.hits ? d.means : ''}` })] : null,
          h('details', {}, h('summary', { text: d.question }), h('p', { class: 'sub answer', text: d.answer })))),
        h('p', { class: 'sub caption' }, 'Written by Gemini from public pages', (d.sources || []).slice(0, 4).map((x, i) => [i ? ', ' : ': ', link(x.title, x.url)]))];
    } },

  /* System */
  infra: { title: 'Server', icon: 'server', w: 'w5', keys: ['infra'], max: 15, render() {
      const f = S.infra; if (!f || !f.nodes) return empty('No server data yet');
      return [f.nodes.map((n) => [h('p', { class: 'sub lead', text: `${n.name}, up ${dur(n.uptime_s)}` }),
          h('div', { class: 'rings' }, [['Processor', n.cpu], ['Memory', n.mem], ['Disk', n.disk]].map(([l, v]) => ring(v, l, v > 90 ? 'bad' : '')))]),
        h('h3', { text: 'What runs on it' }), rows((f.guests || []).map((g) => h('li', {}, lamp(g.status === 'running' ? 'on' : ''), h('span', { class: 'grow', text: g.name }), h('span', { class: 'num sub', text: g.status === 'running' ? `${g.cpu}%, ${(g.mem_mb / 1024).toFixed(1)} GB` : g.status }))))];
    } },
  network: { title: 'Home network', icon: 'network', w: 'w7', keys: ['network'], max: 15, render() {
      const n = S.network; if (!n) return empty('No network data yet');
      const d = n.dns, k = n.kuma, p = n.pi, top = d ? (d.top_blocked || []).slice(0, 5) : [], most = Math.max(1, ...top.map((t) => t.count)), down = k ? k.monitors.filter((m) => !m.up) : [];
      return h('div', { class: 'halves' }, d ? h('div', {}, h('div', { class: 'pair' }, ring(d.blocked_pct, '', 'lit'), h('p', {}, 'of all lookups are ads or trackers, and blocked', h('span', { class: 'sub', text: `${big(d.queries)} lookups, ${d.avg_ms} ms on average` }))),
          h('h3', { text: 'Blocked most' }), rows(top.map((t) => h('li', {}, h('span', { class: 'grow', title: t.name, text: t.name }), h('span', { class: 'meter' }, bar(t.count / most * 100, 'lit')), h('span', { class: 'num end', text: big(t.count) }))), 'dense')) : null,
        h('div', {}, p ? [h('h3', { text: 'Raspberry Pi' }), h('div', { class: 'rings' }, ring(p.mem_pct, 'Memory'), num(p.disk_pct, null) == null ? null : ring(p.disk_pct, 'Disk'), h('div', { class: 'ring-box' }, h('b', { class: 'figure num', text: Math.round(num(p.temp_c)) + '°C' }), h('span', { class: 'sub', text: `Heat, load ${num(p.load1).toFixed(2)}` })))] : null,
          k ? h('details', { open: down.length > 0 }, h('summary', { class: down.length ? 'bad' : '', text: down.length ? `${down.map((m) => m.name).join(', ')} down` : `All ${k.monitors.length} checks from the Pi pass` }),
            rows(k.monitors.map((m) => h('li', {}, lamp(m.up ? 'on' : 'bad'), h('span', { class: 'grow', text: m.name }), h('span', { class: 'num sub', text: m.uptime + '%' }))), 'dense')) : null));
    } },
  runner: { title: 'Automations', icon: 'timer', w: 'w8', keys: ['runner'], max: 15, render() {
      const r = S.runner; if (!r || !r.jobs) return empty('The automation runner has not reported yet');
      const jobs = Object.entries(r.jobs).filter(([, j]) => j && j.last_run), bad = jobs.filter(([, j]) => !j.ok);
      return [headline(bad.length ? `${bad.map(([n]) => n).join(', ')} failed` : `All ${jobs.length} ran fine`, bad.length ? 'bad' : ''),
        rows([...bad, ...jobs.filter(([, j]) => j.ok)].map(([n, j]) => h('li', {}, lamp(j.ok ? 'on' : 'bad'), h('div', { class: 'grow' }, (n[0].toUpperCase() + n.slice(1)).replace(/_/g, ' '), j.ok ? null : h('div', { class: 'sub bad', text: j.error || '' })), h('span', { class: 'sub num', text: ago(j.last_run) }))), 'dense cols')];
    } },
  backups: { title: 'Server backup', icon: 'database-backup', w: 'w4', keys: ['backups'], max: 120, render() {
      const b = S.backups; if (!b) return empty('Off. The nightly copies to Google Drive run in Backrest');
      return [headline(b.age_h == null ? 'No good backup found' : `${Math.round(b.age_h)} hours ago`, b.stale ? 'bad' : ''),
        rows((b.tasks || []).slice(0, 5).map((t) => h('li', {}, lamp(t.status === 'OK' ? 'on' : 'bad'), h('span', { class: 'grow num', text: (t.time || '').replace('T', ' ') }), h('span', { class: 'sub', text: t.status }))))];
    } },
};

/* ---------- radar: news of security, AI, tools and offers, as data/radar.json ranks it ---------- */
const LANES = [['cyber', 'Attacks and holes', 'care', 'bug'], ['ai', 'AI', 'ai', 'brain'], ['tools', 'New tools', 'net', 'wrench'], ['offers', 'Offers', 'life', 'tag']];
let seenAt = num(Number(localStorage.getItem('radarSeen'))); // your last visit: what came after it has a lit window
function leaveRadar() { if (!WALL && view === 'radar') { seenAt = Date.now(); localStorage.setItem('radarSeen', String(seenAt)); } }
addEventListener('pagehide', leaveRadar);
const lane = (n) => ((S.radar || {}).lanes || {})[n] || [];
const rightNow = () => [...lane('cyber').slice(0, 3), ...lane('ai').slice(0, 2), ...lane('offers').slice(0, 1)];
const isNew = (s) => seenAt > 0 && Date.parse(s.published) > seenAt;
const hot = (s) => (s.why || []).includes('attacked now');
function facts(s) {
  const src = s.sources || [], more = src.length - 3;
  return h('div', { class: 'sub' }, [ago(s.published), ...(s.why || []).filter((w) => !/ sources$/.test(w)).map((w) => h('span', { class: w === 'attacked now' ? 'bad' : '', text: w })),
    h('span', {}, src.slice(0, 3).map((x, i) => [i ? ', ' : '', link(x.name, x.link)]), more > 0 ? ` and ${more} more` : '')].flatMap((e, i) => (i ? [' · ', e] : [e])));
}
const story = (s, long) => h('li', {}, lamp(hot(s) ? 'bad' : isNew(s) ? 'on' : ''), h('div', { class: 'grow wrap' }, link(s.title, s.link), long && s.summary ? h('p', { class: 'sub gist', text: s.summary }) : null, facts(s)));
function laneList(name, first) {
  const all = lane(name); if (!all.length) return empty('Nothing new');
  return [rows(all.slice(0, first).map((s) => story(s, true))), all.length > first ? h('details', {}, h('summary', { text: `${all.length - first} more` }), rows(all.slice(first).map((s) => story(s)))) : null];
}
/* The scope: one dot per story, coloured by its kind. The middle is now, the edge is three days ago; a big dot matters more; red is attacked now, a white edge came after your last visit. */
const RINGS = [[1, '1 h'], [6, '6 h'], [24, '1 day'], [72, '3 days']];
const radius = (hours) => 14 + Math.log(1 + clamp(hours, 0, 72)) / Math.log(73) * 170;
function scope() {
  const hint = 'Each dot is a story. The middle is now, the edge is three days ago. Point at one', caption = h('p', { class: 'sub caption', text: hint });
  const dots = LANES.flatMap(([name, , kind], q) => lane(name).filter((s) => ageS(s.published) < 72 * 3600).map((s) => {
    const a = (q * 90 - 90 + 8 + parseInt(s.id.slice(0, 4), 16) % 75) * Math.PI / 180, r = radius(ageS(s.published) / 3600), u = safeUrl(s.link);
    const dot = svg('circle', { cx: (200 + r * Math.cos(a)).toFixed(1), cy: (200 + r * Math.sin(a)).toFixed(1), r: (3 + num(s.score) / 18).toFixed(1), class: `dot k-${kind}${hot(s) ? ' hot' : ''}${isNew(s) ? ' new' : ''}` });
    const at = svg('a', u ? { href: u, target: '_blank', rel: 'noopener noreferrer', tabindex: -1 } : {}, dot);
    at.addEventListener('mouseenter', () => { caption.textContent = `${s.title} · ${ago(s.published)}`; });
    return at;
  }));
  const word = (x, y, cls, t, anchor) => { const e = svg('text', { x, y, class: cls, 'text-anchor': anchor || 'middle' }); e.textContent = t; return e; };
  const picture = svg('svg', { class: 'scope', viewBox: '0 0 400 400', 'aria-hidden': 'true' }, // the lists beside it hold the same stories for a screen reader
    ...RINGS.map(([hr]) => svg('circle', { cx: 200, cy: 200, r: radius(hr), class: 'ring' })), svg('path', { d: 'M200 12v376M12 200h376', class: 'ring' }),
    svg('path', { d: 'M200 200V16A184 184 0 0 1 330 70Z', class: 'sweep' }),
    ...RINGS.map(([hr, t]) => word(204, 200 - radius(hr) + 12, 'tick', t, 'start')),
    ...LANES.map(([, t], q) => word(q === 0 || q === 1 ? 396 : 4, q === 0 || q === 3 ? 14 : 394, 'sector', t, q < 2 ? 'end' : 'start')), ...dots);
  return [h('div', { onmouseleave: () => { caption.textContent = hint; } }, picture), caption,
    h('ul', { class: 'legend' }, h('li', {}, h('i', { class: 'spot hot' }), 'Attacked now'), LANES.map(([, t, kind]) => h('li', {}, h('i', { class: `spot k-${kind}` }), t)), h('li', {}, h('i', { class: 'spot new' }), 'New since your last visit'))];
}
const laneCard = (id, title, n, col, first) => ({ title, icon: n, col, keys: ['radar'], max: 60, render: () => laneList(id, first) });
Object.assign(CARDS, {
  counts: { bare: true, keys: ['radar'], render() {
      const r = S.radar; if (!r) return null;
      return tiles(LANES.map(([id, label, kind, n]) => tile(n, kind, lane(id).length, label, id === 'cyber' ? `${lane('cyber').filter(hot).length} attacked now` : id === 'offers' ? 'Besides those always open' : 'Newest and loudest first', '#c-' + id)),
        tile('rss', 'news', r.feeds - r.failed, `of ${r.feeds} sources answered`, r.failed ? `Silent: ${(r.failed_names || [r.failed]).slice(0, 2).join(', ')}` : 'All of them'));
    } },
  scope: { title: 'The last three days', icon: 'radar', w: 'w5', keys: ['radar'], max: 60, render: () => (S.radar ? scope() : empty('No news yet')) },
  now: { title: 'Right now', icon: 'flame', w: 'w7', keys: ['radar'], max: 60, render() {
      const [lead, ...rest] = rightNow(); if (!lead) return empty('No news yet');
      return [h('p', { class: 'headline lead-story' }, link(lead.title, lead.link)), lead.summary ? h('p', { class: 'lead', text: lead.summary }) : null, h('div', { class: 'lead' }, facts(lead)), rows(rest.map((s) => story(s)))];
    } },
  cyber: laneCard('cyber', 'Attacks and holes', 'bug', 1, 14), ai: laneCard('ai', 'AI', 'brain', 2, 9), tools: laneCard('tools', 'New tools', 'wrench', 2, 7), offers: laneCard('offers', 'New offers', 'tag', 3, 6),
  always: { title: 'Open to you', icon: 'trophy', col: 3, keys: ['radar'], max: 60, render() {
      const a = (S.radar || {}).always || []; if (!a.length) return empty('No open offers');
      const part = (kind, title) => [h('h3', { text: title }), rows(a.filter((o) => o.kind === kind).map((o) => h('li', {}, lamp(o.until ? 'on' : ''), h('div', { class: 'grow wrap' }, link(o.name, o.link), h('div', { class: 'sub', text: o.what }),
        o.until ? h('div', { class: 'act', text: 'Claim it by ' + new Date(o.until + 'T12:00').toLocaleDateString([], { day: 'numeric', month: 'long' }) }) : null))))];
      return [part('ai', 'AI'), part('tools', 'Cloud and tools'), part('learn', 'Learning')];
    } },
  youtube: { title: 'Watch next', icon: 'play', w: 'w12', keys: ['youtube'], max: 480, render() {
      const y = (S.youtube || {}).items; if (!y || !y.length) return empty('No videos yet');
      return rows(y.slice(0, 6).map((v) => h('li', {}, icon('circle-play'), h('div', { class: 'grow wrap' }, link(v.title, v.url), h('div', { class: 'sub', text: `${v.channel} · ${ago(v.published)}` })))), 'two');
    } },
});

/* ---------- laptop apps: the laptop asks for commands every 10 s, so a switch shows "Starting" before the laptop says so ---------- */
let armed = null, toastTimer = 0;
const waiting = new Map(); // tool id -> {from, show, until}
function toast(msg) { document.querySelectorAll('.toast').forEach((t) => t.remove()); const t = h('div', { class: 'toast', role: 'status', text: msg }); document.body.append(t); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 4500); }
async function labCommand(action, tool, retried) {
  const headers = { 'X-Requested-With': 'command-center' };
  const tok = localStorage.getItem('labToken'); if (tok) headers['X-Lab-Token'] = tok;
  try {
    const r = await fetch(`/api/lab/${action}/${tool.id}`, { method: 'POST', headers });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && !retried) { const t = prompt('Only once in this browser: paste your lab token. The command that copies it is in STEPS.md, Phase 4.'); if (t) { localStorage.setItem('labToken', t); return labCommand(action, tool, true); } }
    if (!r.ok) return toast(j.error || 'That did not work');
    waiting.set(tool.id, { from: tool.state, show: action === 'on' ? 'starting' : 'stopping', until: Date.now() + 40000 });
    if (j.note) toast(j.note);
    paint(); [4, 9, 14, 22, 32, 42].forEach((s) => setTimeout(refresh, s * 1000));
  } catch (e) { toast('Could not reach the server'); }
}
function labSwitch(tool, on) {
  const ask = h('span', { class: 'sub', role: 'status' }), b = h('button', { class: 'toggle', type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': tool.name });
  b.addEventListener('click', () => {
    if (!on) return labCommand('on', tool);
    if (armed && armed.b === b) { clearTimeout(armed.t); armed = null; return labCommand('off', tool); } // stopping needs a second press
    if (armed) { clearTimeout(armed.t); armed.reset(); }
    ask.textContent = 'Stop it? Press again';
    const reset = () => { ask.textContent = ''; armed = null; };
    armed = { b, reset, t: setTimeout(reset, 4000) };
  });
  return [ask, b];
}
function toolState(t) { const w = waiting.get(t.id); if (w && w.from === t.state && w.until > Date.now()) return w.show; waiting.delete(t.id); return t.state; }
function renderLab() {
  const l = S.lab; if (!l || !l.tools) return empty('The laptop has not reported yet');
  const away = l.state === 'offline';
  return [headline(away ? 'The laptop is off' : l.running ? `${l.running} of ${l.tools.length} running` : 'All off'), h('p', { class: 'sub lead', text: 'Heavy tools for security and AI. Switch one on when you need it, then press its name' }),
    rows(l.tools.map((t) => {
      const st = toolState(t);
      return h('li', { class: 'mid' }, pic(appIcon(t.name), st === 'on' ? 'life' : 'other'), h('div', { class: 'grow wrap' }, st === 'on' ? link(t.name, t.url) : h('span', { text: t.name }), h('div', { class: 'sub' + (t.note ? ' bad' : ''), text: t.note || t.what })),
        away ? null : st === 'on' || st === 'off' ? labSwitch(t, st === 'on') : h('span', { class: 'sub', text: st === 'starting' ? 'Starting' : 'Stopping' }));
    }))];
}

/* ---------- page shell: one rail, and behind each place a page with its own cards ---------- */
const VIEWS = { // id: name on the rail, picture, title, what it is for, cards
  home: ['Overview', 'layout-dashboard', 'Overview', 'What runs, what is new and what needs you', ['sum', 'house', 'todo', 'radar', 'weather', 'brief']],
  radar: ['Radar', 'radar', 'Radar', 'News about attacks, AI, tools and offers, sorted for you every 15 minutes', ['counts', 'scope', 'now', 'cyber', 'ai', 'tools', 'offers', 'always', 'youtube']],
  mail: ['Mail', 'mail', 'Mail and jobs', 'Your mailbox, read by the model on your laptop, and the jobs you track', ['inbox', 'jobs']],
  markets: ['Markets', 'chart-candlestick', 'Markets', 'Your own list of prices, new at 08:40 and after the market closes', ['markets']],
  apps: ['Apps', 'layout-grid', 'Apps', 'Everything that runs at home, sorted by what it is for', ['health', 'lab']],
  security: ['Security', 'shield', 'Security', 'What attackers use now, what your own machines report, and one thing to learn', ['kev', 'soc', 'study']],
  system: ['System', 'server', 'System', 'The machines, the network and the programs that work for you', ['infra', 'network', 'runner', 'backups']],
};
const viewNow = () => { const v = new URLSearchParams(location.search).get('view'); return Object.hasOwn(VIEWS, v) ? v : 'home'; };
let view = viewNow();
const cards = () => VIEWS[view][4].map((id) => ({ id, ...CARDS[id] }));
const logo = () => svg('svg', { class: 'mark', viewBox: '0 0 20 24', 'aria-hidden': 'true' }, svg('rect', { width: 20, height: 24, rx: 3, fill: '#eebd7d' }), svg('path', { d: 'M10 0v24M0 10h20', stroke: '#17181b', 'stroke-width': 2 }));

function buildShell() {
  const app = document.getElementById('app'); app.replaceChildren();
  if (WALL) { document.body.classList.add('wall'); return; }
  const place = (href, n, label, id) => h('a', { href, id: 'to-' + id }, icon(n), label);
  app.append(h('div', { class: 'shell' },
    h('nav', { class: 'rail', 'aria-label': 'Pages' }, h('a', { class: 'brand', href: '/', 'aria-label': 'Command Center' }, logo()), Object.entries(VIEWS).map(([id, [label, n]]) => place(id === 'home' ? '/' : '/?view=' + id, n, label, id)),
      h('hr'), place('/guide#switches', 'toggle-right', 'Switches', 'switches'), place('/guide', 'book-open', 'Guide', 'guide')),
    h('div', { class: 'page' }, h('header', { class: 'top' }, h('div', { class: 'grow' }, h('h1', { id: 'title' }), h('p', { id: 'lead' })), h('time', { id: 'clk' }),
        h('button', { class: 'btn', type: 'button', id: 'refresh', title: 'Refresh (R)', onclick: () => refresh() }, icon('refresh-cw'), 'Refresh'), h('a', { class: 'btn', href: '/?wall=1', title: 'Screen for the wall (W)' }, icon('monitor'), 'Wall')),
      h('div', { id: 'banners', 'aria-live': 'polite' }), h('main', { id: 'grid' }),
      h('footer', {}, h('span', { id: 'foot' }), h('span', {}, h('kbd', { text: 'R' }), ' refresh'), h('span', {}, h('kbd', { text: 'N' }), ' Radar and back'), h('span', {}, h('kbd', { text: 'W' }), ' wall screen')))));
  buildView();
}
function buildView() {
  if (armed) { clearTimeout(armed.t); armed = null; }
  cache.clear();
  const [label, , title, lead] = VIEWS[view], grid = document.getElementById('grid'), stacks = {};
  document.title = view === 'home' ? 'Command Center' : label; document.getElementById('title').textContent = title; document.getElementById('lead').textContent = lead;
  Object.keys(VIEWS).forEach((id) => { const a = document.getElementById('to-' + id); if (id === view) { a.setAttribute('aria-current', 'page'); a.scrollIntoView({ block: 'nearest', inline: 'center' }); } else a.removeAttribute('aria-current'); });
  grid.replaceChildren(); grid.className = 'v-' + view;
  const place = (c) => (c.col ? stacks[c.col] || (stacks[c.col] = grid.appendChild(h('div', { class: 'stack' }))) : grid);
  cards().forEach((c) => place(c).append(c.bare ? h('div', { class: 'w12', id: 'c-' + c.id }, h('div', { class: 'body' }))
    : h('section', { class: `card ${c.w || ''}`, id: 'c-' + c.id, 'aria-labelledby': 'h-' + c.id }, h('header', {}, icon(c.icon), h('h2', { id: 'h-' + c.id, text: c.title }), h('span', { class: 'meta' })), h('div', { class: 'body' }))));
}
function go(url) { // another page of the Command Center, without loading everything again; no url: back and forward
  leaveRadar(); if (url && url !== location.href) history.pushState(null, '', url);
  const v = viewNow(); if (v !== view) { view = v; buildView(); paint(); refresh(); }
  const at = location.hash && document.getElementById(location.hash.slice(1)); if (at) at.scrollIntoView(); else if (url) scrollTo(0, 0);
}

function renderCards() {
  const minute = Math.floor(Date.now() / 60000);
  for (const c of cards()) {
    if (c.id === 'lab' && armed) continue; // do not take a button away between the two presses
    const sig = JSON.stringify([...c.keys, ...(c.also || [])].map((k) => S[k])) + minute + (c.id === 'lab' ? JSON.stringify([...waiting]) : ''); // minute: so "5m ago" text keeps moving
    if (cache.get(c.id) === sig) continue;
    cache.set(c.id, sig);
    const sec = document.getElementById('c-' + c.id);
    if (!c.bare) {
      const f = fresh(c.keys, c.max), m = sec.querySelector('.meta'), quiet = !S[c.keys[0]]; // the card itself says that nothing is connected
      m.className = 'meta ' + (quiet ? '' : f.cls); m.textContent = quiet ? '' : f.text; m.title = f.why || '';
    }
    let body; try { body = c.render(); } catch (e) { console.error(c.id, e); body = empty('This card could not read its data'); }
    sec.querySelector('.body').replaceChildren(...[body].flat(Infinity).filter(Boolean));
  }
}

function renderBanners() {
  const b = document.getElementById('banners'), m = S._meta || {}, out = [];
  if (netErr) out.push(h('p', { class: 'banner bad', role: 'alert', text: 'Connection lost: ' + netErr + '. Showing the last data received.' }));
  if (m.demo) out.push(h('p', { class: 'banner', text: 'Demo mode: this is sample data, nothing here is real. The buttons are simulated.' }));
  const errs = Object.keys(m.errors || {}); if (errs.length) out.push(h('p', { class: 'banner bad', text: 'Unreadable data files: ' + errs.join(', ') }));
  b.replaceChildren(...out);
  ['switches', 'guide'].forEach((id) => { document.getElementById('to-' + id).hidden = !!S._meta && !m.guide; });
}
function renderCounts() { // the small numbers on the rail
  const hl = S.health || {}, set = (id, n, bad, what) => { const a = document.getElementById('to-' + id); a.querySelectorAll('.count').forEach((x) => x.remove()); if (n > 0) a.append(h('i', { class: 'count' + (bad ? ' bad' : ''), title: what, role: 'img', 'aria-label': `${n} ${what}`, text: String(n) })); };
  set('mail', num((S.inbox || {}).needs_n), false, 'mails need you'); set('apps', num(hl.total) - num(hl.up), true, 'apps are down'); set('security', alerts().length, true, 'kinds of alert to look at');
}

/* ---------- wall mode ---------- */
function wallModel() {
  const issues = [], hl = S.health, k = S.kev, b = S.backups;
  if (hl) (hl.services || []).filter((s) => !s.ok).forEach((s) => issues.push(s.name + ' is down'));
  if (b && b.stale) issues.push('Backup is stale');
  if (k && (k.hits || []).length) issues.push(`${s1(k.hits.length, 'weak spot')} to fix`);
  return issues;
}
function renderWall() {
  const app = document.getElementById('app'), d = new Date(), issues = wallModel(), hl = S.health || {}, w = S.weather, today0 = ((w || {}).daily || [])[0] || {};
  const today = ((S.brief || {}).sections || []).filter((s) => ['Calendar', 'Job matches', 'Inbox'].includes(s.title)).flatMap((s) => s.items.slice(0, 2));
  document.body.classList.toggle('night', d.getHours() >= 22 || d.getHours() < 8);
  const block = (title, items) => h('section', {}, h('h2', { text: title }), items.map((t) => h('p', { text: t })));
  app.replaceChildren(h('div', { class: 'wall-root', style: `transform:translate(${(d.getMinutes() % 5) - 2}px,${(d.getMinutes() % 3) - 1}px)` },
    h('div', { class: 'wall-clock' }, h('b', { text: `${pad(d.getHours())}:${pad(d.getMinutes())}` }), h('span', { text: d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }) })),
    h('div', { class: 'wall-wx' }, w && w.now ? [h('b', { text: Math.round(w.now.temp) + '°' }), h('span', { text: `${w.now.desc}, ${Math.round(today0.lo)}° to ${Math.round(today0.hi)}°` })] : null),
    h('div', { class: 'wall-house' }, h('p', { class: issues.length ? 'bad' : '', role: issues.length ? 'alert' : 'status', text: issues.length ? issues.slice(0, 3).join(', ') : `All ${hl.total || 0} apps are up` }), h('div', {}, (hl.services || []).map(pane))),
    h('div', { class: 'wall-side' }, block('Today', today.length ? today.slice(0, 4) : ['Nothing planned']), block('Headlines', rightNow().slice(0, 4).map((s) => s.title)))));
}

/* ---------- data loop ---------- */
async function refresh() {
  try {
    const [r, w] = await Promise.all([fetch('/api/state', { cache: 'no-store' }), view === 'home' && !WALL ? fetch('/api/switch', { cache: 'no-store' }).catch(() => null) : null]); // the switches know if Azure is on
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const seen = w ? (w.ok ? (await w.json()).hosts : null) : S.switch;
    S = await r.json(); S.switch = seen; netErr = '';
  } catch (e) { netErr = e.message || 'fetch failed'; }
  paint();
}
function paint() {
  if (WALL) return renderWall();
  renderBanners(); renderCards(); renderCounts();
  const g = (S._meta || {}).generated; document.getElementById('foot').textContent = g ? 'data fetched ' + ago(g) : '';
}
function tick() {
  if (WALL) return;
  const d = new Date(); document.getElementById('clk').textContent = `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

buildShell(); tick(); refresh();
setInterval(tick, 1000);
setInterval(() => { if (!document.hidden) refresh(); }, WALL ? 30000 : 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]'); if (!a || WALL || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || a.getAttribute('target')) return;
  const u = new URL(a.href); if (u.origin !== location.origin || u.pathname !== '/' || u.searchParams.has('wall')) return;
  e.preventDefault(); go(u.href);
});
addEventListener('popstate', () => go());
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || /input|textarea/i.test((e.target || {}).tagName || '')) return;
  if (e.key === 'r') refresh();
  if (e.key === 'n' && !WALL) go(new URL(view === 'radar' ? '/' : '/?view=radar', location.href).href);
  if (e.key === 'w') { const u = new URL(location.href); WALL ? u.searchParams.delete('wall') : u.searchParams.set('wall', '1'); location.href = u.toString(); }
});
})();
