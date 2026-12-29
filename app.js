'use strict';
const $ = id => document.getElementById(id);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('ledger.' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('ledger.' + k, JSON.stringify(v)); } catch {} },
  wipe() { ['conf', 'data', 'pairs', 'queue'].forEach(k => localStorage.removeItem('ledger.' + k)); }
};
const MONTHS = ['Farvardin', 'Ordibehesht', 'Khordad', 'Tir', 'Mordad', 'Shahrivar', 'Mehr', 'Aban', 'Azar', 'Dey', 'Bahman', 'Esfand'];
const ERR = {
  name: 'Enter a name.', day: 'Enter a day from 1 to 31.', until: 'Write the last month like 1406/03, or leave it empty.', choose: 'Choose at least one item.',

  auth: 'That key does not match the one saved in the script.',
  setup: 'The script has no APP_KEY yet, or it is shorter than 16 characters.',
  missing: 'This entry has moved or was removed in the sheet. Refresh and try again.',
  amount: 'Enter an amount in Toman.', date: 'Check the date and time.',
  category: 'That category is no longer in the sheet. Refresh and pick another.',
  offline: 'No connection to Google. Check the VPN and try again.',
  reply: 'The script gave an unexpected reply. Check the address and that the latest version is deployed.'
};
let conf = store.get('conf'), base = store.get('data'), queue = store.get('queue') || [], data = null, month = '', busy = false, failed = '', retry = 0, editing = null, cat = '', sign = -1, cashId = '', hints = {}, notice = null;
const newId = () => Date.now().toString(36) + '-' + [...crypto.getRandomValues(new Uint8Array(4))].map(x => x.toString(16).padStart(2, '0')).join('');
const short = r => r.note || r.category || accName(r.account);
const todayJ = () => jalali(new Date());

const fmt = n => (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US');
const { latin, TR } = Logic;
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
const say = e => e.text || ERR[e.message] || ERR.reply;

const EMPTY = { rows: [], categories: [], accounts: {}, limits: {}, owed: [], bills: [], at: 0 };
const rebuild = () => { data = Logic.replay({ ...EMPTY, ...base }, queue); };
const keep = () => { store.set('data', base); store.set('queue', queue); };

// Every change is shown and stored on the phone at once, then sent to the sheet in the background
function push(action, body) {
  queue.push({ action, body }); keep(); rebuild(); draw(); sync(false);
}
const GONE = ['missing', 'category', 'amount', 'date', 'bank', 'action']; // the sheet refused it: trying again will not help
async function sync(full) {
  if (busy || !conf) return;
  busy = true; failed = ''; clearTimeout(retry); drawStatus();
  let refused = '';
  const mine = conf, left = () => { if (conf !== mine) throw new Error('left'); }; // disconnected while waiting
  try {
    do {
      while (queue.length) {
        const op = queue[0];
        try {
          await call(op.action, op.body); left();
          base = Logic.replay({ ...EMPTY, ...base }, [op]);
          if (op.body.op === 'remove') full = true;
        } catch (e) {
          left();
          if (!GONE.includes(e.message)) throw e;
          if (!(e.message === 'missing' && (op.body.op === 'remove' || op.action === 'app.delete'))) refused = `One change was not saved. ${say(e)}`;
          full = true;
        }
        queue.shift(); keep(); drawStatus();
      }
      if (full) {
        const r = await call('app.list', {}); left();
        if (!Array.isArray(r.rows)) throw new Error('reply');
        base = { rows: r.rows, categories: r.categories, accounts: r.accounts, limits: r.limits || {}, owed: r.owed || [], bills: r.bills || [], at: Date.now() };
        full = false; keep(); rebuild(); matchTransfers();
      }
    } while (queue.length);
    failed = refused;
  } catch (e) {
    failed = conf === mine ? say(e) : '';
    if (conf === mine && queue.length && e.message !== 'auth') retry = setTimeout(() => sync(false), 20000);
  }
  busy = false; if (conf) { rebuild(); draw(); if (conf !== mine) sync(true); }
}
const refresh = () => sync(true);

function months() {
  const s = new Set(data.rows.map(r => r.jdate.slice(0, 7)));
  s.add(jalali(new Date()).slice(0, 7));
  return [...s].filter(m => /^\d{4}\/\d\d$/.test(m)).sort();
}
// Same definitions as the Monthly tab
const isIncome = r => r.amount > 0 && r.category !== 'Transfer';
const isSpend = r => r.amount < 0 && r.category !== 'Transfer' && r.category !== 'Savings & investment';

function pair(dl, name, value) { const d = el('div'); d.append(el('dt', '', name), el('dd', '', value)); dl.append(d); }

const balances = () => { const b = {}; data.rows.forEach(r => { if (r.balance != null) b[r.account] = r.balance; }); return b; };
const sum = l => l.reduce((s, x) => s + x, 0);
const mName = m => MONTHS[+m.slice(5) - 1];
const card = (...kids) => { const c = el('div', 'card'); c.append(...kids); return c; };
const head = (t, side) => { const h = el('div', 'head'); h.append(el('h2', '', t), el('span', '', side || '')); return h; };
const dayCount = m => Logic.ord(Logic.monthKey(m, 1) + '/01') - Logic.ord(m + '/01');
const unsorted = () => data.rows.filter(r => !r.category).sort(newest);
const newest = (x, y) => (y.jdate + y.time).localeCompare(x.jdate + x.time) || y.row - x.row;

function draw() {
  $('setup').hidden = !!conf; $('app').hidden = !conf;
  if (!conf) return;
  if (!data) rebuild();
  hints = Logic.suggest(data.rows, data.categories);
  const ms = months(), t = todayJ(), cur = t.slice(0, 7);
  if (!ms.includes(month)) month = ms[ms.length - 1];

  const bal = balances(), have = sum(Object.values(bal));
  const due = -sum(Logic.bills(data.bills, data.rows, cur, t).filter(b => !b.done && b.item.amount < 0).map(b => b.item.amount));
  $('heroLabel').textContent = data.bills.length ? `Free to spend until ${dayCount(cur)} ${mName(cur)}` : 'In your banks';
  $('hero').textContent = fmt(have - due);
  $('heroSub').textContent = data.bills.length ? `${fmt(have)} in the bank, ${fmt(due)} in bills` : 'Add bills in Plan to see what is free';
  $('balances').replaceChildren(); $('balances').hidden = !Object.keys(bal).length;
  Object.keys(bal).forEach(a => pair($('balances'), accName(a), fmt(bal[a])));
  const todo = unsorted(), ready = todo.filter(r => hints[r.key]).length;
  $('sort').hidden = !todo.length;
  $('sortN').textContent = todo.length === 1 ? '1 entry to sort' : `${todo.length} entries to sort`;
  $('sortSub').textContent = ready ? `${ready === todo.length ? (ready === 1 ? 'A category is' : 'Categories are') : `${ready} ${ready === 1 ? 'category is' : 'categories are'}`} already suggested` : 'Tap to set the category';

  $('month').textContent = `${mName(month)} ${month.slice(0, 4)}`;
  const rows = data.rows.filter(r => r.jdate.startsWith(month));
  const inc = sum(rows.filter(isIncome).map(r => r.amount)), out = -sum(rows.filter(isSpend).map(r => r.amount));
  $('totals').replaceChildren();
  pair($('totals'), 'Income', fmt(inc)); pair($('totals'), 'Spent', fmt(out)); pair($('totals'), 'Net', fmt(inc - out));
  drawFilters(); drawStatus(); drawList(); drawSum(); drawBills(); drawOwed();
}

function drawStatus() {
  const s = $('status');
  s.classList.toggle('bad', !!failed && !busy);
  const when = data && data.at ? new Date(data.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  s.textContent = busy ? (queue.length ? `Saved on this phone. Sending ${queue.length} to the sheet…` : 'Updating…') : failed && queue.length ? `${failed} ${queue.length === 1 ? 'One change is' : `${queue.length} changes are`} saved on this phone and will be sent later.` : failed ? `${failed}${when ? ` Showing data from ${when}.` : ''}` : `Updated ${when}. Tap to refresh.`;
}

function options(sel, list) {
  const v = sel.value;
  sel.replaceChildren(...list.map(([val, txt]) => { const o = el('option', '', txt); o.value = val; return o; }));
  sel.value = list.some(x => x[0] === v) ? v : '';
}
function drawFilters() {
  options($('acc'), [['', 'All accounts'], ...[...new Set(data.rows.map(r => r.account))].map(a => [a, accName(a)])]);
  const n = data.rows.filter(r => !r.category).length;
  options($('mon'), [['', 'All months'], ...months().reverse().map(m => [m, `${mName(m)} ${m.slice(0, 4)}`])]);
  options($('cat'), [['', 'All categories'], ['?', `No category (${n})`], ...data.categories.map(c => [c, c])]);
}

let shown = 10; // days on screen; older ones load on request
function drawList() {
  const q = latin($('q').value).trim().toLowerCase(), num = q.replace(/[,\s]/g, ''), a = $('acc').value, c = $('cat').value, m = $('mon').value;
  const rows = data.rows.filter(r => (!m || r.jdate.startsWith(m)) && (!a || r.account === a) &&
    (!c || (c === '?' ? !r.category : r.category === c)) &&
    (!q || latin(`${r.note} ${r.category}`).toLowerCase().includes(q) || (/^\d+$/.test(num) && String(Math.abs(r.amount)).includes(num)))).sort(newest);
  drawNotice();
  $('listTitle').textContent = $('filters').hidden ? 'Recent' : `${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}`;
  const box = $('list'); box.replaceChildren();
  if (!rows.length) { box.append(el('p', 'empty', busy ? 'Loading your entries…' : 'No entries match. Change the search or the filters.')); return; }
  const days = [...new Set(rows.map(r => r.jdate))], t = todayJ(), n0 = Logic.ord(t);
  days.slice(0, shown).forEach(day => {
    const list = rows.filter(r => r.jdate === day), sec = el('section', 'day'), h = el('h3'), g = new Date(list[0].date + 'T12:00'), ago = n0 - Logic.ord(day);
    const net = sum(list.filter(r => isSpend(r) || isIncome(r)).map(r => r.amount));
    const name = ago === 0 ? 'Today' : ago === 1 ? 'Yesterday' : isNaN(g) ? '' : g.toLocaleDateString('en-GB', { weekday: 'long' });
    h.append(el('span', '', `${name}${name ? ', ' : ''}${+day.slice(8)} ${mName(day.slice(0, 7))}`), el('span', '', net ? (net > 0 ? '+' : '') + fmt(net) : ''));
    const box2 = card(); sec.append(h, box2);
    list.forEach(r => {
      const b = el('button', 'row');
      b.append(el('b', '', r.note || r.category || 'No note'), el('span', r.amount > 0 ? 'amt in' : 'amt', (r.amount > 0 ? '+' : '') + fmt(r.amount)),
        el('small', r.category ? '' : 'todo', r.category || 'Needs a category'), el('small', '', `${accName(r.account)} ${r.time}${r.gap ? ', SMS missing' : ''}`));
      b.onclick = () => openEdit(r);
      box2.append(b);
      const s = hints[r.key];
      if (s && c === '?') {
        const line = el('div', 'sugline'), ok = el('button', 'small', `Set ${s.category}`);
        line.append(el('span', '', s.note ? `${s.why}: ${s.note}` : s.why), ok); ok.onclick = () => accept([r]); box2.append(line);
      }
    });
    box.append(sec);
  });
  if (days.length > shown) { const b = el('button', 'ghost more-days', 'Show earlier entries'); b.onclick = () => { shown += 15; drawList(); }; box.append(b); }
}
function searching(on) {
  $('filters').hidden = !on; $('top').hidden = on; $('find').setAttribute('aria-expanded', on);
  $('find').setAttribute('aria-label', on ? 'Close search' : 'Search entries');
  $('find').firstElementChild.replaceChildren(); // redrawn as a cross or a lens
  (on ? ['M6 6l10 10M16 6L6 16'] : ['M15.500 9.500a6 6 0 1 1-12 0a6 6 0 1 1 12 0M14 14l5 5']).forEach(d => { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); $('find').firstElementChild.append(p); });
  if (!on) ['q', 'mon', 'acc', 'cat'].forEach(i => { $(i).value = ''; });
  shown = 10; drawList();
}

const bulk = list => ({ items: list.map(([r, category, note]) => ({ id: r.key, row: r.row, category, note })) });
const accept = rows => push('app.bulk', bulk(rows.map(r => [r, hints[r.key].category, hints[r.key].note])));

// Moves between your own banks become Transfer by themselves. Each pair is touched once, so undo sticks.
function matchTransfers() {
  const seen = new Set(store.get('pairs') || []);
  const pairs = Logic.transfers(data.rows).filter(p => !seen.has(p[0].key));
  if (!pairs.length) return;
  queue.push({ action: 'app.bulk', body: bulk(pairs.flat().map(r => [r, TR])) }); keep(); rebuild();
  store.set('pairs', [...seen, ...pairs.map(p => p[0].key)].slice(-300));
  notice = pairs;
}
function drawNotice() {
  const box = $('notice'); box.replaceChildren();
  const todo = data.rows.filter(r => hints[r.key]);
  if (notice) {
    const p = notice, b = el('button', '', 'Undo');
    box.append(el('span', '', p.length === 1 ? `${fmt(p[0][1].amount)} from ${accName(p[0][0].account)} to ${accName(p[0][1].account)} was set to Transfer.` : `${p.length} moves between your banks were set to Transfer.`), b);
    b.onclick = () => { notice = null; push('app.bulk', bulk(p.flat().map(r => [r, '']))); };
  } else if (todo.length > 1 && $('cat').value === '?') {
    const b = el('button', '', `Accept all ${todo.length}`);
    box.append(el('span', '', 'Check the suggestions below, then accept them together.'), b);
    b.onclick = () => accept(todo);
  }
  box.hidden = !box.childNodes.length;
}

function catRow(name, value, share, extra, cls) {
  const b = el('button', 'crow' + (cls ? ' ' + cls : '')), s = el('span'), n = el('span', '', name);
  n.dir = 'auto'; s.append(n, el('b', '', value)); b.append(s);
  if (share != null) {
    const t = el('span', 'track'), v = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    r.setAttribute('width', `${Math.min(1, share) * 100}%`); r.setAttribute('height', '8'); r.setAttribute('rx', '4'); v.setAttribute('aria-hidden', 'true'); v.append(r); t.append(v); b.append(t);
  }
  if (extra) b.append(el('small', '', extra));
  return b;
}
function billRow(name, sub, amount, done, late) {
  const b = el('button', 'bill' + (done ? ' done' : '')), d = el('i', 'dot'), v = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path'), s = el('span', '', name);
  v.setAttribute('viewBox', '0 0 14 14'); v.setAttribute('aria-hidden', 'true'); p.setAttribute('d', 'M3 7.500l2.800 2.800L11 4.500'); v.append(p); d.append(v);
  s.dir = 'auto'; s.append(el('small', late ? 'late' : '', sub));
  b.append(d, s, el('b', amount > 0 && !done ? 'in' : '', (amount > 0 ? '+' : '') + fmt(amount).replace('−', '')));
  return b;
}
function spentBy(m) {
  const by = {};
  data.rows.filter(r => r.jdate.startsWith(m) && isSpend(r)).forEach(r => { by[r.category] = (by[r.category] || 0) - r.amount; });
  return by;
}
function drawSum() {
  const by = spentBy(month), box = $('budget'), lim = data.limits, t = todayJ(); box.replaceChildren();
  const left = month === t.slice(0, 7) ? dayCount(month) - +t.slice(8) : -1;
  const set = Object.keys(lim).filter(k => lim[k] > 0).sort((a, b) => (by[b] || 0) / lim[b] - (by[a] || 0) / lim[a]);
  const rest = Object.keys(by).filter(k => !(lim[k] > 0)).sort((a, b) => by[b] - by[a]);
  box.append(head('Budget', left > 0 ? `${left} ${left === 1 ? 'day' : 'days'} left` : left === 0 ? 'Last day' : ''));
  if (set.length) box.append(card(...set.map(k => {
    const u = by[k] || 0, l = lim[k] - u, b = catRow(k, l >= 0 ? `${fmt(l)} left` : `${fmt(-l)} over`, u / lim[k], `${fmt(u)} of ${fmt(lim[k])}`, l < 0 ? 'over' : '');
    b.onclick = () => askLimit(k); return b;
  })));
  else box.append(el('p', 'hint', 'Tap a category below to set a monthly limit.'));
  if (rest.length) {
    if (set.length) box.append(el('h2', '', 'Without a limit'));
    box.append(card(...rest.map(k => { const b = catRow(k || 'No category', fmt(by[k]), by[k] / by[rest[0]]); b.onclick = () => (k in lim ? askLimit(k) : showCat(k)); return b; })));
  } else if (!set.length) box.append(el('p', 'hint', 'No spending recorded in this month yet.'));
  const none = Object.keys(lim).filter(k => !(lim[k] > 0) && !by[k]);
  if (none.length) { const b = el('button', 'ghost', 'Set a limit for another category'); b.onclick = () => ask({ title: 'Choose a category', fields: [{ id: 'k', label: 'Category', type: 'select', value: none[0], options: none.map(k => [k, k]) }, { id: 'limit', label: 'Monthly limit in Toman', type: 'money', value: '' }], save: v => { if (!v.limit) throw new Error('amount'); push('app.limit', { category: v.k, limit: v.limit }); } }); box.append(b); }
}
function showCat(k) { tab('viewHome'); searching(true); $('cat').value = k || '?'; $('mon').value = month; drawList(); window.scrollTo(0, 0); }
function askLimit(k) {
  const prev = Logic.monthKey(month, -1), was = spentBy(prev)[k] || 0;
  ask({
    title: k, text: `You spent ${fmt(was)} Toman on this in ${MONTHS[+prev.slice(5) - 1]}. The limit applies to every month. Enter 0 to remove it.`,
    fields: [{ id: 'limit', label: 'Monthly limit in Toman', type: 'money', value: data.limits[k] || '' }],
    more: [['Show entries', () => showCat(k)]],
    save: v => push('app.limit', { category: k, limit: v.limit })
  });
}

function drawBills() {
  const box = $('bills'), t = todayJ(), cur = t.slice(0, 7), list = Logic.bills(data.bills, data.rows, month, t); box.replaceChildren();
  const out = -sum(list.filter(b => !b.done && b.item.amount < 0).map(b => b.item.amount));
  box.append(head('Bills', list.length ? (out ? `${fmt(out)} to pay` : 'All paid') : ''));
  if (list.length) box.append(card(...list.map(b => {
    const i = b.item, word = i.amount > 0 ? 'Received' : 'Paid', at = `${b.day} ${mName(month)}`;
    const say = b.entry ? `${word} on ${+b.entry.jdate.slice(8)} ${mName(b.entry.jdate.slice(0, 7))}${b.entry.amount !== i.amount ? `, ${fmt(Math.abs(b.entry.amount))}` : ''}` : b.done ? `Marked as ${word.toLowerCase()}` : b.late ? `Was due on ${at}` : `${i.amount > 0 ? 'Expected' : 'Due'} on ${at}`;
    const x = billRow(i.name, say, i.amount, b.done, b.late); x.onclick = () => askBill(i, b); return x;
  })));
  else box.append(el('p', 'hint', 'Add rent, salary, installments or anything else that repeats every month.'));
  const found = month === cur ? Logic.findRecurring(data.rows, data.bills, cur, t) : [];
  if (found.length) box.append(el('h2', '', 'Looks monthly in your ledger'), card(...found.map(f => find(f.name, `${f.amount > 0 ? '+' : ''}${fmt(f.amount)}, around day ${f.day}`, 'Add', () => push('app.bill', { op: 'save', id: newId(), name: f.name, amount: f.amount, day: f.day, category: f.category })))));
  const add = el('button', 'ghost', 'Add a bill'); add.onclick = () => askBill(null); box.append(add);
}
function askBill(i, b) {
  const id = i && i.id ? i.id : newId(), old = i && i.id;
  ask({
    title: old ? i.name : 'Add a monthly item',
    fields: [
      { id: 'dir', label: 'Direction', type: 'select', value: i && i.amount > 0 ? '1' : '-1', options: [['-1', 'I pay'], ['1', 'I receive']] },
      { id: 'name', label: 'Name (the same word as in your notes helps matching)', value: i ? i.name : '' },
      { id: 'amount', label: 'Amount in Toman', type: 'money', value: i ? Math.abs(i.amount) : '' },
      { id: 'day', label: 'Day of the Jalali month', type: 'number', value: i ? i.day : '' },
      { id: 'category', label: 'Category', type: 'select', value: i ? i.category : '', options: [['', 'None'], ...data.categories.map(c => [c, c])] },
      { id: 'until', label: 'Last month, for installments (for example 1406/03)', value: i && i.until || '' }
    ],
    more: old && !(b && b.entry) ? [[b.done ? 'Mark as not paid this month' : i.amount > 0 ? 'Mark as received this month' : 'Mark as paid this month', () => push('app.bill', { op: b.done ? 'unpaid' : 'paid', id, month }), true]] : [],
    del: old ? ['Remove', () => push('app.bill', { op: 'remove', id })] : null,
    save: v => {
      if (!v.name) throw new Error('name');
      const u = latin(v.until).trim().replace(/^(\d{4})[/-](\d)$/, '$1/0$2').replace('-', '/');
      if (!v.amount) throw new Error('amount');
      if (!(v.day >= 1 && v.day <= 31)) throw new Error('day');
      if (u && !/^\d{4}\/(0[1-9]|1[0-2])$/.test(u)) throw new Error('until');
      push('app.bill', { op: 'save', id, name: v.name, amount: +v.dir * v.amount, day: v.day, category: v.category, until: u });
    }
  });
}

function owedItems() {
  const by = {}; data.rows.forEach(r => { by[r.key] = r; });
  return data.owed.filter(o => by[o.key]).map(o => {
    const entry = by[o.key], back = Logic.back(o), left = Logic.remaining(-entry.amount, back);
    return { ...o, entry, back, left, open: !o.closed && left > 0 };
  }).sort((a, b) => Logic.stamp(a.entry) - Logic.stamp(b.entry));
}
function drawOwed() {
  const box = $('owed'); box.replaceChildren();
  const all = owedItems(), open = all.filter(o => o.open), used = new Set(data.owed.flatMap(o => o.returns.map(x => x.k)));
  const hero = el('div', 'hero'); hero.append(el('p', '', 'Owed to you'), el('h1', '', fmt(sum(open.map(o => o.left)))), el('p', '', open.length ? `${open.length} open ${open.length === 1 ? 'payment' : 'payments'}` : 'Nothing is open'));
  box.append(hero);
  if (!open.length) box.append(el('p', 'hint', 'When you pay for someone, open that entry and tap "Someone will pay this back". It stays out of your spending and waits here.'));
  const line = o => { const x = billRow(short(o.entry), `${+o.entry.jdate.slice(8)} ${mName(o.entry.jdate.slice(0, 7))}${o.open ? (o.back ? `, ${fmt(o.back)} already back` : '') : `, ${o.who || 'no name'}${o.closed && o.left ? `, ${fmt(o.left)} not returned` : ''}`}`, o.open ? -o.left : o.entry.amount, !o.open); x.onclick = () => askOwed(o); return x; };
  [...new Set(open.map(o => o.who))].forEach(w => { const mine = open.filter(o => o.who === w); box.append(head(w || 'No name', mine.length > 1 ? fmt(sum(mine.map(o => o.left))) : ''), card(...mine.map(line))); });
  const match = open.map(o => [o, data.rows.find(r => r.amount > 0 && Logic.close(r.amount, o.left, Logic.SMALL) && !used.has(r.key) && Logic.stamp(r) > Logic.stamp(o.entry))]).filter(x => x[1]);
  if (match.length) box.append(el('h2', '', 'Is this the money coming back?'), card(...match.map(([o, r]) => find(`${o.who || 'Someone'}: ${short(o.entry)}`, `+${fmt(r.amount)} arrived on ${r.jdate}`, 'Yes', () => push('app.owed', { op: 'return', id: r.key, row: r.row, parts: [{ key: o.key, a: Math.min(o.left, r.amount) }] })))));
  const pairs = Logic.refunds(data.rows, [...used, ...data.owed.map(o => o.key), ...match.map(x => x[1].key)]);
  if (pairs.length) box.append(el('h2', '', 'Paid out and came back'), el('p', 'hint', 'The same amount went out and returned, but both sides still count in your totals. Set both to Transfer to take them out.'),
    card(...pairs.map(([o, i]) => find(o.note || i.note || o.category || 'No note', `${fmt(-o.amount)}, ${o.jdate} and ${i.jdate}`, 'Take out', () => push('app.bulk', bulk([[o, TR], [i, TR]]))))));
  const done = all.filter(o => !o.open).reverse();
  if (done.length) box.append(el('h2', '', 'Settled'), card(...done.map(line)));
}
function find(name, sub, label, go) {
  const d = el('div', 'find'), l = el('span', '', name), b = el('button', 'small', label);
  l.dir = 'auto'; l.append(el('small', '', sub)); d.append(l, b); b.onclick = () => go(b); return d;
}
const people = () => [...new Set(data.owed.map(o => o.who).filter(Boolean))];
function askOwed(o) {
  ask({
    title: `${fmt(-o.entry.amount)} Toman`, text: `${short(o.entry)}, ${o.entry.jdate}. ${fmt(o.back)} returned, ${fmt(o.left)} left.`,
    fields: [{ id: 'who', label: 'Who pays it back', value: o.who, list: people() }],
    more: o.left ? [[o.closed ? 'Open it again' : 'Close it, the rest will not come back', () => push('app.owed', { op: o.closed ? 'open' : 'close', id: o.key }), true]] : [],
    del: ['Remove mark', () => push('app.owed', { op: 'remove', id: o.key })],
    save: v => push('app.owed', { op: 'mark', id: o.key, row: o.entry.row, who: v.who })
  });
}
function drawMore(r) {
  const box = $('dMore'); box.replaceChildren();
  const add = (t, f) => { const b = el('button', '', t); b.type = 'button'; b.onclick = () => {
    const note = $('dNote').value.trim();
    if (r.note !== note) push('app.update', { id: r.key, row: r.row, category: r.category, note }); // keep a note typed before leaving
    resume = sorting; $('dlg').close(); f();
  }; box.append(b); };
  const o = owedItems().find(x => x.key === r.key), open = owedItems().filter(x => x.open);
  const linked = data.owed.some(x => x.returns.some(y => y.k === r.key));
  if (o) add(`Owed by ${o.who || 'someone'}, ${fmt(o.left)} left`, () => askOwed(o));
  else if (r.amount < 0) add('Someone will pay this back', () => ask({
    title: 'Who will pay it back?', text: `${fmt(-r.amount)} Toman. It moves to Transfer, so it stays out of your spending.`,
    fields: [{ id: 'who', label: 'Name', value: '', list: people() }], save: v => push('app.owed', { op: 'mark', id: r.key, row: r.row, who: v.who })
  }));
  let extra = 0; // an overpayment is confirmed with a second tap
  if (r.amount > 0 && open.length && !linked) add('This pays back something I am owed', () => ask({
    title: `${fmt(r.amount)} Toman came back`, text: 'Choose what it covers. The oldest is filled first.',
    fields: open.map((x, n) => ({ id: 'k' + n, label: `${x.who ? x.who + ': ' : ''}${short(x.entry)}`, type: 'check', value: Logic.close(x.left, r.amount, Logic.SMALL), end: fmt(x.left) })),
    save: v => {
      const a = Logic.allocate(r.amount, open.filter((x, n) => v['k' + n]));
      if (!a.parts.length) throw new Error('choose');
      if (a.left > Logic.SMALL && a.left !== extra) {
        extra = a.left;
        throw Object.assign(new Error('more'), { text: `${fmt(extra)} more came in than the items you chose. Choose more of them, or tap Save again to settle these anyway. The extra ${fmt(extra)} will not count as income.` });
      }
      return push('app.owed', { op: 'return', id: r.key, row: r.row, parts: a.parts });
    }
  }));
  add('This repeats every month', () => askBill({ name: r.note || r.category, amount: r.amount, day: +r.jdate.slice(8), category: r.category }));
}

// One small form for limits, bills and names
let asking = null;
function money(e) { const n = latin(e.target.value).replace(/\D/g, '').slice(0, 11); e.target.value = n ? Number(n).toLocaleString('en-US') : ''; }
function ask(o) {
  asking = o; $('aTitle').textContent = o.title; $('aText').textContent = o.text || ''; $('aErr').textContent = '';
  $('aFields').replaceChildren(...o.fields.map(f => {
    const l = el('label', f.type === 'check' ? 'check' : ''), i = el(f.type === 'select' ? 'select' : 'input'); i.id = 'a_' + f.id;
    if (f.type === 'check') { i.type = 'checkbox'; i.checked = f.value; const t = el('span', '', f.label); t.dir = 'auto'; l.append(i, t, el('span', '', f.end)); return l; }
    l.append(f.label);
    if (f.type === 'select') { options(i, f.options); i.value = f.value; }
    else {
      i.autocomplete = 'off'; i.dir = 'auto'; i.value = f.value;
      if (f.type === 'money') { i.inputMode = 'numeric'; i.oninput = money; i.value = f.value ? Number(f.value).toLocaleString('en-US') : ''; }
      if (f.type === 'number') i.inputMode = 'numeric';
    }
    l.append(i);
    if (f.list && f.list.length) { const c = el('div', 'chips'); f.list.forEach(x => { const b = el('button', '', x); b.type = 'button'; b.onclick = ev => { ev.preventDefault(); i.value = x; }; c.append(b); }); l.append(c); }
    return l;
  }));
  $('aMore').replaceChildren(...(o.more || []).map(([t, f, remote]) => { const b = el('button', '', t); b.type = 'button'; b.onclick = () => (remote ? run(f) : ($('ask').close(), f())); return b; }));
  $('aSave').textContent = o.button || 'Save';
  $('aDel').hidden = !o.del; if (o.del) $('aDel').textContent = o.del[0];
  $('ask').showModal(); $('ask').scrollTop = 0;
}
function run(f) {
  try { f(); $('ask').close(); } catch (e) { $('aErr').textContent = say(e); }
}
$('aForm').onsubmit = ev => {
  ev.preventDefault();
  const v = {};
  asking.fields.forEach(f => { const i = $('a_' + f.id); v[f.id] = f.type === 'check' ? i.checked : f.type === 'money' || f.type === 'number' ? Number(latin(i.value).replace(/\D/g, '')) : i.value.trim(); });
  run(() => asking.save(v));
};
$('aCancel').onclick = () => $('ask').close();
$('aDel').onclick = () => { if (!/^Tap/.test($('aDel').textContent)) { $('aDel').textContent = 'Tap again to remove'; return; } run(asking.del[1]); };

function tab(id) {
  document.querySelectorAll('nav button').forEach(b => { b.setAttribute('aria-pressed', b.dataset.tab === id); $(b.dataset.tab).hidden = b.dataset.tab !== id; });
  if (id !== 'viewHome' && !$('filters').hidden) searching(false);
  window.scrollTo(0, 0);
}

// The eight categories you use most for this direction, then the rest behind More
let allCats = false, sorting = null, resume = null;
function drawCats() {
  const s = editing ? Math.sign(editing.amount) : sign, use = {};
  data.rows.forEach(r => { if (r.category && Math.sign(r.amount) === s) use[r.category] = (use[r.category] || 0) + 1; });
  let list = data.categories;
  if (!allCats && list.length > 9) { list = [...list].sort((a, b) => (use[b] || 0) - (use[a] || 0)).slice(0, 8); if (cat && !list.includes(cat)) list[7] = cat; }
  $('dCats').replaceChildren(...list.map(c => {
    const b = el('button', '', c); b.type = 'button'; b.setAttribute('aria-pressed', c === cat);
    b.onclick = () => { cat = cat === c ? '' : c; $('dWhy').textContent = ''; drawCats(); };
    return b;
  }));
  if (list.length < data.categories.length) { const b = el('button', '', 'More'); b.type = 'button'; b.onclick = () => { allCats = true; drawCats(); }; $('dCats').append(b); }
}
function drawSign() { $('kOut').setAttribute('aria-pressed', sign < 0); $('kIn').setAttribute('aria-pressed', sign > 0); }
function openEdit(r) {
  const h = !r.category && hints[r.key];
  editing = r; cat = r.category || (h ? h.category : ''); allCats = false; $('dErr').textContent = '';
  $('dWhy').textContent = h ? `(suggested: ${h.why})` : '';
  $('cashFields').hidden = true; $('dDel').hidden = r.account !== 'CASH'; $('dDel').textContent = 'Delete';
  $('dSkip').hidden = !sorting; $('dCount').textContent = sorting ? `${sorting.at + 1} of ${sorting.keys.length}` : '';
  $('dSave').textContent = sorting && sorting.at < sorting.keys.length - 1 ? 'Save and next' : 'Save';
  $('dTitle').textContent = `${r.amount > 0 ? '+' : ''}${fmt(r.amount)}`;
  $('dMeta').textContent = `${accName(r.account)}, ${+r.jdate.slice(8)} ${mName(r.jdate.slice(0, 7))} at ${r.time}`;
  $('dNote').value = r.note || (h && h.note) || ''; drawCats(); drawMore(r);
  if (!$('dlg').open) $('dlg').showModal();
  $('dlg').scrollTop = 0;
}
// Goes through the entries without a category, newest first
function sortNext(step) {
  if (!sorting) return;
  sorting.at += step;
  for (; sorting.at < sorting.keys.length; sorting.at++) {
    const r = data.rows.find(x => x.key === sorting.keys[sorting.at]);
    if (r && !r.category) return openEdit(r);
  }
  $('dlg').close();
}
function openCash() {
  editing = null; cat = ''; sign = -1; allCats = false; $('dSkip').hidden = true; $('dCount').textContent = $('dWhy').textContent = ''; $('dSave').textContent = 'Save'; $('dErr').textContent = '';
  cashId = newId(); $('dMore').replaceChildren();
  $('cashFields').hidden = false; $('dDel').hidden = true;
  $('dTitle').textContent = 'Add cash'; $('dMeta').textContent = '';
  const d = new Date();
  $('dWhen').value = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
  $('dAmt').value = $('dNote').value = ''; drawSign(); drawCats(); $('dlg').showModal();
}
$('dForm').onsubmit = ev => {
  ev.preventDefault();
  const note = $('dNote').value.trim();
  if (editing) {
    push('app.update', { id: editing.key, row: editing.row, category: cat, note });
    if (sorting) sortNext(1); else $('dlg').close();
    return;
  }
  const amt = parseInt(latin($('dAmt').value).replace(/\D/g, ''), 10), w = $('dWhen').value;
  if (!amt) { $('dErr').textContent = ERR.amount; return; }
  if (!w) { $('dErr').textContent = ERR.date; return; }
  push('app.cash', { id: cashId, amount: sign * amt, date: w.slice(0, 10), time: w.slice(11, 16), jdate: jalali(new Date(w)), category: cat, note });
  $('dlg').close();
};
$('dDel').onclick = () => {
  if ($('dDel').textContent === 'Delete') { $('dDel').textContent = 'Tap again to delete'; return; }
  push('app.delete', { id: editing.key, row: editing.row }); $('dlg').close();
};
$('dAmt').oninput = money;
$('kOut').onclick = () => { sign = -1; drawSign(); drawCats(); }; $('kIn').onclick = () => { sign = 1; drawSign(); drawCats(); };
$('dCancel').onclick = () => $('dlg').close();
$('dSkip').onclick = () => sortNext(1);
$('dlg').addEventListener('close', () => { sorting = null; });
$('ask').addEventListener('close', () => { if (resume) { sorting = resume; resume = null; sortNext(0); } });
$('sort').onclick = () => { sorting = { keys: unsorted().map(r => r.key), at: 0 }; sortNext(0); };
$('find').onclick = () => { const on = $('filters').hidden; searching(on); if (on) $('q').focus(); };
$('add').onclick = openCash;
$('status').onclick = () => { notice = null; refresh(); };
document.querySelectorAll('nav button').forEach(b => { b.onclick = () => tab(b.dataset.tab); });
$('q').oninput = $('mon').onchange = $('acc').onchange = $('cat').onchange = () => { shown = 10; drawList(); };
$('change').onclick = () => ask({ title: 'Choose a month', fields: [{ id: 'm', label: 'Month', type: 'select', value: month, options: months().reverse().map(m => [m, `${mName(m)} ${m.slice(0, 4)}`]) }], button: 'Show', save: v => { month = v.m; draw(); } });
$('logout').onclick = () => {
  const sure = queue.length ? 'Unsent changes will be lost. Tap again' : 'Tap again to disconnect';
  if ($('logout').textContent !== sure) { $('logout').textContent = sure; return; }
  store.wipe(); conf = data = base = null; queue = []; clearTimeout(retry); month = ''; $('logout').textContent = 'Disconnect this phone'; draw();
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
document.addEventListener('visibilitychange', () => { if (document.hidden || !conf || document.querySelector('dialog[open]')) return; if (!base || Date.now() - base.at > 60000) refresh(); else if (queue.length) sync(false); });
window.addEventListener('online', () => { if (conf && (queue.length || failed)) sync(true); });
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // A new release takes over: reload once, unless something is being typed
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !document.querySelector('dialog[open]')) location.reload(); });
}
draw(); refresh();
