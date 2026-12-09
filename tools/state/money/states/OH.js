'use strict';
// Ohio: Ohio Secretary of State, Campaign Finance bulk downloads (www.ohiosos.gov/campaign-finance, "FTP / file downloads"),
// collected in a browser into RAW/OH (the site answers scripts with a Cloudflare challenge; see scratchpad money/blocked/OH.json).
// Files read: contribution files TCACON_2016.csv, Contribution_Can_2025.csv, Contribution_Can_2026.csv; expenditure files
// Expenditure_Can_2025.csv, Expenditure_Can_2026.csv; registries Active_Candidates.csv, Active_PACs.csv, Active_Parties.csv.
// One filer record per candidate committee (Filing Entity ID) per file year: every contribution row (Transaction Type
// "Contribution" is raised; loan rows go to `loans`), every expenditure row (spent). A transaction id repeated in a file
// (an amended report restates it) counts once, the last row winning. The files state no totals, so no check can be made.
const fs = require('fs'), path = require('path'), readline = require('readline');
const L = require('../lib');
const ST = 'OH';
const ROSTER = process.env.MONEY_ROSTER || path.join(process.env.LOCALAPPDATA || '', 'Temp/claude/s/359353218246/scratchpad/money/roster', ST + '.json');
const BASE = 'https://www.ohiosos.gov/campaign-finance/search/';

// Line-based reader. A record is parsed leniently: a quote opens a quoted field only at the start of a field and closes it only
// before a comma or the end of the record; any other quote is literal text (O"CONOR, 6" poles). A record with too few fields
// takes the next physical line (a quoted field with line breaks, or a stray line break inside an unquoted field) until the
// field count matches. A record that never matches is kept, padded or with its raw text, and reported in `recovered`.
const lenient = (s, fb) => { const o = []; let i = 0; for (;;) { let c = ''; if (s[i] === '"') { const i0 = i; i++; for (;;) { if (i >= s.length) { if (fb) { const j = s.indexOf(',', i0 + 1); if (j >= 0) { o.push(s.slice(i0, j)); i = j + 1; c = null; break; } } o.push(c); return o; } if (s[i] === '"') { if (s[i + 1] === '"') { c += '"'; i += 2; continue; } if (i + 1 >= s.length || s[i + 1] === ',') { i++; break; } } c += s[i++]; } if (c === null) continue; if (i >= s.length) { o.push(c); return o; } i++; o.push(c); continue; }
  const j = s.indexOf(',', i); if (j < 0) { o.push(s.slice(i)); return o; } o.push(s.slice(i, j)); i = j + 1; } };
const recovered = [];
const rows = async function* (f) {
  const r = readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity }); let h = null, buf = [], ln = 0, start = 0;
  const mk = (a, how, raw) => { const o = {}; h.forEach((k, i) => o[k.toLowerCase()] = (a[i] ?? '').trim()); if (how) { o.__how = how; o.__raw = raw; recovered.push({ file: f.split(/[\\/]/).pop(), line: start, id: (a[0] || '').trim(), how, raw }); } return o; };
  const emit = function* (flush) {
    while (buf.length) {
      const joined = buf.join('\n'); const a = lenient(joined);
      if (a.length === h.length) { yield mk(a, buf.length > 1 ? `joined ${buf.length} physical lines` : (((joined.match(/"/g) || []).length % 2) ? 'stray quote kept as text' : null), joined); buf = []; return; }
      if (a.length > h.length || (flush ? true : buf.length >= 12)) { // cannot be matched: keep the first physical line as its own row
        const first = buf[0]; const fa = lenient(first, true); if (buf.length > 1 && fa.length < h.length) { /* retry as single line */ }
        yield mk(fa, `field count ${fa.length} of ${h.length}; kept as filed`, first); buf = buf.slice(1); start++; continue; }
      return; } };
  for await (const l of r) { ln++; if (!h) { h = lenient(l).map(x => x.trim()); continue; } if (!buf.length) start = ln; buf.push(l); yield* emit(false); }
  yield* emit(true);
};const amt = s => { s = String(s || '').trim(); if (!s) return 0; const neg = /^\(.*\)$|^-/.test(s); const n = Number(s.replace(/[^0-9.]/g, '')) || 0; return Math.round((neg ? -n : n) * 100) / 100; };
const iso = d => { const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(d || ''); return m ? `${m[3]}-${m[1]}-${m[2]}` : null; };
const money = n => Math.round(n * 100) / 100;
const cap = s => s.replace(/\S+/g, w => w[0] + w.slice(1).toLowerCase()).replace(/\b(Mc|Mac)(\w)/g, (_, a, b) => a + b.toUpperCase());
const person = (last, first, mid) => [first, mid, last].filter(Boolean).join(' ');
const place = r => [r['contributor address city'] || r['payee address city'], r['contributor address state'] || r['payee address state']].filter(x => x && x !== 'NA').join(', ');

const CON = [['2016', 'TCACON_2016.csv'], ['2025', 'Contribution_Can_2025.csv'], ['2026', 'Contribution_Can_2026.csv']];
const EXP = [['2025', 'Expenditure_Can_2025.csv'], ['2026', 'Expenditure_Can_2026.csv']];

(async () => {
  const fc = new Map(); // id|yr -> accumulator
  const acc = (id, yr, r) => { const k = id + '|' + yr; let e = fc.get(k); if (!e) fc.set(k, e = { id, yr, name: r['filing entity name'], committee: r['campaign committee name'], raised: 0, spent: 0, hasExp: false, donors: new Map(), payees: new Map(), loans: [], kinds: {}, lo: null, hi: null, tx: new Map(), etx: new Map(), reports: new Set() }); return e; };
  const span = (e, d, yr) => { const x = iso(d); if (!x) return; const y = Number(x.slice(0, 4)); if (y < Number(yr) - 1 || y > Number(yr) + 1) return; if (!e.lo || x < e.lo) e.lo = x; if (!e.hi || x > e.hi) e.hi = x; };
  const bad = []; let dupCon = 0, dupExp = 0;
  for (const [yr, f] of CON) for await (const r of rows(L.local(ST, f))) {
    
    // compact tuple per transaction id (a restated id replaces the earlier row)
    const nm = (r['contributor entity name'] || person(r['contributor last name'], r['contributor first name'], r['contributor middle name'])) || '(not stated)';
    const kind = r['contributor type'] === 'Individual' ? 'individual' : r['contributor pac number'] ? 'committee' : 'other';
    const e = acc(r['filing entity id'], yr, r); if (e.tx.has(r['transaction id'])) dupCon++;
    e.tx.set(r['transaction id'], [r['transaction type'], amt(r['transaction amount']), nm, place(r), kind, /In-Kind/i.test(r['transaction sub type']), r['transaction date']]); }
  for (const [yr, f] of EXP) for await (const r of rows(L.local(ST, f))) {
    
    const nm = (r['payee entity name'] || person(r['payee last name'], r['payee first name'], r['payee middle name'])) || '(not stated)';
    const e = acc(r['filing entity id'], yr, r); if (e.etx.has(r['transaction id'])) dupExp++;
    e.etx.set(r['transaction id'], [amt(r['transaction amount']), nm, r.purpose, r['transaction date']]); }
  console.log('restated transaction ids replaced: contributions', dupCon, 'expenditures', dupExp);
  for (const e of fc.values()) {
    for (const [type, a, nm, pl, kind, inkind, date] of e.tx.values()) {
      span(e, date, e.yr);
      if (type !== 'Contribution') { e.loans.push([nm, a, type, iso(date)]); continue; }
      e.raised += a; e.kinds[kind] = (e.kinds[kind] || 0) + a;
      if (inkind) e.kinds.inkind = (e.kinds.inkind || 0) + a;
      const k = nm.toUpperCase() + '|' + pl; let d = e.donors.get(k); if (!d) e.donors.set(k, d = { name: nm, place: pl, c: 0, n: 0 }); d.c += a; d.n++; }
    for (const [a, nm, purpose, date] of e.etx.values()) {
      e.hasExp = true; span(e, date, e.yr); e.spent += a;
      const k = nm.toUpperCase(); let p = e.payees.get(k); if (!p) e.payees.set(k, p = { name: nm, c: 0, n: 0, pur: new Map() }); p.c += a; p.n++; if (purpose) p.pur.set(purpose, (p.pur.get(purpose) || 0) + 1); }
    e.tx = e.etx = null;
  }
  // registries
  const reg = new Map(); // entity id -> candidate registrations
  for await (const r of rows(L.local(ST, 'Active_Candidates.csv'))) { (reg.get(r['filing entity id']) || reg.set(r['filing entity id'], []).get(r['filing entity id'])).push(r); }
  const cyOf = r => Number((/^(\d{4})/.exec(r['election cycle']) || [])[1]) || 0;
  const pick = (id, yr) => { const a = reg.get(id); if (!a) return null; return [...a].sort((x, y) => Math.abs(cyOf(x) - Number(yr)) - Math.abs(cyOf(y) - Number(yr)) || cyOf(y) - cyOf(x))[0]; };
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const norm = s => String(s || '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\b(JR|SR|II|III|IV)\b/g, '').replace(/\s+/g, ' ').trim();
  const link = (c, ch, dist) => { if (!c || !ch) return null; const last = norm(c['candidate last name']), first = norm(c['candidate first name']);
    const hits = roster.filter(p => p.office === ch && String(p.district) === String(Number(dist)) && (() => { const w = norm(p.name).split(' '); return norm(p.name).includes(last) && w[0] && (w[0] === first.split(' ')[0] || w[0][0] === first[0] && first.length < 3); })());
    return hits.length === 1 ? hits[0].id : null; };

  const filers = []; let contribRows = 0, payeeRows = 0;
  for (const e of fc.values()) {
    const c = pick(e.id, e.yr);
    const ch = c ? (/^House$/i.test(c['office sought']) ? 'lower' : /^Senate$/i.test(c['office sought']) ? 'upper' : null) : null;
    const fl = (e.name || '').split(',').map(x => x.trim()); const nm = c ? person(cap(c['candidate last name']), cap(c['candidate first name']), c['candidate middle name'] && cap(c['candidate middle name'])) : (fl.length > 1 ? cap(fl.slice(1).join(' ') + ' ' + fl[0]) : cap(e.name || ''));
    const contributors = [...e.donors.values()].sort((a, b) => b.c - a.c).map(d => [d.name, money(d.c), d.n, d.place, '']);
    const payees = [...e.payees.values()].sort((a, b) => b.c - a.c).map(x => [x.name, money(x.c), x.n, [...x.pur.entries()].sort((a, b) => b[1] - a[1]).map(y => y[0])[0] || '']);
    contribRows += contributors.length; payeeRows += payees.length;
    filers.push({ rec: filers.length, name: nm, office: c ? c['office sought'] : null, district: c && c.district && c.district !== '0' ? c.district : null, party: c ? c.party : null, committee: e.committee, id: link(c, ch, c && c.district),
      cycle: e.yr + ' reports', type: 'candidate', from: e.lo, to: e.hi, raised: money(e.raised), spent: e.hasExp ? money(e.spent) : null, cash: null,
      top: contributors.slice(0, 10).map(x => [x[0], x[1]]), contributors, payees: payees.length ? payees : null, loans: e.loans.length ? e.loans : null,
      kinds: Object.fromEntries(Object.entries(e.kinds).map(([k, v]) => [k, money(v)])), src: { url: BASE, label: 'Ohio Secretary of State campaign finance bulk file ' + CON.find(x => x[0] === e.yr)[1] }, eid: e.id });
  }
  // registered PACs and parties: the registry only (no transaction files collected for them)
  for (const [f, type, key] of [['Active_PACs.csv', 'pac', 'committee name'], ['Active_Parties.csv', 'party', 'committee name']]) for await (const r of rows(L.local(ST, f))) {
    filers.push({ rec: filers.length, name: r[key], office: null, district: null, party: null, committee: r[key], id: null, cycle: null, type, from: null, to: null, raised: null, spent: null, cash: null, top: null, src: { url: BASE, label: 'Ohio Secretary of State ' + f } }); }
  // registered candidates with no transactions in the files collected
  const seen = new Set([...fc.values()].map(e => e.id));
  for (const [id, a] of reg) if (!seen.has(id)) for (const c of a) filers.push({ rec: filers.length, name: person(cap(c['candidate last name']), cap(c['candidate first name'])), office: c['office sought'], district: c.district && c.district !== '0' ? c.district : null, party: c.party, committee: c['campaign committee name'], id: null, cycle: c['election cycle'], type: 'candidate', from: null, to: null, raised: null, spent: null, cash: null, top: null, src: { url: BASE, label: 'Ohio Secretary of State Active_Candidates.csv' } });
  const mapped = filers.filter(x => x.id);
  filers.forEach(x => delete x.eid);
  const notes = ['Ohio bulk files collected so far cover candidate committees\' contributions for 2016, 2025 and 2026 reports and expenditures for 2025 and 2026 reports; the Secretary of State\'s other years, PAC, party and legislative-fund transaction files, and county/local candidate filings (filed with boards of elections) are listed in scratchpad money/blocked/OH.json.'];
  if (recovered.length) notes.push(recovered.length + ' rows with broken quoting or stray line breaks were recovered by a line-based reader and are included: ' + recovered.map(x => x.file + ' line ' + x.line + ' (' + x.how + ')').join('; '));
  const nWith = filers.filter(x => x.raised != null || x.spent != null).length;
  console.log('RECOVERED', JSON.stringify(recovered.map(x => [x.file, x.line, x.id, x.how, x.raw.slice(0, 160)]), null, 1));
  console.log('BREAKDOWN total', filers.length, 'candidate committee-cycles with transactions', nWith, 'distinct committees in bulk files', fc.size, 'candidate registry-only', filers.filter(x => x.type === 'candidate' && x.raised == null && x.spent == null).length, 'pac', filers.filter(x => x.type === 'pac').length, 'party', filers.filter(x => x.type === 'party').length, 'ballot issue 0 other 0; bulk registration types', JSON.stringify([...new Set()]));
  console.log('contributor rows', contribRows, 'payee rows', payeeRows, 'linked filer records', mapped.length, 'linked officeholders', new Set(mapped.map(x => x.id)).size, '/', roster.length, 'unreadable rows', bad.length);
  L.write(ST, { authority: 'Ohio Secretary of State, Campaign Finance', cycle: '2016, 2025-26 reports', sources: { all: [{ url: BASE, label: 'Ohio Secretary of State campaign finance bulk downloads' }] }, filers, checks: [], notes });
})().catch(e => { console.error(e); process.exit(1); });





