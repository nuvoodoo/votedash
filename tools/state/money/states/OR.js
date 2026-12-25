'use strict';
// Oregon: Secretary of State, ORESTAR (secure.sos.state.or.us/orestar) "Campaign Finance Transactions" search, "Export To
// Excel Format", downloaded by OR_fetch.js into RAW/OR (one xlsx per date range, manifest.jsonl beside them).
// One filer record per ORESTAR Filer Id per two-year cycle (by transaction date). raised = cash + in-kind contributions,
// spent = cash expenditures; loans are listed, and every other transaction sub type is summed in `other`.
// The export names no office, district or party, so those stay null and no officeholder is linked.
// data/OR.json.gz is written only when the download covers every date range (OR_PARTIAL=1 writes what there is).
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const L = require('../lib');
const ST = 'OR', DIR = path.join(L.RAW, ST);
const URL_ = 'https://secure.sos.state.or.us/orestar/gotoPublicTransactionSearch.do';

// the export is a zip with one sheet of inline strings; read through the zip's central directory
function sheet(p) {
  const b = fs.readFileSync(p); let e = b.length - 22; while (b.readUInt32LE(e) !== 0x06054b50) e--;
  let o = b.readUInt32LE(e + 16);
  for (let i = 0; i < b.readUInt16LE(e + 10); i++) {
    const n = b.readUInt16LE(o + 28);
    if (b.toString('utf8', o + 46, o + 46 + n) === 'xl/worksheets/sheet1.xml') {
      const l = b.readUInt32LE(o + 42), s = l + 30 + b.readUInt16LE(l + 26) + b.readUInt16LE(l + 28);
      return zlib.inflateRawSync(b.subarray(s, s + b.readUInt32LE(o + 20))).toString('utf8');
    }
    o += 46 + n + b.readUInt16LE(o + 30) + b.readUInt16LE(o + 32);
  }
  throw new Error('no sheet in ' + p);
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, k) => k[0] === '#' ? String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1))) : ENT[k] ?? m);
function rows(p) {
  const out = []; let head = null;
  for (const r of sheet(p).split('<row ').slice(1)) {
    const c = {}; for (const m of r.matchAll(/<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) c[m[1]] = decode((m[2] || '').replace(/<[^>]+>/g, '')).trim();
    if (!head) head = c; else out.push(Object.fromEntries(Object.entries(head).map(([col, name]) => [name, c[col] || ''])));
  }
  return out;
}
const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const money = n => Math.round(n * 100) / 100;
const kindOf = t => /^individual/i.test(t) ? 'individual' : /party/i.test(t) ? 'party' : /political committee/i.test(t) ? 'committee' : /candidate|immediate family/i.test(t) ? 'self' : 'other';
const top = m => [...m.values()].sort((a, b) => b.c - a.c);

const man = fs.readFileSync(path.join(DIR, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const queue = JSON.parse(fs.readFileSync(path.join(DIR, 'queue.json'), 'utf8'));
const failed = man.filter(x => x.error || x.capped);
if ((queue.length || failed.length) && process.env.OR_PARTIAL !== '1') { console.log('OR download incomplete:', queue.length, 'date ranges not collected,', failed.length, 'failed; data/OR.json.gz not written'); process.exit(1); }

const fc = new Map(), seen = new Set(), checks = [];
let n = 0;
for (const x of man.filter(x => !x.split && !x.error && x.n)) {
  const list = rows(path.join(DIR, 'tx_' + x.key + '.xlsx'));
  checks.push({ who: x.key, what: `transactions exported, ${x.key}`, ours: list.length, official: x.n });
  for (const r of list) {
    if (seen.has(r['Tran Id'])) continue; seen.add(r['Tran Id']); n++;
    const date = iso(r['Tran Date']), y = date ? Number(date.slice(0, 4)) : 0, cycle = y ? `${y % 2 ? y : y - 1}-${String((y % 2 ? y + 1 : y) % 100).padStart(2, '0')}` : null;
    const k = r['Filer Id'] + '|' + cycle;
    let e = fc.get(k); if (!e) fc.set(k, e = { fid: r['Filer Id'], name: r.Filer, cycle, lo: null, hi: null, raised: 0, spent: 0, inkind: 0, donors: new Map(), payees: new Map(), loans: [], kinds: {}, other: {} });
    if (date && (!e.lo || date < e.lo)) e.lo = date; if (date && (!e.hi || date > e.hi)) e.hi = date;
    const type = r['Sub Type'], a = Number(r.Amount) || 0, nm = r['Contributor/Payee'] || '(not stated)';
    const place = [r.City, r.State].filter(Boolean).join(', ');
    if (type === 'Cash Contribution' || type === 'In-Kind Contribution') {
      e.raised += a; if (type === 'In-Kind Contribution') e.inkind += a;
      const kind = kindOf(r['Book Type']); e.kinds[kind] = (e.kinds[kind] || 0) + a;
      const key = nm.toUpperCase() + '|' + place; let d = e.donors.get(key); if (!d) e.donors.set(key, d = { name: nm, place, job: '', c: 0, n: 0 });
      d.c += a; d.n++; d.job ||= [r['Occptn Txt'], r['Emp Name']].filter(Boolean).join(' / ');
    } else if (type === 'Cash Expenditure') {
      e.spent += a; const key = nm.toUpperCase(); let p = e.payees.get(key); if (!p) e.payees.set(key, p = { name: nm, c: 0, n: 0, purpose: '' });
      p.c += a; p.n++; p.purpose ||= r['Purpose Codes'];
    } else if (/^Loan/.test(type)) e.loans.push([nm, a, type, date]);
    else e.other[type] = (e.other[type] || 0) + a;
  }
}
// a range split into pieces must add back up to the count the search gave for the whole range
const pieces = k => man.filter(c => c.of === k).reduce((s, c) => s + (c.n || 0), 0);
for (const x of man.filter(x => x.split)) checks.push({ who: x.key, what: `transactions in the split pieces, ${x.key}`, ours: pieces(x.key), official: x.n });
const filers = [...fc.values()].map((e, i) => {
  const contributors = top(e.donors).map(d => [d.name, money(d.c), d.n, d.place, d.job]);
  const payees = top(e.payees).map(p => [p.name, money(p.c), p.n, p.purpose]);
  return { rec: i, name: e.name, office: null, district: null, party: null, committee: e.name, id: null, fid: e.fid, cycle: e.cycle, from: e.lo, to: e.hi,
    raised: money(e.raised), spent: money(e.spent), cash: null, inkind: e.inkind ? money(e.inkind) : null,
    top: contributors.slice(0, 10).map(c => [c[0], c[1]]), contributors, payees, loans: e.loans.length ? e.loans : null,
    kinds: Object.fromEntries(Object.entries(e.kinds).map(([k, v]) => [k, money(v)])),
    other: Object.keys(e.other).length ? Object.fromEntries(Object.entries(e.other).map(([k, v]) => [k, money(v)])) : null,
    src: { url: URL_, label: 'Oregon Secretary of State ORESTAR transaction export' } };
});
console.log('transactions', n, 'filer records', filers.length, 'filers', new Set(filers.map(f => f.fid)).size);
L.write(ST, { authority: 'Oregon Secretary of State, ORESTAR', cycle: '2025-26', sources: { all: [{ url: URL_, label: 'Oregon Secretary of State ORESTAR campaign finance transactions' }] }, filers, checks, notes: [] });
