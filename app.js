'use strict';
const $ = id => document.getElementById(id);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('ledger.' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('ledger.' + k, JSON.stringify(v)); } catch {} },
  wipe() { ['conf', 'data'].forEach(k => localStorage.removeItem('ledger.' + k)); }
};
const MONTHS = ['Farvardin', 'Ordibehesht', 'Khordad', 'Tir', 'Mordad', 'Shahrivar', 'Mehr', 'Aban', 'Azar', 'Dey', 'Bahman', 'Esfand'];
const ERR = {
  auth: 'That key does not match the one saved in the script.',
  setup: 'The script has no APP_KEY yet, or it is shorter than 16 characters.',
  missing: 'This entry has moved or was removed in the sheet. Refresh and try again.',
  amount: 'Enter an amount in Toman.', date: 'Check the date and time.',
  category: 'That category is no longer in the sheet. Refresh and pick another.',
  offline: 'No connection to Google. Check the VPN and try again.',
  reply: 'The script gave an unexpected reply. Check the address and that the latest version is deployed.'
};
let conf = store.get('conf'), data = store.get('data'), month = '', busy = false, failed = '', editing = null, cat = '', sign = -1, cashId = '';

const fmt = n => (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US');
const latin = s => String(s).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6F0).replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660);
const two = n => String(n).padStart(2, '0');
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function jalali(d) {
  const p = {};
  new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d).forEach(x => p[x.type] = x.value);
  return `${parseInt(p.year)}/${two(p.month)}/${two(p.day)}`;
}
const accName = id => (data.accounts && data.accounts[id]) || id;

async function call(action, body, c = conf) {
  let res;
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 30000);
  try {
    // text/plain keeps this a simple request; Apps Script cannot answer a CORS preflight
    res = await fetch(c.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, action, key: c.key }), signal: ctl.signal });
    res = await res.text();
  } catch { throw new Error('offline'); } finally { clearTimeout(t); }
  try { res = JSON.parse(res); } catch { throw new Error('reply'); }
  if (!res.ok) throw new Error(ERR[res.error] ? res.error : 'reply');
  return res;
}
const say = e => ERR[e.message] || ERR.reply;

async function refresh() {
  if (busy || !conf) return;
  busy = true; failed = ''; drawStatus();
  try {
    const r = await call('app.list', {});
    if (!Array.isArray(r.rows)) throw new Error('reply');
    data = { rows: r.rows, categories: r.categories, accounts: r.accounts, at: Date.now() };
    store.set('data', data);
  } catch (e) { failed = say(e); }
  busy = false; draw();
}

function months() {
  const s = new Set(data.rows.map(r => r.jdate.slice(0, 7)));
  s.add(jalali(new Date()).slice(0, 7));
  return [...s].filter(m => /^\d{4}\/\d\d$/.test(m)).sort();
}
// Same definitions as the Monthly tab
const isIncome = r => r.amount > 0 && r.category !== 'Transfer';
const isSpend = r => r.amount < 0 && r.category !== 'Transfer' && r.category !== 'Savings & investment';

function pair(dl, name, value) { const d = el('div'); d.append(el('dt', '', name), el('dd', '', value)); dl.append(d); }

function draw() {
  $('setup').hidden = !!conf; $('app').hidden = !conf;
  if (!conf) return;
  if (!data) data = { rows: [], categories: [], accounts: {}, at: 0 };
  const ms = months();
  if (!ms.includes(month)) month = ms[ms.length - 1];
  const i = ms.indexOf(month);
  $('prev').disabled = i <= 0; $('next').disabled = i >= ms.length - 1;
  $('month').textContent = `${MONTHS[+month.slice(5) - 1]} ${month.slice(0, 4)}`;

  const bal = {};
  data.rows.forEach(r => { if (r.balance != null) bal[r.account] = r.balance; });
  $('balances').replaceChildren();
  Object.keys(bal).forEach(a => pair($('balances'), accName(a), fmt(bal[a])));

  const rows = data.rows.filter(r => r.jdate.startsWith(month));
  const inc = rows.filter(isIncome).reduce((s, r) => s + r.amount, 0);
  const out = -rows.filter(isSpend).reduce((s, r) => s + r.amount, 0);
  $('totals').replaceChildren();
  pair($('totals'), 'Income', fmt(inc)); pair($('totals'), 'Spent', fmt(out)); pair($('totals'), 'Net', fmt(inc - out));
  drawFilters(); drawStatus(); drawList(); drawSum(rows, out);
}

function drawStatus() {
  const s = $('status');
  s.classList.toggle('bad', !!failed && !busy);
  const when = data && data.at ? new Date(data.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  s.textContent = busy ? 'Updating…' : failed ? `${failed}${when ? ` Showing data from ${when}.` : ''}` : `Toman. Updated ${when}. Tap to refresh.`;
}

function options(sel, list) {
  const v = sel.value;
  sel.replaceChildren(...list.map(([val, txt]) => { const o = el('option', '', txt); o.value = val; return o; }));
  sel.value = list.some(x => x[0] === v) ? v : '';
}
function drawFilters() {
  options($('acc'), [['', 'All accounts'], ...[...new Set(data.rows.map(r => r.account))].map(a => [a, accName(a)])]);
  const n = data.rows.filter(r => !r.category).length;
  options($('cat'), [['', 'All categories'], ['?', `No category (${n})`], ...data.categories.map(c => [c, c])]);
}

function drawList() {
  const q = latin($('q').value).trim().toLowerCase(), num = q.replace(/[,\s]/g, ''), a = $('acc').value, c = $('cat').value;
  const all = q || c === '?'; // a search and the to-do filter cover every month
  const rows = data.rows.filter(r => (all || r.jdate.startsWith(month)) && (!a || r.account === a) &&
    (!c || (c === '?' ? !r.category : r.category === c)) &&
    (!q || latin(`${r.note} ${r.category}`).toLowerCase().includes(q) || (/^\d+$/.test(num) && String(Math.abs(r.amount)).includes(num))))
    .sort((x, y) => (y.jdate + y.time).localeCompare(x.jdate + x.time) || y.row - x.row);
  const box = $('list'); box.replaceChildren();
  if (!rows.length) { box.append(el('p', 'empty', busy ? 'Loading your entries…' : 'No entries match. Change the month or clear the filters.')); return; }
  let day = '', cur;
  const frag = document.createDocumentFragment();
  rows.forEach(r => {
    if (r.jdate !== day) {
      day = r.jdate;
      const sec = el('section', 'day'), h = el('h3', '', String(+day.slice(8)));
      const g = new Date(r.date + 'T12:00');
      h.append(el('small', '', all ? MONTHS[+day.slice(5, 7) - 1].slice(0, 7) : isNaN(g) ? '' : g.toLocaleDateString('en-GB', { weekday: 'short' })));
      cur = el('div'); sec.append(h, cur); frag.append(sec);
    }
    const b = el('button', 'row');
    b.append(el('b', '', r.note || r.category || 'No note'), el('span', r.amount > 0 ? 'amt in' : 'amt', (r.amount > 0 ? '+' : '') + fmt(r.amount)),
      el('small', r.category ? '' : 'todo', r.category || 'Set category'), el('small', '', `${accName(r.account)} ${r.time}${r.gap ? ', SMS missing before' : ''}`));
    b.onclick = () => openEdit(r);
    cur.append(b);
  });
  box.append(frag);
}

function drawSum(rows, total) {
  const by = {};
  rows.filter(isSpend).forEach(r => { const k = r.category || ''; by[k] = (by[k] || 0) - r.amount; });
  const box = $('viewSum'); box.replaceChildren();
  const ks = Object.keys(by).sort((a, b) => by[b] - by[a]);
  if (!ks.length) { box.append(el('p', 'empty', 'No spending recorded in this month yet.')); return; }
  ks.forEach(k => {
    const b = el('button', 'crow'), s = el('span'), m = el('meter');
    m.max = by[ks[0]]; m.value = by[k]; m.setAttribute('aria-hidden', 'true');
    s.append(el('span', '', k || 'No category'), el('b', '', `${fmt(by[k])}  (${Math.round(by[k] / total * 100)}%)`));
    b.append(s, m);
    b.onclick = () => { $('cat').value = k || '?'; $('q').value = ''; tab(true); drawList(); };
    box.append(b);
  });
}
function tab(list) {
  $('viewList').hidden = !list; $('viewSum').hidden = list;
  $('tabList').setAttribute('aria-pressed', list); $('tabSum').setAttribute('aria-pressed', !list);
}

function drawCats() {
  $('dCats').replaceChildren(...data.categories.map(c => {
    const b = el('button', '', c); b.type = 'button'; b.setAttribute('aria-pressed', c === cat);
    b.onclick = () => { cat = cat === c ? '' : c; drawCats(); };
    return b;
  }));
}
function drawSign() { $('kOut').setAttribute('aria-pressed', sign < 0); $('kIn').setAttribute('aria-pressed', sign > 0); }
function openEdit(r) {
  editing = r; cat = r.category; $('dErr').textContent = '';
  $('cashFields').hidden = true; $('dDel').hidden = r.account !== 'CASH'; $('dDel').textContent = 'Delete';
  $('dTitle').textContent = `${r.amount > 0 ? '+' : ''}${fmt(r.amount)} Toman`;
  $('dMeta').textContent = `${accName(r.account)}, ${r.jdate} at ${r.time}`;
  $('dNote').value = r.note; drawCats(); $('dlg').showModal(); $('dlg').scrollTop = 0;
}
function openCash() {
  editing = null; cat = ''; sign = -1; $('dErr').textContent = '';
  cashId = Date.now().toString(36) + '-' + [...crypto.getRandomValues(new Uint8Array(4))].map(x => x.toString(16).padStart(2, '0')).join('');
  $('cashFields').hidden = false; $('dDel').hidden = true;
  $('dTitle').textContent = 'Add cash'; $('dMeta').textContent = '';
  const d = new Date();
  $('dWhen').value = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
  $('dAmt').value = $('dNote').value = ''; drawSign(); drawCats(); $('dlg').showModal();
}
async function send(fn) {
  $('dSave').disabled = $('dDel').disabled = true; $('dErr').textContent = ''; $('dSave').textContent = 'Saving…';
  try { await fn(); $('dlg').close(); refresh(); }
  catch (e) { $('dErr').textContent = say(e); }
  $('dSave').disabled = $('dDel').disabled = false; $('dSave').textContent = 'Save';
}

$('dForm').onsubmit = ev => {
  ev.preventDefault();
  const note = $('dNote').value.trim();
  if (editing) {
    const r = editing;
    return void send(async () => {
      await call('app.update', { id: r.key, row: r.row, category: cat, note });
      const cur = data.rows.find(x => x.key === r.key && x.row === r.row);
      if (cur) { cur.category = cat; cur.note = note; store.set('data', data); draw(); }
    });
  }
  const amt = parseInt(latin($('dAmt').value).replace(/\D/g, ''), 10), w = $('dWhen').value;
  if (!amt) { $('dErr').textContent = ERR.amount; return; }
  if (!w) { $('dErr').textContent = ERR.date; return; }
  send(() => call('app.cash', { id: cashId, amount: sign * amt, date: w.slice(0, 10), time: w.slice(11, 16), jdate: jalali(new Date(w)), category: cat, note }));
};
$('dDel').onclick = () => {
  if ($('dDel').textContent === 'Delete') { $('dDel').textContent = 'Tap again to delete'; return; }
  const r = editing; send(() => call('app.delete', { id: r.key, row: r.row }));
};
$('dAmt').oninput = e => { const n = latin(e.target.value).replace(/\D/g, '').slice(0, 11); e.target.value = n ? Number(n).toLocaleString('en-US') : ''; };
$('kOut').onclick = () => { sign = -1; drawSign(); }; $('kIn').onclick = () => { sign = 1; drawSign(); };
$('dCancel').onclick = () => $('dlg').close();
$('add').onclick = openCash;
$('status').onclick = refresh;
$('tabList').onclick = () => tab(true); $('tabSum').onclick = () => tab(false);
$('q').oninput = $('acc').onchange = $('cat').onchange = drawList;
$('prev').onclick = () => { const m = months(); month = m[m.indexOf(month) - 1]; draw(); };
$('next').onclick = () => { const m = months(); month = m[m.indexOf(month) + 1]; draw(); };
$('logout').onclick = () => {
  if ($('logout').textContent !== 'Tap again to disconnect') { $('logout').textContent = 'Tap again to disconnect'; return; }
  store.wipe(); conf = data = null; month = ''; $('logout').textContent = 'Disconnect this phone'; draw();
};
$('setupForm').onsubmit = async ev => {
  ev.preventDefault();
  const c = { url: $('fUrl').value.trim(), key: $('fKey').value.trim() };
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(c.url)) { $('setupErr').textContent = 'The address must start with https://script.google.com/macros/s/ and end with /exec.'; return; }
  $('setupBtn').disabled = true; $('setupErr').textContent = '';
  try { await call('app.list', {}, c); conf = c; store.set('conf', c); $('fKey').value = ''; draw(); refresh(); }
  catch (e) { $('setupErr').textContent = say(e); }
  $('setupBtn').disabled = false;
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && data && Date.now() - data.at > 60000 && !$('dlg').open) refresh(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
draw(); refresh();
