/* The switches of the lab guide (/guide). Every <span data-sw="MACHINE/NAME"> gets a switch that is lit while the thing runs, and a small button that restarts it.
 * data-with="NAME NAME": helpers that belong to it alone. They stop and start together with it.
 * <div data-sw-list="MACHINE/START-OF-NAME"> is filled with one row for every name that begins so. <span data-sw-count> says how many of its .board are on.
 * What the machines send only reaches the page as text. */
(() => {
'use strict';
const WORD = { on: 'On', off: 'Off', unknown: 'Not known', starting: 'Starting', stopping: 'Stopping', restarting: 'Restarting' };
const LABEL = { on: 'Start', off: 'Stop', restart: 'Restart' }, DOING = { on: 'starting', off: 'stopping', restart: 'restarting' };
const SILENT_S = 30; // the machines report every 5 seconds
const NS = 'http://www.w3.org/2000/svg';
let hosts = null;
const pressed = new Map(); // key -> {state before, show, until}: the switch answers at once, the machine some seconds later

const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const split = (key) => { const i = key.indexOf('/'); return [key.slice(0, i), key.slice(i + 1)]; };
const nameOf = (el) => el.dataset.name || split(el.dataset.sw)[1];

function look(key) {
  if (!hosts) return { word: 'The Command Center does not answer', can: [] };
  const [host, id] = split(key), h = hosts[host], it = h && h.items[id];
  if (!h || h.age > SILENT_S) return { word: 'Off, or does not answer', can: [] };
  if (!it) return { word: 'Not there', can: [] };
  const p = pressed.get(key);
  if (p && (p.until < Date.now() || it.state !== p.from)) pressed.delete(key);
  const state = pressed.has(key) ? p.show : it.state, calm = !(state in WORD) || ['on', 'off', 'unknown'].includes(state);
  return { state, word: WORD[state] || state, note: it.note, can: calm ? it.can.filter((a) => state === 'unknown' ? a !== 'restart' : (a === 'on') === (state === 'off')) : [] };
}

function users(host, ids) { // what runs and needs one of these
  const items = (hosts[host] || {}).items || {};
  return Object.keys(items).filter((i) => !ids.includes(i) && items[i].state === 'on' && (items[i].needs || []).some((n) => ids.includes(n)));
}

async function press(el, action, again) {
  const key = el.dataset.sw, [host, id] = split(key), all = [id, ...(el.dataset.with || '').split(' ').filter(Boolean)], by = action === 'off' ? users(host, all) : [];
  const ask = [action !== 'on' && el.dataset.warn, by.length && `It is needed by: ${by.join(', ')}.`].filter(Boolean).join('\n\n');
  if (!again && (action === 'off' || ask) && !confirm(`${LABEL[action]} ${nameOf(el)}?${ask ? '\n\n' + ask : ''}`)) return;
  const headers = { 'X-Requested-With': 'command-center', 'X-Lab-Token': localStorage.getItem('labToken') || '' };
  try {
    let r;
    for (const i of action === 'restart' ? [id] : all) {
      r = await fetch(`/api/switch/${host}/${action}/${i}`, { method: 'POST', headers });
      if (!r.ok) break;
    }
    if (r.status === 401 && !again) {
      const t = prompt('Only once in this browser: paste your lab token. The command that copies it stands at the top of the page Switches.');
      if (t) { localStorage.setItem('labToken', t.trim()); return press(el, action, true); }
      return;
    }
    if (r.status === 401) localStorage.removeItem('labToken');
    if (!r.ok) return alert((await r.json().catch(() => ({}))).error || 'That did not work');
    pressed.set(key, { from: hosts[host].items[id].state, show: DOING[action], until: Date.now() + 30000 });
    paint();
  } catch { alert('The Command Center does not answer'); }
}

function button(el, action, state) {
  const b = make('button'), flip = action !== 'restart' && (state === 'on' || state === 'off'); b.type = 'button';
  if (flip) { b.className = 'toggle'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(state === 'on')); b.setAttribute('aria-label', nameOf(el)); }
  else { b.className = 'btn'; b.textContent = LABEL[action]; b.setAttribute('aria-label', `${LABEL[action]} ${nameOf(el)}`); }
  if (action === 'restart') { // a round arrow, from the pictures in the page
    const s = document.createElementNS(NS, 'svg'), u = document.createElementNS(NS, 'use');
    s.setAttribute('class', 'icon'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); u.setAttribute('href', '#i-rotate-cw'); s.append(u);
    b.className = 'btn square'; b.title = 'Restart'; b.replaceChildren(s);
  }
  b.addEventListener('click', () => press(el, action)); return b;
}

function paint() {
  for (const list of document.querySelectorAll('[data-sw-list]')) {
    const [host, start] = split(list.dataset.swList), h = (hosts || {})[host];
    const ids = h ? Object.keys(h.items).filter((i) => i.startsWith(start)).sort() : [];
    if (list.dataset.ids === ids.join()) continue;
    list.dataset.ids = ids.join();
    list.replaceChildren(...ids.map((i) => {
      const row = make('div'), dt = make('dt', '', i.slice(start.length)), dd = make('dd'), sw = make('span');
      sw.dataset.sw = `${host}/${i}`; sw.dataset.name = i.slice(start.length); dd.append(sw); row.append(dt, dd); return row;
    }));
  }
  for (const el of document.querySelectorAll('[data-sw]')) {
    const v = look(el.dataset.sw), sig = JSON.stringify(v);
    if (el.dataset.sig === sig) continue; // a button must not vanish under the finger
    const focus = el.contains(document.activeElement), flips = v.can.includes('on') !== v.can.includes('off') && (v.state === 'on' || v.state === 'off');
    el.dataset.sig = sig; el.dataset.state = v.state || ''; el.classList.add('sw');
    const lamp = make('i', 'lamp' + (v.state === 'on' ? ' on' : v.can.length || v.state === 'off' ? '' : v.state ? ' half' : ''));
    const buttons = [...v.can].sort((a, b) => (b === 'restart') - (a === 'restart')).map((a) => button(el, a, v.state)); // the switch stands last, in one line with the others
    el.replaceChildren(...(flips ? [] : [lamp, make('span', '', v.word)]), ...buttons, ...(v.note ? [make('em', '', v.note)] : []));
    if (focus && buttons.length) buttons[buttons.length - 1].focus({ preventScroll: true });
  }
  for (const el of document.querySelectorAll('[data-sw-count]')) {
    const all = [...el.closest('.board').querySelectorAll('[data-sw]')], known = all.some((x) => x.dataset.state);
    el.textContent = known ? `${all.filter((x) => x.dataset.state === 'on').length} of ${all.length} on` : 'Does not answer';
  }
}

async function refresh() {
  try { const r = await fetch('/api/switch', { cache: 'no-store' }); hosts = r.ok ? (await r.json()).hosts : null; } catch { hosts = null; }
  paint();
}
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
