'use strict';
// Pure functions: no page, no network. Amounts are whole Toman, negative = money out.
const Logic = (() => {
  const TR = 'Transfer', SAVE = 'Savings & investment';
  const latin = s => String(s).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6F0).replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660);
  const norm = s => latin(s || '').toLowerCase().replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\u200f\u200e]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const tight = s => norm(s).replace(/ /g, '');
  const STOP = new Set(['و', 'با', 'از', 'به', 'برای', 'روی', 'خرید', 'the', 'for', 'and', 'cash', 'پول', 'حساب']);
  const words = s => norm(s).split(' ').filter(w => w.length > 1 && !STOP.has(w));
  // Used only when your own history says nothing about a word
  const SEED = [
    [/^(ناهار|نهار|شام|صبحانه|صبحونه|قهوه|کافه|رستوران|کباب|پیتزا|lunch|dinner|breakfast|coffee|cafe)$/, 'Dining', -1],
    [/^(سوپر|سوپرمارکت|میوه|نان|نون|سبزیجات|لبنیات)$/, 'Groceries', -1],
    [/^(تاکسی|بنزین|مترو|taxi|metro)$/, 'Transport', -1],
    [/^(دکتر|داروخانه|دارو|باشگاه|doctor|pharmacy|gym)$/, 'Health', -1],
    [/^(vpn|اشتراک|subscription)$/, 'Subscriptions', -1],
    [/^(حقوق|سود|salary)$/, 'Salary & income', 1]
  ];
  const stamp = r => Date.parse(`${r.date}T${/^\d\d:\d\d$/.test(r.time) ? r.time : '12:00'}:00Z`);
  const days = (a, b) => (stamp(b) - stamp(a)) / 864e5;
  function top(count, share) {
    const e = Object.entries(count), sum = e.reduce((s, x) => s + x[1], 0);
    if (!sum) return null;
    e.sort((a, b) => b[1] - a[1]);
    return e[0][1] / sum >= share ? { cat: e[0][0], n: e[0][1] } : null;
  }

  // Returns {key: {category, note?, why}} for entries without a category
  function suggest(rows, cats) {
    const full = {}, word = {}, amount = {}, noteOf = {};
    const add = (o, k, c) => { (o[k] = o[k] || {})[c] = (o[k][c] || 0) + 1; };
    rows.forEach(r => {
      if (!r.category) return;
      const s = Math.sign(r.amount);
      if (r.note && r.note !== 'Cash') { add(full, s + tight(r.note), r.category); new Set(words(r.note)).forEach(w => add(word, s + w, r.category)); }
      if (Math.abs(r.amount) >= 1e6) { add(amount, r.amount, r.category); if (r.note) noteOf[r.amount] = r.note; }
    });
    const res = {};
    rows.forEach(r => {
      if (r.category) return;
      const s = Math.sign(r.amount);
      let hit = null, why = '';
      if (r.note && r.note !== 'Cash') {
        hit = top(full[s + tight(r.note)] || {}, 0.6); why = 'same note';
        if (!hit) {
          const sum = {};
          words(r.note).forEach(w => { const t = top(word[s + w] || {}, 0.8); if (t && t.n > 1) sum[t.cat] = (sum[t.cat] || 0) + t.n; });
          hit = top(sum, 0.7); why = 'similar note';
        }
        if (!hit) for (const w of words(r.note)) { const x = SEED.find(z => z[2] === s && z[0].test(w)); if (x) { hit = { cat: x[1] }; why = 'word in the note'; break; } }
      } else {
        hit = top(amount[r.amount] || {}, 0.75); why = 'same amount';
      }
      if (hit && cats.includes(hit.cat)) {
        res[r.key] = { category: hit.cat, why };
        if (!r.note && noteOf[r.amount]) res[r.key].note = noteOf[r.amount];
      }
    });
    return res;
  }

  // Same amount out of one of your banks and into another within 10 minutes
  function transfers(rows) {
    const bank = rows.filter(r => r.balance != null), used = new Set(), res = [];
    bank.filter(r => r.amount < 0 && !r.category).forEach(o => {
      const c = bank.filter(i => i.amount === -o.amount && !i.category && i.account !== o.account && !used.has(i.key) && Math.abs(days(o, i)) * 1440 <= 10);
      if (c.length === 1) { used.add(c[0].key); res.push([o, c[0]]); }
    });
    return res;
  }

  // Paid and later received back in full, but still counted in both spending and income
  function refunds(rows, taken) {
    const used = new Set(taken), res = [], count = r => r.category !== TR && r.category !== SAVE && !used.has(r.key);
    const seq = rows.filter(r => Math.abs(r.amount) >= 1e5).sort((a, b) => stamp(a) - stamp(b) || a.row - b.row);
    seq.forEach((i, n) => {
      if (i.amount <= 0 || !count(i)) return;
      for (let k = n - 1; k >= 0; k--) {
        const o = seq[k];
        if (days(o, i) > 45) break;
        if (o.amount === -i.amount && count(o)) { used.add(o.key); used.add(i.key); res.push([o, i]); break; }
      }
    });
    return res;
  }

  function monthKey(m, d) { let y = +m.slice(0, 4), k = +m.slice(5) + d; while (k < 1) { k += 12; y--; } while (k > 12) { k -= 12; y++; } return `${y}/${String(k).padStart(2, '0')}`; }
  const near = (a, b, p) => Math.sign(a) === Math.sign(b) && Math.abs(a - b) <= Math.abs(b) * p;

  // Day count for a Jalali date, so windows can cross month ends
  function ord(j) {
    const y = +j.slice(0, 4) + 1595, m = +j.slice(5, 7), d = +j.slice(8, 10);
    return 365 * y + Math.floor(y / 33) * 8 + Math.floor((y % 33 + 3) / 4) + d + (m < 7 ? (m - 1) * 31 : (m - 7) * 30 + 186);
  }
  function dueDate(month, day) {
    const first = ord(month + '/01'), len = ord(monthKey(month, 1) + '/01') - first;
    const d = Math.min(day, len);
    return { ord: first + d - 1, day: d };
  }

  // Which entry pays which item. A payment counts from 10 days before its due day to 19 days after,
  // so a salary for the 1st that lands on the 29th is still found. Exact amounts go first.
  function bills(items, rows, month, today) {
    const live = items.filter(i => i.active && (!i.until || i.until >= month) && (!i.from || i.from <= month));
    const used = new Set(), paid = {}, due = {};
    live.forEach(i => { due[i.id] = dueDate(month, i.day); });
    const named = (i, r) => tight(i.name).length > 1 && tight(r.note).includes(tight(i.name));
    [(i, r) => r.amount === i.amount && named(i, r), (i, r) => r.amount === i.amount, (i, r) => named(i, r) && near(r.amount, i.amount, 0.3)]
      .forEach(test => live.forEach(i => {
        if (paid[i.id]) return;
        const c = rows.filter(r => { const g = ord(r.jdate) - due[i.id].ord; return g >= -10 && g <= 19 && !used.has(r.key) && test(i, r); })
          .sort((a, b) => Math.abs(a.amount - i.amount) - Math.abs(b.amount - i.amount) || Math.abs(ord(a.jdate) - due[i.id].ord) - Math.abs(ord(b.jdate) - due[i.id].ord));
        if (c[0]) { used.add(c[0].key); paid[i.id] = c[0]; }
      }));
    return live.map(i => {
      const done = !!paid[i.id] || i.done.includes(month);
      return { item: i, day: due[i.id].day, entry: paid[i.id] || null, done, late: !done && due[i.id].ord < ord(today) };
    }).sort((a, b) => a.done - b.done || a.day - b.day);
  }

  // The same payment about a month apart (24 to 38 days), not in the list yet
  function findRecurring(rows, items, month, today) {
    const claimed = new Set(), res = [], now = ord(today);
    [monthKey(month, -1), month, monthKey(month, 1)].forEach(m => bills(items, rows, m, today).forEach(b => b.entry && claimed.add(b.entry.key)));
    const list = rows.filter(r => Math.abs(r.amount) >= 1e5 && !['Dining', 'Groceries'].includes(r.category)).sort((a, b) => stamp(b) - stamp(a));
    const used = new Set();
    list.filter(x => now - ord(x.jdate) <= 38).forEach(x => {
      if (claimed.has(x.key) || used.has(x.key)) return;
      const same = y => y.amount === x.amount || (x.note && x.note !== 'Cash' && tight(y.note) === tight(x.note) && near(y.amount, x.amount, 0.15));
      const gap = y => ord(x.jdate) - ord(y.jdate);
      const y = list.filter(z => !used.has(z.key) && gap(z) >= 24 && gap(z) <= 38 && same(z)).sort((a, b) => Math.abs(a.amount - x.amount) - Math.abs(b.amount - x.amount))[0];
      if (!y || list.filter(z => z !== x && z !== y && gap(z) > 3 && gap(z) < 24 && same(z)).length) return; // more often than monthly is a habit
      used.add(x.key); used.add(y.key);
      res.push({ name: x.note || y.note || x.category || 'Payment', amount: x.amount, day: +x.jdate.slice(8), category: x.category || y.category || '' });
    });
    return res.sort((p, q) => p.amount - q.amount);
  }

  const back = o => o.returns.reduce((s, x) => s + x.a, 0);
  // Splits one incoming payment over the chosen open items, oldest first
  function allocate(amount, open) {
    const res = []; let left = amount;
    open.forEach(o => { const a = Math.min(left, o.left); if (a > 0) { res.push({ key: o.key, a }); left -= a; } });
    return { parts: res, left };
  }
  return { latin, norm, tight, stamp, suggest, transfers, refunds, bills, findRecurring, monthKey, ord, back, allocate, TR, SAVE };
})();
if (typeof module !== 'undefined') module.exports = Logic;
